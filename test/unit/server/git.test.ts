import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Git, type ToolRunner, execRunner, pickFileDiff, safeRelPath } from '../../../src/server/git.ts';

function repo(t: { after: (fn: () => void) => void }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-git-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const base = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  git('commit', '-qam', 'second');
  const head = git('rev-parse', 'HEAD');
  return { dir, base, head };
}

// gh を本当に呼ばない
function spy(inner: ToolRunner, gh: { ok: boolean; out: string; err?: string }) {
  const calls: string[][] = [];
  const run: ToolRunner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') return { ok: gh.ok, out: gh.out, err: gh.err ?? '' };
    return inner(cmd, args);
  };
  return { run, calls };
}

test('パスの形を検査する', () => {
  for (const p of ['src/a.ts', 'a.txt', 'dir/.hidden']) assert.equal(safeRelPath(p), true, p);
  for (const p of ['', '/etc/passwd', '../x', 'a/../../x', '-rf', 'a\0b', 'x'.repeat(501), 3]) assert.equal(safeRelPath(p), false, String(p));
});

test('手元の差分を git で取る', async (t) => {
  const r = repo(t);
  const g = new Git(execRunner(r.dir));
  const d = await g.fileDiff({ file: 'a.txt', base: r.base, head: r.head });
  assert.ok(d.ok);
  assert.match(d.diff, /^-one$/m);
  assert.match(d.diff, /^\+two$/m);
  assert.equal(d.via, `git diff ${r.base}...${r.head}（手元）`);
  assert.equal(await g.repoRoot(), r.dir);
});

test('形の不正な値は git に渡さない', async () => {
  const calls: string[][] = [];
  const g = new Git(async (cmd, args) => (calls.push([cmd, ...args]), { ok: true, out: '', err: '' }));
  assert.deepEqual(await g.fileDiff({ file: '../x' }), { ok: false, error: 'ファイルのパスが不正です。' });
  assert.equal((await g.fileDiff({ file: 'a', base: '--output=x' })).ok, false);
  assert.equal((await g.fileDiff({ file: 'a', pr: '1;rm' })).ok, false);
  assert.equal((await g.fileDiff({ file: 'a', repo: 'a/b/c' })).ok, false);
  assert.deepEqual(calls, []);
});

test('手元にコミットが無ければ gh pr diff から、そのファイルの分だけを取る', async (t) => {
  const r = repo(t);
  const all = 'diff --git a/x.txt b/x.txt\n+x\ndiff --git a/a.txt b/a.txt\n+a\n';
  const s = spy(execRunner(r.dir), { ok: true, out: all });
  const d = await new Git(s.run).fileDiff({ file: 'a.txt', head: 'f'.repeat(40), pr: '12', repo: 'o/r' });
  assert.deepEqual(d, { ok: true, diff: 'diff --git a/a.txt b/a.txt\n+a\n', via: 'gh pr diff 12' });
  assert.deepEqual(s.calls.at(-1), ['gh', 'pr', 'diff', '12', '--color', 'never', '--repo', 'o/r']);
});

test('手元にも PR の指定も無ければ、fetch を促す', async (t) => {
  const r = repo(t);
  const d = await new Git(execRunner(r.dir)).fileDiff({ file: 'a.txt', head: 'f'.repeat(40) });
  assert.equal(d.ok, false);
  assert.match(!d.ok ? d.error : '', /git fetch/);
});

test('head が GitHub にあるかは、リモートのブランチ、次に gh で調べる', async (t) => {
  const r = repo(t);
  const md = (head: string, repo = '') => `<!-- source: head=${head}${repo ? ` repo=${repo}` : ''} -->\n# x`;
  // リモートのブランチに無く、repo も無い
  assert.equal(await new Git(execRunner(r.dir)).headOnRemote(md(r.head)), false);
  const yes = spy(execRunner(r.dir), { ok: true, out: 'sha' });
  assert.equal(await new Git(yes.run).headOnRemote(md(r.head, 'o/r')), true);
  const no = spy(execRunner(r.dir), { ok: false, out: '' });
  assert.equal(await new Git(no.run).headOnRemote(md(r.head, 'o/r')), false);
  assert.equal(await new Git(execRunner(r.dir)).headOnRemote('# 取得元なし'), null);
  assert.equal(await new Git(execRunner(r.dir)).headOnRemote(md('-bad')), null);
});

test('pickFileDiff は b/ の名前が一致する部分だけを返す', () => {
  assert.equal(pickFileDiff('diff --git a/ab.txt b/ab.txt\n+1\n', 'b.txt'), '');
});
