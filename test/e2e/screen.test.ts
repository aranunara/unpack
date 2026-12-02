// 画面の e2e（docs/rewrite/design.md の 6.3 のうち、claude を呼ばずに確かめられる所）。
// dist/server.mjs を一時リポジトリで起動し、claude は偽のもの（dev/fake-claude.mts）を使う。
// 記録の場所（CLAUDE_CONFIG_DIR）は一時フォルダに向け、本物の claude と記録には触れない。
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER = path.join(ROOT, 'plugin/skills/unpack/dist/server.mjs');
const FAKE = path.join(ROOT, 'dev/fake-claude.mts');

let browser: Browser;
const servers: ChildProcess[] = [];
let work: string;
let url: string;
let failingUrl: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
}

// 発注点の倍率を 1.1 から 1.2 に変えた、2つのコミットのリポジトリ
function makeRepo(): { repo: string; base: string; head: string } {
  const repo = mkdtempSync(path.join(tmpdir(), 'unpack-e2e-repo-'));
  git(repo, 'init', '-q');
  mkdirSync(path.join(repo, 'src'));
  const file = (k: string) => `export function reorderPoint(daily, leadDays) {\n  const base = daily * leadDays;\n  return Math.ceil(base * ${k});\n}\n`;
  writeFileSync(path.join(repo, 'src/reorder.js'), file('1.1'));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  const base = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(repo, 'src/reorder.js'), file('1.2'));
  git(repo, 'commit', '-q', '-am', 'second');
  return { repo, base, head: git(repo, 'rev-parse', 'HEAD') };
}

