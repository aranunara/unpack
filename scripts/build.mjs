// plugin/skills/unpack/dist を作る（docs/rewrite/design.md の 2.1、6.1）。
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'plugin/skills/unpack/dist');
const WEB = path.join(DIST, 'web');

// 利用者の実行に要るのは Node 18 以上だけ。画面も Node 18 と同じ頃のブラウザに合わせる（6.1）
const SERVER_TARGET = 'node18';
const WEB_TARGET = ['chrome100', 'edge100', 'firefox100', 'safari15.4'];

// ハッシュ付きの古いファイルを残さないため、毎回作り直す
await rm(DIST, { recursive: true, force: true });
await mkdir(WEB, { recursive: true });

const server = await build({
  entryPoints: [path.join(ROOT, 'src/server/main.ts')],
  outfile: path.join(DIST, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: SERVER_TARGET,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

const web = await build({
  entryPoints: { app: path.join(ROOT, 'src/web/main.tsx') },
  outdir: WEB,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: WEB_TARGET,
  jsx: 'automatic',
  jsxImportSource: 'preact',
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  assetNames: '[name]-[hash]',
  minify: true,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

const outputs = Object.entries(web.metafile.outputs);
const appEntry = outputs.find(([, o]) => o.entryPoint && o.entryPoint.endsWith('src/web/main.tsx'));
if (!appEntry) throw new Error('画面の入口の出力が見つかりません');
const rel = (p) => path.relative(WEB, path.resolve(ROOT, p)).split(path.sep).join('/');
const appJs = rel(appEntry[0]);
const appCss = appEntry[1].cssBundle ? rel(appEntry[1].cssBundle) : null;

await copyFile(path.join(ROOT, 'src/web/favicon.svg'), path.join(WEB, 'favicon.svg'));
await writeFile(
  path.join(WEB, 'index.html'),
  [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>unpack</title>',
    '<link rel="icon" href="favicon.svg" type="image/svg+xml">',
    ...(appCss ? [`<link rel="stylesheet" href="${appCss}">`] : []),
    `<script type="module" src="${appJs}"></script>`,
    '</head>',
    '<body>',
    '<div id="app"></div>',
    '</body>',
    '</html>',
    '',
  ].join('\n'),
);

await writeFile(path.join(DIST, 'THIRD_PARTY_LICENSES.txt'), await thirdPartyLicenses([server.metafile, web.metafile]));

// 束ねたパッケージのライセンスを1つのファイルにまとめる（legalComments は外しているため）
async function thirdPartyLicenses(metafiles) {
  const roots = new Set();
  for (const m of metafiles) {
    for (const input of Object.keys(m.inputs)) {
      const parts = input.split('/');
      const i = parts.lastIndexOf('node_modules');
      if (i < 0) continue;
      const n = parts[i + 1]?.startsWith('@') ? 2 : 1;
      roots.add(parts.slice(0, i + 1 + n).join('/'));
    }
  }
  const sections = [];
  for (const dir of [...roots].sort()) {
    const abs = path.join(ROOT, dir);
    const pkg = JSON.parse(await readFile(path.join(abs, 'package.json'), 'utf8'));
    const file = (await readdir(abs)).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    const text = file ? (await readFile(path.join(abs, file), 'utf8')).trim() : `License: ${pkg.license ?? '不明'}`;
    sections.push(`${pkg.name}@${pkg.version}\n\n${text}`);
  }
  return sections.length ? `${sections.join(`\n\n${'-'.repeat(72)}\n\n`)}\n` : '束ねたパッケージはありません。\n';
}
