// README のデモの GIF を撮る（npm run demo）。費用はかからない。
// dist/server.mjs を一時フォルダで起動し、claude は偽のもの（dev/fake-claude.mts）を使う。
// playwright で画面を操作して録画し、ffmpeg で GIF にする。ffmpeg は撮る人の手元にだけ要る。
//   npm run demo                         docs/media/demo.gif を書き換える
//   npm run demo -- --out /tmp/demo.gif  書き出し先を替える
// 画面の部品を変えて動かなくなったら、test/e2e/screen.test.ts のセレクタに合わせて直す。
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'plugin/skills/unpack/dist/server.mjs');
const FAKE = path.join(ROOT, 'dev/fake-claude.mts');
const FIXTURE = path.join(ROOT, 'dev/fixtures/sample-demo.md');
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
const OUT = path.resolve(outAt >= 0 && argv[outAt + 1] ? argv[outAt + 1] : path.join(ROOT, 'docs/media/demo.gif'));

// 録画の大きさと、GIF の幅・コマ数・色数。画面は白と灰色が多いので、64色でも文字とグラフは崩れない（2026-12-03 に見比べた）
const VIEW = { width: 1280, height: 800 };
const GIF_WIDTH = 960;
const GIF_FPS = 10;
const GIF_COLORS = 64;

if (!existsSync(SERVER)) throw new Error('npm run build を先に実行してください');
if (spawnSync('ffmpeg', ['-version']).status !== 0) throw new Error('ffmpeg が見つかりません（macOS なら brew install ffmpeg）');

const TMP = mkdtempSync(path.join(tmpdir(), 'unpack-demo-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(f: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error('待ちきれませんでした');
    await sleep(50);
  }
}

