// 今の実装（skill/unpack/app/public/app.js）の、DOM に触れない関数の出力を、正解の JSON として書く。
// 使い方: node test/golden/generate.mjs
// app.js は読むだけで、書き換えない。関数の範囲は行番号でなく、開始の行と終了の行の先頭の文で決める。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const fixture = (name) => readFileSync(join(root, 'dev', 'fixtures', name), 'utf8');
const lines = readFileSync(join(root, 'skill', 'unpack', 'app', 'public', 'app.js'), 'utf8').split('\n');

// 先頭が from の最初の行から、その後の先頭が to の最初の行まで（両端を含む）。見つからなければ止める
function segment(from, to = from) {
  const a = lines.findIndex((l) => l.startsWith(from));
  if (a < 0) throw new Error(`開始の行が見つかりません: ${from}`);
  const b = lines.findIndex((l, i) => i >= a && l.startsWith(to));
  if (b < 0) throw new Error(`終了の行が見つかりません: ${to}`);
  return lines.slice(a, b + 1).join('\n');
}
const fn = (head) => segment(head, '}'); // 先頭の列から始まる関数は、先頭の列の } で終わる

const parts = [
  segment('const ACTIONS = {', 'const STATE_LABEL ='),   // 14-58: 聞き方・結論の種類・状態の名前（icon は SVG を作るので写さない）
  segment('const S = {'),                                // 61
  segment('const escHtml ='),                            // 74
  fn('function keepSentenceBreaks('),                    // 108-117
  segment('const short ='),                              // 121
  segment('const TOPIC_MARK =', 'function hashStr('),    // 141-495: 分割・補足・用語の処理
  segment('function newScreen(', 'const worstVerdict ='), // 503-563: 状態の組み立て（overviewTopics・chatLabel を含む）
  fn('function shapeAnswer('),                           // 995-1017
  segment('const REF_RE =', 'const headMissingNote ='),  // 1641-1662: parseSource・headMissingOnGithub
  fn('async function githubUrl('),                       // 1663-1669
  segment('const ID_TOKEN =', 'const escRe ='),          // 1764-1808: 用語の索引
  fn('function collectConclusions('),                    // 2133-2142
  segment('const chatLine ='),                           // 2143
  fn('function composeReturn('),                         // 2145-2167
].join('\n');

// DOM に触れる所の偽物。composeReturn が読む #sm-note は、ひとことを引数で渡す形に包む
let noteText = '';
const sandbox = {
  $: (sel) => { if (sel === '#sm-note') return { value: noteText }; throw new Error(`偽の $ が知らない: ${sel}`); },
  crypto: globalThis.crypto,
  TextEncoder,
  console,
};
const ctx = vm.createContext(sandbox);
vm.runInContext(`${parts}
globalThis.api = {
  S, splitTopics, termIndex, headingNames, overviewTopics, shapeAnswer, parseSource, githubUrl,
  newScreen, newTopic, newChat, composeReturn, collectConclusions, takeNotes, firstSentence, keepSentenceBreaks,
  setSource(v, onRemote) { SOURCE = v; HEAD_ON_REMOTE = onRemote; },
  reset() { Object.assign(S, { screens: {}, chats: {}, seq: 0, rootId: null, currentId: null }); },
};`, ctx, { filename: 'app.js' });
const api = sandbox.api;
const plain = (v) => JSON.parse(JSON.stringify(v));
const out = (name, value) => writeFileSync(join(here, name), JSON.stringify(plain(value), null, 2) + '\n');

const FIXTURES = ['main', 'topics', 'terms', 'notes', 'diff', 'report', 'figures'];
const stickies = JSON.parse(fixture('sample-stickies.json'));

// 画面を、app.js の init と同じ手順で作る（main だけ全体像のカードを先頭に置く）
function buildRoot(markdown, given = []) {
  api.reset();
  const parsed = api.splitTopics(markdown);
  const root = api.newScreen({ label: '本筋', topics: api.overviewTopics(given).concat(parsed.topics).map((p) => api.newTopic(p)) });
  root.current = root.topics[0].id;
  api.S.rootId = root.id;
  api.S.currentId = root.id;
  return { parsed, root };
}

// 1. トピックの分割（補足・節の名前を含む）
const split = {};
for (const name of FIXTURES) split[name] = api.splitTopics(fixture(`sample-${name}.md`));
out('split.json', split);

