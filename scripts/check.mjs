// npm run check（docs/rewrite/design.md の 6.1）。コミットの前と CI で実行する。
// 型・単体・ビルド・dist がソースと合っているか・プラグインの検査を順に行い、1つでも落ちたら 1 で終わる。
//   npm run check -- --no-validate   claude plugin validate を飛ばす（CI。claude が無いときも飛ばして知らせる）
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'plugin/skills/unpack/dist');
const noValidate = process.argv.includes('--no-validate');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const results = [];

function run(label, cmd, args) {
  console.log(`\n▶ ${label}: ${[cmd, ...args].join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  const ok = r.status === 0;
  results.push({ label, ok, note: ok ? '' : r.error ? r.error.message : `終了コード ${r.status}` });
  return ok;
}

// dist のファイルごとの中身のハッシュ。ビルドの前後で比べる（ハッシュ付きの名前が増えた・消えたも拾う）
function snapshot() {
  const out = new Map();
  if (!existsSync(DIST)) return out;
  for (const f of readdirSync(DIST, { recursive: true })) {
    const abs = path.join(DIST, String(f));
    try {
      out.set(String(f), createHash('sha256').update(readFileSync(abs)).digest('hex'));
    } catch {
      // フォルダは読まない
    }
  }
  return out;
}

run('型', npm, ['run', '--silent', 'typecheck']);
run('単体', npm, ['test', '--silent']);

const before = snapshot();
if (run('ビルド', npm, ['run', '--silent', 'build'])) {
  const after = snapshot();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f)).sort();
  const ok = changed.length === 0;
  results.push({ label: 'dist の差分なし', ok, note: ok ? '' : `ソースと合っていませんでした。作り直したのでコミットしてください: ${changed.join(', ')}` });
  if (!ok) console.log(`\n✖ dist がソースと合っていません: ${changed.join(', ')}`);
}

if (noValidate) {
  results.push({ label: 'claude plugin validate', ok: true, note: '飛ばしました（--no-validate）' });
} else if (spawnSync('claude', ['--version'], { stdio: 'ignore' }).error) {
  results.push({ label: 'claude plugin validate', ok: true, note: '飛ばしました（claude が見つかりません）' });
} else {
  run('claude plugin validate .', 'claude', ['plugin', 'validate', '.']);
  run('claude plugin validate plugin', 'claude', ['plugin', 'validate', 'plugin']);
}

console.log('\n── まとめ');
for (const r of results) console.log(`${r.ok ? '✔' : '✖'} ${r.label}${r.note ? `（${r.note}）` : ''}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
