// 画面の e2e（docs/rewrite/design.md の 6.3「e2e で通す操作」）。
// dist/server.mjs を一時リポジトリで起動し、claude は偽のもの（dev/fake-claude.mts）を使う。
// 記録の場所（CLAUDE_CONFIG_DIR）は一時フォルダに向け、本物の claude と記録には触れない。
// 結論を送るとサーバーが終わるので、テストごとにサーバーを起動する。
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { MARKS } from '../../src/server/prompts.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER = path.join(ROOT, 'plugin/skills/unpack/dist/server.mjs');
const FAKE = path.join(ROOT, 'dev/fake-claude.mts');
const FIXTURES = path.join(ROOT, 'test/e2e/fixtures');
// macOS の一時フォルダは /var → /private/var のリンクなので、分身の cwd と記録の場所をそろえる
const TMP = realpathSync(tmpdir());

let browser: Browser;
const servers: ChildProcess[] = [];
let repo: string;
let screenMd: string;

interface Served {
  url: string;
  work: string;
  conf: string;
  log: string;
  mainId: string;
  proc: ChildProcess;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
}

// 発注点の倍率を 1.1 から 1.2 に変えた、2つのコミットのリポジトリ
function makeRepo(): { repo: string; base: string; head: string } {
  const repo = mkdtempSync(path.join(TMP, 'unpack-e2e-repo-'));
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

async function waitFor<T>(f: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error('待ちきれませんでした');
    await new Promise((r) => setTimeout(r, 50));
  }
}