// 2. 全体像のカード
out('overview.json', api.overviewTopics(stickies));

// 3. 用語の索引と、トピックが持つ見出しの名前
const terms = {};
for (const name of FIXTURES) {
  const { root } = buildRoot(fixture(`sample-${name}.md`), name === 'main' ? stickies : []);
  terms[name] = {
    index: [...api.termIndex(root)].map(([term, v]) => ({ term, topic: root.topics.findIndex((t) => t.id === v.id), quoted: v.quoted })),
    headings: root.topics.map((t) => api.headingNames(t)),
  };
}
out('terms.json', terms);

// 4. 答えの分割。入力は、答えの形のそろった例と、崩れた例
const ANSWERS = {
  full: '結論：イベントの上乗せは約107万円です。\n本筋への影響：**2日間の売上の説明を直してほしい**\n\n中央店の10月の売上は2,840万円でした。\n\n詳しく：\n日別に見ると、12日と13日が突出しています。\n\n```sql\nselect 1\n```',
  leadOnly: '**結論**：問題ありません。',
  noLead: '日別に見ると、12日と13日が突出しています。\n\n詳しく: 内訳は次のとおりです。',
  moreInFence: '結論：コードの例です。\n\n```text\n詳しく：これはコードの中\n```\n\n本文の続きです。',
  empty: '',
  crlf: '結論：改行が CRLF です。\r\n本文です。\r\n詳しく：続きです。',
  report: fixture('sample-report.md'),
};
const answers = {};
for (const [k, v] of Object.entries(ANSWERS)) answers[k] = { input: v, shaped: api.shapeAnswer(v) };
out('answers.json', answers);

// 5. 送る文の組み立て。結論はトピック・チャットに決まった内容を付けて作る
function composeCase(note, setup) {
  const { root } = buildRoot(fixture('sample-topics.md'));
  setup(root);
  noteText = note;
  return { note, text: api.composeReturn() };
}
const chat = (root, ti, extra) => Object.assign(api.newChat(root, root.topics[ti], extra.quote || null, extra.action || 'question', extra.question || ''), { status: 'done' }, extra.set);
const compose = {
  empty: composeCase('', () => {}),
  noteOnly: composeCase('ひとこと。', () => {}),
  mixed: composeCase('全体は妥当です。', (root) => {
    Object.assign(root.topics[0], { verdict: 'ok', conclusion: '趣旨は分かった' });
    Object.assign(root.topics[1], { verdict: 'fix', conclusion: '端数の扱いを直してほしい', group: '決めたいこと' });
    Object.assign(root.topics[2], { verdict: 'ask', conclusion: '' });
    chat(root, 1, { quote: { text: '最後に四捨五入する', from: 'body' }, action: 'detail', set: { verdict: 'fix', conclusion: '切り捨てでよいのでは' } });
    chat(root, 2, { question: '0円のときはどうなるか', set: { verdict: 'ask', conclusion: '' } });
    root.topics[3].rewritten = '前提を変えて書き直しました。';
    root.topics[3].verdict = 'ok';
  }),
  chatOnly: composeCase('', (root) => {
    chat(root, 0, { action: 'gist', set: { verdict: 'ok', conclusion: '要点は分かった' } });
  }),
};
out('compose.json', compose);

// 6. 取得元（本筋の1行目の source コメント）と GitHub の URL
const SOURCES = {
  pr: '<!-- source: repo=example/shop pr=42 base=main head=abc1234 -->\n# 題',
  head: '<!-- source: repo=a/b base=main head=0123456789abcdef -->\n# 題',
  badValues: '<!-- source: repo=not a repo pr=abc head=-rf -->',
  none: '# 題のみ',
  inCode: '```\n<!-- source: repo=a/b pr=1 -->\n```',
};
const sources = {};
for (const [k, md] of Object.entries(SOURCES)) {
  const src = api.parseSource(md);
  const urls = {};
  for (const onRemote of [null, true, false]) {
    api.setSource(src, onRemote);
    urls[`headOnRemote=${onRemote}`] = {
      file: await api.githubUrl('src/cart.js', 12, 20),
      single: await api.githubUrl('src/a b/日本語.js', 5, 5),
      noRange: await api.githubUrl('src/cart.js', 0, 0),
      noFile: await api.githubUrl('', 1, 1),
    };
  }
  sources[k] = { input: md, source: src, urls };
}
out('source.json', sources);
