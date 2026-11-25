'use strict';
// understand-mode フロントエンド（依存：marked / DOMPurify / mermaid / vega-embed）
// 本筋をトピックのカードに分け、1枚ずつ読んで議論し、トピックごとの結論を集めてメインに送る。
// 一度に目に入る情報を1トピックに絞ることで、「何の話だっけ？」を起こさないようにする。

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const STORE_KEY = 'understand-screens-v1';
const SPLIT_VERSION = 7;
// サーバーが発行した合言葉。URLから受け取り、API呼び出しのたびに添える
const TOKEN = new URLSearchParams(location.search).get('t') || '';
const apiHeaders = { 'Content-Type': 'application/json', 'X-Understand-Token': TOKEN };

// 聞き方。label はボタンの文字、say は議論に残す自分の発言
const ACTIONS = {
  question: { label: '質問する', say: '' },
  gist: { label: '要するに？', say: '要するに何？' },
  detail: { label: '詳しく', say: 'もっと詳しく' },
  diagram: { label: '図で', say: '図で見せて' },
  term: { label: '用語', say: 'この用語は？' },
  data: { label: 'データで確かめる', say: 'データで確かめたい' },
  review: { label: 'レビュー', say: 'ここをレビューして' },
};
// トピック全体に聞く（文を選んでいないとき）
const QUICK = ['gist', 'detail', 'diagram', 'review'];
// 文を選んだときのメニュー（よく使う順。選ぶ数を増やしすぎない）
const SEL_MAIN = ['question', 'gist', 'detail', 'diagram', 'term'];
const SEL_MORE = ['data', 'review'];

// 結論の種類。アイコンは校正の机に合わせる（分かった＝チェック、直してほしい＝ペン、問いが残る＝はてな）
const VERDICTS = {
  ok: { label: '分かった', icon: 'check' },
  fix: { label: '直してほしい', icon: 'pen' },
  ask: { label: '問いが残る', icon: 'question' },
};

// 線のアイコン（24 の格子に描き、16px で表示する）。図形はこのファイルで描いたもの。
// innerHTML を使わずに要素を組み立てる（画面に入れる HTML は DOMPurify を通すという約束を崩さないため）
const ICON_PATHS = {
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  pen: ['M4 20h4.5L19 9.5a2.12 2.12 0 0 0-3-3L5.5 17 4 20z', 'M14.5 8l3 3'],
  question: ['M8.25 8.5a3.75 3.75 0 1 1 5.6 3.26c-1.1.62-1.85 1.4-1.85 2.64v.6', 'M12 19v.25'],
  arrowLeft: ['M19 12H5', 'M11 6l-6 6 6 6'],
  arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  panelRight: ['M4 5h16v14H4z', 'M15 5v14'],
};
function icon(name, size = 16, stroke = 2) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  [['viewBox', '0 0 24 24'], ['width', size], ['height', size], ['fill', 'none'], ['stroke', 'currentColor'],
    ['stroke-width', stroke], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true'], ['class', 'icon']]
    .forEach(([k, v]) => svg.setAttribute(k, String(v)));
  ICON_PATHS[name].forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); });
  return svg;
}
const VERDICT_BY_WORD = { 分かった: 'ok', 直してほしい: 'fix', 問いが残る: 'ask' };
const STATE_LABEL = { new: '未読', seen: '読んだ', talk: '議論中', busy: '考え中', arrived: '答えが届いた', ok: '分かった', fix: '直してほしい', ask: '問いが残る' };

// 画面のスタック。screens は画面、chats は右のチャット（子の画面を作る質問）
const S = { hash: '', docTitle: '', title: '', screens: {}, chats: {}, rootId: null, currentId: null, seq: 0, prefs: { model: '', effort: 'low' } };
let autoRun = false;       // メインが確認なしで動いているか。/api/init で届く
let pendingCount = 0;
let selCtx = null;         // 選んだ文
let pendingQuote = null;   // 質問欄に添える引用 { text, code, lines, from }
let mmSeq = 0;
let renderedCardId = null;
let SOURCE = null;         // 差分の取得元（本筋の1行目の <!-- source: … -->）
let REPO_ROOT = '';        // 手元のリポジトリの絶対パス（VS Code・vim で開くため）
let HEAD_ON_REMOTE = null; // 取得元の head が GitHub にあるか（false なら、ファイルのリンクは 404 になるので押せなくする）

marked.setOptions({ gfm: true, breaks: false });
// コードブロックの見出し行「~~~~python src/accuracy.py:12」から、ファイル名と開始行を受け取る
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
marked.use({
  renderer: {
    code(code, info) {
      const parts = (info || '').trim().split(/\s+/);
      const lang = parts[0] || '';
      const ref = parts[1];
      if (!ref) return false; // ファイルの指定がなければ通常の描画
      const m = ref.match(/^(.+?)(?::(\d+)(?:-\d+)?)?$/);
      const file = m ? m[1] : ref;
      const start = m && m[2] ? m[2] : '';
      return `<pre data-file="${escHtml(file)}" data-start="${escHtml(start)}"><code class="language-${escHtml(lang)}">${escHtml(code.replace(/\n$/, ''))}\n</code></pre>\n`;
    },
  },
});
// 変更点の強調「==…==」を <mark class="chg"> にする（PR の説明文書で、追加・削除・振る舞いが変わる所に使う）
marked.use({
  extensions: [{
    name: 'chg',
    level: 'inline',
    start(src) { const i = src.indexOf('=='); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^==(?=\S)([^\n]*?\S)==/.exec(src);
      if (m) return { type: 'chg', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
      return undefined;
    },
    renderer(token) { return `<mark class="chg">${this.parser.parseInline(token.tokens)}</mark>`; },
  }],
});
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' });

// 文の終わり（。！？）で改行している所は、画面でも改行する。
// 1文1行で書いた日本語が、1つの段落につながって空白で区切られるのを防ぐ。
// 文の途中の改行（英語の折り返しなど）は、これまでどおり段落の中でつなぐ。コードの中は触らない。
function keepSentenceBreaks(text) {
  const lines = String(text || '').split('\n');
  const fence = fenceMap(lines);
  return lines.map((l, i) => {
    if (fence[i] || i + 1 >= lines.length || fence[i + 1]) return l;
    const next = lines[i + 1];
    if (!next.trim() || /^\s*([-*+]|\d+[.)])\s|^\s*(#|>|\|)/.test(next)) return l;
    return /[。．！？!?]$/.test(l.trimEnd()) && !/^\s*\|/.test(l) ? l.trimEnd() + '  ' : l;
  }).join('\n');
}
const md = (text) => DOMPurify.sanitize(marked.parse(keepSentenceBreaks(text || '')));
const mdInline = (text) => DOMPurify.sanitize(marked.parseInline(text || ''));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = (t, n = 28) => { const s = (t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const now = () => new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

async function post(url, body) {
  // 右の欄で答える Claude の設定（モデルと思考量）は、質問のたびに添える。どの値を通すかはサーバーが決める
  if (url === '/api/ask' || url === '/api/runsql') body = Object.assign({}, body, { model: S.prefs.model, effort: S.prefs.effort });
  try {
    const r = await fetch(url, { method: 'POST', headers: apiHeaders, body: JSON.stringify(body) });
    return await r.json();
  } catch (e) {
    return { ok: false, error: 'ローカルサーバーに接続できませんでした。understand-modeを起動し直してください。' };
  }
}

// ======================================================================
// 本筋をトピックに分ける
//   1. メインの Claude が付けた印（<!-- topic ... -->）があれば、それに従う
//   2. なければ 見出し → 太字だけの行 → 差分のファイル → 段落のまとまり の順で分ける
//   本文は書き換えない。切り分けて、題と要点を足すだけ。
// ======================================================================
const TOPIC_MARK = /<!--\s*topic\b([\s\S]*?)-->/g;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;

function splitTopics(src) {
  const text = String(src || '').replace(/\r\n?/g, '\n');
  const out = splitByMarkers(text) || splitByStructure(text);
  out.topics.forEach((t) => {
    if (!t.title) t.title = out.topics.length === 1 && out.title ? out.title : '本筋';
    t.wide = t.wide || hasWideCode(t.body);
  });
  if (!out.topics.length) out.topics.push({ title: out.title || '本筋', gist: '', gistAuto: true, body: '（本筋が空です）' });
  return out;
}

function splitByMarkers(text) {
  const marks = [];
  // コードの中（フェンスとインラインコード）に書かれた印は、書き方の例なので印とみなさない
  const masked = maskCode(text);
  TOPIC_MARK.lastIndex = 0;
  let m;
  while ((m = TOPIC_MARK.exec(masked))) {
    const raw = text.slice(m.index, TOPIC_MARK.lastIndex);
    marks.push({ start: m.index, end: TOPIC_MARK.lastIndex, meta: parseMeta(raw.replace(/^<!--\s*topic\b/, '').replace(/-->$/, '')) });
  }
  if (!marks.length) return null;
  const pre = takeDocTitle(text.slice(0, marks[0].start));
  const topics = [];
  if (hasContent(pre.rest)) topics.push(makeTopic('概要', '', pre.rest));
  let section = null;   // 節（取り残された親の見出し）。深さが同じか浅い見出しで始まるカードの手前まで続く
  marks.forEach((mk, i) => {
    // 補足を先に外す。印と見出しのあいだに補足があっても、見出しを題と重なるものとして扱えるようにする
    const taken = takeNotes(text.slice(mk.end, i + 1 < marks.length ? marks[i + 1].start : text.length));
    let body = taken.body;
    let title = mk.meta.title || '';
    // 印の直後の見出しは題と重なるので本文から外す（題が無ければ、見出しを題にする）
    const hm = body.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*(?:\n|$)/);
    if (hm) { if (!title) title = plain(hm[2]); body = body.slice(hm[0].length); }
    if (section && hm && hm[1].length <= section.level) section = null;
    // 「## 決めたいこと」の下の「### 1. …」に印を置くと、親の見出しが前のカードの末尾に残る。
    // 残った見出しは本文から外し、次のカードからの節の名前にする
    const tail = takeTrailingHeadings(body);
    const t = makeTopic(title, mk.meta.gist || '', tail.body, mk.meta.terms, taken.note);
    if (hm) t.heading = plain(hm[2]);
    if (section) t.group = section.title;
    topics.push(t);
    if (tail.heading && i + 1 < marks.length) section = tail.heading;
  });
  // 節のカードに、節の中の番号を付ける（一覧と見出しの「決めたいこと　1 / 5」）
  topics.forEach((t, i) => {
    if (!t.group || (topics[i - 1] && topics[i - 1].group === t.group)) return;
    let j = i;
    while (j < topics.length && topics[j].group === t.group) j++;
    topics.slice(i, j).forEach((x, k) => Object.assign(x, { part: k + 1, parts: j - i }));
  });
  return { title: pre.title, topics };
}

// 本文の末尾に、見出しの行だけが残っていれば外す。外した見出しのうち、いちばん上のものを返す
function takeTrailingHeadings(body) {
  const lines = trimBlank(stripComments(body)).split('\n');
  const fence = fenceMap(lines);
  let heading = null;
  while (lines.length > 1) {
    const i = lines.length - 1;
    const m = !fence[i] && lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!m) break;
    heading = { level: m[1].length, title: plain(m[2]) };
    lines.pop();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  }
  // 見出しのほかに本文が無ければ、外さない（見出しだけのカードになる）
  if (!heading || !lines.join('').trim()) return { body, heading: null };
  return { body: lines.join('\n'), heading };
}

// 「<!-- topic: 題 | 要点 -->」と、複数行の「title: / gist:」の両方を受け付ける
// 「| 用語: A, B」は、そのトピックで説明する語（ほかのカードからのリンク先になる）
const TERMS_HEAD = /^(?:用語|terms)\s*[:：]\s*/i;
const splitTerms = (v) => String(v || '').split(/\s*[,、，]\s*/).map((x) => x.trim()).filter(Boolean);
function parseMeta(s) {
  const t = String(s || '').trim();
  if (t.startsWith(':') || t.startsWith('：')) {
    const parts = t.slice(1).split(/\s*[|｜]\s*/);
    const termPart = parts.find((p, i) => i > 0 && TERMS_HEAD.test(p));
    const rest = parts.filter((p) => p !== termPart);
    return { title: (rest[0] || '').trim(), gist: rest.slice(1).join(' ').trim(), terms: splitTerms(termPart ? termPart.replace(TERMS_HEAD, '') : '') };
  }
  const o = {};
  t.split('\n').forEach((l) => {
    const mm = l.match(/^\s*(title|gist|terms|題|要点|用語)\s*[:：]\s*(.*)$/i);
    if (mm) o[{ 題: 'title', 要点: 'gist', 用語: 'terms' }[mm[1]] || mm[1].toLowerCase()] = mm[2].trim();
  });
  o.terms = splitTerms(o.terms);
  return o;
}

function splitByStructure(text) {
  const { title, rest } = takeDocTitle(text);
  const lines = rest.split('\n');
  const fence = fenceMap(lines);
  // 見出しで分ける（同じ深さの見出しが2つ以上ある、いちばん浅い深さ）
  const heads = [];
  lines.forEach((l, i) => {
    if (fence[i]) return;
    const m = l.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ i, level: m[1].length, title: plain(m[2]) });
  });
  let cuts = null;
  for (const lv of [1, 2, 3]) {
    const hs = heads.filter((h) => h.level === lv);
    if (hs.length >= 2) { cuts = hs; break; }
  }
  // 見出しが無い文書は、太字だけの行（「**入れたもの**」）を見出しとみなす
  if (!cuts) {
    const labels = [];
    lines.forEach((l, i) => {
      if (fence[i]) return;
      const m = l.match(/^\s*\*\*([^*\n]+?)\*\*\s*[:：]?\s*$/);
      if (m) labels.push({ i, title: m[1].trim() });
    });
    if (labels.length >= 2) cuts = labels;
  }
  if (cuts) return { title, topics: fromCuts(lines, cuts).flatMap(splitLarge) };
  const diff = splitDiff(lines);
  if (diff) return { title, topics: diff };
  return { title, topics: byParagraphs(lines, fence) };
}

