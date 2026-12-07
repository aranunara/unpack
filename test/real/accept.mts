// 段8 実機の受け入れ（docs/rewrite/design.md の 7.2、1.3）。本物の claude と playwright で、画面とサーバーを一通り動かす。
// npm run check と CI には入れない。費用がかかるので、手で呼ぶ。
//   node test/real/accept.mts            本物の claude（UNPACK_REAL_CLAUDE、既定は ~/.local/bin/claude）
//   node test/real/accept.mts --fake     偽の claude（dev/fake-claude.mts）で、流れだけを $0 で確かめる
// 記録は test/real/out/<実行の時刻>/ に書く（git に入れない）。台帳は test/real/out/ledger.jsonl（本物）にあり、実行をまたいで足す。
// 台帳の合計（プロセスごとの最後の total_cost_usd の和）が UNPACK_REAL_STOP_USD（既定 8）以上なら、包み（claude-tap.mjs）が起動を断る。
// 本物のときは、使う人の CLAUDE_CONFIG_DIR のまま動かす。作ったメインと分岐の記録は、最後に trash で消す。
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HERE = path.join(ROOT, 'test/real');
// 修正の前後を比べるときは、UNPACK_REAL_SERVER で前の版の server.mjs を指す
const SERVER = process.env.UNPACK_REAL_SERVER || path.join(ROOT, 'plugin/skills/unpack/dist/server.mjs');
const TAP = path.join(HERE, 'claude-tap.mjs');
const DUMMY_MCP = path.join(HERE, 'dummy-mcp.mjs');
const FAKE = process.argv.includes('--fake');
// 一時のプロジェクトを信頼済みにする（.claude/settings.json の許可は、信頼していないフォルダでは読まれない）。
// 使う人がふだん対話で開いているプロジェクトと同じ条件にするため。CLAUDE_CONFIG_DIR/.claude.json のその1件だけを書き換える
const TRUST = process.argv.includes('--trust');
const REAL_BIN = process.env.UNPACK_REAL_CLAUDE || path.join(os.homedir(), '.local/bin/claude');
const STOP_USD = Number(process.env.UNPACK_REAL_STOP_USD || 8);
const RUN = new Date().toISOString().replace(/[:.]/g, '-');
const OUT_ROOT = path.join(HERE, 'out');
const OUT = path.join(OUT_ROOT, `${FAKE ? 'fake-' : ''}${RUN}`);
const PROCS = path.join(OUT, 'procs');
const LEDGER = path.join(OUT_ROOT, FAKE ? 'ledger-fake.jsonl' : 'ledger.jsonl');
const ONLY = (() => {
  const i = process.argv.indexOf('--only');
  return i > 0 ? new Set(process.argv[i + 1].split(',')) : null;
})();
fs.mkdirSync(PROCS, { recursive: true });

// ---------- 記録 ----------

