#!/usr/bin/env node
// 偽の claude（docs/rewrite/design.md の 6.2）。サーバーの UNPACK_CLAUDE_BIN に指定して使う。
// stream-json を話し、--settings の hook を実際に実行する。答えは src/server/prompts.ts の MARKS で選ぶ。
// 環境変数
//   UNPACK_FAKE_LOG            起動・ターン・道具の判定を JSON の行で書くファイル
//   UNPACK_FAKE_DELAY_MS       文字の断片のあいだの待ち（既定 20）
//   UNPACK_FAKE_TOOLS          ターンごとに試す道具の名前（, 区切り）。hook と --disallowedTools で止まるかを記録する
//   UNPACK_FAKE_HANG=1         result を返さない（中断と時間切れの確かめ）
//   UNPACK_FAKE_IGNORE=control|sigint|all  interrupt の制御メッセージ／SIGINT／SIGTERM を無視する
//   UNPACK_FAKE_FAIL=start|turn|exit       起動で失敗／result を is_error に／ターンの途中で終わる
//   UNPACK_FAKE_FAIL_ONCE=<ファイル>        そのファイルが無ければ作り、そのターンだけ result を is_error にする（聞き直しの確かめ）
//   UNPACK_FAKE_IGNORE_SETTINGS=1          --settings を読み込まない（設定の誤りで無視されたときの再現）
//   UNPACK_FAKE_COST           1ターンの費用（既定 0.01）
//   UNPACK_FAKE_INHERITED_COST --resume したときの累計の初めの値（既定 0.5。累計の差を使っていないことの確かめ）
//   UNPACK_FAKE_VERSION        --version の答え（既定 2.1.334）
//   UNPACK_FAKE_RECORDS=1      最初のメッセージで <CLAUDE_CONFIG_DIR>/projects/<cwd のスラッグ>/<ID>.jsonl を作る
//   UNPACK_FAKE_EXIT_MS        標準入力が閉じてから終わるまでの待ち（既定 0）
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { INSTRUCTIONS_CLOSE, MARKS, TARGET_LABEL } from '../src/server/prompts.ts';

const env = process.env;
const argv = process.argv.slice(2);

if (argv.includes('--version')) {
  process.stdout.write(`${env.UNPACK_FAKE_VERSION || '2.1.334'} (Claude Code)\n`);
  process.exit(0);
}

type Json = Record<string, any>;

const has = (f: string) => argv.includes(f);
const val = (f: string) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const disallowed = (() => {
  const i = argv.indexOf('--disallowedTools');
  if (i < 0) return [] as string[];
  const out: string[] = [];
  for (let k = i + 1; k < argv.length && !argv[k].startsWith('--'); k++) out.push(argv[k]);
  return out;
})();
const streamIn = val('--input-format') === 'stream-json';
const pIndex = argv.indexOf('-p');
const argPrompt = !streamIn && pIndex >= 0 ? argv[pIndex + 1] : undefined;
const hookEvents = has('--include-hook-events');
const resume = val('--resume');
const fork = has('--fork-session');
const sessionId = (fork ? val('--session-id') : resume) || crypto.randomUUID();
const bypass = val('--permission-mode') === 'bypassPermissions';
const delay = Number(env.UNPACK_FAKE_DELAY_MS ?? 20);
const ignore = env.UNPACK_FAKE_IGNORE || '';