// 画面1枚を超える大きさのトピックは、中の見出し、なければ箇条・段落のまとまりで、もう一段分ける。
// 分けたものは親の題でまとめて（group）、一覧では親の題の下に並べる。
const TOPIC_LIMIT = 900; // 本文の文字数（記号を除く）。これを超えたら分ける
function splitLarge(t) {
  if (plain(t.body).length <= TOPIC_LIMIT) return [t];
  const lines = t.body.split('\n');
  const fence = fenceMap(lines);
  const heads = [];
  lines.forEach((l, i) => {
    if (fence[i]) return;
    const m = l.match(/^(#{2,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ i, level: m[1].length, title: plain(m[2]) });
  });
  let parts = null;
  if (heads.length) {
    const lv = Math.min(...heads.map((h) => h.level));
    const hs = heads.filter((h) => h.level === lv);
    if (hs.length >= 2) {
      parts = fromCuts(lines, hs)
        .map((p) => (p.title === '概要' ? Object.assign(p, { title: 'はじめに' }) : p))
        .flatMap((p) => (plain(p.body).length > TOPIC_LIMIT ? unitsOf(p.body, p.title) : [p]));
    }
  }
  if (!parts) parts = unitsOf(t.body, '');
  if (parts.length < 2) return [t];
  return parts.map((p, k) => ({ title: p.title, gist: p.gist, gistAuto: true, body: p.body, group: t.title, part: k + 1, parts: parts.length, note: k === 0 ? t.note : '' }));
}

// 本文を箇条・段落のまとまりで分ける。最初のまとまりには、もとの題があれば引き継ぐ
function unitsOf(body, firstTitle) {
  const lines = body.split('\n');
  return byUnits(lines, fenceMap(lines), 600).map((b, k) => makeTopic(k === 0 ? firstTitle : '', '', b));
}

// 箇条のいちばん外の1項目（入れ子を含む）と、空行で区切られた段落を1つの単位にして、
// 目安の文字数ごとにまとめる。行の範囲で切るので、空行や入れ子はそのまま残る。
function byUnits(lines, fence, target) {
  const starts = [0];
  let prevBlank = false;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    const opener = fence[i] && !fence[i - 1];
    if (fence[i] && !opener) { prevBlank = false; continue; }
    const topItem = /^([-*+]|\d+[.)])\s/.test(l);
    const newPara = prevBlank && l.trim() && !/^\s/.test(l);
    if (topItem || newPara || (opener && prevBlank)) starts.push(i);
    prevBlank = !l.trim();
  }
  starts.push(lines.length);
  const out = [];
  let from = 0, size = 0;
  for (let k = 0; k + 1 < starts.length; k++) {
    size += plain(lines.slice(starts[k], starts[k + 1]).join('\n')).length;
    if (size >= target) { out.push([from, starts[k + 1]]); from = starts[k + 1]; size = 0; }
  }
  if (from < lines.length) {
    // 残りが小さければ、ひとつ前にくっつける
    if (out.length && size < target / 3) out[out.length - 1][1] = lines.length;
    else out.push([from, lines.length]);
  }
  return out.map(([a, b]) => trimBlank(lines.slice(a, b).join('\n'))).filter((s) => s.trim());
}

function fromCuts(lines, cuts) {
  const topics = [];
  const pre = lines.slice(0, cuts[0].i).join('\n');
  if (hasContent(pre)) topics.push(makeTopic('概要', '', pre));
  cuts.forEach((c, k) => {
    const body = lines.slice(c.i + 1, k + 1 < cuts.length ? cuts[k + 1].i : lines.length).join('\n');
    topics.push(makeTopic(c.title, '', body));
  });
  return topics;
}

// 差分は1ファイル＝1トピック
function splitDiff(lines) {
  const starts = [];
  lines.forEach((l, i) => { const m = l.match(/^diff --git a\/(\S+) b\/(\S+)/); if (m) starts.push({ i, file: m[2] }); });
  if (!starts.length) return null;
  let open = -1;
  for (let i = starts[0].i - 1; i >= 0; i--) if (FENCE_OPEN.test(lines[i])) { open = i; break; }
  let close = lines.length;
  if (open >= 0) {
    const ch = lines[open].trim()[0];
    for (let i = starts[starts.length - 1].i + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t.length >= 3 && [...t].every((c) => c === ch)) { close = i; break; }
    }
  }
  const topics = [];
  const pre = lines.slice(0, open >= 0 ? open : starts[0].i).join('\n');
  if (hasContent(pre)) topics.push(makeTopic('概要', '', pre));
  starts.forEach((s, k) => {
    const chunk = lines.slice(s.i, k + 1 < starts.length ? starts[k + 1].i : close);
    // ファイル名は題に出すので、差分の見出しの行（diff --git / index / --- / +++）は本文に入れない
    let h = 0;
    while (h < chunk.length && !chunk[h].startsWith('@@') && /^(diff |index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode)/.test(chunk[h])) h++;
    const hunks = chunk.slice(h);
    const add = hunks.filter((l) => l.startsWith('+')).length;
    const del = hunks.filter((l) => l.startsWith('-')).length;
    topics.push({ title: s.file, file: s.file, gist: `+${add}行 −${del}行`, gistAuto: true, body: '~~~~diff\n' + (hunks.length ? hunks : chunk).join('\n') + '\n~~~~', wide: true });
  });
  const post = lines.slice(Math.min(close + 1, lines.length)).join('\n');
  if (hasContent(post)) topics.push(makeTopic('補足', '', post));
  return topics;
}

// 手がかりが何も無い文書は、段落をいくつかずつまとめる
function byParagraphs(lines, fence) {
  const blocks = blocksOf(lines, fence);
  const total = blocks.reduce((n, b) => n + plain(b).length, 0);
  if (total < 500 || blocks.length < 3) return [makeTopic('', '', blocks.join('\n\n'))];
  const topics = [];
  let acc = [];
  const flush = () => { if (acc.length) { topics.push(makeTopic('', '', acc.join('\n\n'))); acc = []; } };
  blocks.forEach((b) => { acc.push(b); if (acc.reduce((n, x) => n + plain(x).length, 0) >= 320) flush(); });
  flush();
  return topics;
}

function blocksOf(lines, fence) {
  const blocks = [];
  let cur = [];
  lines.forEach((l, i) => {
    if (!fence[i] && !l.trim()) { if (cur.length) { blocks.push(cur.join('\n')); cur = []; } }
    else cur.push(l);
  });
  if (cur.length) blocks.push(cur.join('\n'));
  return blocks;
}

function makeTopic(title, gist, body, terms, note) {
  const taken = takeNotes(body);
  body = trimBlank(stripComments(taken.body));
  note = [note, taken.note].filter(Boolean).join('\n\n');
  const autoTitle = !title;
  if (autoTitle) title = firstSentence(body, 26).replace(/[。．]$/, '');
  // 題を本文の最初の文から作ったときは、要点に同じ文を重ねない
  return { title, gist: gist || (autoTitle ? '' : firstSentence(body, 70)), gistAuto: !gist, body, terms: terms || [], note };
}

function takeDocTitle(s) {
  const lines = stripComments(s).split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i >= 0) {
    const m = lines[i].match(/^#\s+(.+?)\s*#*\s*$/);
    if (m) { lines.splice(i, 1); return { title: plain(m[1]), rest: lines.join('\n') }; }
  }
  return { title: '', rest: lines.join('\n') };
}

// フェンスで囲まれたコードの中の行（開きと閉じの行を含む）に true を立てる
function fenceMap(lines) {
  const out = new Array(lines.length).fill(false);
  let open = null;
  lines.forEach((l, i) => {
    if (open) {
      out[i] = true;
      const t = l.trim();
      if (t.length >= open.length && [...t].every((c) => c === open[0])) open = null;
      return;
    }
    const m = l.match(FENCE_OPEN);
    if (m) { open = m[1]; out[i] = true; }
  });
  return out;
}

// コードの中の文字を、同じ長さの空白に置き換えた写しを作る（位置はそのまま）。
// 印やコメントを探すときに、コードの中を見ないために使う。
function maskCode(text) {
  const lines = String(text || '').split('\n');
  const fence = fenceMap(lines);
  return lines.map((l, i) => (fence[i] ? ' '.repeat(l.length) : l.replace(/(`+)(?:(?!\1)[^\n])+?\1/g, (s) => ' '.repeat(s.length)))).join('\n');
}
// HTML のコメントを外す。コードの中のコメントは本文の一部なので残す
function stripComments(s) {
  s = String(s || '');
  const masked = maskCode(s);
  const re = /<!--[\s\S]*?-->/g;
  let out = '', last = 0, m;
  while ((m = re.exec(masked))) { out += s.slice(last, m.index); last = re.lastIndex; }
  return out + s.slice(last);
}
// 補足：「<!-- note … -->」か「<!-- 補足 … -->」に書いた、本文の外の説明。カードの要点の下に枠で出す。
// 本文から外し、中身（Markdown）を返す。コードの中のコメントは本文の一部なので残す
const NOTE_MARK = /<!--\s*(?:note|補足)(?=[\s:：]|-->)[\s\S]*?-->/g;
function takeNotes(s) {
  s = String(s || '');
  const masked = maskCode(s);
  const notes = [];
  let out = '', last = 0, m;
  NOTE_MARK.lastIndex = 0;
  while ((m = NOTE_MARK.exec(masked))) {
    notes.push(s.slice(m.index, NOTE_MARK.lastIndex).replace(/^<!--\s*(?:note|補足)\s*[:：]?/, '').replace(/-->$/, '').trim());
    out += s.slice(last, m.index);
    last = NOTE_MARK.lastIndex;
  }
  return { body: out + s.slice(last), note: notes.filter(Boolean).join('\n\n') };
}
const hasContent = (s) => !!stripComments(s).trim();
const trimBlank = (s) => String(s || '').replace(/^(\s*\n)+/, '').replace(/\s+$/, '');
function plain(s) {
  return String(s || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/==/g, '').replace(/[*_`~]+/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}
function firstSentence(src, n) {
  const lines = String(src || '').split('\n');
  const fence = fenceMap(lines);
  for (let i = 0; i < lines.length; i++) {
    if (fence[i]) continue;
    let l = lines[i].trim();
    if (!l || /^(#{1,6}\s|\||<)/.test(l)) continue;
    l = plain(l.replace(/^([-*+]|\d+[.)])\s+/, '').replace(/^>\s?/, ''));
    if (!l) continue;
    const cut = l.search(/[。．！？!?]/);
    const s = cut >= 0 ? l.slice(0, cut + 1) : l;
    return s.length > n ? s.slice(0, n) + '…' : s;
  }
  return '';
}
function hasWideCode(body) {
  const lines = String(body || '').split('\n');
  const fence = fenceMap(lines);
  return lines.some((l, i) => fence[i] && l.length > 76);
}
function hashStr(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h >>> 0); }

// ======================================================================
// 状態：画面のスタック
//   元のビュー（本筋）を根にして、右のチャットで聞くたびに、その答えから子の画面を作る。
//   どの画面も「トピックの一覧（左）」「いまのカード（中央）」「チャット（右）」を持つ。
//   子の画面で結論を出すと、その画面を畳んで親の画面に戻る。上に引き継ぐのは結論1行だけ。
// ======================================================================
function newScreen(p) {
  const id = 's' + (++S.seq);
  S.screens[id] = Object.assign({
    id, parent: null, label: '', topics: [], current: null, status: 'ready', error: '',
    answer: '', lead: '', impact: '', quick: false, version: 0,
  }, p);
  return S.screens[id];
}
function newTopic(p) {
  return Object.assign({
    id: 't' + (++S.seq), title: '', gist: '', gistAuto: true, body: '', note: '', wide: false, seen: false,
    verdict: null, conclusion: '',
    results: [],   // カードの中で実行した SQL の結果
  }, p);
}
// チャット＝右の欄での1つの質問。答えから子の画面を作る
function newChat(s, t, quote, action, question) {
  const c = {
    id: 'c' + (++S.seq), screen: s.id, topic: t.id,
    quote: quote ? quote.text : '', code: !!(quote && quote.code), lines: (quote && quote.lines) || '', from: quote ? quote.from : '',
    action, question: question || '', sessionId: null,
    status: 'loading',   // loading → open（いま見ている）／pending（保留）／done（結論を返した）／error
    verdict: null, conclusion: '', child: null, model: S.prefs.model, effort: S.prefs.effort,
  };
  S.chats[c.id] = c;
  return c;
}
const scr = () => S.screens[S.currentId];
const rootScreen = () => S.screens[S.rootId];
const cur = () => { const s = scr(); return s.topics.find((t) => t.id === s.current) || s.topics[0]; };
const chatOf = (s) => (s && s.parent ? S.chats[s.parent.chat] : null);   // この画面を作ったチャット
const chatsIn = (s, topicId) => Object.values(S.chats).filter((c) => c.screen === s.id && (!topicId || c.topic === topicId));
function chatLabel(c, n = 24) {
  if (c.question) return short(c.question, n);
  const say = (ACTIONS[c.action] && ACTIONS[c.action].say) || '質問';
  return c.quote ? `${short(c.quote, Math.max(8, n - say.length - 3))}：${say}` : say;
}
// `-o` の全体像。メインの Claude が stickies.json に書いた「本筋を読む前の地図」を、本筋の先頭に「全体像」のカードとして置く。
// 分身は呼ばないので、待ち時間も費用もかからない。作るのは本筋の画面を作るときだけ（読み込み直しでは保存した状態を戻す）
function overviewTopics(given) {
  const list = given
    .map((src) => ({ title: String((src && src.title) || '').trim() || '全体像', text: String((src && src.text) || '').trim() }))
    .filter((x) => x.text);
  return list.map((x, k) => Object.assign(makeTopic(x.title, '', x.text), { overview: true, group: '全体像', part: k + 1, parts: list.length }));
}
function pathOf(s) {
  const out = [s];
  let p = s;
  while (p.parent) { p = S.screens[p.parent.screen]; if (!p) break; out.unshift(p); }
  return out;
}
function topicState(s, t) {
  const cs = chatsIn(s, t.id);
  if (cs.some((c) => c.status === 'loading')) return 'busy';
  if (cs.some((c) => c.unread)) return 'arrived';
  if (t.verdict) return t.verdict;
  if (cs.length) return 'talk';
  return t.seen ? 'seen' : 'new';
}
const VERDICT_RANK = { fix: 3, ask: 2, ok: 1 };
const worstVerdict = (list) => list.slice().sort((a, b) => (VERDICT_RANK[b] || 0) - (VERDICT_RANK[a] || 0))[0] || null;

function save() {
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (_) {}
}
// 同じ本筋のときだけ戻す。読み込み直すと、生成中だった答えは受け取れないので、失敗として残す
function restore(hash) {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (!raw) return false;
    const o = JSON.parse(raw);
    if (o.hash !== hash) return false;
    Object.assign(S, o);
    Object.values(S.chats).forEach((c) => {
      if (c.status !== 'loading') return;
      c.status = 'error';
      const child = S.screens[c.child];
      if (child) { child.status = 'error'; child.error = '画面を読み込み直したため、答えを受け取れませんでした。'; }
    });
    Object.values(S.screens).forEach((s) => { if (s.status === 'loading') { s.status = 'error'; s.error = s.error || '画面を読み込み直したため、答えを受け取れませんでした。'; } });
    // 書き直しの途中で読み込み直したら、その答えは受け取れない。もう一度押せるように戻す
    Object.values(S.screens).forEach((s) => {
      if (!s.reworking) return;
      const t = s.topics.find((x) => x.id === s.reworking);
      if (t && t.rework) t.rework.error = '画面を読み込み直したため、書き直した答えを受け取れませんでした。';
      s.reworking = null;
    });
    return true;
  } catch (_) { return false; }
}

// ======================================================================
// 初期化
// ======================================================================
async function init() {
  let data;
  try { data = await fetch('/api/init', { headers: apiHeaders }).then((r) => r.json()); }
  catch (_) { data = null; }
  if (!data || typeof data.markdown !== 'string') {
    data = { markdown: `# 接続できません\n\n${(data && data.error) || 'ローカルサーバーに接続できませんでした。'}`, hasSession: true };
  }
  autoRun = !!data.autoRun;
  SOURCE = parseSource(data.markdown);
  REPO_ROOT = typeof data.root === 'string' && data.root.startsWith('/') ? data.root : '';
  HEAD_ON_REMOTE = typeof data.headOnRemote === 'boolean' ? data.headOnRemote : null;
  // 分け方や状態の形を変えたら SPLIT_VERSION を上げる（同じ本筋でも、保存した古い状態を戻さない）
  const given = Array.isArray(data.stickies) ? data.stickies : [];
  const h = `${hashStr(data.markdown + JSON.stringify(given))}:${SPLIT_VERSION}`;
  if (!restore(h)) {
    const parsed = splitTopics(data.markdown);
    Object.assign(S, { hash: h, seq: 0, docTitle: parsed.title, screens: {}, chats: {} });
    const root = newScreen({ label: '本筋', topics: overviewTopics(given).concat(parsed.topics).map((p) => newTopic(p)) });
    root.current = root.topics[0].id;
    S.rootId = root.id;
    S.currentId = root.id;
  }
  buildForkPrefs(data.fork);
  const title = data.title || S.docTitle || (data.project ? `プロジェクト：${data.project}` : '');
  S.title = title + (data.hasSession ? '' : '（メインのセッションが見つかりません）');
  document.title = title ? `${title} — understand` : 'understand-mode';
  buildStatic();
  cur().seen = true;
  renderAll();
}

// 結論の種類のボタン（分かった・直してほしい・問いが残る）。target は押した時点の対象を返す関数
function buildVerdictButtons(box, target) {
  box.textContent = '';
  Object.entries(VERDICTS).forEach(([k, v]) => {
    const b = el('button', 'vd-type v-' + k);
    b.type = 'button';
    b.dataset.v = k;
    b.setAttribute('role', 'radio');
    b.append(icon(v.icon), document.createTextNode(v.label));
    b.onclick = () => {
      const o = target();
      if (!o) return;
      o.verdict = o.verdict === k ? null : k;
      renderAll();
    };
    box.append(b);
  });
}
const syncVerdictButtons = (box, verdict) => $$('.vd-type', box).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === verdict)));

