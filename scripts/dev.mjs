// npm run dev（docs/rewrite/design.md の 6.1）。画面とサーバーを監視して束ね直し、一時フォルダのサーバーを起動する。
// 画面を束ね直したら、開いている画面を読み込み直す（index.html の中身が変わったかを見る）。
// claude は偽のもの（dev/fake-claude.mts）を使い、記録の場所（CLAUDE_CONFIG_DIR）も一時フォルダに向ける。
//   npm run dev -- --fixture dev/fixtures/sample-figures.md [--overview dev/fixtures/sample-stickies.json] [--bypass] [--no-open]
//   --bypass はメインの権限モードを bypassPermissions にする（答えの中の SQL をそのまま実行する）
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { context } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const fixture = path.resolve(ROOT, arg('fixture', 'dev/fixtures/sample-main.md'));
const overview = arg('overview', '');
const noOpen = argv.includes('--no-open');
const bypass = argv.includes('--bypass');

const work = mkdtempSync(path.join(tmpdir(), 'unpack-dev-'));
const out = mkdtempSync(path.join(tmpdir(), 'unpack-dev-build-'));
const web = path.join(out, 'web');
copyFileSync(fixture, path.join(work, 'main.md'));
if (overview) copyFileSync(path.resolve(ROOT, overview), path.join(work, 'overview.json'));
copyFileSync(path.join(ROOT, 'src/web/favicon.svg'), path.join(out, 'favicon.svg'));

const cwd = process.cwd();
const conf = mkdtempSync(path.join(tmpdir(), 'unpack-dev-conf-'));
const mainId = randomUUID();
const sessionDir = path.join(conf, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
mkdirSync(sessionDir, { recursive: true });
writeFileSync(path.join(sessionDir, `${mainId}.jsonl`), `${JSON.stringify({ sessionId: mainId, cwd, permissionMode: bypass ? 'bypassPermissions' : 'default' })}\n`);
const serverEnv = {
  ...process.env,
  CLAUDE_CONFIG_DIR: conf,
  UNPACK_CLAUDE_BIN: path.join(ROOT, 'dev/fake-claude.mts'),
  UNPACK_FAKE_DELAY_MS: process.env.UNPACK_FAKE_DELAY_MS || '150',
};

const RELOAD = `<script>(()=>{let first=null;setInterval(async()=>{try{const t=await (await fetch('index.html',{cache:'no-store'})).text();if(first===null)first=t;else if(t!==first)location.reload();}catch{}},1000);})();</script>`;

const indexPlugin = {
  name: 'index-html',
  setup(b) {
    b.onEnd((r) => {
      if (r.errors.length || !r.metafile) return;
      const outputs = Object.entries(r.metafile.outputs);
      const app = outputs.find(([, o]) => o.entryPoint && o.entryPoint.endsWith('src/web/main.tsx'));
      if (!app) return;
      const rel = (p) => path.relative(web, path.resolve(ROOT, p)).split(path.sep).join('/');
      const css = app[1].cssBundle ? `<link rel="stylesheet" href="${rel(app[1].cssBundle)}">` : '';
      writeFileSync(
        path.join(web, 'index.html'),
        `<!doctype html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>unpack</title>\n<link rel="icon" href="favicon.svg" type="image/svg+xml">\n${css}\n<script type="module" src="${rel(app[0])}"></script>\n${RELOAD}\n</head>\n<body>\n<div id="app"></div>\n</body>\n</html>\n`,
      );
      copyFileSync(path.join(out, 'favicon.svg'), path.join(web, 'favicon.svg'));
      console.log(`画面を束ねました（${new Date().toLocaleTimeString('ja-JP')}）`);
    });
  },
};

let server = null;
let port = 0;
// 前のサーバーが claude を止めてポートを空けるまで待ってから起動する
const stopServer = () =>
  new Promise((resolve) => {
    if (!server || server.exitCode !== null) return resolve();
    server.once('exit', resolve);
    server.kill('SIGTERM');
  });

async function startServer() {
  await stopServer();
  const args = [path.join(out, 'server.mjs'), '--dir', work, '--session', mainId, '--cwd', cwd, '--port', String(port)];
  if (noOpen || port) args.push('--no-open');
  server = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], env: serverEnv });
  server.stdout.on('data', (d) => {
    process.stdout.write(d);
    const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(String(d));
    if (m) port = Number(m[1]);
  });
}

const serverPlugin = {
  name: 'restart',
  setup(b) {
    b.onEnd((r) => {
      if (!r.errors.length) return startServer();
    });
  },
};

const webCtx = await context({
  entryPoints: { app: path.join(ROOT, 'src/web/main.tsx') },
  outdir: web,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  sourcemap: 'inline',
  metafile: true,
  logLevel: 'warning',
  plugins: [indexPlugin],
});
const serverCtx = await context({
  entryPoints: [path.join(ROOT, 'src/server/main.ts')],
  outfile: path.join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'warning',
  plugins: [serverPlugin],
});
await webCtx.watch();
await serverCtx.watch();
console.log(`本筋: ${path.relative(ROOT, fixture)}　作業フォルダ: ${work}　記録の場所: ${conf}`);

const stop = async () => {
  await stopServer();
  await webCtx.dispose();
  await serverCtx.dispose();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
