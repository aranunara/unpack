import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ForkedSessions, SESSIONS_FILE, projectsDir, resolveMainSession, slugOf, slugsOf } from '../../../src/server/sessions.ts';

const MAIN = '11111111-1111-4111-8111-111111111111';
const FORK = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

function setup(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-sessions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, 'projects');
  const cwd = path.join(root, 'proj');
  const work = path.join(root, 'work');
  fs.mkdirSync(cwd);
  fs.mkdirSync(work);
  const dir = path.join(base, slugOf(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const write = (id: string, lines: object[]) => fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { root, base, cwd, work, dir, write };
}

test('記録の場所は CLAUDE_CONFIG_DIR を優先する', () => {
  assert.equal(projectsDir({ CLAUDE_CONFIG_DIR: '/x/conf' }), path.join('/x/conf', 'projects'));
  assert.equal(projectsDir({}), path.join(os.homedir(), '.claude', 'projects'));
});

test('ID が渡ればその記録の cwd と権限モードを読む', (t) => {
  const s = setup(t);
  const realCwd = path.join(s.root, 'real');
  s.write(MAIN, [{ cwd: realCwd }, { type: 'x' }, { permissionMode: 'default' }, { permissionMode: 'bypassPermissions' }]);
  const m = resolveMainSession(s.base, MAIN, s.cwd);
  assert.deepEqual(m, { id: MAIN, spawnCwd: realCwd, mode: 'bypassPermissions', autoRun: true });
});

test('ID が無いか置き換わっていなければ、一番新しいセッションを使う', (t) => {
  const s = setup(t);
  s.write(MAIN, [{ cwd: s.cwd, permissionMode: 'default' }]);
  fs.utimesSync(path.join(s.dir, `${MAIN}.jsonl`), new Date(1000), new Date(1000));
  s.write(OTHER, [{ cwd: s.cwd }]);
  assert.equal(resolveMainSession(s.base, undefined, s.cwd).id, OTHER);
  assert.equal(resolveMainSession(s.base, '${CLAUDE_SESSION_ID}', s.cwd).id, OTHER);
});

test('記録が無ければ、渡された cwd で権限モードは分からない', (t) => {
  const s = setup(t);
  fs.rmSync(s.dir, { recursive: true });
  assert.deepEqual(resolveMainSession(s.base, MAIN, s.cwd), { id: MAIN, spawnCwd: s.cwd, mode: null, autoRun: false });
});

test('分岐で作った記録だけを消し、メインと UUID でない ID は消さない', (t) => {
  const s = setup(t);
  s.write(MAIN, [{ cwd: s.cwd }]);
  s.write(FORK, [{ cwd: s.cwd }]);
  fs.mkdirSync(path.join(s.dir, FORK));
  s.write(OTHER, [{ cwd: s.cwd }]);
  const f = new ForkedSessions({ base: s.base, workDir: s.work, mainId: MAIN, spawnCwd: s.cwd });
  f.record(FORK);
  f.record(MAIN);
  f.record('../../etc');
  f.record(FORK);
  assert.equal(fs.readFileSync(path.join(s.work, SESSIONS_FILE), 'utf8'), `${FORK}\n`);
  fs.appendFileSync(path.join(s.work, SESSIONS_FILE), `${MAIN}\nnot-a-uuid\n`);
  assert.deepEqual(f.deleteAll(), [FORK]);
  assert.equal(fs.existsSync(path.join(s.dir, `${FORK}.jsonl`)), false);
  assert.equal(fs.existsSync(path.join(s.dir, FORK)), false);
  assert.equal(fs.existsSync(path.join(s.dir, `${MAIN}.jsonl`)), true);
  assert.equal(fs.existsSync(path.join(s.dir, `${OTHER}.jsonl`)), true);
});

test('cwd が分からない片付けでは、sessions.txt の ID をすべてのプロジェクトから探して消す', (t) => {
  const s = setup(t);
  s.write(FORK, [{}]);
  fs.writeFileSync(path.join(s.work, SESSIONS_FILE), `${FORK}\n`);
  const f = new ForkedSessions({ base: s.base, workDir: s.work, mainId: null, spawnCwd: null });
  assert.deepEqual(f.deleteAll(), [FORK]);
  assert.equal(fs.existsSync(path.join(s.dir, `${FORK}.jsonl`)), false);
});

// macOS の一時フォルダ（/var → /private/var）と同じ形を、リンクで作る。claude は実体のパスのスラッグに記録を置く
function linked(t: { after: (fn: () => void) => void }) {
  const s = setup(t);
  const realCwd = path.join(s.root, 'real-proj');
  fs.mkdirSync(realCwd);
  const link = path.join(s.root, 'link-proj');
  fs.symlinkSync(realCwd, link);
  const realDir = path.join(s.base, slugOf(fs.realpathSync(realCwd)));
  fs.mkdirSync(realDir, { recursive: true });
  return { ...s, link, realCwd: fs.realpathSync(realCwd), realDir };
}

test('渡された cwd がリンクでも、実体のパスのスラッグから一番新しいセッションを見つける', (t) => {
  const s = linked(t);
  fs.writeFileSync(path.join(s.realDir, `${MAIN}.jsonl`), `${JSON.stringify({ cwd: s.realCwd })}\n`);
  assert.deepEqual(slugsOf(s.link), [slugOf(s.link), slugOf(s.realCwd)]);
  assert.deepEqual(slugsOf(path.join(s.root, 'none')), [slugOf(path.join(s.root, 'none'))]);
  assert.deepEqual(resolveMainSession(s.base, undefined, s.link), { id: MAIN, spawnCwd: s.realCwd, mode: null, autoRun: false });
});

test('分身の cwd がリンクでも、実体のパスのスラッグにある分岐の記録を消す', (t) => {
  const s = linked(t);
  fs.writeFileSync(path.join(s.realDir, `${FORK}.jsonl`), '{}\n');
  fs.mkdirSync(path.join(s.realDir, FORK));
  const f = new ForkedSessions({ base: s.base, workDir: s.work, mainId: MAIN, spawnCwd: s.link });
  f.record(FORK);
  assert.deepEqual(f.deleteAll(), [FORK]);
  assert.equal(fs.existsSync(path.join(s.realDir, `${FORK}.jsonl`)), false);
  assert.equal(fs.existsSync(path.join(s.realDir, FORK)), false);
});

test('cwd の最初の行が先頭から 8KB より先にあっても読む（-p の大きな最初の質問）', (t) => {
  const s = setup(t);
  const realCwd = path.join(s.root, 'real');
  s.write(MAIN, [{ type: 'session-owner' }, { type: 'queue-operation', content: 'あ'.repeat(20_000) }, { type: 'user', cwd: realCwd }]);
  assert.equal(resolveMainSession(s.base, MAIN, s.cwd).spawnCwd, realCwd);
});

test('改行で終わらない1行だけの記録からも cwd を読む', (t) => {
  const s = setup(t);
  const realCwd = path.join(s.root, 'real');
  fs.writeFileSync(path.join(s.dir, `${MAIN}.jsonl`), JSON.stringify({ cwd: realCwd }));
  assert.equal(resolveMainSession(s.base, MAIN, s.cwd).spawnCwd, realCwd);
});

test('権限モードは末尾から読み、かたまりの境目をまたぐ行と大きな行のあとでも、最後の値を返す', (t) => {
  const s = setup(t);
  const big = 'い'.repeat(70_000); // 1行で 64KB のかたまりを超える
  s.write(MAIN, [
    { cwd: s.cwd, permissionMode: 'plan' },
    { type: 'user', content: big },
    { permissionMode: 'default' },
    { type: 'assistant', content: big },
    { type: 'x', note: 'permissionMode という語だけを含む行' },
    { type: 'user', content: 'う'.repeat(30_000) },
  ]);
  assert.equal(resolveMainSession(s.base, MAIN, s.cwd).mode, 'default');
  // 改行で終わらない最後の行
  fs.writeFileSync(path.join(s.dir, `${MAIN}.jsonl`), `${JSON.stringify({ permissionMode: 'default' })}\n${JSON.stringify({ permissionMode: 'bypassPermissions', pad: big })}`);
  assert.equal(resolveMainSession(s.base, MAIN, s.cwd).mode, 'bypassPermissions');
  // 壊れた行は飛ばす
  fs.writeFileSync(path.join(s.dir, `${MAIN}.jsonl`), `${JSON.stringify({ permissionMode: 'acceptEdits' })}\n{"permissionMode": "plan"\n`);
  assert.equal(resolveMainSession(s.base, MAIN, s.cwd).mode, 'acceptEdits');
  fs.writeFileSync(path.join(s.dir, `${MAIN}.jsonl`), '');
  assert.equal(resolveMainSession(s.base, MAIN, s.cwd).mode, null);
});