function buildStatic() {
  // 送信のショートカットは、文字ではなくキーの絵で見せる
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const send = $('#btn-ask');
  send.textContent = '';
  send.append(document.createTextNode('聞く'), el('kbd', null, mac ? '⌘↵' : 'Ctrl↵'));
  send.setAttribute('aria-keyshortcuts', mac ? 'Meta+Enter' : 'Control+Enter');
  $('#quote-clear').append(icon('x'));
  // 右のチャット欄の開閉（上のバーのボタンと、欄の見出しの×）
  const talkBtn = $('#btn-talk');
  talkBtn.prepend(icon('panelRight'));
  talkBtn.onclick = () => setTalk(document.body.classList.contains('talk-closed'));
  $('#btn-talk-close').append(icon('x'));
  $('#btn-talk-close').onclick = () => setTalk(false);
  setTalk(readTalkOpen());
  const dmClose = $('#dm-close');
  dmClose.append(icon('x'));
  dmClose.onclick = closeDiff;
  $('#diff-modal').addEventListener('mousedown', (e) => { if (e.target.id === 'diff-modal') closeDiff(); });

  const quick = $('#quick');
  QUICK.forEach((k) => {
    const b = el('button', 'chip', ACTIONS[k].label);
    b.type = 'button';
    b.onclick = () => askAction(k, null);
    quick.append(b);
  });

  // カードの結論と、この画面の結論
  buildVerdictButtons($('#cv-types'), () => cur());
  buildVerdictButtons($('#ctx-types'), () => chatOf(scr()));

  const menu = $('#sel-menu');
  const addSel = (k) => {
    const b = el('button', k === 'question' ? 'primary' : null, ACTIONS[k].label);
    b.dataset.action = k;
    menu.append(b);
  };
  SEL_MAIN.forEach(addSel);
  menu.append(el('span', 'sep'));
  SEL_MORE.forEach(addSel);
}

// 上部バーの「モデル」「思考量」。選べる値はサーバーから受け取る（サーバーが一覧に無い値を通さないので、画面は一覧を出すだけ）。
// 選んだ値はこのタブの中だけで覚える（作業フォルダごとにポートが変わるので、起動をまたいでは残らない）
function buildForkPrefs(fork) {
  const f = fork || { models: [''], efforts: ['low'], model: '', effort: 'low' };
  if (!S.prefs || !f.models.includes(S.prefs.model) || !f.efforts.includes(S.prefs.effort)) S.prefs = { model: f.model, effort: f.effort };
  const fill = (sel, values, label, key) => {
    sel.textContent = '';
    values.forEach((v) => { const o = el('option', null, label(v)); o.value = v; sel.append(o); });
    sel.value = S.prefs[key];
    sel.onchange = () => { S.prefs[key] = sel.value; save(); };
  };
  fill($('#sel-model'), f.models, (v) => v || '指定しない', 'model');
  fill($('#sel-effort'), f.efforts, (v) => (v === f.effort ? `${v}（既定）` : v), 'effort');
}

// ======================================================================
// 描画
// ======================================================================
let lastReturned = null;   // 直前に結論を返したチャット（親の画面に「次へ」の案内を出すため）
function renderAll() {
  renderCrumbs();
  renderRail();
  renderCard();
  renderTalk();
  renderProgress();
  save();
}

// パンくず。本筋 › 聞いたトピック › 質問 › … の形で、いまの深さを見せる。押すとその画面へ戻る
function renderCrumbs() {
  const box = $('#doc-title');
  box.textContent = '';
  const path = pathOf(scr());
  if (path.length === 1) { box.textContent = S.title || ''; return; }
  const nav = el('nav', 'crumbs top');
  nav.setAttribute('aria-label', 'パンくず');
  path.forEach((s, k) => {
    const last = k === path.length - 1;
    if (!s.parent) {
      const b = el('button', null, '本筋');
      b.type = 'button';
      b.onclick = () => goScreen(s.id);
      nav.append(b);
      return;
    }
    const parent = S.screens[s.parent.screen];
    const c = S.chats[s.parent.chat];
    const t = parent && parent.topics.find((x) => x.id === c.topic);
    nav.append(el('span', 'sep', '›'));
    if (t) {
      const tb = el('button', 'crumb-topic', short(t.title, 16));
      tb.type = 'button';
      tb.onclick = () => goScreen(parent.id, t.id);
      nav.append(tb, el('span', 'sep', '›'));
    }
    if (last) nav.append(el('span', 'here', short(chatLabel(c), 22)));
    else { const b = el('button', null, short(chatLabel(c), 18)); b.type = 'button'; b.onclick = () => goScreen(s.id); nav.append(b); }
  });
  box.append(nav);
}

// 左：いまの画面のトピックだけ
function renderRail() {
  const s = scr();
  const ol = $('#topic-list');
  ol.innerHTML = '';
  $('.rail-label').textContent = s.parent ? '答えのトピック' : 'トピック';
  if (s.status !== 'ready') {
    ol.append(el('li', 'rail-wait', s.status === 'loading' ? '答えを作成中…' : '答えを受け取れませんでした'));
    return;
  }
  let lastGroup = null;
  s.topics.forEach((t, i) => {
    if (t.group && t.group !== lastGroup) ol.append(el('li', 'group-label', t.group));
    lastGroup = t.group || null;
    const li = el('li');
    const b = el('button', 'topic-item' + (t.id === s.current ? ' current' : '') + (t.group ? ' in-group' : ''));
    b.type = 'button';
    const st = topicState(s, t);
    const dot = el('span', 'state', VERDICTS[st] || st === 'busy' ? null : String(i + 1));
    if (VERDICTS[st]) dot.append(icon(VERDICTS[st].icon, 12, 2.5));
    dot.dataset.state = st;
    dot.setAttribute('aria-hidden', 'true');
    const tx = el('span', 'ti-text');
    tx.append(el('span', 'ti-title', t.title));
    // 結論が出たら、要点の代わりに結論を見せる（一覧が「分かったことの地図」になる）
    if (t.verdict && t.conclusion) tx.append(el('span', 'ti-conclusion v-' + t.verdict, t.conclusion));
    else if (t.gist) tx.append(el('span', 'ti-gist', t.gist));
    b.append(dot, tx);
    b.setAttribute('aria-label', `${i + 1}. ${t.title}（${STATE_LABEL[st]}）`);
    if (t.id === s.current) b.setAttribute('aria-current', 'step');
    b.onclick = () => go(t.id);
    li.append(b);
    ol.append(li);
    if (t.id === s.current) requestAnimationFrame(() => b.scrollIntoView({ block: 'nearest' }));
  });
}

// 中央：いまのカード。生成中・失敗の画面では、その状態を出す
function renderCard() {
  const s = scr();
  const card = $('#topic-card');
  const meta = $('#tc-meta');
  const t = s.status === 'ready' ? cur() : null;
  const key = `${s.id}:${s.status}:${s.version}:${t ? t.id : ''}:${t ? t.results.length : 0}`;
  $('#card-verdict').hidden = !t;
  $('.tc-nav').hidden = !t;
  if (renderedCardId !== key) {
    renderedCardId = key;
    meta.innerHTML = '';
    card.classList.remove('wide');
    if (!t) {
      const c = chatOf(s);
      $('#tc-title').textContent = c ? chatLabel(c, 60) : '';
      $('#tc-gist').hidden = true;
      $('#tc-note').hidden = true;
      const body = $('#tc-body');
      body.innerHTML = '';
      if (c && c.quote) body.append(el('div', 'ex-quote' + (c.code ? ' code' : ''), (c.lines ? c.lines + '\n' : '') + c.quote));
      if (s.status === 'loading') {
        meta.append(el('span', 'idx', '答えを作成中'));
        const w = el('div', 'wait-note');
        w.append(el('span', 'spinner'), document.createTextNode(`Claude が答えを作成しています（${c.model || 'モデル指定なし'} · 思考量 ${c.effort}）。届いたら、この画面を答えのトピックで作り直します。`));
        body.append(w);
      } else {
        meta.append(el('span', 'idx', '答えを受け取れませんでした'));
        body.append(el('div', 'msg error', s.error || '失敗しました'));
        const again = el('button', 'btn-outline', 'もう一度聞く');
        again.type = 'button';
        again.onclick = () => retryChat(c);
        body.append(again);
      }
      const back = el('button', 'btn-text', '保留して元の画面へ戻る');
      back.type = 'button';
      back.onclick = () => goScreen(s.parent.screen);
      if (s.parent) body.append(back);
      $('#reader').scrollTop = 0;
      return;
    }
    const idx = s.topics.indexOf(t);
    card.classList.toggle('wide', !!t.wide);
    meta.append(el('span', 'idx', `${idx + 1} / ${s.topics.length}`));
    if (t.group) meta.append(el('span', 'group', `${t.group}　${t.part} / ${t.parts}`));
    // 差分をファイルごとに分けたトピックは、そのファイルを GitHub・エディタで開ける（本文が差分なので「差分」は付けない）
    if (t.file) meta.append(codeActions(t.file, null, null, { diff: false }));
    // 用語のリンクから開いたカードには、元のカードへ戻るボタンを出す
    const from = S.back && S.back.screen === s.id && S.back.to === t.id && s.topics.find((x) => x.id === S.back.from);
    if (from) {
      const b = el('button', 'back-chip');
      b.type = 'button';
      b.append(icon('arrowLeft', 12), document.createTextNode(`${s.topics.indexOf(from) + 1} / ${s.topics.length}「${short(from.title, 14)}」に戻る`));
      b.onclick = () => { S.back = null; go(from.id); };
      meta.append(b);
    }
    $('#tc-title').textContent = t.title;
    const g = $('#tc-gist');
    g.hidden = !(t.gist && !t.gistAuto);
    g.textContent = t.gist;
    // 補足。本文の外の説明なので、本文と分けて要点の下に出す
    const nt = $('#tc-note');
    nt.hidden = !t.note;
    if (t.note) { renderMarkdown(nt, t.note, { screen: s, topic: null }); linkTerms(nt, s, t); } else nt.innerHTML = '';
    renderMarkdown($('#tc-body'), t.body, { screen: s, topic: t });
    linkTerms($('#tc-body'), s, t);
    $('#reader').scrollTop = 0;
    card.classList.remove('enter');
    void card.offsetWidth;
    card.classList.add('enter');
  }
  renderFlags(s, t);
  if (!t) return;
  const idx = s.topics.indexOf(t);
  setNav($('#btn-prev'), s.topics[idx - 1], '前', 'prev');
  setNav($('#btn-next'), s.topics[idx + 1], '次', 'next');
  rehighlight(s, t);
  // カードの結論
  syncVerdictButtons($('#cv-types'), t.verdict);
  const cv = $('#cv-text');
  if (document.activeElement !== cv) cv.value = t.conclusion || '';
  const doneChats = chatsIn(s, t.id).filter((c) => c.status === 'done' && (c.verdict || c.conclusion));
  const draft = $('#btn-cv-draft');
  draft.disabled = !doneChats.length;
  draft.title = doneChats.length ? 'このトピックで結論を返したチャットの結論をまとめます' : 'このトピックのチャットで結論を返すと使えます';
}