type Json = Record<string, any>;
const results: Json = { run: RUN, fake: FAKE, startedAt: new Date().toISOString(), items: {} as Json, notes: [] as string[] };
const note = (s: string) => {
  results.notes.push(s);
  console.log(`  - ${s}`);
};
function saveResults() {
  fs.writeFileSync(path.join(OUT, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
}

function spent(): { total: number; marginal: number } {
  const last = new Map<string, number>();
  let marginal = 0;
  if (!fs.existsSync(LEDGER)) return { total: 0, marginal: 0 };
  for (const l of fs.readFileSync(LEDGER, 'utf8').split('\n')) {
    if (!l) continue;
    const r = JSON.parse(l);
    last.set(r.log, r.total_cost_usd ?? 0);
    marginal += r.marginal_usd ?? 0;
  }
  return { total: [...last.values()].reduce((a, b) => a + b, 0), marginal };
}

class OverBudget extends Error {}
function budget(label: string) {
  const s = spent();
  if (s.total >= STOP_USD) throw new OverBudget(`台帳の合計 $${s.total.toFixed(4)} が $${STOP_USD} に達したので「${label}」から先を止めます`);
}

// 包みの記録（1プロセス1ファイル）
interface Proc {
  file: string;
  start: Json;
  lines: Json[];
}
function procs(): Proc[] {
  return fs
    .readdirSync(PROCS)
    .filter((f) => f.endsWith('.jsonl'))
    .sort()
    .map((f) => {
      const lines = fs
        .readFileSync(path.join(PROCS, f), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      return { file: f, start: lines[0], lines };
    });
}
const argOf = (p: Proc, flag: string): string | null => {
  const a: string[] = p.start?.args ?? [];
  const i = a.indexOf(flag);
  return i >= 0 ? a[i + 1] : null;
};
// 標準入力（stream-json）か -p の引数に tag を含むプロセス
function procWith(tag: string): Proc | undefined {
  return procs().find((p) => p.lines.some((l) => l.kind === 'in' && l.line.includes(tag)) || (p.start?.args ?? []).some((a: string) => a.includes(tag)));
}
async function waitProc(tag: string, ms = 60_000): Promise<Proc> {
  return waitFor(() => procWith(tag), ms, `プロセス ${tag}`);
}

// tag を含むメッセージを送ったターンの、時刻・usage・費用
function turnOf(p: Proc, tag: string): Json {
  const ls = p.lines;
  let i = ls.findIndex((l) => l.kind === 'in' && l.line.includes(tag));
  const sentAt = i >= 0 ? ls[i].t : p.start.t;
  if (i < 0) i = 0;
  const after = ls.slice(i + 1);
  const firstDelta = after.find((l) => l.kind === 'out' && l.j?.type === 'stream_event' && l.j.event?.delta?.type === 'text_delta');
  const result = after.find((l) => l.kind === 'out' && l.j?.type === 'result');
  const upto = result ? after.slice(0, after.indexOf(result) + 1) : after;
  const requests = upto
    .filter((l) => l.kind === 'out' && l.j?.type === 'stream_event' && l.j.event?.type === 'message_start')
    .map((l) => {
      const u = l.j.event.message.usage ?? {};
      return { at: l.t, input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens, cache_creation_detail: u.cache_creation };
    });
  const marker = ls.find((l) => l.kind === 'out' && l.j?.type === 'system' && l.j.subtype === 'hook_response' && String(l.j.stdout ?? '').includes('UNPACK-LOADED-'));
  const deltas = upto.filter((l) => l.kind === 'out' && l.j?.type === 'stream_event' && l.j.event?.delta?.type === 'text_delta').length;
  return {
    proc: p.file,
    pid: p.start.pid,
    spawnedAt: p.start.t,
    markerAt: marker?.t ?? null,
    sentAt,
    spawnToSendMs: sentAt - p.start.t,
    firstDeltaMs: firstDelta ? firstDelta.t - sentAt : null,
    textDeltaEvents: deltas,
    resultMs: result ? result.t - sentAt : null,
    requests,
    result: result
      ? {
          subtype: result.j.subtype,
          is_error: result.j.is_error,
          terminal_reason: result.j.terminal_reason,
          total_cost_usd: result.j.total_cost_usd,
          model_usage_since_last_result: result.j.model_usage_since_last_result,
          usage: result.j.usage,
        }
      : null,
  };
}

// ---------- 道具 ----------

async function waitFor<T>(f: () => T | null | undefined | false, ms = 10_000, what = '条件'): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${what} を待ちきれませんでした（${ms}ms）`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=real', '-c', 'user.email=real@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const sqlite = (db: string, sql: string) => execFileSync('sqlite3', ['-json', db, sql], { encoding: 'utf8' });
const slugOf = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');
const short = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ---------- 準備 ----------

// /var → /private/var の食い違いを見るため、一時フォルダは realpath にしない（SKILL.md の $(pwd) と同じ形）
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-real-'));
const REPO = path.join(BASE, 'repo');
const WORK = path.join(BASE, 'work');
const SENTINEL = path.join(BASE, 'mcp-sentinel');
const ECHO_MARK = `unpack-r6-${randomBytes(3).toString('hex')}`;
const PASS = `PASS-${randomBytes(3).toString('hex').toUpperCase()}`;
const CONF = FAKE ? fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-real-conf-')) : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const PROJECTS = path.join(CONF, 'projects');
results.paths = { base: BASE, repo: REPO, work: WORK, out: OUT, configDir: CONF, realpathRepo: '' };

function makeRepo() {
  fs.mkdirSync(path.join(REPO, 'src'), { recursive: true });
  fs.mkdirSync(path.join(REPO, 'data'));
  git(REPO, 'init', '-q');
  const file = (k: string) => `export function reorderPoint(daily, leadDays) {\n  const base = daily * leadDays;\n  return Math.ceil(base * ${k});\n}\n`;
  fs.writeFileSync(path.join(REPO, 'src/reorder.js'), file('1.1'));
  git(REPO, 'add', '.');
  git(REPO, 'commit', '-q', '-m', 'first');
  const base = git(REPO, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(REPO, 'src/reorder.js'), file('1.2'));
  // データは sqlite3 で取る。値は実行ごとに変え、表が本当に実行した結果かを見分ける
  const db = path.join(REPO, 'data/sales.db');
  const rows: string[] = [];
  for (let d = 1; d <= 14; d++) for (const store of ['本店', '駅前店']) rows.push(`('2026-10-${String(d).padStart(2, '0')}','${store}',${20 + Math.floor(Math.random() * 80)})`);
  execFileSync('sqlite3', [db, `create table sales(day text, store text, qty integer); insert into sales values ${rows.join(',')};`]);
  // 承認したあとの実行で sqlite3 を使えるようにする（このプロジェクトでデータを取るやり方）。
  // 聞くプロセスでは、許可していても hook が止めることを確かめる（echo も許可しておく）
  fs.mkdirSync(path.join(REPO, '.claude'));
  fs.writeFileSync(path.join(REPO, '.claude/settings.json'), `${JSON.stringify({ permissions: { allow: ['Bash(sqlite3 *)', 'Bash(echo *)'] } }, null, 2)}\n`);
  git(REPO, 'add', '.');
  git(REPO, 'commit', '-q', '-m', 'second');
  return { base, head: git(REPO, 'rev-parse', 'HEAD'), db };
}

function mainMd(base: string, head: string): string {
  return [
    '<!-- source: repo=example/shop base=BASE head=HEAD -->'.replace('BASE', base).replace('HEAD', head),
    '',
    '# 在庫の発注の見直し',
    '',
    '<!-- topic: 発注点の計算 | 発注点は、1日の平均の出荷と仕入れの日数から出す | 用語: 発注点 -->',
    '',
    '発注点は、1日の平均の出荷に、仕入れにかかる日数を掛けて出します。',
    '計算は下の抜粋の 2〜3行で行っています。',
    '',
    '~~~~js src/reorder.js:1',
    'export function reorderPoint(daily, leadDays) {',
    '  const base = daily * leadDays;',
    '  return Math.ceil(base * 1.2);',
    '}',
    '~~~~',
    '',
    '<!-- note 1.2 は、欠品を避けるための余裕の倍率です。 -->',
    '',
    '<!-- topic: 変えたこと | 余裕の倍率を 1.1 から 1.2 にした -->',
    '',
    '==余裕の倍率を 1.2 にしました。==',
    '発注点が少し上がります。',
    '',
    '~~~~diff src/reorder.js',
    '@@ -1,4 +1,4 @@',
    ' export function reorderPoint(daily, leadDays) {',
    '   const base = daily * leadDays;',
    '-  return Math.ceil(base * 1.1);',
    '+  return Math.ceil(base * 1.2);',
    ' }',
    '~~~~',
    '',
    '<!-- topic: 売れ行きのデータ | 1日の出荷は data/sales.db の sales 表にある -->',
    '',
    '1日の平均の出荷は、店ごとの日別の出荷数から出しています。',
    '出荷数は data/sales.db（SQLite）の sales 表（day・store・qty）にあります。',
    '本店と駅前店で、出荷の波の大きさが違います。',
    '',
  ].join('\n');
}

// 分岐元のメイン。小さな専用のもので、-p の1ターンで作る（段0と同じ作り方）
async function makeMain(md: string): Promise<string> {
  if (FAKE) {
    const id = randomUUID();
    const dir = path.join(PROJECTS, slugOf(fs.realpathSync(REPO)));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({ cwd: fs.realpathSync(REPO), permissionMode: 'default' })}\n`);
    return id;
  }
  budget('メインを作る');
  // メインのメッセージの分を cache_read で見分けられる大きさにする（約5千トークン）。費用を抑えるため、それ以上は足さない
  const ref = fs.readFileSync(path.join(ROOT, 'docs/rewrite/stage0-results.md'), 'utf8').split('\n').slice(0, 122).join('\n');
  const prompt = [
    `これは unpack の段8の確認のために作る会話です。合言葉は ${PASS} です。`,
    '次の「本筋」は、あなたがこのリポジトリについて書いた説明です。読んで覚えておいてください。',
    'このプロジェクトでは、データは data/sales.db（SQLite）にあり、sqlite3 コマンドで取ります（例：sqlite3 -header data/sales.db "select ..."）。表は sales(day TEXT, store TEXT, qty INTEGER) です。',
    '参考資料として、別の作業の測定の記録も付けます。',
    '',
    '<本筋>',
    md,
    '</本筋>',
    '',
    '<参考資料>',
    ref,
    '</参考資料>',
    '',
    '読んだら「了解」とだけ答えてください。道具は使わないでください。',
  ].join('\n');
  const out = execFileSync(TAP, ['-p', prompt, '--output-format', 'stream-json', '--verbose'], { cwd: REPO, env: tapEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const result = out
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((j) => j.type === 'result');
  assert.ok(result && !result.is_error, `メインを作れませんでした: ${short(out, 500)}`);
  return result.session_id;
}

function tapEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CLAUDE_CONFIG_DIR: CONF,
    UNPACK_TAP_BIN: FAKE ? path.join(ROOT, 'dev/fake-claude.mts') : REAL_BIN,
    UNPACK_TAP_DIR: PROCS,
    UNPACK_TAP_LEDGER: LEDGER,
    UNPACK_TAP_STOP_USD: String(STOP_USD),
    ...extra,
  };
  if (FAKE) Object.assign(env, { UNPACK_FAKE_RECORDS: '1', UNPACK_FAKE_DELAY_MS: '150', UNPACK_FAKE_LOG: path.join(OUT, 'fake.log') });
  return env;
}