function log(entry: Json): void {
  if (env.UNPACK_FAKE_LOG) fs.appendFileSync(env.UNPACK_FAKE_LOG, `${JSON.stringify({ ts: Date.now(), pid: process.pid, sessionId, ...entry })}\n`);
}
const out = (j: Json) => process.stdout.write(`${JSON.stringify(j)}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

log({ kind: 'start', argv, cwd: process.cwd() });

if (env.UNPACK_FAKE_FAIL === 'start') {
  process.stderr.write('No conversation found with session ID\n');
  process.exit(1);
}

// 本物と同じく、onFailure の値が1つでも誤っていれば設定全体を無視する（段0の計測）
function loadSettings(): Json | null {
  const raw = val('--settings');
  if (!raw || env.UNPACK_FAKE_IGNORE_SETTINGS === '1') return null;
  try {
    const s = JSON.parse(raw);
    for (const list of Object.values<any>(s.hooks ?? {})) {
      for (const m of list) for (const h of m.hooks ?? []) if (h.onFailure !== undefined && !['continue', 'block'].includes(h.onFailure)) return null;
    }
    return s;
  } catch {
    return null;
  }
}
const settings = loadSettings();

function runHook(command: string, input: Json): { code: number; stdout: string } {
  const r = spawnSync('sh', ['-c', command], { input: JSON.stringify(input), encoding: 'utf8' });
  return { code: r.status ?? 1, stdout: r.stdout || '' };
}

for (const m of settings?.hooks?.SessionStart ?? []) {
  for (const h of m.hooks ?? []) {
    const r = runHook(h.command, { hook_event_name: 'SessionStart', session_id: sessionId });
    if (hookEvents) {
      out({ type: 'system', subtype: 'hook_response', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', stdout: r.stdout, exit_code: r.code, session_id: sessionId });
    }
  }
}

// 道具を1つ試す。hook の deny と onFailure: block、--disallowedTools を本物と同じ順で見る
function tryTool(tool: string): Json {
  const id = `toolu_${crypto.randomBytes(6).toString('hex')}`;
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: tool, input: {} }] }, session_id: sessionId });
  for (const m of settings?.hooks?.PreToolUse ?? []) {
    if (m.matcher && !new RegExp(m.matcher).test(tool)) continue;
    for (const h of m.hooks ?? []) {
      const r = runHook(h.command, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {}, session_id: sessionId });
      if (hookEvents) out({ type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', hook_name: `PreToolUse:${tool}`, stdout: r.stdout, exit_code: r.code });
      let decision: Json | null = null;
      try {
        decision = JSON.parse(r.stdout).hookSpecificOutput;
      } catch {
        // JSON でない出力は判定なし
      }
      if (decision?.permissionDecision === 'deny' || (r.code !== 0 && h.onFailure === 'block')) {
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `PreToolUse:${tool} hook error: ${decision?.permissionDecisionReason ?? 'failed'}` }] }, tool_result_meta: [{ id, refused_by: 'hook' }] });
        return { tool, outcome: 'denied', by: 'hook', reason: decision?.permissionDecisionReason ?? null };
      }
    }
  }
  if (disallowed.includes(tool)) return { tool, outcome: 'denied', by: 'disallowed' };
  return { tool, outcome: 'ran', bypass };
}

function answerFor(prompt: string): string {
  const closeAt = prompt.indexOf(INSTRUCTIONS_CLOSE);
  let p = closeAt >= 0 ? prompt.slice(closeAt + INSTRUCTIONS_CLOSE.length) : prompt;
  const t = p.indexOf(TARGET_LABEL);
  if (t >= 0) p = p.slice(0, t);
  if (p.includes(MARKS.sql)) {
    return [
      '結論：10月は3店とも伸びていて、中央店だけが跳ねたわけではありません。',
      '',
      '- 中央店は10月13日の週に跳ねている',
      '- 北店と南店も、10月に入ってから伸びている',
      '',
      '```json',
      JSON.stringify({
        columns: ['week', '中央店', '北店', '南店'],
        rows: [['09-01', 540, 410, 380], ['09-08', 560, 400, 390], ['09-15', 550, 420, 400], ['09-22', 570, 430, 410], ['09-29', 610, 470, 450], ['10-06', 650, 500, 480], ['10-13', 820, 530, 500], ['10-20', 680, 540, 510]],
      }),
      '```',
      '```vega-lite',
      JSON.stringify({ data: { name: 'result' }, transform: [{ fold: ['中央店', '北店', '南店'], as: ['店舗', '売上'] }], mark: { type: 'line', point: true }, encoding: { x: { field: 'week', type: 'ordinal', title: '週' }, y: { field: '売上', type: 'quantitative', title: '万円' }, color: { field: '店舗', type: 'nominal' } } }),
      '```',
      '',
      '詳しく：',
      'イベントのない店でも上がっているので、10月の伸びをイベントだけで説明するのは無理がありそうです。',
    ].join('\n');
  }
  if (p.includes(MARKS.diagram)) {
    return '増えた430万円のうち、イベントで説明できるのは4分の1ほどです。\n\n- 2日間の売上290万円には、平常どおりの183万円が含まれる\n- 上乗せは約107万円で、残り約323万円は説明できていない\n\n```mermaid\nflowchart LR\n  A[9月 2410万円] --> B[10月 2840万円]\n  B --> C[増加 430万円]\n  C --> D[イベント2日の上乗せ 約107万円]\n  C --> E[残り 約323万円 説明できていない]\n```\n\n詳しく：\n平常どおりの売上は、9月の同じ曜日の平均から見積もっています。';
  }
  if (p.includes(MARKS.data)) {
    return "イベントのない他店舗も同じ時期に伸びているかを見れば確かめられます。\n\n- 中央店だけが跳ねていれば、イベントの影響と言える\n- 他店舗も伸びていれば、季節や別の要因を疑う\n\n```sql\nselect\n    date_trunc('week', d.sales_date) as week\n    , d.shop_id\n    , sum(d.amount) / 10000 as amount_man\nfrom daily_sales d\nwhere d.sales_date >= '2025-09-01'\n    and d.sales_date < '2025-11-01'\ngroup by 1, 2\norder by 1, 2\n```\n\n本筋への影響：他店舗と比べずに、中央店の伸びをイベントだけで説明しています。";
  }
  if (p.includes(MARKS.review)) {
    return '結論の言い切りと、290万円の扱いの2点を直す必要があります。\n\n- **中** 2日間の売上290万円を、そのまま上乗せとして扱っている。平常分183万円を引くと約107万円\n- **低** 他店舗も10月に伸びていることに触れずに、イベントが理由だと言い切っている\n\n詳しく：\n季節要因や販促の可能性が残るので、断定は避けたほうが安全です。上乗せは増加分430万円の4分の1にとどまります。\n\n本筋への影響：「イベントの影響です」という結論と、290万円の扱いを直す必要があります。';
  }
  if (p.includes(MARKS.gist)) return '10月に売上が伸びたのは近くのイベントのおかげだ、と言っています。\n\n- 根拠は「イベントの2日間の売上が高い」と「客単価が上がった」の2つ';
  if (p.includes(MARKS.term)) {
    // わざと形を守らない答え（長い）
    return '**客単価** は「売上 ÷ 客数（レシート枚数）」です。1人あたりいくら買ったかを表します。\n\nこの本筋では、客単価が1,180円から1,340円に上がったことを「普段より多めに買う客層が来た」根拠に使っています。\n\nただし、値上げや商品構成の変化でも上がるので、それだけで客層が変わったとは言い切れません。たとえば、単価の高い季節商品が棚の目立つ所に並んだだけでも、客単価は上がります。客層の変化を言うなら、新規客の割合や、時間帯ごとの客数の変化もあわせて見る必要があります。';
  }
  if (p.includes(MARKS.rework)) {
    return ['結論：他店舗も伸びていた前提にすると、イベントの寄与は小さく見積もるべきです。', '', '## 見積もりの直し', '他店舗の伸びを引くと、イベントの上乗せは約60万円になります。', '', '## 残る説明', '残りの伸びは、季節と販促で説明する必要があります。'].join('\n');
  }
  if (p.includes(MARKS.regen)) return '12日・13日の売上の高さだけを根拠に、イベントの影響だと言っています。\n\n- 他店舗とは比べていない\n- 平常分を引いていない';
  if (p.includes(MARKS.detail)) {
    return [
      '## 日別の推移',
      '12日の前後3日は、ほぼ平常どおりです。',
      '12日と13日だけが突出しています。',
      '2日間で290万円は、平常の日の約1.6倍です。',
      '',
      '## 立ち寄りの説明',
      'イベントの会場は、店から歩いて5分ほどの公園です。',
      '来場者の動線上に店があるため、立ち寄りが増えたという説明は筋が通っています。',
      '客単価の上昇も、同じ2日間に集中しています。',
      '',
      '## 足りない比較',
      'この見方は、中央店の数字だけを見ています。',
      '同じ時期に他店舗も伸びていれば、イベント以外の要因（季節、販促、天候）も疑う必要があります。',
    ].join('\n');
  }
  return '中央店の10月の売上が前月より18%増えた理由を、近くの音楽イベントに求めている話です。\n\n- 根拠1：イベント当日の売上が高かった\n- 根拠2：客単価が上がった';
}