function setNav(btn, t, label, dir) {
  btn.disabled = !t;
  btn.textContent = '';
  btn.onclick = null;
  if (!t) return;
  const small = el('small');
  if (dir === 'prev') small.append(icon('arrowLeft', 12), document.createTextNode(label));
  else small.append(document.createTextNode(label), icon('arrowRight', 12));
  btn.append(small, el('span', null, short(t.title, 30)));
  btn.onclick = () => go(t.id);
}

// 本文を描く。図・グラフ・行番号付きのコード・SQL の箱にし、SQL の実行結果をその下に足す
function renderMarkdown(container, text, ctx) {
  container.innerHTML = md(text);
  enhance(container, ctx);
}

// 右：このトピックで聞いたチャットと、子の画面ならその画面の元の質問と結論
function renderTalk() {
  const s = scr();
  const ready = s.status === 'ready';
  const t = ready ? cur() : null;
  renderContext(s);
  $('#talk-title').textContent = 'このトピックで聞く';
  $$('#quick .chip').forEach((b) => { b.disabled = !ready || !canAsk(s); });
  $('#btn-ask').disabled = !ready || !canAsk(s);
  $('#ask-input').disabled = !ready || !canAsk(s);
  $('#ask-input').placeholder = !ready ? '答えが届くと聞けます' : canAsk(s) ? '聞いた質問は下に並びます。続けて聞けます' : 'この画面の元の質問のセッションが無いため、聞けません';
  renderQuoteChip();
  const th = $('#thread');
  th.innerHTML = '';
  if (!t) return;
  const back = lastReturned && S.chats[lastReturned];
  if (back && back.screen === s.id) {
    const n = el('div', 'returned-note');
    n.append(el('strong', null, '結論を返しました'));
    n.append(document.createTextNode(`「${chatLabel(back, 30)}」→ ${VERDICTS[back.verdict || 'ok'].label}。次の文を選ぶか、「次」（j）で次の話に進めます。`));
    th.append(n);
  }
  const list = chatsIn(s, t.id);
  if (!list.length) {
    const e = el('div', 'thread-empty');
    e.append(el('strong', null, 'まだ聞いていません'));
    e.append(document.createTextNode('本文の文を選ぶか、上のボタンで聞くと、ここに並びます。答えが届いたら、押すと答えの画面に移ります。結論を出すと、この画面に戻ります。'));
    th.append(e);
    return;
  }
  list.forEach((c) => th.append(chatItem(c)));
}

// 子の画面を作ったチャットの欄（右の上）。元の質問・答えの結論・この画面の結論・作り直し
function renderContext(s) {
  const box = $('#ctx');
  const c = chatOf(s);
  box.hidden = !c;
  if (!c) return;
  const q = $('#ctx-quote');
  q.hidden = !c.quote;
  q.textContent = (c.lines ? c.lines + '\n' : '') + c.quote;
  q.classList.toggle('code', !!c.code);
  $('#ctx-question').textContent = chatLabel(c, 80);
  const lead = $('#ctx-lead');
  lead.hidden = !s.lead;
  lead.innerHTML = s.lead ? mdInline(`結論：${s.lead}`) : '';
  const imp = $('#ctx-impact');
  imp.hidden = !s.impact;
  imp.textContent = s.impact ? `本筋への影響：${s.impact}` : '';
  syncVerdictButtons($('#ctx-types'), c.verdict);
  const ct = $('#ctx-text');
  if (document.activeElement !== ct) ct.value = c.conclusion || '';
  ct.placeholder = c.drafting ? '下書きを作っています…' : '1行で（例：○○は△△だと分かった）';
  const ready = s.status === 'ready';
  const draft = $('#btn-ctx-draft');
  draft.disabled = !ready || !c.sessionId || !!c.drafting;
  draft.textContent = c.drafting ? '下書き中…' : '議論から下書き';
  const quick = $('#btn-ctx-quick');
  quick.hidden = !(ready && s.quick);
  const ret = $('#btn-ctx-return');
  ret.disabled = !ready || !(c.verdict || (c.conclusion || '').trim());
  ret.title = ret.disabled ? '結論の種類か1行の結論を入れると返せます' : '結論を返して、この画面を畳み、1つ上の画面に戻る';
  $('#ctx-regen').hidden = !ready || !c.sessionId;
  $('#btn-regen').disabled = !ready;
}

function chatItem(c) {
  const st = c.status === 'loading' ? 'busy' : c.unread ? 'arrived' : c.status === 'done' && c.verdict ? c.verdict : c.status === 'error' ? 'error' : 'seen';
  const b = el('button', 'chat-item' + (c.unread ? ' unread' : ''));
  b.type = 'button';
  const dot = el('span', 'state');
  if (VERDICTS[st]) dot.append(icon(VERDICTS[st].icon, 12, 2.5));
  dot.dataset.state = st === 'error' ? 'new' : st;
  const tx = el('span', 'ex-text');
  tx.append(el('span', 'ex-label', chatLabel(c, 40)));
  if (c.status === 'done') tx.append(el('span', 'ex-conclusion v-' + (c.verdict || 'ok'), c.conclusion || VERDICTS[c.verdict || 'ok'].label));
  else tx.append(el('span', 'ex-status', c.unread ? '答えが届きました（開く）' : { loading: '答えを作成中', open: '検討中', pending: '保留', error: '失敗' }[c.status] || ''));
  b.append(dot, tx);
  b.onclick = () => openChat(c);
  return b;
}

function renderProgress() {
  const root = rootScreen();
  const tops = root.topics;
  const d = tops.filter((t) => t.verdict || chatsIn(root, t.id).some((c) => c.status === 'done')).length;
  $('#progress-fill').style.width = tops.length ? `${(d / tops.length) * 100}%` : '0';
  $('#progress-text').textContent = `結論 ${d} / ${tops.length}`;
  const n = collectConclusions().length;
  $('#btn-submit').textContent = n ? `結論を Claude に送る（${n}）` : '結論を Claude に送る';
}

function renderQuoteChip() {
  const chip = $('#quote-chip');
  chip.hidden = !pendingQuote;
  if (pendingQuote) $('#quote-text').textContent = (pendingQuote.lines ? pendingQuote.lines + '　' : '') + pendingQuote.text;
}

// 答えを「結論の1行」「すぐ見せる所」「畳んでおく所（詳しく）」に分ける。
// 子の画面では、結論の1行は右の欄に出し、残り（すぐ見せる所と詳しく）をトピックに分けて中央に出す。
function shapeAnswer(text) {
  let s = String(text || '').replace(/\r\n?/g, '\n').trim();
  let impact = '';
  s = s.replace(/^\s*(?:\*\*)?本筋への影響(?:\*\*)?[：:]\s*(.+)$/m, (_, x) => { impact = x.replace(/\*\*/g, '').trim(); return ''; }).trim();
  let lead = '';
  const first = s.split('\n')[0] || '';
  const lm = first.match(/^\s*(?:\*\*)?結論(?:\*\*)?\s*[：:]\s*(.+?)\s*$/);
  if (lm) { lead = lm[1].replace(/\*\*/g, '').trim(); s = s.slice(first.length).trim(); }
  const lines = s.split('\n');
  const fence = fenceMap(lines);
  let k = -1, tail = '';
  for (let i = 0; i < lines.length; i++) {
    if (fence[i]) continue;
    const mm = lines[i].match(/^\s*(?:\*\*)?詳しく(?:\*\*)?\s*[：:]\s*(.*)$/);
    if (mm) { k = i; tail = mm[1]; break; }
  }
  let main = s, more = '';
  if (k >= 0) {
    main = lines.slice(0, k).join('\n').trim();
    more = [tail, ...lines.slice(k + 1)].join('\n').trim();
  }
  return { lead, main, more, impact };
}

// 本文の中のコードブロックを、図・SQL の箱・行番号付きのコード・グラフにし、SQL の実行結果を足す
function enhance(div, ctx) {
  let result = null;
  div.querySelectorAll('pre > code').forEach((code) => {
    const lang = (code.className.match(/language-([\w-]+)/) || [])[1];
    const pre = code.parentElement;
    if (lang === 'mermaid') {
      const box = el('div', 'diagram-box'); pre.replaceWith(box); renderMermaid(box, code.textContent);
    } else if (lang === 'json') {
      try {
        const j = JSON.parse(code.textContent);
        if (Array.isArray(j.columns) && Array.isArray(j.rows)) {
          result = j;
          const d = el('details', 'result');
          d.open = true;
          d.append(el('summary', null, `結果の表（${j.rows.length}行）`));
          d.append(tableEl(j));
          pre.replaceWith(d);
        }
      } catch (_) {}
    } else if (lang === 'sql' && ctx && ctx.topic) {
      const ph = el('div'); pre.replaceWith(ph); ph.replaceWith(sqlBox(code.textContent, pre, ctx));
    } else if (lang !== 'vega-lite' && lang !== 'vegalite') {
      numberLines(code);
    }
  });
  div.querySelectorAll('pre > code.language-vega-lite, pre > code.language-vegalite').forEach((code) => {
    const box = el('div', 'chart-box'); code.parentElement.replaceWith(box); renderChart(box, code.textContent, result, ctx);
  });
  linkLineRefs(div);
}

// ======================================================================
// 移動
// ======================================================================
function go(id) {
  const s = scr();
  const t = s.topics.find((x) => x.id === id);
  if (!t) return;
  s.current = id;
  t.seen = true;
  pendingQuote = null;
  // 用語のリンクで開いたカード以外へ移ったら、戻り先を忘れる
  if (S.back && (S.back.screen !== s.id || S.back.to !== id)) S.back = null;
  hideMenu();
  hideXref();
  renderAll();
}
// j / k は、いまの画面のトピックの前後へ
function step(d) {
  const s = scr();
  if (s.status !== 'ready') return;
  const i = s.topics.indexOf(cur());
  const n = s.topics[i + d];
  if (n) go(n.id);
}
// 別の画面へ移る。結論を出さずに離れる画面のチャットは保留にする。
// 移り先の祖先は離れたことにならない（子の画面へ潜るときは、いまの画面を保留にしない）
function goScreen(id, topicId) {
  const target = S.screens[id];
  if (!target) return;
  const keep = new Set(pathOf(target).map((x) => x.id));
  let s = scr();
  while (s && !keep.has(s.id) && s.parent) {
    const c = S.chats[s.parent.chat];
    if (c && c.status === 'open') c.status = 'pending';
    s = S.screens[s.parent.screen];
  }
  const tc = chatOf(target);
  if (tc && tc.status === 'pending' && target.status === 'ready') tc.status = 'open';
  if (tc && target.status === 'ready') tc.unread = false;
  S.currentId = id;
  if (topicId) target.current = topicId;
  if (target.status === 'ready' && cur()) cur().seen = true;
  pendingQuote = null;
  hideMenu();
  renderAll();
}
function openChat(c) { if (c.child) goScreen(c.child); }

// ======================================================================
// Claude とのやりとり
// ======================================================================
function setPending(d) {
  pendingCount += d;
  const p = $('#pending');
  p.hidden = pendingCount <= 0;
  p.textContent = pendingCount > 1 ? `Claude が考えています（${pendingCount}）` : 'Claude が考えています';
}

function anchorFor(t, quote) {
  // 全体像のカードは本筋の一部ではないので、そうと分かるように渡す（-o）
  const head = t.overview ? `全体像のカード「${t.title}」（本筋を読む前の地図として、メインの Claude が書いたもの）` : `トピック「${t.title}」`;
  // カードに出している補足も、答える Claude に渡す
  const note = t.note ? `\n\n補足（本文の外。カードの要点の下に出している）：\n${t.note}` : '';
  if (!quote) return `${head}\n${t.body.length > 4000 ? t.body.slice(0, 4000) + '\n…' : t.body}${note}`;
  if (quote.code) return `${head}\n${quote.lines ? quote.lines + '\n' : ''}~~~~\n${quote.text}\n~~~~`;
  return `${head}\n${quote.text}`;
}

// 子の画面で聞くには、その画面を作ったチャットのセッションが要る（そこから分岐する）
const canAsk = (s) => !s.parent || !!(chatOf(s) && chatOf(s).sessionId);

// 右のチャット欄を開く・閉じる。開閉はこのブラウザにだけ覚えさせる（覚えられなくても動く）
const TALK_KEY = 'understand-talk-open';
function readTalkOpen() {
  try { return localStorage.getItem(TALK_KEY) !== '0'; } catch (e) { return true; }
}
function setTalk(open) {
  document.body.classList.toggle('talk-closed', !open);
  const b = $('#btn-talk');
  b.setAttribute('aria-pressed', String(open));
  b.title = open ? 'チャットを閉じる' : 'チャットを開く';
  try { localStorage.setItem(TALK_KEY, open ? '1' : '0'); } catch (e) { /* 覚えられなくても開閉はできる */ }
}

