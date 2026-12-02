// 起動・終了の合図・片付けを、プロセスを起動して確かめる（docs/rewrite/design.md の 1.1、3.11）。
// 記録の場所は CLAUDE_CONFIG_DIR で一時フォルダに向け、本物の記録には触れない。claude は偽のものを使う
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { slugOf } from '../../../src/server/sessions.ts';
import { FAKE } from './fake.ts';

const MAIN_TS = fileURLToPath(new URL('../../../src/server/main.ts', import.meta.url));
const MAIN = '11111111-1111-4111-8111-111111111111';
const FORK = '22222222-2222-4222-8222-222222222222';

function setup(t: { after: (fn: () => void) => void }, mode = 'default') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-main-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const conf = path.join(root, 'conf');
  const cwd = path.join(root, 'proj');
  const work = path.join(root, 'work');
  const dir = path.join(conf, 'projects', slugOf(cwd));
  fs.mkdirSync(cwd);
  fs.mkdirSync(work);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(work, 'main.md'), '# テスト\n');
  fs.writeFileSync(path.join(dir, `${MAIN}.jsonl`), `${JSON.stringify({ cwd, permissionMode: mode })}\n`);
  fs.writeFileSync(path.join(dir, `${FORK}.jsonl`), '{}\n');
  fs.mkdirSync(path.join(dir, FORK));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: conf, HOME: root, UNPACK_CLAUDE_BIN: FAKE, UNPACK_FAKE_RECORDS: '1', UNPACK_FAKE_DELAY_MS: '5' };
  return { root, cwd, work, dir, env };
}

function run(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [MAIN_TS, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
  return { child, exited, out: () => out };
}

async function serve(s: ReturnType<typeof setup>) {
  const p = run(['--dir', s.work, '--session', MAIN, '--cwd', s.cwd, '--port', '0', '--no-open'], s.env);
  const urlFile = path.join(s.work, 'url.txt');
  for (let i = 0; i < 200 && !fs.existsSync(path.join(s.work, 'server.pid')); i++) await new Promise((r) => setTimeout(r, 25));
  const m = /http:\/\/127\.0\.0\.1:(\d+)\/\?t=([0-9a-f]+)/.exec(fs.readFileSync(urlFile, 'utf8'));
  assert.ok(m, p.out());
  return { ...p, port: Number(m[1]), token: m[2] };
}

const init = (port: number, token: string) =>
  fetch(`http://127.0.0.1:${port}/api/init`, { headers: { 'X-Unpack-Token': token } }).then((r) => r.json() as Promise<Record<string, unknown>>);

function openSse(port: number, token: string): Promise<http.ClientRequest> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/api/events?t=${token}` }, (res) => res.once('data', () => resolve(req)));
    req.on('error', () => {});
  });
}

const kill = (c: ChildProcess) => c.exitCode === null && c.kill('SIGKILL');

test('起動して url.txt と server.pid を書き、/api/init が返る。default なら承認を残す', async (t) => {
  const s = setup(t);
  const p = await serve(s);
  t.after(() => kill(p.child));
  assert.equal(fs.readFileSync(path.join(s.work, 'server.pid'), 'utf8'), String(p.child.pid));
  const r = await init(p.port, p.token);
  assert.equal(r.markdown, '# テスト\n');
  assert.equal(r.hasSession, true);
  assert.equal(r.autoRun, false);
  p.child.kill('SIGTERM');
  assert.equal(await p.exited, 0);
});

test('メインが bypassPermissions なら autoRun', async (t) => {
  const s = setup(t, 'bypassPermissions');
  const p = await serve(s);
  t.after(() => kill(p.child));
  assert.equal((await init(p.port, p.token)).autoRun, true);
  p.child.kill('SIGINT');
  assert.equal(await p.exited, 0);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  test(`${sig} で、SSE がつながっていても止まり、分岐の記録だけを消す`, async (t) => {
    const s = setup(t);
    const p = await serve(s);
    t.after(() => kill(p.child));
    fs.appendFileSync(path.join(s.work, 'sessions.txt'), `${FORK}\n${MAIN}\n`);
    const sse = await openSse(p.port, p.token);
    p.child.kill(sig);
    assert.equal(await p.exited, 0);
    sse.destroy();
    assert.equal(fs.existsSync(path.join(s.dir, `${FORK}.jsonl`)), false);
    assert.equal(fs.existsSync(path.join(s.dir, FORK)), false);
    assert.equal(fs.existsSync(path.join(s.dir, `${MAIN}.jsonl`)), true);
    assert.equal(fs.existsSync(path.join(s.work, 'server.pid')), false);
  });
}

test('/api/return で return.md を書いて終了する', async (t) => {
  const s = setup(t);
  const p = await serve(s);
  t.after(() => kill(p.child));
  fs.appendFileSync(path.join(s.work, 'sessions.txt'), `${FORK}\n`);
  const r = await fetch(`http://127.0.0.1:${p.port}/api/return`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Unpack-Token': p.token },
    body: JSON.stringify({ text: '分かった：はい' }),
  });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(await p.exited, 0);
  assert.equal(fs.readFileSync(path.join(s.work, 'return.md'), 'utf8'), '分かった：はい\n');
  assert.equal(fs.existsSync(path.join(s.dir, `${FORK}.jsonl`)), false);
});