let total = resume ? Number(env.UNPACK_FAKE_INHERITED_COST ?? 0.5) : 0;
let recorded = false;
let current: { aborted: boolean; abort: () => void } | null = null;

function record(): void {
  if (recorded || env.UNPACK_FAKE_RECORDS !== '1') return;
  recorded = true;
  const base = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const dir = path.join(base, 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ sessionId, cwd: process.cwd() })}\n`);
}

function failOnce(): boolean {
  const f = env.UNPACK_FAKE_FAIL_ONCE;
  if (!f) return false;
  try {
    fs.writeFileSync(f, '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

// 本物の claude は、中断したターンの result にも、そこまでに使った分の費用を入れる（段8の実機の確認）
function aborted(): void {
  const cost = Number(env.UNPACK_FAKE_COST ?? 0.01);
  total += cost;
  out({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    terminal_reason: 'aborted_streaming',
    session_id: sessionId,
    total_cost_usd: total,
    model_usage_since_last_result: { 'claude-fake': { costUSD: cost } },
    result: '',
  });
}

async function runTurn(prompt: string): Promise<void> {
  const turn = { aborted: false, abort: () => {} };
  const stopped = new Promise<void>((r) => (turn.abort = () => ((turn.aborted = true), r())));
  current = turn;
  record();
  out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-fake', permissionMode: bypass ? 'bypassPermissions' : 'default', claude_code_version: env.UNPACK_FAKE_VERSION || '2.1.334' });
  const tools = (env.UNPACK_FAKE_TOOLS || '').split(',').map((s) => s.trim()).filter(Boolean).map(tryTool);
  log({ kind: 'turn', prompt, tools, settingsLoaded: !!settings });
  out({ type: 'stream_event', event: { type: 'message_start', message: { model: 'claude-fake' } }, session_id: sessionId });
  if (env.UNPACK_FAKE_FAIL === 'exit') {
    process.stderr.write('fake: 途中で終わります\n');
    process.exit(3);
  }
  if (env.UNPACK_FAKE_HANG === '1') {
    // -p では待つものが無いと node が終わってしまう
    const keep = setInterval(() => {}, 60_000);
    await stopped;
    clearInterval(keep);
  } else {
    const text = answerFor(prompt);
    const n = Math.max(1, Math.min(5, Math.ceil(text.length / 20)));
    const size = Math.ceil(text.length / n);
    for (let i = 0; i < text.length && !turn.aborted; i += size) {
      out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + size) } }, session_id: sessionId });
      await Promise.race([sleep(delay), stopped]);
    }
    if (!turn.aborted) {
      const cost = Number(env.UNPACK_FAKE_COST ?? 0.01);
      total += cost;
      const failed = env.UNPACK_FAKE_FAIL === 'turn' || failOnce();
      out({
        type: 'result',
        subtype: failed ? 'error_during_execution' : 'success',
        is_error: failed,
        session_id: sessionId,
        total_cost_usd: total,
        model_usage_since_last_result: { 'claude-fake': { costUSD: cost } },
        result: failed ? '偽の claude のエラーです' : text,
        terminal_reason: 'completed',
      });
    }
  }
  if (turn.aborted) aborted();
  current = null;
}

process.on('SIGINT', () => {
  log({ kind: 'signal', sig: 'SIGINT' });
  if (ignore === 'sigint' || ignore === 'all') return;
  if (current) {
    current.abort();
    setTimeout(() => process.exit(0), 50);
  } else process.exit(0);
});
process.on('SIGTERM', () => {
  log({ kind: 'signal', sig: 'SIGTERM' });
  if (ignore === 'all') return;
  process.exit(143);
});

if (!streamIn) {
  await runTurn(argPrompt ?? '');
  process.exit(0);
}

let queue = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let j: Json;
  try {
    j = JSON.parse(line);
  } catch {
    return;
  }
  if (j.type === 'control_request' && j.request?.subtype === 'interrupt') {
    log({ kind: 'interrupt' });
    if (ignore) return;
    out({ type: 'control_response', response: { subtype: 'success', request_id: j.request_id, response: { still_queued: [] } } });
    current?.abort();
    return;
  }
  if (j.type === 'user') {
    const content = j.message?.content;
    const text = typeof content === 'string' ? content : '';
    queue = queue.then(() => runTurn(text));
  }
});
rl.on('close', () => {
  // 本物は標準入力を閉じてから終わるまで約1秒かかる（段0の計測の exit_after_eof_ms）。UNPACK_FAKE_EXIT_MS で再現する
  const wait = Number(env.UNPACK_FAKE_EXIT_MS || 0);
  void queue.then(() => setTimeout(() => process.exit(0), wait));
});