function askAction(action, quote) {
  if (action === 'question') {
    pendingQuote = quote;
    renderQuoteChip();
    setTalk(true);
    $('#ask-input').focus();
    return;
  }
  dive(action, quote, '');
}

function sendQuestion() {
  const ta = $('#ask-input');
  const q = ta.value.trim();
  if (!q) return;
  ta.value = '';
  autoGrow(ta);
  const quote = pendingQuote;
  pendingQuote = null;
  dive('question', quote, q);
}

// 聞く。送っても今の画面に残り、続けて何問でも聞ける（並列）。
// 答えが届いたら子の画面を作っておき、チャットの一覧に「答えが届きました」と出す。押すと、その画面に移る。
// チャットのセッションは、1つ上のチャットのセッションから分岐する（元のビューならメインのセッションから）
async function dive(action, quote, question) {
  const s = scr();
  if (s.status !== 'ready' || !canAsk(s)) return;
  const t = cur();
  const parentChat = chatOf(s);
  const c = newChat(s, t, quote, action, question);
  const child = newScreen({ parent: { screen: s.id, chat: c.id }, label: chatLabel(c), status: 'loading' });
  c.child = child.id;
  lastReturned = null;
  hideMenu();
  try { getSelection().removeAllRanges(); } catch (_) { /* 選択を外せなくても聞ける */ }
  setTalk(true);
  renderAll();
  await requestAnswer(c, child, { action, anchor: anchorFor(t, quote), question, sessionId: parentChat ? parentChat.sessionId : null, continueSession: false });
}

async function requestAnswer(c, child, body) {
  setPending(1);
  const r = await post('/api/ask', body);
  setPending(-1);
  if (!S.chats[c.id]) return;   // 待っている間に破棄された（作り直し）
  if (!r.ok) {
    c.status = 'error';
    child.status = 'error';
    child.error = r.error || '失敗しました';
    return renderAll();
  }
  c.sessionId = r.sessionId || c.sessionId;
  buildFromAnswer(child, r.text);
  // その画面を見ていなければ、開くまで「答えが届きました」として待たせる
  const viewing = S.currentId === child.id;
  c.status = viewing ? 'open' : 'pending';
  c.unread = !viewing;
  renderAll();
  // メインが確認なしで動いているなら、答えの中の SQL はそのまま実行する
  if (autoRun) child.topics.forEach((t) => { const sql = firstSql(t.body); if (sql) runSql(child, t, sql); });
}

function retryChat(c) {
  const child = S.screens[c.child];
  const parent = S.screens[c.screen];
  if (!child || !parent) return;
  const t = parent.topics.find((x) => x.id === c.topic);
  const parentChat = chatOf(parent);
  c.status = 'loading';
  child.status = 'loading';
  child.error = '';
  renderAll();
  const quote = c.quote ? { text: c.quote, code: c.code, lines: c.lines } : null;
  requestAnswer(c, child, { action: c.action, anchor: anchorFor(t, quote), question: c.question, sessionId: parentChat ? parentChat.sessionId : null, continueSession: false });
}

// 答えから画面を作る。結論の1行は右の欄に出し、本文はトピックに分ける。
// 答えが短いときは、結論の1行を結論の欄に入れておき、「分かったので戻る」の1回で戻れるようにする
function buildFromAnswer(s, text) {
  const a = shapeAnswer(text);
  const body = [a.main, a.more].filter(Boolean).join('\n\n') || String(text || '').trim() || '（答えが空です）';
  const parsed = splitTopics(body);
  const c = chatOf(s);
  s.answer = text;
  s.lead = a.lead || firstSentence(body, 80);
  s.impact = a.impact;
  s.topics = parsed.topics.map((p) => newTopic(p));
  s.topics.forEach((t) => { if (t.title === '本筋') t.title = c ? chatLabel(c, 30) : '答え'; });
  s.current = s.topics[0].id;
  s.topics[0].seen = true;
  s.status = 'ready';
  s.error = '';
  s.version += 1;
  // 本筋への影響がある答えでは「分かったので戻る」を出さない（押すと「分かった」で上書きしてしまうため）
  s.quick = plain(body).length <= 300 && s.topics.length === 1 && !a.impact;
  if (c && s.quick && !c.conclusion) c.conclusion = s.lead;
  // 答えが本筋の誤りを指していたら、結論の種類を「直してほしい」にしておく（変えられる）
  if (c && a.impact && !c.verdict) { c.verdict = 'fix'; if (!c.conclusion) c.conclusion = a.impact; }
}

// この画面の結論を返して、1つ上の画面に戻る
function returnChat() {
  const s = scr();
  const c = chatOf(s);
  if (!c) return;
  if (!c.verdict && !(c.conclusion || '').trim()) { $('#ctx-text').focus(); return; }
  if (!c.verdict) c.verdict = 'ok';
  c.status = 'done';
  lastReturned = c.id;
  S.currentId = s.parent.screen;
  const p = scr();
  if (p.topics.some((x) => x.id === c.topic)) p.current = c.topic;
  if (c.verdict === 'fix') markPremise(p, c);
  renderAll();
}

// 前提の変化。「直してほしい」の結論が返ったら、そのカードより後ろのカードは前提が変わった可能性がある。
// 質問したカードに「後ろを作り直す」を出し、後ろのカードには知らせを出す。
// 答えの画面は、その答えを作ったセッションで書き直す。本筋は、メインのセッションから分岐して書き直す（元の main.md は変えない）
function markPremise(s, c) {
  const idx = s.topics.findIndex((x) => x.id === c.topic);
  if (idx < 0 || idx === s.topics.length - 1) return;
  s.topics.slice(idx + 1).forEach((x) => { x.stale = { chat: c.id, from: c.topic }; });
  if (canRework(s)) s.topics[idx].rework = { chat: c.id, armed: false, error: '' };
}
// 答えの画面は、答えを作ったセッションが要る。本筋はメインのセッションから分岐する（見つからなければサーバーが断る）
const canRework = (s) => (s.parent ? !!(chatOf(s) && chatOf(s).sessionId) : true);
function clearPremise(s, chatId) {
  s.topics.forEach((x) => {
    if (x.stale && x.stale.chat === chatId) delete x.stale;
    if (x.rework && x.rework.chat === chatId) delete x.rework;
  });
}
let reworkTimer = null;
async function reworkAfter(s, t) {
  const pc = chatOf(s);
  const src = t.rework && S.chats[t.rework.chat];
  if (!canRework(s) || !src || s.reworking) return;
  const isRoot = !s.parent;
  const idx = s.topics.indexOf(t);
  const later = s.topics.slice(idx + 1);
  const nVerdicts = later.filter((x) => x.verdict).length;
  const nChats = later.reduce((n, x) => n + chatsIn(s, x.id).length, 0);
  // 消えるものがあれば、2回押しで確かめる（答えの作り直しと同じ）
  if ((nVerdicts || nChats) && !t.rework.armed) {
    t.rework.armed = true;
    t.rework.lost = `後ろのカードの結論 ${nVerdicts} 件と、チャット ${nChats} 件（保留を含む）が消えます。`;
    clearTimeout(reworkTimer);
    reworkTimer = setTimeout(() => { if (t.rework) { t.rework.armed = false; renderAll(); } }, 5000);
    return renderAll();
  }
  clearTimeout(reworkTimer);
  later.forEach((x) => chatsIn(s, x.id).forEach((c) => {
    const child = S.screens[c.child];
    if (child) { discardChatsOf(child); delete S.screens[child.id]; }
    delete S.chats[c.id];
  }));
  s.reworking = t.id;
  t.rework.error = '';
  renderAll();
  setPending(1);
  const n = s.topics.length;
  const conclusion = `結論：${src.conclusion || VERDICTS.fix.label}`;
  const format = '1行目に「結論：」で、書き直して何が変わったかを一文で書き、そのあとは話ごとに見出しで区切ってください。';
  // 本筋は、メインのセッションから分岐して書き直す。分岐した先は main.md をそのまま覚えているとは限らないので、後ろの話の今の本文も渡す
  const current = later.map((x) => `## ${x.title}\n${x.body}`).join('\n\n');
  const followUp = isRoot ? [
    `本筋（ユーザーが理解しようとしている文書）の「${t.title}」（${idx + 1} / ${n} 枚目）の話について、ユーザーとの議論で次の結論が出ました。`,
    conclusion,
    `この結論を新しい前提にして、その後ろの話（${idx + 2} 枚目以降）だけを、画面に出すために書き直してください。`,
    '元の文書のファイルは書き換えないでください。',
    `${idx + 1} 枚目までの話は繰り返さないでください。`,
    format,
    '',
    '書き直す後ろの話の、今の本文は次のとおりです。',
    current.length > 8000 ? `${current.slice(0, 8000)}\n…` : current,
  ] : [
    `直前の答えの「${t.title}」（${idx + 1} / ${n} 枚目）の話について、ユーザーとの議論で次の結論が出ました。`,
    conclusion,
    `この結論を新しい前提にして、その後ろの話（${idx + 2} 枚目以降：${later.map((x) => `「${x.title}」`).join('、')}）だけを書き直してください。`,
    `${idx + 1} 枚目までの話は繰り返さないでください。`,
    format,
  ];
  const r = await post('/api/ask', {
    followUp: followUp.join('\n'),
    // 本筋の2回目からは、1回目に分岐したセッションに続けて頼む（書き直した中身を覚えているため）
    sessionId: isRoot ? (s.reworkSession || null) : pc.sessionId,
    continueSession: isRoot ? !!s.reworkSession : true,
  });
  setPending(-1);
  s.reworking = null;
  if (!S.screens[s.id] || !s.topics.includes(t)) return renderAll();   // 待っている間に画面ごと作り直された
  if (!r.ok) { t.rework.error = r.error || '書き直せませんでした'; return renderAll(); }
  if (isRoot) s.reworkSession = r.sessionId || s.reworkSession;
  else pc.sessionId = r.sessionId || pc.sessionId;
  const a = shapeAnswer(r.text);
  const body = [a.main, a.more].filter(Boolean).join('\n\n') || String(r.text || '').trim();
  const fresh = splitTopics(body).topics.map((p) => newTopic(Object.assign(p, { rewritten: a.lead || '前提を変えて書き直しました。' })));
  if (!fresh.length) { t.rework.error = '書き直した答えが空でした'; return renderAll(); }
  fresh.forEach((x) => { if (x.title === '本筋') x.title = '書き直した話'; });
  s.topics = s.topics.slice(0, idx + 1).concat(fresh);
  delete t.rework;
  s.version += 1;
  renderAll();
}
// カードの上に出す、前提の変化の知らせ。状態が変わるたびに描き直す
function renderFlags(s, t) {
  const box = $('#tc-flags');
  box.innerHTML = '';
  if (!t) return;
  const idx = s.topics.indexOf(t);
  const n = s.topics.length;
  const conclusionOf = (id) => { const c = S.chats[id]; return c ? (c.conclusion || VERDICTS.fix.label) : ''; };
  if (s.reworking === t.id) {
    const f = el('div', 'tc-flag');
    f.append(el('span', 'spinner'), document.createTextNode(`この結論を前提にして、${idx + 2} / ${n} 以降を書き直しています。`));
    box.append(f);
  } else if (t.rework) {
    const f = el('div', 'tc-flag');
    f.append(el('p', 'tf-head', `この結論で、後ろの ${n - idx - 1} 枚の前提が変わります。`));
    f.append(el('p', 'tf-body', `結論：${conclusionOf(t.rework.chat)}`));
    // 本筋は元の文書を変えず、画面のカードだけを書き直す。結論はこれまでどおりメインに送る
    if (!s.parent) f.append(el('p', 'tf-hint', '元の文書は変えず、画面のカードだけを書き直します。結論は「直してほしい」として、メインの Claude にも送ります。'));
    if (t.rework.armed) f.append(el('p', 'tf-warn', t.rework.lost || ''));
    if (t.rework.error) f.append(el('p', 'tf-warn', t.rework.error));
    const row = el('div', 'tf-actions');
    const go = el('button', 'btn-primary', t.rework.armed ? 'もう一度押すと作り直す' : `${idx + 2} / ${n} 以降を作り直す`);
    go.type = 'button';
    go.disabled = !!s.reworking;
    go.onclick = () => reworkAfter(s, t);
    const keep = el('button', 'btn-text', 'そのまま');
    keep.type = 'button';
    keep.onclick = () => { clearPremise(s, t.rework.chat); renderAll(); };
    row.append(go, keep);
    f.append(row);
    box.append(f);
  }
  if (t.stale && s.reworking !== t.stale.from) {
    const from = s.topics.find((x) => x.id === t.stale.from);
    const f = el('div', 'tc-flag');
    f.append(el('p', 'tf-head', `${from ? `${s.topics.indexOf(from) + 1} / ${n}「${short(from.title, 20)}」` : '前のカード'}の議論で、前提が変わった可能性があります。`));
    f.append(el('p', 'tf-body', `結論：${conclusionOf(t.stale.chat)}`));
    if (from && from.rework) f.append(el('p', 'tf-hint', 'そのカードで、後ろを作り直せます。'));
    const row = el('div', 'tf-actions');
    const close = el('button', 'btn-text', '閉じる');
    close.type = 'button';
    close.onclick = () => { delete t.stale; renderAll(); };
    row.append(close);
    f.append(row);
    box.append(f);
  }
  if (t.rewritten) {
    const f = el('div', 'tc-flag done');
    f.append(el('p', 'tf-head', '前提を変えて書き直したカードです。'));
    f.append(el('p', 'tf-body', t.rewritten));
    if (!s.parent) f.append(el('p', 'tf-hint', '元の文書とは違う、書き直した文です。'));
    box.append(f);
  }
}
function quickReturn() {
  const s = scr();
  const c = chatOf(s);
  if (!c) return;
  c.verdict = 'ok';
  if (!(c.conclusion || '').trim()) c.conclusion = s.lead;
  returnChat();
}