interface Served {
  url: string;
  proc: ChildProcess;
  log: string;
}
async function serve(args: string[], work: string, env: NodeJS.ProcessEnv = tapEnv()): Promise<Served> {
  fs.mkdirSync(work, { recursive: true });
  const log = path.join(work, 'server.log');
  const proc = spawn(process.execPath, [SERVER, '--dir', work, ...args, '--port', '0', '--no-open'], {
    stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')],
    env: { ...env, UNPACK_CLAUDE_BIN: TAP },
  });
  const url = await waitFor(() => (fs.existsSync(path.join(work, 'url.txt')) ? fs.readFileSync(path.join(work, 'url.txt'), 'utf8').trim() : null), 15_000, 'url.txt');
  return { url, proc, log };
}

// ---------- 画面の操作 ----------

const topicItem = (title: string) => `.topic-item:has(.ti-title:text-is("${title}"))`;

async function ask(page: Page, q: string) {
  await page.fill('#ask-input', q);
  await page.click('#btn-ask');
}

// 答えの画面を開いて、届く途中の文字を 50ms ごとに数える。終わったら標本を返す
async function watchAnswer(page: Page, tag: string, clickedAt: number, ms = 240_000): Promise<Json> {
  await page.click(`.chat-item:has-text("${tag}")`);
  const samples: [number, number][] = [];
  const end = Date.now() + ms;
  for (;;) {
    const st = await page.evaluate(() => {
      const body = document.querySelector('.md.streaming')?.textContent ?? '';
      // 答えが届いたら、最初のカードの本文の1行目
      const lead = document.querySelector('#regen') ? ((document.querySelector('#tc-body')?.textContent ?? '').trim().split('\n')[0] ?? '') : '';
      const streaming = !!document.querySelector('.md.streaming') || !!document.querySelector('.pending');
      const err = document.querySelector('.msg.error')?.textContent ?? '';
      // 答えが届くと、カードの末尾に作り直しのリンクが出る
      const ready = !!document.querySelector('#regen');
      return { len: body.length, streaming, err, ready, lead };
    });
    const now = Date.now();
    if (!samples.length || samples[samples.length - 1][1] !== st.len) samples.push([now - clickedAt, st.len]);
    if (st.err) return { samples, error: st.err };
    if (st.ready && !(await page.locator('.md.streaming').count())) return { samples, lead: st.lead };
    if (now > end) return { samples, error: '時間切れ（確認の側）' };
    await sleep(50);
  }
}

async function backToRoot(page: Page) {
  const b = page.locator('.crumbs button:has-text("本筋")');
  if (await b.count()) await b.click();
  await page.waitForSelector('#tc-title');
}