async function waitFor<T>(f: () => T | null | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error('待ちきれませんでした');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function serve(repo: string, md: string, extra: Record<string, string> = {}): Promise<{ work: string; url: string }> {
  const work = mkdtempSync(path.join(tmpdir(), 'unpack-e2e-'));
  const conf = mkdtempSync(path.join(tmpdir(), 'unpack-e2e-conf-'));
  const mainId = randomUUID();
  const dir = path.join(conf, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${mainId}.jsonl`), `${JSON.stringify({ cwd: repo, permissionMode: 'default' })}\n`);
  writeFileSync(path.join(work, 'main.md'), md);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: conf, UNPACK_CLAUDE_BIN: FAKE, UNPACK_FAKE_DELAY_MS: '150', ...extra };
  servers.push(spawn(process.execPath, [SERVER, '--dir', work, '--session', mainId, '--cwd', repo, '--port', '0', '--no-open'], { stdio: 'ignore', env }));
  const url = await waitFor(() => (existsSync(path.join(work, 'url.txt')) ? readFileSync(path.join(work, 'url.txt'), 'utf8').trim() : null));
  return { work, url };
}

async function open(query = '', base = url): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  (page as Page & { errors: string[] }).errors = errors;
  await page.goto(base + query);
  await page.waitForSelector('#tc-title');
  return page;
}

// 本文の最初の段落の頭の n 文字を選び、メニューを出す
async function selectText(page: Page, n: number) {
  await page.waitForLoadState('networkidle');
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

before(async () => {
  assert.ok(existsSync(SERVER), 'npm run build を先に実行してください');
  const { repo, base, head } = makeRepo();
  const md = readFileSync(path.join(ROOT, 'test/e2e/fixtures/screen.md'), 'utf8').replace('base=BASE head=HEAD', `base=${base} head=${head}`);
  ({ work, url } = await serve(repo, md));
  ({ url: failingUrl } = await serve(repo, md, { UNPACK_FAKE_FAIL: 'turn' }));
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  for (const s of servers) if (s.exitCode === null) s.kill('SIGTERM');
});

describe('画面', () => {
  it('本筋をカードで読み、j・k・用語のリンク・行の参照・補足・差分が動く', async () => {
    const page = await open();
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.equal(await page.locator('.topic-item').count(), 3);
    assert.match((await page.textContent('#tc-note')) ?? '', /欠品を避けるための余裕の倍率/);

    await page.click('.lineref');
    await page.waitForTimeout(600);
    assert.deepEqual(await page.$$eval('.ln.hl', (x) => x.map((e) => (e as HTMLElement).dataset.line)), ['2', '3']);

    await page.keyboard.press('j');
    assert.equal(await page.textContent('#tc-title'), '変えたこと');
    assert.equal(await page.textContent('mark.chg'), '余裕の倍率を 1.2 にしました。');
    // 押す前に動かしておく（読む欄が動くと、ポップオーバーは閉じる）
    await page.locator('.xref').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.click('.xref');
    assert.match((await page.textContent('#xref-pop')) ?? '', /1 \/ 3発注点の計算/);
    await page.click('#xref-pop .btn-primary');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    await page.click('.back-chip');
    assert.equal(await page.textContent('#tc-title'), '変えたこと');

    await page.click('.code-actions button:has-text("差分")');
    await page.waitForSelector('#dm-via:has-text("取得元")');
    assert.ok((await page.locator('#dm-body .ln.add').count()) >= 1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#diff-modal').count(), 0);

    await page.keyboard.press('k');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.deepEqual((page as Page & { errors: string[] }).errors, []);
    await page.close();
  });

  it('claude が失敗を返すと、失敗を出して聞き直せる', async () => {
    const page = await open('', failingUrl);
    await page.click('#quick .chip:has-text("要するに？")');
    await page.waitForSelector('.chat-item .ex-status:has-text("失敗")');
    await page.click('.chat-item');
    await page.waitForSelector('.msg.error');
    assert.match((await page.textContent('.msg.error')) ?? '', /偽の claude のエラーです/);
    assert.equal(await page.locator('button:has-text("もう一度聞く")').count(), 1);
    await page.click('button:has-text("保留して元の画面へ戻る")');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    await page.evaluate(() => sessionStorage.clear());
    await page.close();
  });

  it('文を選んで聞き、届く途中の文字を見て、結論を返す', async () => {
    const page = await open();
    await selectText(page, 10);
    await page.click('#sel-menu button[data-action="gist"]');
    assert.equal(await page.textContent('.pending'), 'Claude が考えています');
    await page.click('.chat-item');
    await page.waitForSelector('.md.streaming');
    await page.waitForSelector('.topic-item', { timeout: 20_000 });
    assert.match((await page.textContent('#ctx .ans-lead')) ?? '', /^結論：10月に売上が伸びたのは/);
    await page.click('#ctx button:has-text("分かったので戻る")');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.equal(await page.textContent('mark.q'), '発注点は、1日の平均');
    assert.equal(await page.locator('.q-badge.v-ok').count(), 1);
    assert.match((await page.textContent('.cost')) ?? '', /費用の目安 \$/);
    assert.equal(await page.textContent('.progress-text'), '結論 1 / 3');

    // 続けて聞いて、止める
    await page.click('#quick .chip:has-text("詳しく")');
    await page.click('.chat-stop');
    await page.waitForSelector('.chat-item .ex-status:has-text("失敗")');
    assert.deepEqual((page as Page & { errors: string[] }).errors, []);
    await page.close();
  });

  it('SQL を承認して実行し、表とグラフを出す', async () => {
    const page = await open();
    await selectText(page, 5);
    await page.click('#sel-menu button[data-action="data"]');
    await page.waitForSelector('.chat-item.unread');
    await page.click('.chat-item.unread');
    assert.equal(await page.textContent('.sql-head span'), '提案されたSQL（まだ実行していません）');
    await page.click('.btn-run');
    await page.waitForSelector('.sql-result .result-table');
    assert.equal(await page.locator('.result-table tbody tr').count(), 8);
    await page.waitForSelector('.chart-box svg', { timeout: 20_000 });
    assert.match((await page.textContent('.source-line')) ?? '', /承認して実行/);
    await page.close();
  });

  it('結論を送ると return.md に書かれ、完了の表示が出る', async () => {
    const page = await open();
    await page.fill('#cv-text', '発注点の出し方は分かった');
    await page.click('#btn-submit');
    await page.click('.sm-preview summary');
    assert.match((await page.textContent('#sm-preview-text')) ?? '', /【発注点の計算】発注点の出し方は分かった/);
    await page.click('#submit-modal button:has-text("Claude に送る")');
    await page.waitForSelector('#done');
    assert.equal(await page.textContent('#done h1'), '送りました');
    const sent = readFileSync(path.join(work, 'return.md'), 'utf8');
    assert.match(sent, /## 分かったこと\n- 【発注点の計算】発注点の出し方は分かった/);
    await page.close();
  });
});