// この画面の結論の下書き。カードの結論と、この画面で結論を返したチャットの結論を材料にして、Claude に1行で書かせる
async function draftScreenConclusion() {
  const s = scr();
  const c = chatOf(s);
  if (!c || !c.sessionId || c.drafting) return;
  const notes = [
    ...s.topics.filter((t) => t.verdict).map((t) => `- カード「${t.title}」：${VERDICTS[t.verdict].label}${t.conclusion ? `：${t.conclusion}` : ''}`),
    ...chatsIn(s).filter((x) => x.status === 'done' && x.verdict).map((x) => `- 質問「${chatLabel(x, 40)}」：${VERDICTS[x.verdict].label}${x.conclusion ? `：${x.conclusion}` : ''}`),
  ];
  c.drafting = true; setPending(1); renderAll();
  const r = await post('/api/ask', { action: 'conclude', anchor: `質問「${chatLabel(c, 60)}」への答えについての議論。${notes.length ? `この画面で出た結論：\n${notes.join('\n')}` : ''}`, sessionId: c.sessionId, continueSession: true });
  c.drafting = false; setPending(-1);
  if (r.ok) {
    c.sessionId = r.sessionId || c.sessionId;
    const line = String(r.text || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
    const m = line.replace(/\*\*/g, '').match(/^「?(分かった|直してほしい|問いが残る)[：:]\s*(.+?)」?$/);
    if (m) { c.verdict = VERDICT_BY_WORD[m[1]]; c.conclusion = m[2].trim(); }
    else { c.conclusion = line; if (!c.verdict) c.verdict = 'ok'; }
  } else {
    s.error = r.error || '結論の下書きを作れませんでした';
  }
  renderAll();
}

// カードの結論の下書き。このトピックで結論を返したチャットの結論を束ねる（Claude を呼ばない）
function draftTopicConclusion() {
  const s = scr();
  const t = cur();
  const done = chatsIn(s, t.id).filter((c) => c.status === 'done' && (c.verdict || c.conclusion));
  if (!done.length) return;
  t.verdict = worstVerdict(done.map((c) => c.verdict || 'ok'));
  t.conclusion = done.filter((c) => (c.verdict || 'ok') === t.verdict).map((c) => c.conclusion).filter(Boolean).join(' / ');
  renderAll();
}

// この画面の答えを作り直す。画面は深くしない。
// その画面で出したカードの結論とチャット（保留を含む）は消えるので、あるときは件数を示して2回押しで確かめる
let regenArmed = false;
let regenTimer = null;
function discardChatsOf(s) {
  chatsIn(s).forEach((c) => {
    const child = S.screens[c.child];
    if (child) { discardChatsOf(child); delete S.screens[child.id]; }
    delete S.chats[c.id];
  });
}
async function regenerate() {
  const s = scr();
  const c = chatOf(s);
  if (!c || !c.sessionId || s.status !== 'ready') return;
  const instr = $('#regen-text').value.trim() || 'もっと分かりやすく';
  const nVerdicts = s.topics.filter((t) => t.verdict).length;
  const nChats = chatsIn(s).length;
  const note = $('#regen-note');
  if ((nVerdicts || nChats) && !regenArmed) {
    regenArmed = true;
    note.textContent = `この画面で出した結論 ${nVerdicts} 件と、この画面のチャット ${nChats} 件（保留を含む）が消えます。もう一度押すと作り直します。`;
    $('#btn-regen').textContent = 'もう一度押すと作り直す';
    clearTimeout(regenTimer);
    regenTimer = setTimeout(resetRegen, 5000);
    return;
  }
  resetRegen();
  discardChatsOf(s);
  s.status = 'loading';
  renderAll();
  setPending(1);
  const r = await post('/api/ask', { followUp: `直前の答えを、次の指示に従って作り直してください。形はこれまでと同じにすること（1行目に結論、長いときは見出しで話ごとに区切る）。\n指示：${instr}`, sessionId: c.sessionId, continueSession: true });
  setPending(-1);
  if (!r.ok) { s.status = 'error'; s.error = r.error || '作り直せませんでした'; return renderAll(); }
  c.sessionId = r.sessionId || c.sessionId;
  $('#regen-text').value = '';
  buildFromAnswer(s, r.text);
  renderAll();
}
function resetRegen() {
  regenArmed = false;
  clearTimeout(regenTimer);
  $('#regen-note').textContent = '';
  $('#btn-regen').textContent = '作り直す';
}

// 回答の中の最初の ```sql を取り出す
function firstSql(text) {
  const m = (text || '').match(/(?:```|~~~)sql\s*\n([\s\S]*?)(?:```|~~~)/);
  return m ? m[1].trim() : null;
}

// SQL はカードの中で実行し、結果を同じカードの SQL の下に足す。
// その画面を作ったチャットのセッションで実行する（元のビューの SQL は、分岐したセッションが無いので実行しない）
async function runSql(s, t, sql) {
  const c = chatOf(s);
  if (!c || !c.sessionId || t.running) return;
  t.running = true; setPending(1); renderedCardId = null; renderAll();
  const used = { model: S.prefs.model, effort: S.prefs.effort };
  const r = await post('/api/runsql', { sessionId: c.sessionId, sql });
  t.running = false; setPending(-1);
  if (r.ok) { c.sessionId = r.sessionId || c.sessionId; t.results.push({ sql: sql.trim(), text: r.text, at: now(), auto: autoRun, ...used }); }
  else t.results.push({ sql: sql.trim(), error: r.error || 'SQLを実行できませんでした', at: now() });
  renderedCardId = null;
  renderAll();
}

// ======================================================================
// 本文の印（チャットの出どころ）
// ======================================================================
// 本文の、チャットで聞いた文に蛍光ペンを引く。結論を返したチャットは、文の後ろに結論の印を付ける（押すと開く）
function rehighlight(s, t) {
  const root = $('#tc-body');
  root.querySelectorAll('.q-badge').forEach((b) => b.remove());
  root.querySelectorAll('mark.q').forEach((mk) => { mk.replaceWith(...mk.childNodes); });
  root.normalize();
  chatsIn(s, t.id).forEach((c) => {
    if (!c.quote || c.from !== 'topic') return;
    const marks = highlightText(root, c.quote);
    marks.forEach((mk) => {
      mk.className = 'q' + (c.status === 'done' ? ' resolved' : '');
      mk.dataset.chat = c.id;
      mk.title = c.status === 'done' ? `結論：${c.conclusion || VERDICTS[c.verdict || 'ok'].label}` : `${chatLabel(c, 30)}（${c.status === 'loading' ? '答えを作成中' : c.unread ? '答えが届きました。開く' : '開く'}）`;
      mk.onclick = () => openChat(c);
    });
    const last = marks[marks.length - 1];
    if (last && c.status === 'done' && c.verdict) {
      const badge = el('button', 'q-badge v-' + c.verdict);
      badge.type = 'button';
      badge.title = `結論：${c.conclusion || VERDICTS[c.verdict].label}`;
      badge.setAttribute('aria-label', badge.title);
      badge.append(icon(VERDICTS[c.verdict].icon, 10, 3));
      badge.onclick = () => openChat(c);
      last.after(badge);
    }
  });
}

// 選んだ文を、本文のどこから来たか探して mark で包む。
// つまずきどころが2つある。
//   1. 太字やインラインコードをまたぐと、テキストノードが分かれる → つないでから探す
//   2. 段落の途中の改行は、画面では空白に見える。ブラウザが返す選択文字列は空白だが、
//      DOMの中は改行のまま → 空白の種類をそろえてから比べる
function highlightText(root, text) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    if (n.parentElement.closest('mark.q, .diagram-box, .chart-box, .sql-box, textarea')) continue;
    nodes.push(n);
  }
  const flat = nodes.map((x) => x.data).join('');
  let norm = '';
  const back = [];
  for (let i = 0; i < flat.length; i++) {
    if (/\s/.test(flat[i])) {
      if (norm.endsWith(' ')) continue;
      norm += ' ';
    } else {
      norm += flat[i];
    }
    back.push(i);
  }
  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  const firstLine = text.split('\n').map((s) => s.trim()).find(Boolean) || '';
  const candidates = [text, firstLine, firstLine.slice(0, 40)].map(squash).filter((s, i, a) => s && a.indexOf(s) === i);
  let start = -1, end = -1;
  for (const c of candidates) {
    const at = norm.indexOf(c);
    if (at >= 0) { start = back[at]; end = back[at + c.length - 1] + 1; break; }
  }
  if (start < 0) return [];
  const segments = [];
  let pos = 0;
  for (const node of nodes) {
    const len = node.data.length;
    const s = Math.max(start, pos), e = Math.min(end, pos + len);
    if (s < e) segments.push({ node, from: s - pos, to: e - pos });
    pos += len;
    if (pos >= end) break;
  }
  return segments.map(({ node, from, to }) => {
    const r = document.createRange();
    r.setStart(node, from); r.setEnd(node, to);
    const mk = document.createElement('mark');
    r.surroundContents(mk); // 1つのテキストノードの中なので安全に包める
    return mk;
  });
}

// ======================================================================
// コード・図・グラフ・SQL
// ======================================================================
// コードに行番号を付ける（diffなら追加・削除行に色）
function numberLines(code) {
  const pre = code.parentElement;
  const isDiff = code.classList.contains('language-diff');
  const file = pre.dataset.file || '';
  const start = parseInt(pre.dataset.start, 10) || 1;
  const lines = code.textContent.replace(/\n$/, '').split('\n');
  code.textContent = '';
  let oldNo = 0, newNo = 0;
  if (file) {
    const last = start + lines.length - 1;
    const label = isDiff ? file : (pre.dataset.start ? `${file}　${start}〜${last}行目` : file);
    const h = el('div', 'code-file');
    h.append(el('span', 'cf-name', label));
    pre.before(h);
  }
  const head = file ? pre.previousElementSibling : null;
  const hasHunk = lines.some((l) => l.startsWith('@@'));
  let inHunk = false;
  lines.forEach((line, i) => {
    const span = el('span', 'ln', line);
    let label = String(i + start);
    if (isDiff) {
      // diff：@@ 見出しがあれば変更後の行番号、なければ番号なしで色だけ付ける
      label = '';
      const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (h) { oldNo = +h[1]; newNo = +h[2]; inHunk = true; span.classList.add('hunk'); }
      else if (/^(diff |index |--- |\+\+\+ )/.test(line)) { inHunk = false; span.classList.add('meta'); }
      else if (line.startsWith('+')) { span.classList.add('add'); if (hasHunk && inHunk) label = String(newNo++); }
      else if (line.startsWith('-')) { span.classList.add('del'); if (hasHunk && inHunk) label = String(oldNo++); }
      else if (hasHunk && inHunk) { label = String(newNo); oldNo++; newNo++; }
    }
    span.dataset.line = label;
    code.append(span);
  });
  pre.classList.add('numbered');
  // 見出しに、実際の差分・GitHub・エディタへ移動するボタンを付ける。差分の抜粋なら、変更後の行番号の範囲を使う
  if (head && head.classList.contains('code-file')) {
    const nums = [...code.querySelectorAll('.ln:not(.del)')].map((x) => +x.dataset.line).filter((x) => x > 0);
    const from = isDiff ? nums[0] : start;
    const to = isDiff ? nums[nums.length - 1] : start + lines.length - 1;
    head.append(codeActions(file, from, to));
  }
}

// ======================================================================
// 実際の差分・コードへ移動する
// ======================================================================
const REF_RE = /^(?!-)[A-Za-z0-9._/^~-]{1,100}$/;
// 本筋の1行目の <!-- source: repo=… pr=… base=… head=… -->。値は形を検査してから使う
function parseSource(markdown) {
  const text = String(markdown || '');
  const m = /<!--\s*source:\s*([\s\S]*?)-->/.exec(maskCode(text));
  if (!m) return null;
  const o = {};
  text.slice(m.index, m.index + m[0].length).replace(/\b(repo|pr|base|head)=([^\s>]+)/g, (_, k, v) => { o[k] = v; return ''; });
  if (o.repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(o.repo)) delete o.repo;
  if (o.pr && !/^\d{1,7}$/.test(o.pr)) delete o.pr;
  ['base', 'head'].forEach((k) => { if (o[k] && !REF_RE.test(o[k])) delete o[k]; });
  return Object.keys(o).length ? o : null;
}
async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
// GitHub の該当行。PR なら Files changed の行（アンカーはファイルパスの SHA-256）、なければ head のコミットのファイル
// PR でなく、head が GitHub に無い（push 前）なら、ファイルのリンクは作れない
const headMissingOnGithub = () => !!(SOURCE && !SOURCE.pr && SOURCE.head && HEAD_ON_REMOTE === false);
const headMissingNote = () => `コミット ${SOURCE.head.slice(0, 7)} は GitHub にまだありません（push すると開けます）`;
async function githubUrl(file, from, to) {
  if (!SOURCE || !SOURCE.repo || !file || headMissingOnGithub()) return null;
  const rng = (p) => (from ? `${p}${from}${to && to !== from ? `-${p}${to}` : ''}` : '');
  if (SOURCE.pr) return `https://github.com/${SOURCE.repo}/pull/${SOURCE.pr}/files#diff-${await sha256hex(file)}${rng('R')}`;
  if (SOURCE.head) return `https://github.com/${SOURCE.repo}/blob/${SOURCE.head}/${file.split('/').map(encodeURIComponent).join('/')}${from ? '#' + rng('L') : ''}`;
  return null;
}
const shellQuote = (s) => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
function codeActions(file, from, to, { diff = true } = {}) {
  const box = el('span', 'code-actions');
  if (diff && SOURCE) {
    const d = el('button', null, '差分');
    d.type = 'button';
    d.title = 'このファイルの実際の差分を開く';
    d.onclick = () => openDiff(file, from, to);
    box.append(d);
  }
  if (SOURCE && SOURCE.repo && headMissingOnGithub()) {
    const off = el('span', 'gh-off', 'GitHub');
    off.title = headMissingNote();
    off.setAttribute('aria-disabled', 'true');
    box.append(off);
  } else if (SOURCE && SOURCE.repo && (SOURCE.pr || SOURCE.head)) {
    const a = el('a', null, 'GitHub');
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = SOURCE.pr ? `PR #${SOURCE.pr} の差分の該当行を開く` : 'GitHub でファイルの該当行を開く';
    a.href = SOURCE.pr ? `https://github.com/${SOURCE.repo}/pull/${SOURCE.pr}/files` : `https://github.com/${SOURCE.repo}`;
    githubUrl(file, from, to).then((u) => { if (u) a.href = u; }).catch(() => {});
    box.append(a);
  }
  const abs = REPO_ROOT ? `${REPO_ROOT}/${file}` : file;
  if (REPO_ROOT) {
    const v = el('a', null, 'VS Code');
    v.href = `vscode://file${encodeURI(abs)}${from ? `:${from}` : ''}`;
    v.title = '手元の作業ツリーのファイルを VS Code で開く（PR のブランチとは中身が違うことがある）';
    box.append(v);
  }
  const vim = el('button', null, 'vim');
  vim.type = 'button';
  vim.title = 'vim で開くコマンドをコピーする';
  vim.onclick = () => {
    const cmd = `vim ${from ? `+${from} ` : ''}${shellQuote(abs)}`;
    if (navigator.clipboard) navigator.clipboard.writeText(cmd);
    vim.textContent = 'コピーしました';
    setTimeout(() => { vim.textContent = 'vim'; }, 1500);
  };
  box.append(vim);
  return box;
}