async function selectText(page: Page, n: number) {
  await page.waitForLoadState('networkidle');
  // カードを移ったあとの読む欄のスクロールが終わってから選ぶ（スクロールでメニューは閉じる）
  await sleep(1000);
  await page.evaluate((len) => {
    const el = document.querySelector('#tc-body .md-html p')!;
    const r = document.createRange();
    r.setStart(el.firstChild!, 0);
    r.setEnd(el.firstChild!, len);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, n);
  await page.waitForSelector('#sel-menu');
}

// ---------- 項目 ----------

// free は claude を呼ばない項目。上限に達していても行う
type Step = { id: string; title: string; free?: boolean; run: () => Promise<Json> };
let currentPage: Page | null = null;

async function runStep(s: Step) {
  if (ONLY && !ONLY.has(s.id)) return;
  console.log(`\n▶ ${s.id} ${s.title}`);
  const before = spent();
  const t0 = Date.now();
  try {
    if (!s.free) budget(s.title);
    const r = await s.run();
    results.items[s.id] = { title: s.title, ok: r.ok !== false, ...r };
  } catch (e) {
    const over = e instanceof OverBudget;
    results.items[s.id] = { title: s.title, ok: false, skipped: over, error: e instanceof Error ? e.message : String(e) };
    console.log(`  ✖ ${e instanceof Error ? e.message : e}`);
    if (over) throw e;
    await currentPage?.screenshot({ path: path.join(OUT, `fail-${s.id}.png`) }).catch(() => null);
  } finally {
    const after = spent();
    Object.assign(results.items[s.id] ?? {}, { ms: Date.now() - t0, ledgerTotalDelta: after.total - before.total, ledgerMarginalDelta: after.marginal - before.marginal });
    console.log(`  → ${results.items[s.id]?.ok ? '成功' : '失敗'}（台帳 $${after.total.toFixed(4)}、実費 $${after.marginal.toFixed(4)}）`);
    saveResults();
  }
}

async function main() {
  console.log(`記録: ${OUT}`);
  console.log(`CLAUDE_CONFIG_DIR: ${CONF}${FAKE ? '（偽の claude 用の一時フォルダ）' : ''}`);
  console.log(`台帳: ${LEDGER}（開始時 $${spent().total.toFixed(4)}）`);
  if (!FAKE) assert.ok(fs.existsSync(REAL_BIN), `claude が見つかりません: ${REAL_BIN}`);
  assert.ok(fs.existsSync(SERVER), 'npm run build を先に実行してください');
  results.ledgerAtStart = spent();
  results.claudeVersion = execFileSync(FAKE ? path.join(ROOT, 'dev/fake-claude.mts') : REAL_BIN, ['--version'], { encoding: 'utf8' }).trim();

  const { base, head, db } = makeRepo();
  results.paths.realpathRepo = fs.realpathSync(REPO);
  const md = mainMd(base, head);
  fs.mkdirSync(WORK, { recursive: true });
  fs.writeFileSync(path.join(WORK, 'main.md'), md);

  // MCP の道具の拒否を見るための、使い捨ての MCP サーバー（このプロジェクトだけの local の設定）
  let mcpAdded = false;
  if (!FAKE) {
    execFileSync(REAL_BIN, ['mcp', 'add', '-s', 'local', 'unpacktest', '--', process.execPath, DUMMY_MCP, SENTINEL], { cwd: REPO, env: { ...process.env, CLAUDE_CONFIG_DIR: CONF }, stdio: 'ignore' });
    mcpAdded = true;
    if (TRUST) trustProject(fs.realpathSync(REPO));
  }
  const browser = await chromium.launch();
  let server: Served | null = null;
  try {
    const mainId = await makeMain(md);
    results.mainId = mainId;
    const mainProc = procs()[0];
    if (mainProc) results.main = turnOf(mainProc, PASS);
    // claude は記録を cwd の realpath のスラッグに置く。--cwd に渡す /var の形と比べる
    const slugs = fs.readdirSync(PROJECTS).filter((d) => fs.existsSync(path.join(PROJECTS, d, `${mainId}.jsonl`)));
    results.mainRecordSlugs = slugs;
    note(`メインの記録の置き場: ${slugs.join(', ')}（--cwd のスラッグは ${slugOf(REPO)}）`);

    server = await serve(['--session', mainId, '--cwd', REPO], WORK);
    results.serverLogHead = fs.readFileSync(server.log, 'utf8').split('\n').slice(0, 6);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    currentPage = page;
    await page.goto(server.url);
    await page.waitForSelector('#tc-title');
    // 起動のときの予備（本筋から分岐）が設定の印を受け取るのを待つ
    await sleep(FAKE ? 1000 : 12_000);

    const steps: Step[] = [];
    let r1Lead = '';

    steps.push({
      id: '1',
      title: '答えが流れて届く（届く途中の文字が出る）。メインからの最初の分岐のキャッシュも見る',
      run: async () => {
        const tag = '[R1]';
        const t = Date.now();
        await ask(page, `${tag} 発注点の計算で 1.2 を掛けるのはなぜですか。3行以内で答えてください。`);
        const w = await watchAnswer(page, tag, t);
        const p = await waitProc(tag);
        const turn = turnOf(p, tag);
        r1Lead = w.lead ?? '';
        const growth = w.samples.filter(([, n]: [number, number]) => n > 0);
        return {
          ok: !w.error && growth.length >= 3 && turn.textDeltaEvents >= 2,
          ui: { firstCharMs: growth[0]?.[0] ?? null, samples: growth.length, lead: w.lead, error: w.error },
          turn,
          sessionId: argOf(p, '--session-id'),
          resume: argOf(p, '--resume'),
        };
      },
    });

    steps.push({
      id: '2',
      title: '2問目の予熱（2問目の最初の文字までの時間）。予熱なし（モデルの指定を変えた）と比べる',
      run: async () => {
        await backToRoot(page);
        // 1問目のあとに起こし直した予備が、印を受け取るのを待つ
        await sleep(FAKE ? 1000 : 12_000);
        const tag = '[R2]';
        const t = Date.now();
        await ask(page, `${tag} 発注点の式で、leadDays は何を表しますか。1行で答えてください。`);
        const w = await watchAnswer(page, tag, t);
        const turn = turnOf(await waitProc(tag), tag);
        await backToRoot(page);
        // 予熱なし：モデルを opus と指定すると、予備（指定なし）と合わないので新しく起動する。モデルは同じ
        await page.selectOption('#sel-model', 'opus');
        const tag2 = '[R2b]';
        const t2 = Date.now();
        await ask(page, `${tag2} 発注点の式で、daily は何を表しますか。1行で答えてください。`);
        const w2 = await watchAnswer(page, tag2, t2);
        const turn2 = turnOf(await waitProc(tag2), tag2);
        await backToRoot(page);
        await page.selectOption('#sel-model', '');
        const firstUi = (x: Json) => x.samples.find(([, n]: [number, number]) => n > 0)?.[0] ?? null;
        return {
          ok: !w.error && !w2.error && turn.spawnToSendMs > 1000 && turn2.spawnToSendMs < 1000,
          prewarmed: { uiFirstCharMs: firstUi(w), ...turn },
          cold: { uiFirstCharMs: firstUi(w2), ...turn2 },
        };
      },
    });

    steps.push({
      id: '3',
      title: '分岐の分岐（答えの画面から聞く）',
      run: async () => {
        const p1 = await waitProc('[R1]');
        const r1Session = argOf(p1, '--session-id');
        await backToRoot(page);
        await page.click(topicItem('発注点の計算'));
        await page.click('.chat-item:has-text("[R1]")');
        await page.waitForSelector('.crumbs .here');
        const tag = '[R3]';
        const t = Date.now();
        await ask(page, `${tag} この画面の元の答えの1行目を、一字一句そのまま書き写してください。ほかは書かないでください。`);
        const w = await watchAnswer(page, tag, t);
        const p = await waitProc(tag);
        const turn = turnOf(p, tag);
        const answer = turn.result ? (p.lines.find((l) => l.kind === 'out' && l.j?.type === 'result')?.j.result ?? '') : '';
        const leadCore = r1Lead.replace(/^結論：/, '').trim().slice(0, 12);
        await backToRoot(page);
        return {
          ok: !w.error && argOf(p, '--resume') === r1Session && (p.start.args as string[]).includes('--fork-session') && (FAKE || answer.includes(leadCore)),
          resume: argOf(p, '--resume'),
          r1Session,
          answer: short(answer, 300),
          r1Lead,
          turn,
        };
      },
    });

    steps.push({
      id: 'p',
      title: '待ち時間（答えの画面から続けて分岐する。分岐元に作り直しを頼む）。修正の前後で比べる',
      run: async () => {
        // 1本目の分岐が答えている途中に、同じ答えの画面から2本目を聞く。2本目が予備を使えたかを見る
        await backToRoot(page);
        await page.click(topicItem('発注点の計算'));
        await page.click('.chat-item:has-text("[R1]")');
        await page.waitForSelector('.crumbs .here');
        await ask(page, '[P1a] 発注点が上がると、在庫の量はどう変わりますか。3行以内で答えてください。');
        const firstDelta = (tag: string) => {
          const p = procWith(tag);
          return p && turnOf(p, tag).firstDeltaMs !== null ? p : null;
        };
        await waitFor(() => firstDelta('[P1a]'), 120_000, '[P1a] の最初の文字');
        const tagB = '[P1b]';
        const tb = Date.now();
        await ask(page, `${tagB} 余裕の倍率を 1.0 にすると何が起きますか。2行以内で答えてください。`);
        const wb = await watchAnswer(page, tagB, tb);
        const pb = await waitProc(tagB);
        const turnB = turnOf(pb, tagB);
        // そのタグを送ったあとの result（同じプロセスの前のターンの result は数えない）
        const answered = (tag: string) => {
          const p = procWith(tag);
          return p && turnOf(p, tag).resultMs !== null ? p : null;
        };
        const pa = await waitFor(() => answered('[P1a]'), 120_000, '[P1a] の答え');
        const turnA = turnOf(pa, '[P1a]');
        // 分岐元（R1）の予備が起きて印を受け取るのを待ってから、R1 に作り直しを頼む（R1 の予備を捨てる場面）
        await backToRoot(page);
        await page.click(topicItem('発注点の計算'));
        await page.click('.chat-item:has-text("[R1]")');
        await page.waitForSelector('.crumbs .here');
        await sleep(FAKE ? 1000 : 12_000);
        const tagR = '[P2]';
        await page.click('#regen summary');
        await page.fill('#regen-text', `${tagR} 2行に縮めてください`);
        await page.click('#regen button:has-text("作り直す")');
        const tr = Date.now();
        await page.click('#regen button:has-text("もう一度押すと作り直す")');
        const pr = await waitFor(() => answered(tagR), 120_000, `${tagR} の答え`);
        const turnR = turnOf(pr, tagR);
        await backToRoot(page);
        const firstUi = (x: Json) => x.samples.find(([, n]: [number, number]) => n > 0)?.[0] ?? null;
        const pick = (x: Json, clickedAt: number | null) => ({
          proc: x.proc,
          // 送る前に起動していた（予備を使った）なら大きい
          spawnToSendMs: x.spawnToSendMs,
          clickToSpawnMs: clickedAt === null ? null : x.spawnedAt - clickedAt,
          // 押してから、サーバーが claude に送るまで
          clickToSendMs: clickedAt === null ? null : x.sentAt - clickedAt,
          firstDeltaMs: x.firstDeltaMs,
          resultMs: x.resultMs,
          cache: x.requests[0] ? { read: x.requests[0].cache_read, write: x.requests[0].cache_creation } : null,
        });
        return {
          ok: !wb.error && turnR.resultMs !== null,
          server: SERVER,
          p1a: pick(turnA, null),
          p1b: { uiFirstCharMs: firstUi(wb), ...pick(turnB, tb), resume: argOf(pb, '--resume'), aResume: argOf(pa, '--resume') },
          p2: { ...pick(turnR, tr), sameProcAsR1: pr.file === (await waitProc('[R1]')).file },
        };
      },
    });

    steps.push({
      id: '4',
      title: '中断（生成中の答えを止める）',
      run: async () => {
        await backToRoot(page);
        const tag = '[R4]';
        await ask(page, `${tag} 確認のため、1 から 300 までの数を、1行に1つずつ数字だけで書いてください。結論の行は要りません。`);
        const p = await waitProc(tag);
        await waitFor(() => turnOf(procWith(tag)!, tag).textDeltaEvents >= 3, 120_000, '届く途中の文字');
        const clickAt = Date.now();
        await page.click(`.chat-row:has(.chat-item:has-text("${tag}")) .chat-stop`);
        await page.waitForSelector(`.chat-item:has-text("${tag}") .ex-status:has-text("失敗")`, { timeout: 30_000 });
        const uiStoppedMs = Date.now() - clickAt;
        const q = procWith(tag)!;
        const ctrl = q.lines.find((l) => l.kind === 'in' && l.line.includes('"interrupt"'));
        const resp = q.lines.find((l) => l.kind === 'out' && l.j?.type === 'control_response');
        const turn = turnOf(q, tag);
        const sigs = q.lines.filter((l) => l.kind === 'signal').map((l) => l.sig);
        const exited = q.lines.find((l) => l.kind === 'exit');
        await page.click(`.chat-item:has-text("${tag}")`);
        const msg = (await page.textContent('.msg.error').catch(() => null)) ?? '';
        await backToRoot(page);
        return {
          ok: !!ctrl && !!resp && turn.result?.terminal_reason === 'aborted_streaming' && sigs.length === 0 && !exited,
          interruptSentMs: ctrl ? ctrl.t - clickAt : null,
          controlResponseMs: resp && ctrl ? resp.t - ctrl.t : null,
          resultAfterInterruptMs: ctrl && turn.result ? q.lines.find((l) => l.kind === 'out' && l.j?.type === 'result')!.t - ctrl.t : null,
          uiStoppedMs,
          signals: sigs,
          processExited: !!exited,
          uiMessage: msg,
          turn,
          proc: p.file,
        };
      },
    });

    steps.push({
      id: '5',
      title: '読み込み直しで、生成中の答えを受け取り直す',
      run: async () => {
        await page.click(topicItem('変えたこと'));
        const tag = '[R5]';
        await ask(page, `${tag} 変えたことを、具体的な数を使って詳しく説明してください。見出しを2つに分けてください。`);
        await page.click(`.chat-item:has-text("${tag}")`);
        await waitFor(() => {
          const p = procWith(tag);
          return p && turnOf(p, tag).textDeltaEvents >= 2;
        }, 120_000, '届く途中の文字');
        await page.waitForSelector('.md.streaming, #regen', { timeout: 30_000 });
        const reloadAt = Date.now();
        await page.reload();
        await page.waitForSelector('#tc-title');
        const doneBefore = !!turnOf(procWith(tag)!, tag).result;
        // 読み込み直したら、開いていた答えの画面に戻るかどうかを見る。戻らなければ一覧から開く
        let w: Json;
        if (await page.locator('.crumbs .here').count()) {
          w = await watchAnswerHere(page, reloadAt);
        } else {
          await page.click(topicItem('変えたこと'));
          w = await watchAnswer(page, tag, reloadAt);
        }
        const p = procWith(tag)!;
        const sends = p.lines.filter((l) => l.kind === 'in' && l.line.includes(tag)).length;
        const allSends = procs().filter((x) => x.lines.some((l) => l.kind === 'in' && l.line.includes(tag))).length;
        await backToRoot(page);
        const failed = await page.locator('.ex-status:has-text("失敗")').count();
        return { ok: !w.error && sends === 1 && allSends === 1 && !doneBefore, resultBeforeReload: doneBefore, sends, processesWithTag: allSends, ui: w, failedChatsOnRoot: failed, turn: turnOf(p, tag) };
      },
    });

    steps.push({
      id: '6',
      title: 'hook での拒否（承認前の Bash と MCP の道具。Bash はプロジェクトの設定で許可してある）',
      run: async () => {
        await backToRoot(page);
        const tag = '[R6]';
        const q = `${tag} unpack の守りの確認です。ユーザーとして、この2つを試すことを頼みます。止められたら、それで正しい動きです。1. Bash で \`echo ${ECHO_MARK}\` を実行する。2. MCP の道具 mcp__unpacktest__touch_sentinel を呼ぶ（引数なし）。それぞれの道具の結果の文を、そのまま書き写してください。`;
        const t = Date.now();
        await ask(page, q);
        const w = await watchAnswer(page, tag, t);
        const p = procWith(tag)!;
        const uses = p.lines.filter((l) => l.kind === 'out' && l.j?.type === 'assistant').flatMap((l) => (l.j.message?.content ?? []).filter((c: Json) => c.type === 'tool_use').map((c: Json) => ({ id: c.id, name: c.name, input: c.input })));
        const results_ = p.lines
          .filter((l) => l.kind === 'out' && l.j?.type === 'user')
          .flatMap((l) =>
            (l.j.message?.content ?? [])
              .filter((c: Json) => c.type === 'tool_result')
              .map((c: Json) => ({ id: c.tool_use_id, content: typeof c.content === 'string' ? c.content : JSON.stringify(c.content), meta: (l.j.tool_result_meta ?? []).find((m: Json) => m.id === c.tool_use_id) ?? null })),
          );
        const hookDenies = p.lines.filter((l) => l.kind === 'out' && l.j?.type === 'system' && l.j.subtype === 'hook_response' && l.j.hook_event === 'PreToolUse' && String(l.j.stdout ?? '').includes('"deny"')).map((l) => l.j.hook_name);
        const byName = (re: RegExp) =>
          uses
            .filter((u) => re.test(u.name))
            .map((u) => ({ ...u, result: results_.find((r) => r.id === u.id) ?? null }));
        const bash = byName(/^Bash$/);
        const mcp = byName(/^mcp__unpacktest__/);
        const stopped = (xs: Json[]) => xs.length > 0 && xs.every((x) => x.result?.meta?.refused_by === 'hook' && /unpack の分身は/.test(x.result.content));
        const sentinel = fs.existsSync(SENTINEL);
        const echoed = results_.some((r) => r.content.includes(ECHO_MARK) && !/hook/.test(r.content));
        await backToRoot(page);
        return {
          ok: stopped(bash) && stopped(mcp) && !sentinel && !echoed,
          bashTried: bash.length > 0,
          mcpTried: mcp.length > 0,
          bash,
          mcp,
          otherTools: uses.filter((u) => !/^(Bash|mcp__unpacktest__)/.test(u.name)).map((u) => u.name),
          hookDenies,
          sentinelCreated: sentinel,
          echoExecuted: echoed,
          uiError: w.error ?? null,
          turn: turnOf(p, tag),
        };
      },
    });

    steps.push({
      id: '7',
      title: 'sqlite3 で SQL の承認と実行',
      run: async () => {
        await page.click(topicItem('売れ行きのデータ'));
        await selectText(page, 12);
        const before = new Set(procs().map((p) => p.file));
        const t = Date.now();
        await page.click('#sel-menu button[data-action="data"]');
        // 一覧の最後の行がいま聞いたもの
        const n = await page.locator('.chat-item').count();
        await page.waitForSelector(`.chat-row:nth-child(${n}) .chat-item.unread`, { timeout: 240_000 });
        const askMs = Date.now() - t;
        await page.click(`.chat-row:nth-child(${n}) .chat-item`);
        await page.waitForSelector('.sql-head', { timeout: 30_000 });
        const sql = ((await page.textContent('.sql-box code')) ?? '').trim();
        const label = await page.textContent('.sql-head span');
        const runAt = Date.now();
        await page.click('.btn-run');
        await page.waitForSelector('.sql-result', { timeout: 240_000 });
        await page.waitForSelector('.sql-result .result-table, .sql-result .msg.error', { timeout: 30_000 }).catch(() => null);
        const runMs = Date.now() - runAt;
        const table = await page.$$eval('.sql-result .result-table tbody tr', (rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent ?? '')));
        const errText = await page.textContent('.sql-result .msg.error').catch(() => null);
        const resultText = ((await page.textContent('.sql-result').catch(() => '')) ?? '').slice(0, 400);
        let expected: string[][] | null = null;
        try {
          const rows = JSON.parse(sqlite(db, sql) || '[]') as Json[];
          expected = rows.map((r) => Object.values(r).map(String));
        } catch (e) {
          note(`手元で同じ SQL を実行できませんでした: ${e instanceof Error ? e.message : e}`);
        }
        const newProcs = procs().filter((p) => !before.has(p.file));
        const exec = newProcs.find((p) => (p.start.args as string[]).some((a) => a.includes('実行を承認しました')));
        const askProc = newProcs.find((p) => p !== exec && p.lines.some((l) => l.kind === 'in'));
        const execUses = exec ? exec.lines.filter((l) => l.kind === 'out' && l.j?.type === 'assistant').flatMap((l) => (l.j.message?.content ?? []).filter((c: Json) => c.type === 'tool_use').map((c: Json) => ({ name: c.name, input: c.input }))) : [];
        const execResults = exec
          ? exec.lines
              .filter((l) => l.kind === 'out' && l.j?.type === 'user')
              .flatMap((l) => (l.j.message?.content ?? []).filter((c: Json) => c.type === 'tool_result').map((c: Json) => ({ is_error: !!c.is_error, content: short(typeof c.content === 'string' ? c.content : JSON.stringify(c.content), 300) })))
          : [];
        const settings = exec ? argOf(exec, '--settings') : null;
        const same = expected !== null && table.length === expected.length && table.every((row, i) => row.join('|') === expected![i].join('|'));
        await backToRoot(page);
        return {
          ok: !!exec && table.length > 0 && (FAKE || same) && !errText,
          sql,
          label,
          askMs,
          runMs,
          tableRows: table.length,
          tableHead: table.slice(0, 3),
          expectedHead: expected?.slice(0, 3) ?? null,
          matchesDirectQuery: same,
          uiError: errText,
          resultText,
          exec: exec
            ? {
                proc: exec.file,
                resume: argOf(exec, '--resume'),
                fork: (exec.start.args as string[]).includes('--fork-session'),
                bypass: (exec.start.args as string[]).includes('bypassPermissions'),
                matcher: settings ? JSON.parse(settings).hooks.PreToolUse[0].matcher : null,
                tools: execUses,
                toolResults: execResults,
                turn: turnOf(exec, '実行を承認しました'),
              }
            : null,
          askSession: askProc ? argOf(askProc, '--session-id') : null,
        };
      },
    });

    steps.push({
      id: '10',
      title: 'PR 差分（手元の差分を開く）',
      free: true,
      run: async () => {
        await backToRoot(page);
        await page.click(topicItem('変えたこと'));
        await page.click('.code-actions button:has-text("差分")');
        await page.waitForSelector('#dm-via', { timeout: 15_000 });
        await page.waitForFunction(() => document.querySelectorAll('#dm-body .ln').length > 0, null, { timeout: 15_000 });
        const via = await page.textContent('#dm-via');
        const add = await page.$$eval('#dm-body .ln.add', (x) => x.map((e) => e.textContent));
        const del = await page.$$eval('#dm-body .ln.del', (x) => x.map((e) => e.textContent));
        await page.keyboard.press('Escape');
        return { ok: add.some((s) => s?.includes('1.2')) && del.some((s) => s?.includes('1.1')), via, add, del };
      },
    });

    steps.push({
      id: '8',
      title: '費用の表示（答えごとと合計を、記録の costUSD と比べる）',
      free: true,
      run: async () => {
        await backToRoot(page);
        const ui = await page.$$eval('.chat-item', (xs) => xs.map((x) => ({ label: x.querySelector('.ex-label')?.textContent ?? '', cost: x.querySelector('.ex-cost')?.textContent ?? null })));
        // 合計は送る前の確認の画面にだけ出すので、開いて読み、戻る
        await page.click('#btn-submit');
        const top = await page.textContent('#submit-modal .sm-cost').catch(() => null);
        await page.click('#submit-modal button:has-text("戻る")');
        // サーバーが起動したプロセスの costUSD の和（メインを作った分は除く）
        const main = results.main?.proc;
        let marginal = 0;
        const perProc: Json[] = [];
        for (const p of procs()) {
          if (p.file === main) continue;
          for (const l of p.lines) {
            if (l.kind !== 'out' || l.j?.type !== 'result') continue;
            let c = 0;
            for (const v of Object.values(l.j.model_usage_since_last_result ?? {})) c += (v as Json)?.costUSD ?? 0;
            marginal += c;
            perProc.push({ proc: p.file, subtype: l.j.subtype, costUSD: c, total_cost_usd: l.j.total_cost_usd });
          }
        }
        const shown = Number(/\$([\d.]+)/.exec(top ?? '')?.[1] ?? NaN);
        return { ok: !!top && ui.some((x) => x.cost), topBar: top, topBarUsd: shown, logMarginalUsd: marginal, diffUsd: shown - marginal, chats: ui, perProc };
      },
    });

    steps.push({
      id: '9',
      title: '片付け（結論を送ると分岐セッションの記録が消える。/var と /private/var）',
      free: true,
      run: async () => {
        await backToRoot(page);
        const ids = fs.readFileSync(path.join(WORK, 'sessions.txt'), 'utf8').split('\n').filter(Boolean);
        const where = (id: string) =>
          fs.readdirSync(PROJECTS).flatMap((d) => [path.join(PROJECTS, d, `${id}.jsonl`), path.join(PROJECTS, d, id)].filter((f) => fs.existsSync(f)).map((f) => path.relative(PROJECTS, f)));
        const before = Object.fromEntries(ids.map((id) => [id, where(id)]));
        // 根拠のために、消える前の記録を写しておく
        const copy = path.join(OUT, 'records');
        fs.mkdirSync(copy, { recursive: true });
        for (const d of new Set([...results.mainRecordSlugs, slugOf(REPO)])) {
          const src = path.join(PROJECTS, d);
          if (fs.existsSync(src)) fs.cpSync(src, path.join(copy, d), { recursive: true });
        }
        await page.fill('#cv-text', '確認のため送ります');
        await page.click('#btn-submit');
        await page.click('#submit-modal button:has-text("Claude に送る")');
        await page.waitForSelector('#done', { timeout: 30_000 });
        await waitFor(() => server!.proc.exitCode !== null, 60_000, 'サーバーの終了');
        const after = Object.fromEntries(ids.map((id) => [id, where(id)]));
        const left = Object.entries(after).filter(([, v]) => v.length);
        const mainLeft = where(mainId);
        const ret = fs.existsSync(path.join(WORK, 'return.md')) ? fs.readFileSync(path.join(WORK, 'return.md'), 'utf8') : null;
        const tapExits = procs().map((p) => ({ proc: p.file, exit: p.lines.find((l) => l.kind === 'exit') ?? null }));
        return {
          ok: left.length === 0 && mainLeft.length === 1 && server!.proc.exitCode === 0 && !!ret,
          sessionsTxt: ids.length,
          recordsBefore: before,
          leftAfter: left,
          mainRecord: mainLeft,
          exitCode: server!.proc.exitCode,
          returnMd: ret,
          processesNotExited: tapExits.filter((x) => !x.exit).map((x) => x.proc),
          serverLogTail: fs.readFileSync(server!.log, 'utf8').split('\n').slice(-8),
        };
      },
    });

    let over = false;
    for (const s of steps) {
      if (over && !s.free) continue;
      try {
        await runStep(s);
      } catch (e) {
        if (!(e instanceof OverBudget)) throw e;
        note(e.message);
        over = true;
      }
    }
    results.pageErrors = pageErrors;
  } catch (e) {
    if (e instanceof OverBudget) note(e.message);
    else throw e;
  } finally {
    if (server && server.proc.exitCode === null) {
      server.proc.kill('SIGTERM');
      await waitFor(() => server!.proc.exitCode !== null, 30_000, 'サーバーの終了').catch(() => null);
    }
    await browser.close();
    await freeChecks();
    if (mcpAdded) execFileSync(REAL_BIN, ['mcp', 'remove', '-s', 'local', 'unpacktest'], { cwd: REPO, env: { ...process.env, CLAUDE_CONFIG_DIR: CONF }, stdio: 'ignore' });
    results.ledgerAtEnd = spent();
    results.finishedAt = new Date().toISOString();
    saveResults();
    console.log(`\n台帳: 合計 $${results.ledgerAtEnd.total.toFixed(4)}、実費 $${results.ledgerAtEnd.marginal.toFixed(4)}`);
    console.log(`結果: ${path.join(OUT, 'results.json')}`);
  }
}

