import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { splitTopics } from '../../../src/web/doc/split.ts';

// SKILL.md の diff の項のコマンドを、書いてあるとおりに取り出して動かす
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const skill = fs.readFileSync(path.join(root, 'plugin', 'skills', 'unpack', 'SKILL.md'), 'utf8');
const blocks = [...skill.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1].trim());
const pick = (mark: string) => {
  const b = blocks.find((x) => x.includes(mark));
  assert.ok(b, `SKILL.md に ${mark} を含むコマンドがありません`);
  return b;
};

// 開発する人の git の設定と、git のフックから渡る GIT_ の変数は読まない
const CLEAN: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

// 差分の形を変える、使う人の側の設定
const HOSTILE: [string, string][] = [
  ['core.quotePath', 'true'],
  ['color.ui', 'always'],
  ['diff.noprefix', 'true'],
  ['diff.mnemonicPrefix', 'true'],
  ['diff.relative', 'true'],
  ['diff.external', 'false'],
];
const hostileEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...CLEAN, GIT_CONFIG_COUNT: String(HOSTILE.length) };
  HOSTILE.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
};

function tmp(t: { after: (fn: () => void) => void }, prefix: string) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function repo(t: { after: (fn: () => void) => void }) {
  const dir = tmp(t, 'unpack-skill-diff-');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, env: CLEAN, encoding: 'utf8' }).trim();
  const write = (f: string, s: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  write('日本語.md', 'one\n');
  write('src/a.ts', 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  return { dir, git, write };
}

// <DIR> と <ブランチ> を置き換えて bash で動かし、書き出した main.md を返す。
// Claude Code の Bash ツールと同じく `&&` の左で動かすので、set -e は効かない
function run(t: { after: (fn: () => void) => void }, block: string, cwd: string, branch = 'main', env = hostileEnv()) {
  const out = tmp(t, 'unpack-skill-out-');
  const cmd = block.replaceAll('<DIR>', out).replaceAll('<ブランチ>', branch);
  execFileSync('bash', ['-c', 'eval "$1" && :', 'unpack', cmd], { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
  return fs.readFileSync(path.join(out, 'main.md'), 'utf8');
}

// bash は動き、中のコマンドが失敗したこと（bash が無いときの 127 などと区別する）
const commandFailed = (e: unknown) => {
  const status = (e as { status?: unknown }).status;
  return typeof status === 'number' && status !== 0 && status !== 127;
};

test('未コミットの変更：使う人の git の設定に関わらず、ファイルごとのカードに分かれる', (t) => {
  const r = repo(t);
  r.write('日本語.md', 'two\n');
  r.write('src/a.ts', 'two\n');
  const md = run(t, pick("'<!-- source: base=HEAD -->'"), path.join(r.dir, 'src'));
  assert.ok(md.startsWith('<!-- source: base=HEAD -->\n'), md);
  assert.ok(!md.includes('\x1b'), '色のエスケープが混ざっています');
  assert.deepEqual(
    splitTopics(md).topics.map((x) => x.title),
    ['src/a.ts', '日本語.md'],
  );
});

test('ブランチとの差分：使う人の git の設定に関わらず、ファイルごとのカードに分かれる', (t) => {
  const r = repo(t);
  const base = r.git('rev-parse', 'HEAD');
  r.git('switch', '-q', '-c', 'feature');
  r.write('日本語.md', 'two\n');
  r.write('src/a.ts', 'two\n');
  r.git('commit', '-qam', 'second');
  const head = r.git('rev-parse', 'HEAD');
  const md = run(t, pick('<ブランチ>...HEAD'), path.join(r.dir, 'src'));
  assert.ok(md.startsWith(`<!-- source: base=${base} head=${head} -->\n`), md);
  assert.ok(!md.includes('\x1b'), '色のエスケープが混ざっています');
  assert.deepEqual(
    splitTopics(md).topics.map((x) => x.title),
    ['src/a.ts', '日本語.md'],
  );
});

test('git の管理外や、まだコミットが無いリポジトリでは、コマンドが失敗する', (t) => {
  const block = pick("'<!-- source: base=HEAD -->'");
  const nogit = tmp(t, 'unpack-skill-nogit-');
  const outside = { ...hostileEnv(), GIT_CEILING_DIRECTORIES: path.dirname(nogit) };
  assert.throws(() => run(t, block, nogit, 'main', outside), commandFailed);
  const empty = tmp(t, 'unpack-skill-empty-');
  execFileSync('git', ['init', '-q'], { cwd: empty, env: CLEAN });
  assert.throws(() => run(t, block, empty), commandFailed);
});

test("記号を含むブランチ名（#、'、&）でも、ブランチとの差分を書き出せる", (t) => {
  const r = repo(t);
  const name = "topic/#1-it's&co";
  r.git('branch', name);
  r.write('src/a.ts', 'two\n');
  r.git('commit', '-qam', 'second');
  const md = run(t, pick('<ブランチ>...HEAD'), r.dir, name);
  assert.deepEqual(
    splitTopics(md).topics.map((x) => x.title),
    ['src/a.ts'],
  );
});

test('無いブランチ名では、コマンドが失敗する', (t) => {
  const r = repo(t);
  assert.throws(() => run(t, pick('<ブランチ>...HEAD'), r.dir, 'nope'), commandFailed);
});