// 分身の作業場所になる、空のリポジトリ
function makeRepo(): string {
  const repo = path.join(TMP, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  return repo;
}

function serve(repo: string): Promise<{ url: string; proc: ChildProcess }> {
  const work = path.join(TMP, 'work');
  const conf = path.join(TMP, 'conf');
  const mainId = randomUUID();
  const dir = path.join(conf, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(work);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${mainId}.jsonl`), `${JSON.stringify({ cwd: repo, permissionMode: 'default' })}\n`);
  writeFileSync(path.join(work, 'main.md'), readFileSync(FIXTURE));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: conf, UNPACK_CLAUDE_BIN: FAKE, UNPACK_FAKE_DELAY_MS: '120' };
  const proc = spawn(process.execPath, [SERVER, '--dir', work, '--session', mainId, '--cwd', repo, '--port', '0', '--no-open'], { stdio: 'ignore', env });
  const urlTxt = path.join(work, 'url.txt');
  return waitFor(() => (existsSync(urlTxt) ? readFileSync(urlTxt, 'utf8').trim() : null)).then((url) => ({ url, proc }));
}

// 録画にはマウスの矢印が映らないので、画面に偽の矢印と、押した所の波紋を描く
const CURSOR = `(() => {
  const css = '#demo-cursor{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px)}'
    + '.demo-ripple{position:fixed;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;background:rgba(234,88,12,.35);z-index:2147483646;pointer-events:none;animation:demo-ripple .5s ease-out forwards}'
    + '@keyframes demo-ripple{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}';
  const svg = '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2 L3 18 L7.5 13.8 L10.5 20 L13 18.8 L10.1 12.8 L16 12.6 Z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const c = document.createElement('div');
    c.id = 'demo-cursor';
    c.innerHTML = svg;
    document.body.append(c);
    addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)'; }, true);
    addEventListener('mousedown', (e) => {
      const r = document.createElement('div');
      r.className = 'demo-ripple';
      r.style.left = e.clientX + 'px';
      r.style.top = e.clientY + 'px';
      document.body.append(r);
      setTimeout(() => r.remove(), 600);
    }, true);
  });
})();`;

let mouse = { x: VIEW.width / 2, y: VIEW.height / 2 };

// 人の手の速さで矢印を動かす
async function moveTo(page: Page, x: number, y: number, ms = 450) {
  const steps = Math.max(8, Math.round(ms / 16));
  const from = mouse;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(from.x + (x - from.x) * e, from.y + (y - from.y) * e);
    await sleep(ms / steps);
  }
  mouse = { x, y };
}

async function click(page: Page, selector: string) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: 'visible', timeout: 20_000 });
  await el.scrollIntoViewIfNeeded();
  const b = (await el.boundingBox())!;
  await moveTo(page, b.x + b.width / 2, b.y + b.height / 2);
  await sleep(150);
  await page.mouse.down();
  await page.mouse.up();
}

// 読む欄の中の text をなぞって選ぶ
async function dragSelect(page: Page, text: string) {
  const r = await page.evaluate((t) => {
    const walker = document.createTreeWalker(document.querySelector('#tc-body')!, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + t.length);
      const rects = [...range.getClientRects()];
      const a = rects[0];
      const z = rects[rects.length - 1];
      return { x0: a.left + 1, y0: a.top + a.height / 2, x1: z.right - 1, y1: z.top + z.height / 2 };
    }
    return null;
  }, text);
  if (!r) throw new Error(`本文に見つかりません: ${text}`);
  await moveTo(page, r.x0, r.y0);
  await page.mouse.down();
  await moveTo(page, r.x1, r.y1, 900);
  await page.mouse.up();
}

async function smoothScroll(page: Page, selector: string) {
  await page.locator(selector).first().evaluate((e) => e.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(700);
}

const repo = makeRepo();
const { url, proc } = await serve(repo);
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VIEW, recordVideo: { dir: path.join(TMP, 'video'), size: VIEW } });
await context.addInitScript(CURSOR);
const page = await context.newPage();
const t0 = Date.now();
await page.goto(url);
await page.waitForSelector('#tc-title');
await page.waitForLoadState('networkidle');
await page.mouse.move(mouse.x, mouse.y);
await sleep(300);
const start = (Date.now() - t0) / 1000;

try {
  // 1. 本筋をカードで読む
  await sleep(1800);
  await click(page, '.topic-item:has(.ti-title:text-is("根拠"))');
  await sleep(1800);

  // 2. 文をなぞって選び、データで確かめる
  await dragSelect(page, '日別に見ると12日と13日が突出していて、この2日間だけで290万円を売り上げています。');
  await page.waitForSelector('#sel-menu');
  await sleep(700);
  await click(page, '#sel-menu button[data-action="data"]');
  await page.waitForSelector('.chat-item.unread', { timeout: 20_000 });
  await sleep(600);
  await click(page, '.chat-item.unread');

  // 3. 提案された SQL を承認して実行し、表とグラフを見る
  await page.waitForSelector('.btn-run');
  await sleep(1500);
  await click(page, '.btn-run');
  await page.waitForSelector('.chart-box svg .mark-symbol path', { timeout: 20_000 });
  await sleep(800);
  await smoothScroll(page, '.chart-box');
  await sleep(2200);

  // 4. 結論を残して本筋へ戻る
  await click(page, '#card-verdict .vd-type.v-fix');
  await sleep(300);
  await click(page, '#cv-text');
  await page.keyboard.type('他店舗も伸びている。イベントだけでは説明できない', { delay: 55 });
  await sleep(900);
  await click(page, '.crumbs button:has-text("本筋")');
  await sleep(2200);

  // 5. 結論を Claude Code に送る
  await click(page, '#btn-submit');
  await page.waitForSelector('#submit-modal');
  await sleep(600);
  await click(page, '.sm-preview summary');
  await sleep(2500);
  await click(page, '#submit-modal button:has-text("Claude に送る")');
  await page.waitForSelector('#done');
  await sleep(2000);
} finally {
  await context.close();
  await browser.close();
  if (proc.exitCode === null) proc.kill('SIGTERM');
}

const video = await page.video()!.path();
const filter = `fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${GIF_COLORS}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
mkdirSync(path.dirname(OUT), { recursive: true });
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', start.toFixed(2), '-i', video, '-vf', filter, '-loop', '0', OUT], { stdio: 'inherit' });
console.log(`書き出しました: ${path.relative(ROOT, OUT)}（${(statSync(OUT).size / 1024 / 1024).toFixed(1)} MB）`);
console.log(`録画の元: ${video}`);