// 本文の「56〜62行」「63行で」を、同じまとまりの抜粋の該当行へのリンクにする
const LINE_REF = /(\d{1,5})\s*(?:〜|～|~|-|–|から)\s*(\d{1,5})\s*行目?|(\d{1,5})\s*行目|(\d{1,5})\s*行(?=[でのにをはがと、。）)\s])/g;
function linkLineRefs(root) {
  const pres = [...root.querySelectorAll('pre.numbered')];
  if (!pres.length) return;
  const linesOf = new Map(pres.map((p) => [p, new Set([...p.querySelectorAll('.ln')].map((x) => x.dataset.line).filter(Boolean))]));
  const findPre = (a, b) => pres.find((p) => linesOf.get(p).has(String(a)) && linesOf.get(p).has(String(b)));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) {
    if (!n.parentElement.closest('pre, code, mark.q, .lineref, .diagram-box, .chart-box, .sql-box, .code-file')) nodes.push(n);
  }
  nodes.forEach((node) => {
    const text = node.data;
    const parts = [];
    let last = 0, m;
    LINE_REF.lastIndex = 0;
    while ((m = LINE_REF.exec(text))) {
      const a = +(m[1] || m[3] || m[4]);
      const b = +(m[2] || a);
      const pre = b >= a ? findPre(a, b) : null;
      if (!pre) continue;
      parts.push(document.createTextNode(text.slice(last, m.index)));
      const btn = el('button', 'lineref', m[0]);
      btn.type = 'button';
      btn.title = '抜粋の該当行を見る';
      btn.onclick = () => showLines(pre, a, b);
      parts.push(btn);
      last = m.index + m[0].length;
    }
    if (!parts.length) return;
    parts.push(document.createTextNode(text.slice(last)));
    node.replaceWith(...parts);
  });
}
// 抜粋の a〜b 行に色を付けて、そこまで動かす。差分なら変更後の行を優先する
function showLines(pre, a, b) {
  $$('pre.numbered .ln.hl').forEach((x) => x.classList.remove('hl'));
  let lines = [...pre.querySelectorAll('.ln')].filter((x) => x.dataset.line && +x.dataset.line >= a && +x.dataset.line <= b);
  const kept = lines.filter((x) => !x.classList.contains('del'));
  if (kept.length) lines = kept;
  lines.forEach((x) => x.classList.add('hl'));
  if (lines[0]) lines[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ======================================================================
// 用語のリンク
//   同じ画面のほかのカードで説明している用語を、本文の中でリンクにする。押すと、その場に番号・題・要点を出す。
//   用語は、トピックの印の「用語」（最優先）、題に含まれる ID、題の頭の英字やコードの名前、題そのもの（6字以上）から拾う。
// ======================================================================
const ID_TOKEN = /#\d{1,6}|[A-Za-z]{1,8}-\d{1,4}|[一-龠々ァ-ヶー]{1,6}\d{1,4}/g;
const COUNTER = /^[件個つ回行枚本人名日週分秒字割倍点種台%％]$/;
const TITLE_STOP = new Set(['概要', 'はじめに', '背景', '補足', '前提', '全体像', '一言でいうと', '読むときのポイント', '本筋', '答え']);
function termIndex(s) {
  // 用語 → { id: それを説明しているトピックの id, quoted: 「」で囲まれたときだけリンクにするか }（先に登録したものを残す）
  const map = new Map();
  const put = (term, id, quoted) => { const k = String(term || '').trim(); if (k.length >= 2 && !map.has(k)) map.set(k, { id, quoted: !!quoted }); };
  s.topics.forEach((t) => (t.terms || []).forEach((x) => put(x, t.id)));
  s.topics.forEach((t) => {
    const title = t.title || '';
    // 「例外4件」「逸脱6件」のように数を数えている所は、ID として扱わない
    [...title.matchAll(ID_TOKEN)].forEach((m) => {
      if (!COUNTER.test(title[m.index + m[0].length] || '')) put(m[0], t.id);
    });
    // 題の頭の英字やコードの名前は、その題の主語（「readscope の現状」の readscope）。
    // ただし、ほかのカードの半数を超える所に出てくる語は文書全体の主題なので拾わない（「jet で新しく作る検査」の jet）
    const head = title.match(/^`?([A-Za-z_][A-Za-z0-9_.:/-]{2,})/);
    if (head && !isThemeWord(s, head[1], t)) put(head[1], t.id);
    if (title.length >= 6 && !TITLE_STOP.has(title)) put(title, t.id);
  });
  // 見出しと節の名前は、「」で囲んで指したときだけリンクにする（下の「試行で確かめること」、「確かめたこと」の1）。
  // 印に題を書くと元の見出しは本文から外れるが、文書の中では見出しの名前で指されるため
  s.topics.forEach((t) => headingNames(t).forEach((h) => put(h, t.id, true)));
  return map;
}
// 題のカードを除いた、ほかのカードの何枚に出てくるかで決める。
// 答えから作る子の画面は2〜4枚と少ないので、3枚以上に出たときだけ主題とみなす（「readscope の現状」型のリンクを消さない）
function isThemeWord(s, word, self) {
  const re = new RegExp(`(^|[^A-Za-z0-9_])${escRe(word)}(?![A-Za-z0-9_])`);
  const others = s.topics.filter((t) => t !== self);
  const hits = others.filter((t) => re.test(`${t.title}\n${t.body}`)).length;
  return hits >= 3 && hits > others.length / 2;
}
// トピックが持つ見出しの名前。印で外した見出し、節の名前、本文の中の見出し。「1. 」のような番号は外した形も足す
function headingNames(t) {
  const names = [t.heading, t.group];
  const lines = String(t.body || '').split('\n');
  const fence = fenceMap(lines);
  lines.forEach((l, i) => {
    const m = !fence[i] && l.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m) names.push(plain(m[1]));
  });
  return names.filter(Boolean).flatMap((h) => [h, h.replace(/^\d+[.)．]\s*/, '')]);
}
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function linkTerms(root, s, t) {
  const map = termIndex(s);
  // 今のカードで説明している用語はリンクにしない
  const terms = [...map.keys()].filter((k) => map.get(k).id !== t.id).sort((a, b) => b.length - a.length);
  if (!terms.length) return;
  const re = new RegExp(terms.map(escRe).join('|'), 'g');
  const done = new Set();   // 1枚のカードでは、用語ごとに最初の1か所だけをリンクにする
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) {
    // 文中の `名前` はリンクにする。コードの抜粋・差分・図・SQL の中はリンクにしない
    if (!n.parentElement.closest('pre, a, button, .code-file, .diagram-box, .chart-box, .sql-box, .sql-result')) nodes.push(n);
  }
  nodes.forEach((node) => {
    const text = node.data;
    const parts = [];
    let last = 0, m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      const term = m[0];
      const before = text[m.index - 1] || '', after = text[m.index + term.length] || '';
      // 語の途中に当たったものは外す（readscopeX、決定80 の 決定8 など）
      if (/[A-Za-z0-9_]$/.test(term) && /[A-Za-z0-9_]/.test(after)) continue;
      if (/^[A-Za-z0-9_#]/.test(term) && /[A-Za-z0-9_]/.test(before)) continue;
      const { id, quoted } = map.get(term);
      // 「」で囲まれていなければ、次の文字から探し直す（内側のほかの用語を飛ばさない）
      if (quoted && !(before === '「' && after === '」')) { re.lastIndex = m.index + 1; continue; }
      if (done.has(term)) continue;
      done.add(term);
      parts.push(document.createTextNode(text.slice(last, m.index)));
      const b = el('button', 'xref', term);
      b.type = 'button';
      const target = s.topics.find((x) => x.id === id);
      const no = target ? s.topics.indexOf(target) + 1 : 0;
      b.title = target ? `${no} / ${s.topics.length}「${target.title}」で説明しています` : '';
      // 行き先のカードの番号を、語の右肩に出す。「下の」「末尾の」のような位置の言葉が、どのカードを指すかが分かる
      if (no) { const sup = el('span', 'xref-no', String(no)); sup.setAttribute('aria-hidden', 'true'); b.append(sup); }
      b.onclick = (e) => { e.stopPropagation(); showXref(b, s, id); };
      parts.push(b);
      last = m.index + term.length;
    }
    if (!parts.length) return;
    parts.push(document.createTextNode(text.slice(last)));
    node.replaceWith(...parts);
  });
}
// その場に、説明しているカードの番号・題・要点を出す。「このトピックを開く」で移り、「戻る」で戻れる
function showXref(anchor, s, id) {
  const t = s.topics.find((x) => x.id === id);
  if (!t) return;
  hideMenu();
  const pop = $('#xref-pop');
  $('#xp-meta').textContent = `${s.topics.indexOf(t) + 1} / ${s.topics.length}`;
  $('#xp-title').textContent = t.title;
  $('#xp-gist').textContent = t.gist || firstSentence(t.body, 120) || '';
  $('#xp-open').onclick = () => { hideXref(); S.back = { screen: s.id, from: cur().id, to: t.id }; go(t.id); };
  pop.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - 8) top = r.top - h - 8;
  pop.style.left = left + 'px';
  pop.style.top = Math.max(64, top) + 'px';
  $('#xp-open').focus();
}
function hideXref() { $('#xref-pop').hidden = true; }
$('#xp-close').onclick = hideXref;
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#xref-pop, .xref')) hideXref(); });
$('#reader').addEventListener('scroll', hideXref, { passive: true });

// そのファイルの実際の差分を、アプリの中で開く（手元の git、無ければ gh pr diff）
async function openDiff(file, from, to) {
  hideMenu();
  $('#dm-title').textContent = file;
  $('#dm-via').textContent = '差分を取得しています…';
  const body = $('#dm-body');
  body.textContent = '';
  const gh = $('#dm-github');
  gh.hidden = true;
  githubUrl(file, from, to).then((u) => { if (u) { gh.href = u; gh.hidden = false; } }).catch(() => {});
  $('#diff-modal').hidden = false;
  const q = new URLSearchParams({ file, base: (SOURCE && SOURCE.base) || '', head: (SOURCE && SOURCE.head) || '', pr: (SOURCE && SOURCE.pr) || '', repo: (SOURCE && SOURCE.repo) || '' });
  let r;
  try { r = await fetch('/api/diff?' + q, { headers: apiHeaders }).then((x) => x.json()); }
  catch (_) { r = { ok: false, error: 'ローカルサーバーに接続できませんでした。' }; }
  if (!r.ok) { $('#dm-via').textContent = r.error || '差分を取得できませんでした'; return; }
  $('#dm-via').textContent = `取得元：${r.via}${headMissingOnGithub() ? `。${headMissingNote()}` : ''}`;
  if (!r.diff.trim()) { body.append(el('p', 'muted', 'このファイルに差分はありません。')); return; }
  const pre = el('pre');
  const code = el('code', 'language-diff', r.diff.replace(/\n$/, ''));
  pre.append(code);
  body.append(pre);
  numberLines(code);
  if (from) showLines(pre, from, to || from);
}
function closeDiff() { $('#diff-modal').hidden = true; }

// 選択範囲がコードの何行目かを返す
function lineRangeOf(range) {
  const ln = (n) => (n.nodeType === 1 ? n : n.parentElement).closest('.ln');
  const a = ln(range.startContainer), b = ln(range.endContainer);
  if (!a && !b) return '';
  const x = (a || b).dataset.line, y = (b || a).dataset.line;
  const pre = (a || b).closest('pre');
  const file = pre && pre.dataset.file ? pre.dataset.file + ' ' : '';
  if (!x && !y) return file.trim();
  return file + (x === y || !y ? `${x}行目` : `${x}〜${y}行目`);
}

// SQL の箱。承認して実行すると、結果を箱の下に足す。実行は質問ではないので、画面は深くしない
function sqlBox(sql, pre, ctx) {
  const s = ctx.screen, t = ctx.topic;
  const res = t.results.filter((r) => r.sql === sql.trim());
  const ran = res.length > 0;
  const runnable = !!(chatOf(s) && chatOf(s).sessionId);
  const wrap = el('div', 'sql-wrap');
  const box = el('div', 'sql-box' + (ran ? ' ran' : ''));
  const head = el('div', 'sql-head');
  head.append(el('span', null, ran ? '実行したSQL' : t.running ? '実行しています…' : !runnable ? 'SQL（本筋の SQL はここでは実行しません）' : autoRun ? '提案されたSQL（まもなく実行します）' : '提案されたSQL（まだ実行していません）'));
  head.append(el('span', 'spacer'));
  const code = pre.querySelector('code');
  if (!ran && runnable) {
    const edit = el('button', 'btn-mini', '直す');
    edit.onclick = () => {
      const on = code.getAttribute('contenteditable') === 'true';
      code.setAttribute('contenteditable', on ? 'false' : 'true');
      edit.textContent = on ? '直す' : '直し終わった';
      if (!on) code.focus();
    };
    const run = el('button', 'btn-run', '承認して実行');
    run.disabled = !!t.running;
    run.onclick = () => runSql(s, t, code.textContent);
    head.append(edit, run);
  }
  const copy = el('button', 'btn-mini', 'コピー');
  copy.onclick = () => navigator.clipboard && navigator.clipboard.writeText(code.textContent);
  head.append(copy);
  box.append(head, pre);
  wrap.append(box);
  res.forEach((r) => wrap.append(sqlResult(r, ctx)));
  return wrap;
}

function sqlResult(r, ctx) {
  const d = el('div', 'sql-result');
  if (r.error) { d.append(el('div', 'msg error', r.error)); return d; }
  const a = shapeAnswer(r.text);
  if (a.lead) { const p = el('p', 'ans-lead'); p.innerHTML = mdInline(a.lead); d.append(p); }
  const body = el('div', 'md');
  body.innerHTML = md([a.main, a.more].filter(Boolean).join('\n\n'));
  enhance(body, { screen: ctx.screen, topic: null });
  d.append(body);
  d.append(el('div', 'source-line', `出典：Claudeが取得した結果（${r.at} に${r.auto ? '実行' : '承認して実行'}）。グラフの値は結果の表から描いています。`));
  if (r.effort) d.append(el('div', 'ans-meta', `${r.model || 'モデル指定なし'} · 思考量 ${r.effort}`));
  return d;
}

function tableEl(j) {
  const wrap = el('div', 'result-table md');
  const t = el('table');
  const tr = el('tr');
  j.columns.forEach((c) => tr.append(el('th', null, String(c))));
  t.append(tr);
  j.rows.slice(0, 200).forEach((r) => {
    const row = el('tr');
    r.forEach((v) => row.append(el('td', null, v == null ? '' : String(v))));
    t.append(row);
  });
  wrap.append(t);
  return wrap;
}

// Vega-Lite のグラフを描く。
// result があれば（議論のSQL結果）その値を差し込み、なければ spec が持っているデータをそのまま使う（本筋）。
function renderChart(box, text, result, t) {
  try {
    const spec = JSON.parse(text);
    if (result) {
      spec.data = { values: result.rows.map((r) => Object.fromEntries(result.columns.map((c, i) => [c, r[i]]))) };
    } else if (!spec.data || (!spec.data.values && !spec.data.url)) {
      throw new Error('グラフのデータがありません');
    }
    spec.width = 'container';
    spec.autosize = { type: 'fit', contains: 'padding' };
    if (!spec.height) spec.height = 220;
    spec.$schema = spec.$schema || 'https://vega.github.io/schema/vega-lite/v6.json';
    vegaEmbed(box, spec, { actions: false, renderer: 'svg' })
      .then(({ view }) => {
        // 値を押して質問できるのは、議論のSQL結果から描いたグラフだけ
        if (!result || !t) return;
        box.title = '点や棒をクリックすると、その値について質問できます';
        view.addEventListener('click', (_e, item) => {
          if (!item || !item.datum) return;
          const datum = Object.fromEntries(Object.entries(item.datum).filter(([k]) => !k.startsWith('Symbol') && result.columns.includes(k)));
          askAction('question', { text: 'グラフの値：' + JSON.stringify(datum), code: false, lines: '', from: 'chart' });
        });
      })
      .catch((err) => { box.textContent = 'グラフを描けませんでした：' + err.message; });
  } catch (e) {
    box.textContent = e.message;
  }
}

async function renderMermaid(box, code) {
  const id = 'mm' + (++mmSeq);
  try {
    const { svg } = await mermaid.render(id, code);
    box.innerHTML = svg;
  } catch (e) {
    const tmp = document.getElementById('d' + id); if (tmp) tmp.remove();
    box.innerHTML = '';
    box.append(el('p', null, '図を描けませんでした。元の記述：'));
    const p = el('pre'); p.textContent = code; box.append(p);
  }
}

// ======================================================================
// 選択メニュー
// ======================================================================
document.addEventListener('mouseup', (e) => {
  if (e.target.closest('#sel-menu')) return;
  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    if (!text || !sel.rangeCount) return hideMenu();
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const host = (node.nodeType === 1 ? node : node.parentElement).closest('.selectable');
    if (!host) return hideMenu();
    const inCode = !!(node.nodeType === 1 ? node : node.parentElement).closest('pre') || !!(range.startContainer.parentElement && range.startContainer.parentElement.closest('pre'));
    selCtx = { text: text.slice(0, inCode ? 3000 : 600), code: inCode, lines: inCode ? lineRangeOf(range) : '', from: host.dataset.source };
    showMenu(range.getBoundingClientRect());
  }, 0);
});
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#sel-menu')) hideMenu(); });
$('#reader').addEventListener('scroll', hideMenu, { passive: true });
$('#thread').addEventListener('scroll', hideMenu, { passive: true });

function showMenu(rect) {
  const m = $('#sel-menu');
  m.hidden = false;
  const w = m.offsetWidth, h = m.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left));
  let top = rect.bottom + 8;
  if (top + h > window.innerHeight - 8) top = rect.top - h - 8;
  top = Math.min(Math.max(64, top), window.innerHeight - h - 8);
  m.style.left = left + 'px';
  m.style.top = top + 'px';
}
function hideMenu() { $('#sel-menu').hidden = true; }

$('#sel-menu').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-action]');
  if (!b || !selCtx) return;
  const quote = selCtx;
  selCtx = null;
  hideMenu();
  window.getSelection().removeAllRanges();
  askAction(b.dataset.action, quote);
});

// ======================================================================
// 入力欄・結論
// ======================================================================
function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; }
const askInput = $('#ask-input');
askInput.addEventListener('input', () => autoGrow(askInput));
askInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); sendQuestion(); }
});
$('#btn-ask').onclick = sendQuestion;
$('#quote-clear').onclick = () => { pendingQuote = null; renderQuoteChip(); };

// カードの結論の1行
const cvText = $('#cv-text');
cvText.addEventListener('input', () => {
  const t = cur();
  if (!t) return;
  t.conclusion = cvText.value;
  // 文を書き始めたのに種類が無ければ「分かった」にしておく（あとで変えられる）
  if (t.conclusion.trim() && !t.verdict) { t.verdict = 'ok'; syncVerdictButtons($('#cv-types'), 'ok'); }
  renderRail(); renderProgress(); save();
});
cvText.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); cvText.blur(); } });
$('#btn-cv-draft').onclick = draftTopicConclusion;

// この画面の結論の1行。Enter で結論を返す
const ctxText = $('#ctx-text');
ctxText.addEventListener('input', () => {
  const c = chatOf(scr());
  if (!c) return;
  c.conclusion = ctxText.value;
  if (c.conclusion.trim() && !c.verdict) { c.verdict = 'ok'; syncVerdictButtons($('#ctx-types'), 'ok'); }
  $('#btn-ctx-return').disabled = !(c.verdict || c.conclusion.trim());
  save();
});
ctxText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!$('#btn-ctx-return').disabled) returnChat(); }
});
$('#btn-ctx-draft').onclick = draftScreenConclusion;
$('#btn-ctx-quick').onclick = quickReturn;
$('#btn-ctx-return').onclick = returnChat;
$('#btn-regen').onclick = regenerate;
$('#regen-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); regenerate(); } });

// キーボード：j / k で前後のトピック、/ で質問欄
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideMenu(); hideXref(); if (!$('#diff-modal').hidden) closeDiff(); else if (!$('#submit-modal').hidden) closeSubmit(); return; }
  if (!$('#submit-modal').hidden || !$('#done').hidden || !$('#diff-modal').hidden) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'textarea' || tag === 'input' || tag === 'select' || e.target.isContentEditable) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'j') { e.preventDefault(); step(1); }
  else if (e.key === 'k') { e.preventDefault(); step(-1); }
  else if (e.key === '/') { e.preventDefault(); setTalk(true); askInput.focus(); }
});

// ======================================================================
// 結論を集めて送る
// ======================================================================
// 元のビューのトピックごとに、トピックの結論を主にし、そのトピックで結論を返したチャットの結論を下に付ける。
// 子・孫の画面の議論は送らない。結論はそれぞれのチャットの結論1行に織り込まれている
function collectConclusions() {
  const root = rootScreen();
  const items = [];
  root.topics.forEach((t) => {
    const chats = chatsIn(root, t.id).filter((c) => c.status === 'done' && c.verdict);
    if (!t.verdict && !chats.length) return;
    items.push({ t, chats, verdict: t.verdict || worstVerdict(chats.map((c) => c.verdict)), text: (t.conclusion || '').trim(), label: `${t.group ? t.group + ' › ' : ''}${t.title}${t.rewritten ? '（前提を変えて書き直したカード）' : ''}` });
  });
  return items;
}
const chatLine = (c) => `「${chatLabel(c, 40)}」→ ${VERDICTS[c.verdict].label}${c.conclusion ? `：${c.conclusion}` : ''}`;

function composeReturn() {
  const items = collectConclusions();
  const note = $('#sm-note').value.trim();
  if (!items.length && !note) return '';
  const out = ['understand-mode で、本筋をトピックごとに確かめた結論です。'];
  if (note) out.push('', note);
  const head = (x) => `【${x.label}】${x.text || (x.t.verdict ? VERDICTS[x.t.verdict].label : 'トピックの結論なし')}`;
  const subs = (x) => {
    const lines = [];
    if (!x.chats.length) { const h = firstSentence(x.t.body, 50); if (h) lines.push(`トピックの冒頭：「${h}」`); }
    x.chats.forEach((c) => lines.push(`${chatLine(c)}${c.quote ? `（本筋の該当箇所：「${short(c.quote, 50)}」）` : ''}`));
    return lines;
  };
  const section = (title, list, numbered) => {
    if (!list.length) return;
    out.push('', `## ${title}`);
    list.forEach((x, i) => { out.push(`${numbered ? `${i + 1}.` : '-'} ${head(x)}`); subs(x).forEach((l) => out.push(`   - ${l}`)); });
  };
  section('直してほしいこと', items.filter((x) => x.verdict === 'fix'), true);
  section('残った問い', items.filter((x) => x.verdict === 'ask'), true);
  section('分かったこと', items.filter((x) => x.verdict === 'ok'), false);
  return out.join('\n');
}

function openSubmit() {
  hideMenu();
  const box = $('#sm-groups');
  box.innerHTML = '';
  const all = collectConclusions();
  ['fix', 'ask', 'ok'].forEach((k) => {
    const items = all.filter((x) => x.verdict === k);
    if (!items.length) return;
    const g = el('section', 'sm-group');
    const h = el('h2');
    const dot = el('span', 'state');
    dot.append(icon(VERDICTS[k].icon, 12, 2.5));
    dot.dataset.state = k;
    h.append(dot, document.createTextNode(VERDICTS[k].label), el('span', 'count', `${items.length}件`));
    g.append(h);
    items.forEach((x) => {
      const b = el('button', 'sm-item');
      b.type = 'button';
      b.append(el('span', 't', x.label), el('span', 'c', x.text || (x.t.verdict ? VERDICTS[x.t.verdict].label : 'トピックの結論なし（チャットの結論だけを送ります）')));
      x.chats.forEach((c) => b.append(el('span', 'sub', chatLine(c))));
      b.onclick = () => { closeSubmit(); goScreen(S.rootId, x.t.id); };
      g.append(b);
    });
    box.append(g);
  });
  const none = rootScreen().topics.length - all.length;
  const pend = Object.values(S.chats).filter((c) => c.status === 'pending').length;
  if (!all.length) box.append(el('p', 'sm-empty', 'まだ結論がありません。カードの下の「このトピックの結論」か、チャットで結論を返すと、ここに集まります。'));
  else if (none) box.append(el('p', 'sm-empty', `結論の無いトピック ${none}件は送りません。`));
  if (pend) box.append(el('p', 'sm-empty', `保留のチャット ${pend}件は送りません。`));
  updatePreview();
  resetNoneButton();
  $('#submit-modal').hidden = false;
  $('#btn-sm-send').focus();
}
function closeSubmit() { $('#submit-modal').hidden = true; }
function updatePreview() { $('#sm-preview-text').textContent = composeReturn() || '（本筋に返すことはありません）'; }
$('#sm-note').addEventListener('input', updatePreview);
$('#btn-submit').onclick = openSubmit;
$('#btn-sm-back').onclick = closeSubmit;
$('#submit-modal').addEventListener('mousedown', (e) => { if (e.target.id === 'submit-modal') closeSubmit(); });
$('#btn-sm-send').onclick = () => finishWith(composeReturn());

// 「何も返さず閉じる」は2回押しで確かめる（ブラウザの確認ダイアログを使わない）
let noneTimer = null;
function resetNoneButton() { clearTimeout(noneTimer); const b = $('#btn-sm-none'); b.dataset.armed = ''; b.textContent = '何も返さず閉じる'; }
$('#btn-sm-none').onclick = () => {
  const b = $('#btn-sm-none');
  if (b.dataset.armed) return finishWith('');
  b.dataset.armed = '1';
  b.textContent = 'もう一度押すと閉じます';
  noneTimer = setTimeout(resetNoneButton, 3000);
};

async function finishWith(text) {
  const btn = $('#btn-sm-send');
  btn.disabled = true;
  const r = await post('/api/return', { text });
  btn.disabled = false;
  if (!r.ok) { $('#sm-preview-text').textContent = '送れませんでした：' + (r.error || ''); return; }
  try { sessionStorage.removeItem(STORE_KEY); } catch (_) {}
  closeSubmit();
  // 何も送らなかったときに「送りました」と出さない
  $('#done-title').textContent = text ? '送りました' : '閉じました';
  $('#done-text').textContent = text
    ? 'Claude Code が受け取って、作業を始めます。このタブは閉じて大丈夫です。'
    : 'Claude Code には何も送っていません。このタブは閉じて大丈夫です。';
  $('#done').hidden = false;
  // スクリプトで開いたタブでなければ閉じられない。閉じられなくても困らない
  setTimeout(() => { try { window.close(); } catch (_) {} }, 1500);
}

init();