test('--cleanup は動いているサーバーに SIGTERM を送って片付けを任せる', async (t) => {
  const s = setup(t);
  const p = await serve(s);
  t.after(() => kill(p.child));
  fs.appendFileSync(path.join(s.work, 'sessions.txt'), `${FORK}\n`);
  const c = run(['--cleanup', s.work], s.env);
  assert.equal(await c.exited, 0, c.out());
  assert.equal(await p.exited, 0);
  assert.equal(fs.existsSync(path.join(s.dir, `${FORK}.jsonl`)), false);
});

test('--cleanup はサーバーが止まっていれば sessions.txt を読んで自分で消す', async (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.work, 'sessions.txt'), `${FORK}\n`);
  const c = run(['--cleanup', s.work], s.env);
  assert.equal(await c.exited, 0, c.out());
  assert.match(c.out(), /1 件/);
  assert.equal(fs.existsSync(path.join(s.dir, `${FORK}.jsonl`)), false);
  assert.equal(fs.existsSync(path.join(s.dir, `${MAIN}.jsonl`)), true);
});

test('偽の claude で、本筋からの質問が SSE で done まで届き、止めると分岐の記録を消す', async (t) => {
  const s = setup(t);
  const p = await serve(s);
  t.after(() => kill(p.child));
  const events: { event: string; data: Record<string, unknown> }[] = [];
  let doneSeen: () => void = () => {};
  const finished = new Promise<void>((r) => (doneSeen = r));
  const req = http.get({ host: '127.0.0.1', port: p.port, path: `/api/events?t=${p.token}` }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!ev || !data) continue;
        events.push({ event: ev, data: JSON.parse(data) });
        if (ev === 'done' || ev === 'failed') doneSeen();
      }
    });
  });
  req.on('error', () => {});
  t.after(() => req.destroy());
  const r = await fetch(`http://127.0.0.1:${p.port}/api/threads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Unpack-Token': p.token },
    body: JSON.stringify({ from: null, prompt: { kind: 'ask', action: 'gist', anchor: 'トピック「売上」\n本文' }, model: '', effort: 'low' }),
  });
  const body = (await r.json()) as { threadId: string; jobId: string };
  assert.ok(body.jobId, JSON.stringify(body));
  await finished;
  const mine = events.filter((e) => e.data.jobId === body.jobId).map((e) => e.event);
  assert.deepEqual([mine[0], mine.at(-1)], ['started', 'done']);
  assert.ok(mine.includes('delta'));
  const done = events.find((e) => e.event === 'done')?.data ?? {};
  assert.match(String(done.text), /^結論：10月に売上が伸びた/);
  assert.equal(done.costUsd, 0.01);
  const forks = fs.readFileSync(path.join(s.work, 'sessions.txt'), 'utf8').split('\n').filter(Boolean);
  const used = forks.filter((id) => fs.existsSync(path.join(s.dir, `${id}.jsonl`)));
  assert.equal(used.length, 1);
  req.destroy();
  p.child.kill('SIGTERM');
  assert.equal(await p.exited, 0);
  for (const id of forks) assert.equal(fs.existsSync(path.join(s.dir, `${id}.jsonl`)), false);
  assert.equal(fs.existsSync(path.join(s.dir, `${MAIN}.jsonl`)), true);
});