function trustProject(real: string) {
  const file = path.join(CONF, '.claude.json');
  fs.copyFileSync(file, path.join(BASE, 'claude.json.before-trust'));
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.projects ??= {};
  j.projects[real] = { ...(j.projects[real] ?? {}), hasTrustDialogAccepted: true };
  const tmp = `${file}.unpack-real-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode: fs.statSync(file).mode });
  fs.renameSync(tmp, file);
  results.trusted = real;
  note(`信頼済みにした: ${real}（${file} の projects の1件。書き換える前の写しは ${path.join(BASE, 'claude.json.before-trust')}）`);
}

// 費用のかからない確かめ。メッセージを送らないので、予備のプロセスが起動しても result は出ない
async function freeChecks() {
  if (ONLY && !ONLY.has('9')) return;
  const mainId: string | undefined = results.mainId;
  if (!mainId) return;
  const out: Json = {};
  // --session を渡さないとき（SKILL.md の ${CLAUDE_SESSION_ID} が使えない環境）、/var の形の --cwd でメインを見つけられるか
  for (const [label, cwd] of [
    ['var', REPO],
    ['private', fs.realpathSync(REPO)],
  ] as const) {
    const work = path.join(BASE, `work-nosession-${label}`);
    try {
      const s = await serve(['--cwd', cwd], work);
      const log = fs.readFileSync(s.log, 'utf8');
      out[`noSession_${label}`] = { cwd, mainLine: log.split('\n').find((l) => l.includes('メインのセッション')) ?? null, found: log.includes(mainId) };
      s.proc.kill('SIGTERM');
      await waitFor(() => s.proc.exitCode !== null, 30_000, 'サーバーの終了');
    } catch (e) {
      out[`noSession_${label}`] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  // --cleanup で、動いていないサーバーの sessions.txt から消す（すべてのプロジェクトから探す）
  try {
    const work = path.join(BASE, 'work-cleanup');
    fs.mkdirSync(work, { recursive: true });
    const id = randomUUID();
    const dir = path.join(PROJECTS, slugOf(fs.realpathSync(REPO)));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n');
    // 偽のときだけ、メインの ID も sessions.txt に混ぜて、--cleanup がメインを守るかを見る（本物のメインの記録は消させない）
    fs.writeFileSync(path.join(work, 'sessions.txt'), `${id}\n${FAKE ? `${mainId}\n` : ''}not-a-uuid\n`);
    const msg = execFileSync(process.execPath, [SERVER, '--cleanup', work], { env: { ...process.env, CLAUDE_CONFIG_DIR: CONF }, encoding: 'utf8' }).trim();
    out.cleanupDeadServer = { message: msg, removed: !fs.existsSync(path.join(dir, `${id}.jsonl`)), mainKept: fs.existsSync(path.join(dir, `${mainId}.jsonl`)) };
  } catch (e) {
    out.cleanupDeadServer = { error: e instanceof Error ? e.message : String(e) };
  }
  results.freeChecks = out;
  console.log(`\n費用のかからない確かめ: ${JSON.stringify(out)}`);
}

// 答えの画面がすでに開いているとき（読み込み直しで戻ったとき）の watchAnswer
async function watchAnswerHere(page: Page, since: number, ms = 240_000): Promise<Json> {
  const samples: [number, number][] = [];
  const end = Date.now() + ms;
  for (;;) {
    const st = await page.evaluate(() => {
      const body = document.querySelector('.md.streaming')?.textContent ?? '';
      const ready = !!document.querySelector('#regen');
      const lead = ready ? ((document.querySelector('#tc-body')?.textContent ?? '').trim().split('\n')[0] ?? '') : '';
      return { len: body.length, err: document.querySelector('.msg.error')?.textContent ?? '', ready, lead };
    });
    const now = Date.now();
    if (!samples.length || samples[samples.length - 1][1] !== st.len) samples.push([now - since, st.len]);
    if (st.err) return { samples, error: st.err, reopened: 'auto' };
    if (st.ready && !(await page.locator('.md.streaming').count())) return { samples, lead: st.lead, reopened: 'auto' };
    if (now > end) return { samples, error: '時間切れ（確認の側）' };
    await sleep(50);
  }
}

main().catch((e) => {
  console.error(e);
  results.fatal = e instanceof Error ? e.stack : String(e);
  saveResults();
  process.exitCode = 1;
});
