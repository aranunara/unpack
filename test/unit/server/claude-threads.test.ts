// スレッドとプロセスの対応を、偽の claude で確かめる（docs/rewrite/design.md の 3.1〜3.11）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { ModelChoice, Prompt } from '../../../src/shared/api.ts';
import { Threads, type ThreadsTuning } from '../../../src/server/claude/threads.ts';
import { ASK_MATCHER, EXEC_MATCHER } from '../../../src/server/claude/settings.ts';
import type { ClaudeContext } from '../../../src/server/port.ts';
import { INSTRUCTIONS_OPEN, MARKS } from '../../../src/server/prompts.ts';
import { FAKE, MAIN, type Sandbox, alive, doneOf, failOf, job, sandbox, until } from './fake.ts';

const LOW: ModelChoice = { model: '', effort: 'low' };
const gist: Prompt = { kind: 'ask', action: 'gist', anchor: 'トピック「売上」\n本文' };
const detail: Prompt = { kind: 'ask', action: 'detail', anchor: 'トピック「売上」\n本文' };

interface Setup {
  s: Sandbox;
  th: Threads;
  recorded: string[];
  logs: string[];
}

function setup(t: { after: (fn: () => Promise<void> | void) => void }, opts: { env?: Record<string, string>; ctx?: Partial<ClaudeContext>; tuning?: Partial<ThreadsTuning> } = {}): Setup {
  const s = sandbox(t, opts.env);
  const recorded: string[] = [];
  const logs: string[] = [];
  const th = new Threads(
    {
      claudeBin: FAKE,
      mainSessionId: MAIN,
      spawnCwd: s.cwd,
      autoRun: false,
      workDir: s.root,
      timeoutSec: 10,
      recordSession: (id) => recorded.push(id),
      ...opts.ctx,
    },
    {
      graceMs: 150,
      markerWaitMs: 2000,
      env: s.env,
      places: { configDir: s.conf, cwd: s.cwd, managedDir: path.join(s.root, 'managed') },
      log: (m) => logs.push(m),
      ...opts.tuning,
    },
  );
  t.after(() => th.shutdown());
  return { s, th, recorded, logs };
}

const starts = (s: Sandbox) => s.log().filter((e) => e.kind === 'start');
const turns = (s: Sandbox) => s.log().filter((e) => e.kind === 'turn');
const argOf = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

async function ask(th: Threads, from: string | null, p: Prompt = gist, choice = LOW) {
  const id = th.openThread(from);
  assert.ok(id);
  const j = job(id);
  th.turn(id, p, choice, j);
  return { id, j, done: await doneOf(j) };
}