// delay は偽の claude の文字の断片のあいだの待ち。届く途中を見るテストでは長くする
async function serve(opts: { md?: string; overview?: string; delay?: number; env?: Record<string, string> } = {}): Promise<Served> {
  const work = mkdtempSync(path.join(TMP, 'unpack-e2e-'));
  const conf = mkdtempSync(path.join(TMP, 'unpack-e2e-conf-'));
  const log = path.join(work, 'fake.log');
  const mainId = randomUUID();
  const dir = path.join(conf, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${mainId}.jsonl`), `${JSON.stringify({ cwd: repo, permissionMode: 'default' })}\n`);
  writeFileSync(path.join(work, 'main.md'), opts.md ?? screenMd);
  if (opts.overview) writeFileSync(path.join(work, 'overview.json'), readFileSync(path.join(FIXTURES, opts.overview)));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: conf, UNPACK_CLAUDE_BIN: FAKE, UNPACK_FAKE_LOG: log, UNPACK_FAKE_DELAY_MS: String(opts.delay ?? 100), ...opts.env };
  const proc = spawn(process.execPath, [SERVER, '--dir', work, '--session', mainId, '--cwd', repo, '--port', '0', '--no-open'], { stdio: ['ignore', 'ignore', openSync(path.join(work, 'server.err'), 'w')], env });
  servers.push(proc);
  const url = await waitFor(() => (existsSync(path.join(work, 'url.txt')) ? readFileSync(path.join(work, 'url.txt'), 'utf8').trim() : null));
  return { url, work, conf, log, mainId, proc };
}

type Turn = { kind: string; prompt: string };
const turns = (s: Served): Turn[] =>
  existsSync(s.log)
    ? readFileSync(s.log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((x) => x.kind === 'turn')
    : [];

const errorsOf = new WeakMap<Page, string[]>();

async function open(s: Served): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  errorsOf.set(page, errors);
  await page.goto(s.url);
  await page.waitForSelector('#tc-title');
  return page;
}

// 画面の例外が無かったことを確かめて閉じる
async function done(page: Page) {
  assert.deepEqual(errorsOf.get(page), []);
  await page.close();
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

// トピック全体に聞き、答えが届いたら開く
async function askAndOpen(page: Page, label: string) {
  const n = (await page.locator('.chat-item').count()) + 1;
  await page.click(`#quick .chip:has-text("${label}")`);
  await page.waitForSelector(`.chat-row:nth-child(${n}) .chat-item.unread`, { timeout: 20_000 });
  await page.click(`.chat-row:nth-child(${n}) .chat-item`);
  await page.waitForSelector('#regen');
}

const topicItem = (title: string) => `.topic-item:has(.ti-title:text-is("${title}"))`;
const titles = (page: Page) => page.$$eval('.topic-item .ti-title', (x) => x.map((e) => e.textContent));

before(async () => {
  assert.ok(existsSync(SERVER), 'npm run build を先に実行してください');
  let base: string;
  let head: string;
  ({ repo, base, head } = makeRepo());
  screenMd = readFileSync(path.join(FIXTURES, 'screen.md'), 'utf8').replace('base=BASE head=HEAD', `base=${base} head=${head}`);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  for (const s of servers) if (s.exitCode === null) s.kill('SIGTERM');
});

describe('画面', () => {
  it('本筋をカードで読み、j・k・用語のリンク・行の参照・補足・差分が動く', async () => {
    const page = await open(await serve());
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
    await done(page);
  });

  it('全体像のカードと節の名前を出し、全体像で聞くと本筋の外だと分かる形で渡す', async () => {
    const s = await serve({ md: readFileSync(path.join(FIXTURES, 'sections.md'), 'utf8'), overview: 'overview.json' });
    const page = await open(s);
    assert.deepEqual(await page.$$eval('#topic-list .group-label', (x) => x.map((e) => e.textContent)), ['全体像', '決めたいこと']);
    assert.equal(await page.textContent('#tc-title'), 'この話の地図');
    assert.equal(await page.textContent('#tc-meta .group'), '全体像　1 / 2');

    await page.click('#quick .chip:has-text("要するに？")');
    await page.waitForSelector('.chat-item.unread', { timeout: 20_000 });
    const t = await waitFor(() => turns(s).find((x) => x.prompt.includes(MARKS.gist)));
    assert.match(t.prompt, /全体像のカード「この話の地図」（本筋を読む前の地図として/);

    await page.click(topicItem('奥の棚の補充'));
    assert.equal(await page.textContent('#tc-meta .group'), '決めたいこと　1 / 2');
    await page.keyboard.press('j');
    assert.equal(await page.textContent('#tc-title'), '入口の棚');
    assert.equal(await page.textContent('#tc-meta .group'), '決めたいこと　2 / 2');
    // 取り残された親の見出しは、前のカードの本文から外れる
    await page.click(topicItem('いまの配置'));
    assert.equal(await page.locator('#tc-body h2').count(), 0);
    await done(page);
  });

  it('文を選んで聞き、届く途中の文字を見て、答えの画面で結論を付けて戻る。続けて聞いて止める', async () => {
    const s = await serve({ delay: 400 });
    const page = await open(s);
    await selectText(page, 10);
    await page.click('#sel-menu button[data-action="gist"]');
    assert.equal(await page.textContent('.pending'), 'Claude が考えています');
    await page.click('.chat-item');
    await page.waitForSelector('.md.streaming');
    await page.waitForSelector('.topic-item', { timeout: 20_000 });
    assert.match((await page.textContent('#tc-body')) ?? '', /^10月に売上が伸びたのは/);
    // 答えの画面に右の上のパネルも、元の質問と「結論：」の枠も無い。結論はカードに付けてパンくずで戻る
    assert.equal(await page.locator('#ctx, #ans-head, .ans-lead').count(), 0);
    await page.click('#card-verdict .vd-type.v-ok');
    await page.click('.crumbs button:has-text("本筋")');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.equal(await page.textContent('mark.q'), '発注点は、1日の平均');
    assert.equal(await page.locator('.q-badge.v-ok').count(), 1);
    // 上のバーは置かない。送る操作は左の一覧の最後にあり、読み終えるまで控えめで、説明文を添えない
    assert.equal(await page.locator('#topbar, .progress-text, .cost').count(), 0);
    assert.equal(await page.locator('#rail .rail-end #btn-submit.rail-step.send:not(.ready)').count(), 1);
    assert.equal(await page.locator('#btn-submit .ti-gist').count(), 0);
    // 一覧の上には文書の題を置く（ブラウザのタブの題は「題 — unpack」）
    const railTitle = (await page.textContent('#rail .rail-title')) ?? '';
    assert.ok(railTitle && (await page.title()) === `${railTitle} — unpack`);

    await page.click('#quick .chip:has-text("詳しく")');
    await waitFor(() => turns(s).some((x) => x.prompt.includes(MARKS.detail)));
    await page.click('.chat-stop');
    await page.waitForSelector('.chat-item .ex-status:has-text("失敗")');
    // 画面だけで止めたのではなく、claude に中断が届いた
    await waitFor(() => readFileSync(s.log, 'utf8').includes('"kind":"interrupt"'));
    await done(page);
  });

  it('続けて3問聞き、届いた知らせから開き、結論を出さずに離れると保留になる。送る前の確認の画面に、送らないチャットの内訳が出る', async () => {
    const page = await open(await serve({ delay: 300 }));
    for (const label of ['要するに？', '詳しく', '図で']) await page.click(`#quick .chip:has-text("${label}")`);
    assert.equal(await page.textContent('.pending'), 'Claude が考えています（3）');
    assert.equal(await page.locator('.chat-item').count(), 3);
    // 作成中の答えは送る文に入らないので、送る前の確認の画面で知らせる
    await page.click('#btn-submit');
    assert.equal(await page.textContent('#sm-unsent'), '結論の無いチャット 3件は送りません（答えを作成中 3件）。');
    // 開くとフォーカスが移る送るボタンから、知らせを読み上げられる
    assert.equal(await page.getAttribute('#submit-modal .btn-claude', 'aria-describedby'), 'sm-unsent');
    await page.click('#submit-modal button:has-text("戻る")');
    // チャット欄を開いている間は、右下の丸いボタンを出さない。閉じると出て、考え中の数を添える
    assert.equal(await page.locator('#btn-talk').count(), 0);
    await page.click('button[aria-label="チャットを閉じる"]');
    await page.waitForFunction(() => document.activeElement?.id === 'btn-talk');
    assert.equal(await page.getAttribute('#btn-talk', 'aria-label'), 'チャットを開く（Claude が考えています（3））');
    assert.equal(await page.textContent('#btn-talk .talk-fab-count'), '3');
    await page.click('#btn-talk');
    assert.equal(await page.locator('#btn-talk').count(), 0);
    await page.waitForFunction(() => document.querySelectorAll('.chat-item.unread').length === 3, null, { timeout: 20_000 });
    assert.equal(await page.locator('.ex-status:has-text("答えが届きました（開く）")').count(), 3);
    assert.equal(await page.locator('.pending').count(), 0);

    await page.click('.chat-item:has-text("図で")');
    await page.waitForSelector('.diagram-box svg', { timeout: 20_000 });
    assert.match((await page.textContent('#tc-body')) ?? '', /イベントで説明できるのは4分の1ほど/);
    await page.click('.crumbs button:has-text("本筋")');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.equal(await page.textContent('.chat-item:has-text("図で") .ex-status'), '保留');
    assert.equal(await page.locator('.chat-item.unread').count(), 2);
    await page.click('#btn-submit');
    assert.equal(await page.textContent('#sm-unsent'), '結論の無いチャット 3件は送りません（答えが届きました 2件、保留 1件）。');
    await page.click('#submit-modal button:has-text("戻る")');

    await page.click('.chat-item:has-text("図で")');
    await page.waitForSelector('.diagram-box svg');
    await done(page);
  });

  it('失敗した答えを聞き直すと、答えが届く', async () => {
    const flag = path.join(mkdtempSync(path.join(TMP, 'unpack-e2e-flag-')), 'failed-once');
    const s = await serve({ env: { UNPACK_FAKE_FAIL_ONCE: flag } });
    const page = await open(s);
    await page.click('#quick .chip:has-text("要するに？")');
    await page.waitForSelector('.chat-item .ex-status:has-text("失敗")');
    await page.click('.chat-item');
    await page.waitForSelector('.msg.error');
    assert.match((await page.textContent('.msg.error')) ?? '', /偽の claude のエラーです/);
    // 失敗の画面では「解決して戻る」を出さず、「保留して元の画面へ戻る」だけを出す
    assert.equal(await page.locator('#btn-resolve, #btn-resolve-end, #btn-resolve-rail').count(), 0);
    assert.equal(await page.locator('button:has-text("保留して元の画面へ戻る")').count(), 1);
    await page.click('button:has-text("もう一度聞く")');
    await page.waitForSelector('#regen', { timeout: 20_000 });
    assert.match((await page.textContent('#tc-body')) ?? '', /^10月に売上が伸びたのは/);
    assert.equal(turns(s).filter((x) => x.prompt.includes(MARKS.gist)).length, 2);
    await done(page);
  });

  it('答えの画面のカードに付けた結論が、本筋のチャットと親カードに届く。外すと知らせが消え、保留に戻る', async () => {
    const page = await open(await serve());
    await askAndOpen(page, '詳しく');
    await page.click('#card-verdict .vd-type.v-fix');
    await page.fill('#cv-text', '比較が足りない');
    await page.click(topicItem('立ち寄りの説明'));
    await page.click('#card-verdict .vd-type.v-ok');
    await page.click('.crumbs button:has-text("本筋")');
    assert.equal(await page.textContent('.chat-item .ex-conclusion.v-fix'), '比較が足りない');
    assert.match((await page.textContent('#tc-flags')) ?? '', /この結論で、後ろの 2 枚の前提が変わります。/);
    await page.click('#card-verdict button:has-text("チャットの結論から下書き")');
    assert.equal(await page.inputValue('#cv-text'), '比較が足りない');
    assert.equal(await page.getAttribute(topicItem('発注点の計算') + ' .state', 'data-state'), 'fix');
    await page.click('#btn-submit');
    // 費用の合計は送る前の確認の画面にだけ出す
    assert.match((await page.textContent('#submit-modal .sm-cost')) ?? '', /費用の目安 \$/);
    await page.click('.sm-preview summary');
    const preview = (await page.textContent('#sm-preview-text')) ?? '';
    assert.match(preview, /「もっと詳しく」→ 直してほしい\n {5}- 【日別の推移】直してほしい：比較が足りない\n {5}- 【立ち寄りの説明】分かった/);
    await page.click('#submit-modal button:has-text("戻る")');

    // 答えの画面の結論をすべて外すと、知らせが消え、離れると保留になる
    await page.click('.chat-item');
    // 開き直すと、最後に見ていたカードに戻る
    assert.equal(await page.textContent('#tc-title'), '立ち寄りの説明');
    await page.click(topicItem('日別の推移'));
    await page.click('#card-verdict .vd-type.v-fix');
    await page.click(topicItem('立ち寄りの説明'));
    await page.click('#card-verdict .vd-type.v-ok');
    await page.click('.crumbs button:has-text("本筋")');
    assert.equal(await page.locator('#tc-flags .tc-flag').count(), 0);
    assert.equal(await page.textContent('.chat-item .ex-status'), '保留');
    await done(page);
  });

  it('「解決して戻る」で、結論の無いトピックが「分かった」になり、付けた「直してほしい」は残って元の画面へ戻る', async () => {
    const page = await open(await serve());
    assert.equal(await page.locator('#btn-resolve-rail').count(), 0);
    await askAndOpen(page, '詳しく');
    // 左の一覧の上はパンくずにし、最後に「解決して戻る」を置く。送る操作は出さない
    assert.equal(await page.locator('#rail .rail-crumbs button:has-text("本筋")').count(), 1);
    assert.equal(await page.locator('#rail #btn-resolve-rail').count(), 1);
    assert.equal(await page.locator('#btn-resolve-rail .ti-gist').count(), 0);
    assert.equal(await page.locator('#rail #btn-submit').count(), 0);
    await page.click('#card-verdict .vd-type.v-fix');
    await page.fill('#cv-text', '比較が足りない');
    // 最後のカードでは「次」の位置に出る
    assert.equal(await page.locator('#btn-resolve-end').count(), 0);
    await page.click(topicItem('足りない比較'));
    await page.click('#btn-resolve-end');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.equal(await page.locator('#btn-resolve-rail').count(), 0);
    assert.equal(await page.textContent('.chat-item .ex-conclusion.v-fix'), '比較が足りない');
    assert.match((await page.textContent('.returned-note')) ?? '', /結論を返しました「もっと詳しく」→ 直してほしい。/);
    assert.match((await page.textContent('#tc-flags')) ?? '', /この結論で、後ろの 2 枚の前提が変わります。/);

    await page.click('.chat-item');
    const states = await page.$$eval('.topic-item .state', (x) => x.map((e) => (e as HTMLElement).dataset.state));
    assert.deepEqual(states, ['fix', 'ok', 'ok']);
    assert.equal(await page.locator('.returned-note').count(), 0);
    await done(page);
  });

  it('「直してほしい」を返すと後ろのカードに知らせを出し、後ろだけを書き直す', async () => {
    const s = await serve();
    const page = await open(s);
    await askAndOpen(page, 'レビュー');
    assert.match((await page.textContent('#topic-card .impact-line')) ?? '', /本筋への影響：/);
    // 影響は出すだけで、結論は付けない
    assert.equal(await page.locator('#card-verdict .vd-type[aria-checked="true"]').count(), 0);
    await page.click('#card-verdict .vd-type.v-fix');
    await page.click('.crumbs button:has-text("本筋")');
    assert.equal(await page.textContent('#tc-title'), '発注点の計算');
    assert.match((await page.textContent('#tc-flags')) ?? '', /この結論で、後ろの 2 枚の前提が変わります。/);
    await page.keyboard.press('j');
    assert.match((await page.textContent('#tc-flags')) ?? '', /前提が変わった可能性があります/);
    await page.keyboard.press('k');

    await page.click('#tc-flags button:has-text("2 / 3 以降を作り直す")');
    await page.waitForFunction(() => document.body.textContent!.includes('見積もりの直し'), null, { timeout: 20_000 });
    assert.deepEqual(await titles(page), ['発注点の計算', '見積もりの直し', '残る説明']);
    await page.keyboard.press('j');
    assert.match((await page.textContent('#tc-flags .done')) ?? '', /前提を変えて書き直したカードです。/);
    const rework = turns(s).find((x) => x.prompt.includes(MARKS.rework));
    assert.ok(rework, '後ろの書き直しを頼んでいません');
    assert.match(rework.prompt, /「発注点の計算」（1 \/ 3 枚目）/);
    assert.match(rework.prompt, /## 変えたこと/);
    // 本筋の main.md は変えない
    assert.equal(readFileSync(path.join(s.work, 'main.md'), 'utf8'), screenMd);
    await done(page);
  });

  it('結論のある答えの画面は、2回押して作り直す', async () => {
    const s = await serve();
    const page = await open(s);
    await askAndOpen(page, '詳しく');
    await page.waitForSelector('.topic-item');
    assert.deepEqual(await titles(page), ['日別の推移', '立ち寄りの説明', '足りない比較']);
    await page.click('#card-verdict .vd-type.v-ok');

    await page.click('#regen summary');
    await page.fill('#regen-text', '短くしてほしい');
    await page.click('#regen button:has-text("作り直す")');
    assert.equal(await page.textContent('#regen button.btn-outline'), 'もう一度押すと作り直す');
    assert.match((await page.textContent('.regen-note')) ?? '', /結論 1 件/);
    assert.equal(turns(s).filter((x) => x.prompt.includes(MARKS.regen)).length, 0);
    await page.click('#regen button:has-text("もう一度押すと作り直す")');
    await page.waitForFunction(() => document.querySelector('#tc-body')?.textContent?.includes('12日・13日の売上の高さだけ'), null, { timeout: 20_000 });
    const regen = turns(s).find((x) => x.prompt.includes(MARKS.regen));
    assert.match(regen?.prompt ?? '', /指示：短くしてほしい/);
    assert.equal(await page.locator('#card-verdict .vd-type[aria-checked="true"]').count(), 0);
    await done(page);
  });

  it('SQL を承認して実行し、表とグラフを出し、グラフの点から聞く', async () => {
    const s = await serve();
    const page = await open(s);
    await selectText(page, 5);
    await page.click('#sel-menu button[data-action="data"]');
    await page.waitForSelector('.chat-item.unread', { timeout: 20_000 });
    await page.click('.chat-item.unread');
    assert.equal(await page.textContent('.sql-head span'), '提案されたSQL（まだ実行していません）');
    await page.click('.btn-run');
    await page.waitForSelector('.sql-result .result-table', { timeout: 20_000 });
    assert.equal(await page.locator('.result-table tbody tr').count(), 8);
    await page.waitForSelector('.chart-box svg .mark-symbol path', { timeout: 20_000 });
    assert.match((await page.textContent('.source-line')) ?? '', /承認して実行/);
    assert.ok(turns(s).some((x) => x.prompt.includes(MARKS.sql) && x.prompt.includes('select')));

    await page.locator('.chart-box svg .mark-symbol path').first().click({ force: true });
    await page.waitForSelector('#quote-chip');
    assert.match((await page.textContent('#quote-text')) ?? '', /^グラフの値：\{"week":"09-01"/);
    await page.fill('#ask-input', 'この週は何があった？');
    await page.click('#btn-ask');
    await page.waitForSelector('.chat-item:has-text("この週は何があった？")');
    await done(page);
  });

  it('生成中に読み込み直すと、同じ答えを受け取り直す', async () => {
    const s = await serve({ delay: 800 });
    const page = await open(s);
    await page.click('#quick .chip:has-text("詳しく")');
    await page.click('.chat-item');
    await page.waitForSelector('.md.streaming');
    await page.reload();
    await page.waitForSelector('#tc-title');
    await page.waitForSelector('.topic-item:has-text("日別の推移")', { timeout: 20_000 });
    assert.match((await page.textContent('#tc-body')) ?? '', /12日の前後3日は、ほぼ平常どおりです。/);
    assert.equal(turns(s).filter((x) => x.prompt.includes(MARKS.detail)).length, 1);
    await page.click('.crumbs button:has-text("本筋")');
    assert.equal(await page.locator('.ex-status:has-text("失敗")').count(), 0);
    await done(page);
  });

  it('結論を送ると return.md に書かれ、分岐セッションの記録が消える', async () => {
    const s = await serve({ env: { UNPACK_FAKE_RECORDS: '1' } });
    const projects = path.join(s.conf, 'projects');
    const records = () =>
      readdirSync(projects, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => path.basename(f));
    const page = await open(s);
    await page.click('#quick .chip:has-text("要するに？")');
    await page.waitForSelector('.chat-item.unread', { timeout: 20_000 });
    assert.equal(records().length, 2);

    await page.fill('#cv-text', '発注点の出し方は分かった');
    await page.click('#btn-submit');
    await page.click('.sm-preview summary');
    assert.match((await page.textContent('#sm-preview-text')) ?? '', /【発注点の計算】発注点の出し方は分かった/);
    await page.click('#submit-modal button:has-text("Claude に送る")');
    await page.waitForSelector('#done');
    assert.equal(await page.textContent('#done h1'), '送りました');
    assert.match(readFileSync(path.join(s.work, 'return.md'), 'utf8'), /## 分かったこと\n- 【発注点の計算】発注点の出し方は分かった/);
    await waitFor(() => s.proc.exitCode !== null);
    assert.equal(s.proc.exitCode, 0);
    assert.deepEqual(records(), [`${s.mainId}.jsonl`]);
    await done(page);
  });

  it('送る操作は、すべてのトピックに結論が付くと、最後のカードでなくても目立つ', async () => {
    const page = await open(await serve());
    const n = await page.locator('.topic-item').count();
    for (let i = 0; i < n; i++) {
      await page.locator('.topic-item').nth(i).click();
      await page.click('#card-verdict .vd-type.v-ok');
    }
    await page.locator('.topic-item').first().click();
    await page.waitForSelector('#rail #btn-submit.ready');
    await done(page);
  });

  it('何も返さず閉じるは2回押しで確かめ、返すことが無いと書く', async () => {
    const s = await serve();
    const page = await open(s);
    // 最後のカードに来ると、左の一覧の送る操作が目立ち、カードの「次」の位置にも送る操作が出る
    await page.locator('.topic-item').last().click();
    await page.waitForSelector('#rail #btn-submit.ready');
    await page.click('#btn-submit-end');
    await page.click('#submit-modal button:has-text("何も返さず閉じる")');
    assert.equal(existsSync(path.join(s.work, 'return.md')), false);
    await page.click('#submit-modal button:has-text("もう一度押すと閉じます")');
    await page.waitForSelector('#done');
    assert.equal(await page.textContent('#done h1'), '閉じました');
    assert.equal(readFileSync(path.join(s.work, 'return.md'), 'utf8'), '(本筋に返すことはありません)\n');
    await waitFor(() => s.proc.exitCode !== null);
    await done(page);
  });
});

// 図（docs/rewrite/design.md の 5.3）。見本は dev/fixtures/sample-diagrams.md の5枚
describe('図', () => {
  const figMd = () => readFileSync(path.join(ROOT, 'dev/fixtures/sample-diagrams.md'), 'utf8');
  // 今のカードの図が描き終わるのを待ち、描き方と、mermaid で描いた理由を返す
  const figOf = async (page: Page) => {
    const box = page.locator('#tc-body .diagram-box').first();
    await page.waitForFunction(() => {
      const b = document.querySelector<HTMLElement>('#tc-body .diagram-box');
      return b && b.dataset.fig !== 'loading' && b.querySelector('.fig-stage');
    }, null, { timeout: 20_000 });
    return { kind: await box.getAttribute('data-fig'), reason: (await box.getAttribute('data-fig-reason')) ?? '' };
  };
  const next = async (page: Page, title: string) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('j');
    await page.waitForFunction((t) => document.querySelector('#tc-title')?.textContent === t, title);
  };
  // ラベルの画面上の文字の大きさ（CSS の大きさ × 枠の倍率）の最小
  const minFontPx = (page: Page, sel: string) =>
    page.$$eval(sel, (els) =>
      Math.min(...els.map((e) => parseFloat(getComputedStyle(e).fontSize) * (e.getBoundingClientRect().width / ((e as HTMLElement).offsetWidth || (e as unknown as SVGGraphicsElement).getBBox().width)))),
    );
  const quote = (page: Page) => page.textContent('#quote-text');

  // 右下のつまみで高さと幅を広げ、ダブルクリックで元に戻す。幅は図だけをはみ出させず、カードごと広げて読む欄いっぱいで止める
  it('図の右下のつまみで、カードごと図を広げられる', async () => {
    const page = await open(await serve({ md: figMd() }));
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.click('button[aria-label="チャットを閉じる"]');
    await figOf(page);
    const box = async () => {
      const f = (await page.locator('#tc-body .diagram-box').boundingBox())!;
      const v = (await page.locator('#tc-body .fig-view').boundingBox())!;
      const c = (await page.locator('#topic-card').boundingBox())!;
      return { w: f.width, h: v.height, right: f.x + f.width, cardRight: c.x + c.width };
    };
    const b0 = await box();
    const grip = (await page.locator('#tc-body .fig-resize').boundingBox())!;
    await page.mouse.move(grip.x + 8, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x + 8 + 3000, grip.y + 8 + 150, { steps: 4 });
    await page.mouse.up();
    const b1 = await box();
    assert.ok(Math.abs(b1.h - (b0.h + 150)) <= 2, `高さが 150 増える（${b0.h} → ${b1.h}）`);
    assert.ok(b1.w > b0.w, `幅が広がる（${b0.w} → ${b1.w}）`);
    const reader = (await page.locator('#reader').boundingBox())!;
    assert.ok(b1.cardRight <= reader.x + reader.width, 'カードは読む欄の右端を越えない');
    assert.ok(b1.right < b1.cardRight, '図はカードの中に収まる');
    assert.equal(await page.evaluate(() => document.querySelector('#reader')!.scrollWidth <= document.querySelector('#reader')!.clientWidth), true, '読む欄が横に送られない');
    await page.dblclick('#tc-body .fig-resize');
    const b2 = await box();
    assert.deepEqual([b2.w, b2.h].map(Math.round), [b0.w, b0.h].map(Math.round), 'ダブルクリックで元の大きさに戻る');
  });

  it('描ける flowchart は自前で描き、枠の操作・ノードを押して聞く・隣接の強調・たたむが動く', async () => {
    const page = await open(await serve({ md: figMd() }));
    assert.equal(await page.textContent('#tc-title'), '長い日本語のラベル');
    assert.deepEqual(await figOf(page), { kind: 'graph', reason: '' });
    assert.equal(await page.locator('.fg-node').count(), 7);
    assert.ok((await minFontPx(page, '.fg-node-text')) >= 11.9, '読める下限（15px × 0.8）より大きい');
    // 横長の図はカードに収まらないので、縦に並べ直す
    assert.equal(await page.textContent('.fig-note'), '幅に合わせて縦に並べています');

    // 枠：拡大・全体・全画面と Esc
    const pct = () => page.textContent('.fig-pct');
    const p0 = await pct();
    await page.click('.fig-tools button[aria-label="拡大"]');
    assert.notEqual(await pct(), p0);
    await page.click('.fig-tools button:has-text("幅")');
    assert.equal(await pct(), p0);
    await page.click('.fig-tools .fig-full');
    await page.waitForSelector('.fig-frame.full');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.fig-frame.full', { state: 'detached' });
    assert.equal(await page.textContent('#tc-title'), '長い日本語のラベル');

    // 乗せると隣接を強調し、押すと質問欄の引用になる
    const node = page.locator('.fg-node:has-text("前月からの増加")');
    await node.hover();
    await page.waitForSelector('.fg.dim');
    assert.equal(await page.locator('.fg-node.on').count(), 4);
    await node.click();
    await page.waitForSelector('#quote-chip');
    assert.equal(await quote(page), '図の「前月からの増加 430万円」');
    await page.fill('#ask-input', 'この内訳は？');
    await page.click('#btn-ask');
    await page.waitForSelector('.chat-item:has-text("この内訳は？")');

    // ラベルの文字も選んで聞ける
    await page.mouse.move(0, 0);
    const label = page.locator('.fg-node-text:has-text("9月の売上")');
    const b = (await label.boundingBox())!;
    await page.mouse.move(b.x + 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForSelector('#sel-menu');

    // 入れ子：グループをたたむと中が隠れ、ひらくと戻る
    await page.keyboard.press('Escape');
    await next(page, '分岐の多い流れ');
    assert.equal((await figOf(page)).kind, 'graph');
    await next(page, 'シーケンス');
    await figOf(page);
    await next(page, '入れ子のグループ');
    assert.equal((await figOf(page)).kind, 'graph');
    const n0 = await page.locator('.fg-node').count();
    await page.click('.fg-group:has(.fg-group-title:text-is("画面 Preact")) .fg-fold');
    await page.waitForSelector('.fg-node.s-folded');
    assert.ok((await page.locator('.fg-node').count()) < n0);
    await page.click('.fg-unfold');
    await page.waitForFunction((n) => document.querySelectorAll('.fg-node').length === n, n0);
    await done(page);
  });

  it('シーケンス図と、自前で描けない記法を含む図は mermaid で描き、押して聞ける', async () => {
    const page = await open(await serve({ md: figMd() }));
    for (const t of ['分岐の多い流れ', 'シーケンス']) await next(page, t);
    assert.deepEqual(await figOf(page), { kind: 'mermaid', reason: 'flowchart ではない' });
    assert.ok((await minFontPx(page, '#tc-body text.messageText')) >= 11.9, '読める下限（15px × 0.8）');
    await page.locator('#tc-body text.actor', { hasText: 'ブラウザ' }).first().click();
    await page.waitForSelector('#quote-chip');
    assert.equal(await quote(page), '図の「ブラウザ」');

    await next(page, '入れ子のグループ');
    await next(page, '記法の幅');
    const f = await figOf(page);
    assert.equal(f.kind, 'mermaid');
    assert.match(f.reason, /^形 /);
    // 円柱・円などの形は mermaid のまま出る
    assert.ok((await page.locator('#tc-body g.node').count()) >= 6);
    const node = page.locator('#tc-body g.node:has-text("記録を読む")');
    await node.hover();
    await page.waitForSelector('#tc-body svg.fig-dim');
    await node.click();
    await page.waitForFunction(() => document.querySelector('#quote-text')?.textContent === '図の「記録を読む」');
    await done(page);
  });

  it('答えの図は、届く途中は閉じるまで描かず、届いたら描いて押せば聞ける', async () => {
    const page = await open(await serve({ delay: 400 }));
    // 届く途中の答えを、描き直されるたびに記録する（図の記述が見えているか、図の箱があるか）
    await page.evaluate(() => {
      const w = window as unknown as { seen: { code: boolean; box: boolean }[] };
      w.seen = [];
      new MutationObserver(() => {
        const m = document.querySelector('.md.streaming');
        if (m) w.seen.push({ code: (m.textContent ?? '').includes('A[9月'), box: !!m.querySelector('.diagram-box') });
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.click('#quick .chip:has-text("図で")');
    await page.click('.chat-item');
    await page.waitForSelector('.md.streaming');
    await page.waitForSelector('.topic-item', { timeout: 20_000 });
    const seen = await page.evaluate(() => (window as unknown as { seen: { code: boolean; box: boolean }[] }).seen);
    assert.ok(seen.some((s) => s.code && !s.box), '閉じていない図は、記述のまま出す');

    assert.deepEqual(await figOf(page), { kind: 'graph', reason: '' });
    await page.locator('.fg-node:has-text("増加 430万円")').click();
    await page.waitForSelector('#quote-chip');
    assert.equal(await quote(page), '図の「増加 430万円」');
    await done(page);
  });
});