test('本筋から分岐する最初の質問は、予備のプロセスに指示を入れて送り、ID は起動前に決めて記録する', async (t) => {
  const { s, th, recorded } = setup(t);
  await th.started;
  await until(() => starts(s).length === 1);
  const spare = starts(s)[0];
  assert.equal(argOf(spare.argv, '--resume'), MAIN);
  assert.ok(spare.argv.includes('--fork-session'));
  assert.equal(argOf(spare.argv, '--session-id'), recorded[0]);
  assert.equal(JSON.parse(argOf(spare.argv, '--settings') ?? '{}').hooks.PreToolUse[0].matcher, ASK_MATCHER);
  assert.ok(!spare.argv.includes('--permission-mode'));
  const r = await ask(th, null);
  assert.match(r.done.text, /^10月に売上が伸びた/);
  assert.deepEqual([r.done.model, r.done.effort], ['', 'low']);
  const first = turns(s)[0];
  assert.equal(first.pid, spare.pid);
  assert.ok(first.prompt.startsWith(INSTRUCTIONS_OPEN));
  assert.ok(first.prompt.includes(MARKS.gist));
  // 使った予備の代わりを、本筋から起動し直す
  await until(() => starts(s).length === 2);
  assert.equal(argOf(starts(s)[1].argv, '--resume'), MAIN);
  assert.ok(fs.existsSync(path.join(s.conf, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${recorded[0]}.jsonl`)));
});

test('同じスレッドへの続きは同じプロセスに送り、指示を入れない', async (t) => {
  const { s, th } = setup(t);
  const a = await ask(th, null);
  const j = job(a.id);
  th.turn(a.id, detail, LOW, j);
  assert.match((await doneOf(j)).text, /## 日別の推移/);
  const [t1, t2] = turns(s);
  assert.equal(t1.pid, t2.pid);
  assert.ok(!t2.prompt.includes(INSTRUCTIONS_OPEN));
});

test('5分（ここでは短く）使わないプロセスは止め、次は --resume で起こし直す。指示は入れ直さない', async (t) => {
  const { s, th } = setup(t, { tuning: { idleMs: 100 } });
  const a = await ask(th, null);
  const pid = turns(s)[0].pid;
  await until(() => !alive(pid));
  const j = job(a.id);
  th.turn(a.id, detail, LOW, j);
  await doneOf(j);
  const t2 = turns(s)[1];
  assert.notEqual(t2.pid, pid);
  const st = starts(s).find((e) => e.pid === t2.pid);
  assert.equal(argOf(st.argv, '--resume'), t2.sessionId);
  assert.ok(!st.argv.includes('--fork-session'));
  assert.ok(!t2.prompt.includes(INSTRUCTIONS_OPEN));
});

test('モデルか思考量を変えた続きは、止めて新しい設定で起こし直す', async (t) => {
  const { s, th } = setup(t);
  const a = await ask(th, null);
  const j = job(a.id);
  th.turn(a.id, detail, { model: 'opus', effort: 'high' }, j);
  const d = await doneOf(j);
  assert.deepEqual([d.model, d.effort], ['opus', 'high']);
  const t2 = turns(s)[1];
  const st = starts(s).find((e) => e.pid === t2.pid);
  assert.deepEqual([argOf(st.argv, '--model'), argOf(st.argv, '--effort'), argOf(st.argv, '--resume')], ['opus', 'high', t2.sessionId]);
  assert.ok(!alive(turns(s)[0].pid));
});

test('答えの画面から分岐するときは、そのスレッドから分岐し、指示を入れない。親のターンが終わるのを待つ', async (t) => {
  const { s, th } = setup(t, { env: { UNPACK_FAKE_DELAY_MS: '60' } });
  const a = await ask(th, null);
  const parentSession = turns(s)[0].sessionId;
  const pj = job(a.id);
  th.turn(a.id, detail, LOW, pj);
  const child = th.openThread(a.id);
  assert.ok(child);
  const cj = job(child);
  th.turn(child, gist, LOW, cj);
  await doneOf(pj);
  await doneOf(cj);
  assert.ok(cj.events.includes('queued'));
  const ct = turns(s).find((e) => e.sessionId !== parentSession);
  const st = starts(s).find((e) => e.pid === ct.pid);
  assert.equal(argOf(st.argv, '--resume'), parentSession);
  assert.ok(st.argv.includes('--fork-session'));
  assert.ok(!ct.prompt.includes(INSTRUCTIONS_OPEN));
  assert.ok(ct.ts >= pj.doneAt);
  assert.equal(th.openThread('nope'), null);
});

test('予備は分岐元にターンが足されたら捨て、ターンが終わってから作り直す', async (t) => {
  const { s, th } = setup(t);
  const a = await ask(th, null);
  const b = th.openThread(a.id);
  assert.ok(b);
  // 次の予備の分岐元を a にする
  const bj = job(b);
  th.turn(b, gist, LOW, bj);
  await doneOf(bj);
  // a から分岐した予備（まだターンを受けていないもの）。b のプロセスと同時に起きるので、記録の順では選ばない
  const isSpareOfA = (e: any) => argOf(e.argv, '--resume') === turns(s)[0].sessionId && !turns(s).some((x) => x.pid === e.pid);
  await until(() => starts(s).some((e) => isSpareOfA(e) && alive(e.pid)));
  const stale = starts(s).find((e) => isSpareOfA(e) && alive(e.pid));
  const j = job(a.id);
  th.turn(a.id, detail, LOW, j);
  await doneOf(j);
  await until(() => !alive(stale.pid));
  await until(() => starts(s).some((e) => isSpareOfA(e) && e.ts > stale.ts && e.pid !== stale.pid));
});

test('印が届かなければ --disallowedTools の方式に戻し、その答えも返す', async (t) => {
  const { s, th, logs } = setup(t, { env: { UNPACK_FAKE_IGNORE_SETTINGS: '1', UNPACK_FAKE_TOOLS: 'Bash,Edit,Read' }, tuning: { markerWaitMs: 300 } });
  const a = await ask(th, null);
  assert.equal(th.mode, 'fallback');
  assert.ok(logs.some((m) => m.includes('--disallowedTools')));
  const tt = turns(s)[0];
  const st = starts(s).find((e) => e.pid === tt.pid);
  assert.ok(st.argv.includes('--disallowedTools'));
  assert.ok(!st.argv.includes('--settings'));
  assert.ok(tt.prompt.startsWith(INSTRUCTIONS_OPEN));
  assert.deepEqual(tt.tools.map((x: { outcome: string }) => x.outcome), ['denied', 'denied', 'ran']);
  const j = job(a.id);
  th.turn(a.id, detail, LOW, j);
  await doneOf(j);
  const t2 = turns(s)[1];
  const st2 = starts(s).find((e) => e.pid === t2.pid);
  assert.equal(argOf(st2.argv, '--resume'), tt.sessionId);
  assert.ok(!st2.argv.includes('--fork-session'));
  assert.ok(!t2.prompt.includes(INSTRUCTIONS_OPEN));
});

test('古い claude と、hook を止める設定では、最初から戻し先を使う', async (t) => {
  const old = setup(t, { env: { UNPACK_FAKE_VERSION: '2.1.200' } });
  await old.th.started;
  assert.equal(old.th.mode, 'fallback');
  const off = sandbox(t);
  fs.writeFileSync(path.join(off.conf, 'settings.json'), JSON.stringify({ disableAllHooks: true }));
  const th = new Threads(
    { claudeBin: FAKE, mainSessionId: MAIN, spawnCwd: off.cwd, autoRun: false, workDir: off.root, timeoutSec: 10, recordSession: () => {} },
    { env: off.env, places: { configDir: off.conf, cwd: off.cwd, managedDir: path.join(off.root, 'm') }, log: () => {} },
  );
  t.after(() => th.shutdown());
  await th.started;
  assert.equal(th.mode, 'fallback');
  // 戻し先では予備を持たない
  assert.equal(starts(off).length, 0);
});

test('hook の方式では、聞くプロセスで編集・実行・MCP の道具が止まる', async (t) => {
  const { s, th } = setup(t, { env: { UNPACK_FAKE_TOOLS: 'Bash,Edit,Write,NotebookEdit,Monitor,PowerShell,mcp__db__q,Read' } });
  await ask(th, null);
  assert.equal(th.mode, 'hook');
  for (const x of turns(s)[0].tools) assert.equal(x.outcome, x.tool === 'Read' ? 'ran' : 'denied', x.tool);
});

test('SQL は聞くプロセスを止め、実行するときの設定で1回だけ動かす。次の質問は起こし直す', async (t) => {
  const { s, th } = setup(t, { env: { UNPACK_FAKE_TOOLS: 'Edit,Bash' }, ctx: { autoRun: true } });
  const a = await ask(th, null);
  const askPid = turns(s)[0].pid;
  const j = job(a.id);
  th.sql(a.id, 'select 1', LOW, j);
  assert.match((await doneOf(j)).text, /3店とも伸びて/);
  assert.ok(!alive(askPid));
  const et = turns(s)[1];
  const st = starts(s).find((e) => e.pid === et.pid);
  assert.equal(st.argv[1], et.prompt);
  assert.ok(et.prompt.includes(MARKS.sql) && et.prompt.includes('select 1'));
  assert.equal(argOf(st.argv, '--resume'), turns(s)[0].sessionId);
  assert.ok(!st.argv.includes('--fork-session'));
  assert.equal(argOf(st.argv, '--permission-mode'), 'bypassPermissions');
  assert.equal(JSON.parse(argOf(st.argv, '--settings') ?? '{}').hooks.PreToolUse[0].matcher, EXEC_MATCHER);
  assert.deepEqual(et.tools.map((x: { outcome: string }) => x.outcome), ['denied', 'ran']);
  const k = job(a.id);
  th.turn(a.id, detail, LOW, k);
  await doneOf(k);
  const t3 = turns(s)[2];
  const st3 = starts(s).find((e) => e.pid === t3.pid);
  assert.equal(argOf(st3.argv, '--resume'), t3.sessionId);
  assert.ok(!st3.argv.includes('--permission-mode'));
});

test('メインが bypassPermissions でなければ、SQL の実行にも付けない。答えの無いスレッドでは断る', async (t) => {
  const { s, th } = setup(t);
  const a = await ask(th, null);
  const j = job(a.id);
  th.sql(a.id, 'select 1', LOW, j);
  await doneOf(j);
  const st = starts(s).find((e) => e.pid === turns(s)[1].pid);
  assert.ok(!st.argv.includes('--permission-mode'));
  const b = th.openThread(null);
  assert.ok(b);
  const k = job(b);
  th.sql(b, 'select 1', LOW, k);
  assert.equal((await failOf(k)).reason, 'claude');
});

test('SQL の実行で印が届かなければ、--disallowedTools で編集だけを止めてやり直す', async (t) => {
  const { s, th } = setup(t);
  const a = await ask(th, null);
  const env = s.env;
  env.UNPACK_FAKE_IGNORE_SETTINGS = '1';
  env.UNPACK_FAKE_TOOLS = 'Edit,Bash';
  const j = job(a.id);
  th.sql(a.id, 'select 1', LOW, j);
  await doneOf(j);
  assert.equal(th.mode, 'fallback');
  const execTurn = turns(s).at(-1);
  const st = starts(s).find((e) => e.pid === execTurn.pid);
  assert.deepEqual(st.argv.slice(st.argv.indexOf('--disallowedTools') + 1), ['Edit', 'Write', 'NotebookEdit']);
  assert.deepEqual(execTurn.tools.map((x: { by?: string }) => x.by ?? null), ['disallowed', null]);
});

test('中断と時間切れは、ジョブを cancelled と timeout で終える', async (t) => {
  const { th } = setup(t, { env: { UNPACK_FAKE_HANG: '1' }, ctx: { timeoutSec: 0.3 } });
  const id = th.openThread(null);
  assert.ok(id);
  const j = job(id);
  th.turn(id, gist, LOW, j);
  assert.equal((await failOf(j)).reason, 'timeout');
  const k = job(id);
  th.turn(id, gist, LOW, k);
  setTimeout(() => k.abort(), 100);
  assert.equal((await failOf(k)).reason, 'cancelled');
});

test('答えを作っているプロセスが上限なら待ち行列に入れ、待つあいだの中断も終える', async (t) => {
  const { th } = setup(t, { env: { UNPACK_FAKE_DELAY_MS: '50' }, tuning: { maxActive: 1 } });
  const ids = [th.openThread(null), th.openThread(null), th.openThread(null)] as string[];
  const js = ids.map((id) => job(id));
  ids.forEach((id, i) => th.turn(id, detail, LOW, js[i]));
  js[2].abort();
  await doneOf(js[0]);
  await doneOf(js[1]);
  assert.equal((await failOf(js[2])).reason, 'cancelled');
  assert.deepEqual(js[0].events, ['started', 'done']);
  assert.deepEqual(js[1].events, ['queued', 'started', 'done']);
  assert.ok(js[1].doneAt >= js[0].doneAt);
});

test('プロセスが上限を超えそうなら、何もしていないもののうち一番長く使っていないものを止める', async (t) => {
  const { s, th } = setup(t, { tuning: { maxProcs: 2 } });
  await ask(th, null);
  await ask(th, null);
  await ask(th, null);
  const pids = turns(s).map((e) => e.pid);
  await until(() => th.procCount() <= 2);
  assert.equal(alive(pids[0]), false);
  assert.equal(alive(pids[2]), true);
});

test('費用は答えごとの分を足した合計で、累計の差は使わない', async (t) => {
  const { th } = setup(t, { env: { UNPACK_FAKE_COST: '0.25', UNPACK_FAKE_INHERITED_COST: '3' } });
  const a = await ask(th, null);
  assert.equal(a.done.costUsd, 0.25);
  assert.equal(a.done.totalCostUsd, 0.25);
  const b = await ask(th, a.id);
  assert.equal(b.done.costUsd, 0.25);
  assert.equal(b.done.totalCostUsd, 0.5);
  assert.equal(th.totalCostUsd, 0.5);
});

test('中断したターンの費用も、失敗とともに知らせ、合計に足す', async (t) => {
  const { th } = setup(t, { env: { UNPACK_FAKE_COST: '0.25', UNPACK_FAKE_DELAY_MS: '200' } });
  const a = await ask(th, null);
  const id = th.openThread(null);
  assert.ok(id);
  const k = job(id);
  th.turn(id, gist, LOW, k);
  await until(() => k.deltas.length > 0);
  k.abort();
  const f = await failOf(k);
  assert.equal(f.reason, 'cancelled');
  assert.equal(f.costUsd, 0.25);
  assert.equal(f.totalCostUsd, 0.5);
  assert.equal(th.totalCostUsd, 0.5);
  void a;
});

test('起動できない claude は spawn の失敗にする', async (t) => {
  const { th, s } = setup(t, { ctx: { claudeBin: '/no/such/claude' } });
  void s;
  const id = th.openThread(null);
  assert.ok(id);
  const j = job(id);
  th.turn(id, gist, LOW, j);
  assert.equal((await failOf(j)).reason, 'spawn');
});

test('止めるときは、動いているものも予備もすべて止め終えてから返り、待っていたジョブも終える', async (t) => {
  const { s, th, recorded } = setup(t, { env: { UNPACK_FAKE_HANG: '1' }, tuning: { maxActive: 1 } });
  await th.started;
  const ids = [th.openThread(null), th.openThread(null)] as string[];
  const js = ids.map((id) => job(id));
  ids.forEach((id, i) => th.turn(id, gist, LOW, js[i]));
  await until(() => turns(s).length === 1);
  js[0].abort();
  await th.shutdown();
  assert.equal((await failOf(js[0])).reason, 'cancelled');
  assert.equal((await failOf(js[1])).reason, 'cancelled');
  for (const e of starts(s)) assert.equal(alive(e.pid), false, String(e.pid));
  assert.ok(recorded.length >= 1);
  assert.equal(th.openThread(null), null);
});

// 本物は標準入力を閉じてから終わるまで約1秒かかる（段0の計測）。止める合図を強めるまでの待ちはそれより長くする
const SLOW_EXIT = { env: { UNPACK_FAKE_EXIT_MS: '600' }, tuning: { graceMs: 3000 } };

test('分岐元に足すターンは、その分岐元の予備が止まり終えるのを待たずに送る。止めるときは止めている途中のものも待つ', async (t) => {
  const { s, th } = setup(t, SLOW_EXIT);
  const a = await ask(th, null);
  const aSession = turns(s)[0].sessionId;
  await ask(th, a.id);
  // 次の予備の分岐元は a
  await until(() => starts(s).some((e) => argOf(e.argv, '--resume') === aSession && !turns(s).some((x) => x.pid === e.pid) && alive(e.pid)));
  const spare = starts(s).filter((e) => argOf(e.argv, '--resume') === aSession).at(-1);
  const t0 = Date.now();
  const j = job(a.id);
  th.turn(a.id, detail, LOW, j);
  await doneOf(j);
  const sent = turns(s).filter((e) => e.sessionId === aSession).at(-1);
  assert.ok(sent.ts - t0 < 400, `送るまで ${sent.ts - t0}ms`);
  assert.equal(alive(spare.pid), true, '予備はまだ止まり終えていない');
  await th.shutdown();
  for (const e of starts(s)) assert.equal(alive(e.pid), false, String(e.pid));
});

test('答えの画面から分岐したら、そのターンの終わりを待たずに同じ分岐元の予備を起こし、次の分岐に使う', async (t) => {
  const { s, th } = setup(t, { env: { UNPACK_FAKE_DELAY_MS: '80' } });
  const a = await ask(th, null);
  const aSession = turns(s)[0].sessionId;
  const b1 = th.openThread(a.id);
  assert.ok(b1);
  const j1 = job(b1);
  th.turn(b1, gist, LOW, j1);
  // b1 の答えが届いている途中に、a から分岐した予備がもう1本起きている
  await until(() => turns(s).length === 2);
  await until(() => starts(s).filter((e) => argOf(e.argv, '--resume') === aSession && !turns(s).some((x) => x.pid === e.pid)).length === 1);
  assert.ok(!('done' in (await Promise.race([j1.settled, Promise.resolve({})]))), 'b1 はまだ終わっていない');
  const b2 = th.openThread(a.id);
  assert.ok(b2);
  const t0 = Date.now();
  const j2 = job(b2);
  th.turn(b2, detail, LOW, j2);
  await doneOf(j1);
  await doneOf(j2);
  const t2 = turns(s).find((e) => e.prompt.includes(MARKS.detail));
  const st = starts(s).find((e) => e.pid === t2.pid);
  assert.ok(st.ts < t0, '予備は b2 を頼む前に起きていた');
  assert.equal(argOf(st.argv, '--resume'), aSession);
  assert.ok(st.argv.includes('--fork-session'));
});

test('止めている途中のスレッドにまた聞いたら、同じセッションのプロセスが止まり終えてから起こし直す', async (t) => {
  const { s, th } = setup(t, { env: SLOW_EXIT.env, tuning: { ...SLOW_EXIT.tuning, maxProcs: 2 } });
  const a = await ask(th, null);
  const aPid = turns(s)[0].pid;
  const aSession = turns(s)[0].sessionId;
  // 上限が2なので、b は最後の予備を使い、c のために一番古い a のプロセスが止められる
  await ask(th, null);
  await ask(th, null);
  let diedAt = 0;
  const watch = setInterval(() => {
    if (!diedAt && !alive(aPid)) diedAt = Date.now();
  }, 5);
  t.after(() => clearInterval(watch));
  assert.equal(alive(aPid), true, 'a のプロセスはまだ止まり終えていない');
  const j = job(a.id);
  th.turn(a.id, detail, LOW, j);
  await doneOf(j);
  const again = starts(s).filter((e) => argOf(e.argv, '--resume') === aSession && !e.argv.includes('--fork-session'));
  assert.equal(again.length, 1);
  assert.ok(diedAt > 0 && again[0].ts >= diedAt, `起こし直し ${again[0].ts}、止まり終え ${diedAt}`);
});
