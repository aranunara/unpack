'use strict';
// understand-mode フロントエンド（依存：marked / DOMPurify / mermaid / vega-embed）
// 本筋をトピックのカードに分け、1枚ずつ読んで議論し、トピックごとの結論を集めてメインに送る。
// 一度に目に入る情報を1トピックに絞ることで、「何の話だっけ？」を起こさないようにする。

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const STORE_KEY = 'understand-topics-v1';
const SPLIT_VERSION = 3;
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
const STATE_LABEL = { new: '未読', seen: '読んだ', talk: '議論中', busy: '考え中', ok: '分かった', fix: '直してほしい', ask: '問いが残る' };

const S = { hash: '', docTitle: '', topics: [], current: null, seq: 0 };
let autoRun = false;       // メインが確認なしで動いているか。/api/init で届く
let pendingCount = 0;
let selCtx = null;         // 選んだ文
let pendingQuote = null;   // 質問欄に添える引用 { text, code, lines, from }
let mmSeq = 0;
let renderedCardId = null;
let threadSig = '';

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
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' });

const md = (text) => DOMPurify.sanitize(marked.parse(text || ''));
const mdInline = (text) => DOMPurify.sanitize(marked.parseInline(text || ''));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = (t, n = 28) => { const s = (t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const now = () => new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

async function post(url, body) {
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
  marks.forEach((mk, i) => {
    let body = text.slice(mk.end, i + 1 < marks.length ? marks[i + 1].start : text.length);
    let title = mk.meta.title || '';
    // 印の直後の見出しは題と重なるので本文から外す（題が無ければ、見出しを題にする）
    const hm = body.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*(?:\n|$)/);
    if (hm) { if (!title) title = plain(hm[2]); body = body.slice(hm[0].length); }
    topics.push(makeTopic(title, mk.meta.gist || '', body));
  });
  return { title: pre.title, topics };
}

// 「<!-- topic: 題 | 要点 -->」と、複数行の「title: / gist:」の両方を受け付ける
function parseMeta(s) {
  const t = String(s || '').trim();
  if (t.startsWith(':') || t.startsWith('：')) {
    const [a, ...b] = t.slice(1).split(/\s*[|｜]\s*/);
    return { title: (a || '').trim(), gist: b.join(' ').trim() };
  }
  const o = {};
  t.split('\n').forEach((l) => {
    const mm = l.match(/^\s*(title|gist|題|要点)\s*[:：]\s*(.*)$/);
    if (mm) o[{ 題: 'title', 要点: 'gist' }[mm[1]] || mm[1]] = mm[2].trim();
  });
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
  return parts.map((p, k) => ({ title: p.title, gist: p.gist, gistAuto: true, body: p.body, group: t.title, part: k + 1, parts: parts.length }));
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
    topics.push({ title: s.file, gist: `+${add}行 −${del}行`, gistAuto: true, body: '~~~~diff\n' + (hunks.length ? hunks : chunk).join('\n') + '\n~~~~', wide: true });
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

function makeTopic(title, gist, body) {
  body = trimBlank(stripComments(body));
  const autoTitle = !title;
  if (autoTitle) title = firstSentence(body, 26).replace(/[。．]$/, '');
  // 題を本文の最初の文から作ったときは、要点に同じ文を重ねない
  return { title, gist: gist || (autoTitle ? '' : firstSentence(body, 70)), gistAuto: !gist, body };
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
const hasContent = (s) => !!stripComments(s).trim();
const trimBlank = (s) => String(s || '').replace(/^(\s*\n)+/, '').replace(/\s+$/, '');
function plain(s) {
  return String(s || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]+/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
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
// 状態
// ======================================================================
function newTopic(p) {
  return Object.assign({
    id: 't' + (++S.seq), title: '', gist: '', gistAuto: true, body: '', wide: false, origin: null, seen: false,
    sessionId: null, messages: [], verdict: null, conclusion: '', busy: false, drafting: false,
  }, p);
}
const cur = () => S.topics.find((t) => t.id === S.current) || S.topics[0];
const topicById = (id) => S.topics.find((t) => t.id === id);
function stateOf(t) {
  if (t.busy || t.drafting) return 'busy';
  if (t.verdict) return t.verdict;
  if (t.messages.length) return 'talk';
  return t.seen ? 'seen' : 'new';
}
function isDescendant(t, ancestorId) {
  let o = t.origin;
  while (o) { if (o.from === ancestorId) return true; const p = topicById(o.from); o = p && p.origin; }
  return false;
}

function save() {
  try {
    const copy = JSON.parse(JSON.stringify(S));
    copy.topics.forEach((t) => { t.busy = false; t.drafting = false; });
    sessionStorage.setItem(STORE_KEY, JSON.stringify(copy));
  } catch (_) {}
}
// 同じ本筋のときだけ戻す（作業フォルダが変われば本筋も変わる）
function restore(hash) {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (!raw) return false;
    const o = JSON.parse(raw);
    if (o.hash !== hash) return false;
    Object.assign(S, o);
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
  // 分け方を変えたら SPLIT_VERSION を上げる（同じ本筋でも、保存した古い分け方を戻さない）
  const h = `${hashStr(data.markdown)}:${SPLIT_VERSION}`;
  if (!restore(h)) {
    const parsed = splitTopics(data.markdown);
    S.hash = h; S.seq = 0; S.docTitle = parsed.title;
    S.topics = parsed.topics.map((p) => newTopic(p));
    S.current = S.topics[0].id;
  }
  const title = data.title || S.docTitle || (data.project ? `プロジェクト：${data.project}` : '');
  $('#doc-title').textContent = title + (data.hasSession ? '' : '（メインのセッションが見つかりません）');
  document.title = title ? `${title} — understand` : 'understand-mode';
  buildStatic();
  cur().seen = true;
  renderAll();
}

function buildStatic() {
  // 送信のショートカットは、文字ではなくキーの絵で見せる
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const send = $('#btn-ask');
  send.textContent = '';
  send.append(document.createTextNode('送信'), el('kbd', null, mac ? '⌘↵' : 'Ctrl↵'));
  send.setAttribute('aria-keyshortcuts', mac ? 'Meta+Enter' : 'Control+Enter');
  const clear = $('#quote-clear');
  clear.textContent = '';
  clear.append(icon('x'));

  const quick = $('#quick');
  QUICK.forEach((k) => {
    const b = el('button', 'chip', ACTIONS[k].label);
    b.type = 'button';
    b.onclick = () => askAction(k, null);
    quick.append(b);
  });

  const vt = $('#vd-types');
  Object.entries(VERDICTS).forEach(([k, v]) => {
    const b = el('button', 'vd-type v-' + k);
    b.type = 'button';
    b.dataset.v = k;
    b.setAttribute('role', 'radio');
    b.append(icon(v.icon), document.createTextNode(v.label));
    b.onclick = () => {
      const t = cur();
      t.verdict = t.verdict === k ? null : k;
      renderAll();
      if (t.verdict && !t.conclusion) $('#vd-text').focus();
    };
    vt.append(b);
  });

  const menu = $('#sel-menu');
  const addSel = (k) => {
    const b = el('button', k === 'question' ? 'primary' : null, ACTIONS[k].label);
    b.dataset.action = k;
    menu.append(b);
  };
  SEL_MAIN.forEach(addSel);
  menu.append(el('span', 'sep'));
  SEL_MORE.forEach(addSel);
  menu.append(el('span', 'sep'));
  const spin = el('button', null, '別のトピックに切り出す');
  spin.dataset.action = 'spin';
  menu.append(spin);
}

// ======================================================================
// 描画
// ======================================================================
function renderAll() {
  renderRail();
  renderCard();
  renderTalk();
  renderProgress();
  save();
}

function renderRail() {
  const ol = $('#topic-list');
  ol.innerHTML = '';
  let lastGroup = null;
  S.topics.forEach((t, i) => {
    // 大きなトピックを分けたものは、親の題の下にまとめる
    if (t.group && t.group !== lastGroup) ol.append(el('li', 'group-label', t.group));
    lastGroup = t.group || (t.origin ? lastGroup : null);
    const li = el('li');
    const b = el('button', 'topic-item' + (t.id === S.current ? ' current' : '') + (t.origin ? ' child' : '') + (t.group ? ' in-group' : ''));
    b.type = 'button';
    const st = stateOf(t);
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
    if (t.id === S.current) b.setAttribute('aria-current', 'step');
    b.onclick = () => go(t.id);
    li.append(b);
    ol.append(li);
    if (t.id === S.current) requestAnimationFrame(() => b.scrollIntoView({ block: 'nearest' }));
  });
}

function renderCard() {
  const t = cur();
  if (!t) return;
  const idx = S.topics.indexOf(t);
  const card = $('#topic-card');
  if (renderedCardId !== t.id) {
    card.classList.toggle('wide', !!t.wide);
    const meta = $('#tc-meta');
    meta.innerHTML = '';
    meta.append(el('span', null, `${idx + 1} / ${S.topics.length}`));
    if (t.group) meta.append(el('span', 'group', `${t.group}　${t.part} / ${t.parts}`));
    if (t.origin) {
      const p = topicById(t.origin.from);
      const o = el('button', 'origin', `「${short(p ? p.title : '', 18)}」から切り出し`);
      o.type = 'button';
      o.onclick = () => go(t.origin.from);
      meta.append(o);
    }
    $('#tc-title').textContent = t.title;
    const g = $('#tc-gist');
    g.hidden = !(t.gist && !t.gistAuto);
    g.textContent = t.gist;
    renderMarkdown($('#tc-body'), t.body);
    $('#reader').scrollTop = 0;
    card.classList.remove('enter');
    void card.offsetWidth;
    card.classList.add('enter');
    renderedCardId = t.id;
  } else {
    $('#tc-meta span').textContent = `${idx + 1} / ${S.topics.length}`;
  }
  setNav($('#btn-prev'), S.topics[idx - 1], '前', 'prev');
  setNav($('#btn-next'), S.topics[idx + 1], '次', 'next');
  rehighlight(t);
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

function renderMarkdown(container, text) {
  container.innerHTML = md(text);
  container.querySelectorAll('pre > code').forEach((code) => {
    if (code.classList.contains('language-mermaid')) {
      const box = el('div', 'diagram-box'); code.parentElement.replaceWith(box); renderMermaid(box, code.textContent);
    } else if (code.classList.contains('language-vega-lite') || code.classList.contains('language-vegalite')) {
      // 本筋のグラフは自前のデータを持っている（議論のようにSQL結果を差し込まない）
      const box = el('div', 'chart-box'); code.parentElement.replaceWith(box); renderChart(box, code.textContent, null, null);
    } else {
      numberLines(code);
    }
  });
}

function renderTalk() {
  const t = cur();
  if (!t) return;
  $$('#quick .chip').forEach((b) => { b.disabled = !!t.busy; });
  const sig = `${t.id}|${t.messages.length}|${t.busy}|${t.verdict === 'fix' && !!t.conclusion}`;
  if (sig !== threadSig) {
    const sameTopic = threadSig.split('|')[0] === t.id;
    threadSig = sig;
    const th = $('#thread');
    th.innerHTML = '';
    if (!t.messages.length && !t.busy) {
      const e = el('div', 'thread-empty');
      e.append(el('strong', null, 'まだ話していません'));
      e.append(document.createTextNode('本文の文を選ぶとその文について、上のボタンでこのトピック全体について聞けます。'));
      th.append(e);
    }
    t.messages.forEach((m, i) => th.append(renderMessage(t, m, i)));
    if (t.busy) th.append(el('div', 'msg thinking', 'Claude が考えています…'));
    // 新しい答えは、結論の行から読めるように先頭を見せる
    requestAnimationFrame(() => {
      const last = th.lastElementChild;
      if (!last) return;
      if (!sameTopic) { th.scrollTop = th.scrollHeight; return; }
      th.scrollTop += last.getBoundingClientRect().top - th.getBoundingClientRect().top - 12;
    });
  }
  $('#btn-ask').disabled = !!t.busy;
  renderQuoteChip();
  $$('#vd-types .vd-type').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === t.verdict)));
  const vt = $('#vd-text');
  if (document.activeElement !== vt) vt.value = t.conclusion || '';
  vt.placeholder = t.drafting ? '下書きを作っています…' : '1行で（例：○○は△△だと分かった）';
  $('#verdict').classList.toggle('drafting', !!t.drafting);
  const bc = $('#btn-conclude');
  bc.disabled = !t.sessionId || !!t.busy || !!t.drafting;
  bc.textContent = t.drafting ? '下書き中…' : '議論から下書き';
  bc.title = t.sessionId ? '議論の中身から、結論を1行で下書きします' : 'まず何か聞くと使えます';
}

function renderProgress() {
  const n = S.topics.length;
  const d = S.topics.filter((t) => t.verdict).length;
  $('#progress-fill').style.width = n ? `${(d / n) * 100}%` : '0';
  $('#progress-text').textContent = `結論 ${d} / ${n}`;
  $('#btn-submit').textContent = d ? `結論を Claude に送る（${d}）` : '結論を Claude に送る';
}

function renderQuoteChip() {
  const chip = $('#quote-chip');
  chip.hidden = !pendingQuote;
  if (pendingQuote) $('#quote-text').textContent = (pendingQuote.lines ? pendingQuote.lines + '　' : '') + pendingQuote.text;
}

function renderMessage(t, m, i) {
  if (m.role === 'user') {
    const w = el('div', 'msg user');
    w.dataset.mi = i;
    if (m.quote) {
      const q = el('button', 'quote' + (m.code ? ' code' : ''), (m.lines ? m.lines + '\n' : '') + m.quote);
      q.type = 'button';
      q.title = m.from === 'topic' ? '本文のこの場所へ' : '';
      q.onclick = () => jumpToMark(i);
      w.append(q);
    }
    w.append(el('div', 'bubble', m.text));
    return w;
  }
  if (m.role === 'error') return el('div', 'msg error', m.text);
  return renderAnswer(t, m, i);
}

function renderAnswer(t, m, i) {
  const w = el('div', 'msg assistant');
  w.dataset.mi = i;
  const a = shapeAnswer(m.text);
  if (a.lead) { const p = el('p', 'ans-lead'); p.innerHTML = mdInline(a.lead); w.append(p); }
  let result = null;
  if (a.main) {
    const d = el('div', 'md selectable'); d.dataset.source = 'answer'; d.innerHTML = md(a.main);
    result = enhance(d, t, m, result);
    w.append(d);
  }
  if (a.more) {
    const det = el('details', 'ans-more');
    det.open = a.moreOpen;
    det.append(el('summary', null, `詳しく（${plain(a.more).length}字）`));
    const d = el('div', 'md selectable'); d.dataset.source = 'answer'; d.innerHTML = md(a.more);
    result = enhance(d, t, m, result);
    det.append(d);
    w.append(det);
  }
  if (m.kind === 'result') {
    w.append(el('div', 'source-line', `出典：Claudeが取得した結果（${m.at} に${m.auto ? '実行' : '承認して実行'}）。グラフの値は結果の表から描いています。`));
  }
  if (a.impact) {
    const line = el('div', 'impact-line');
    line.append(el('span', null, '本筋への影響：' + a.impact));
    if (!(t.verdict === 'fix' && t.conclusion)) {
      const b = el('button', 'btn-mini', '結論にする');
      b.type = 'button';
      b.onclick = () => { t.verdict = 'fix'; if (!t.conclusion) t.conclusion = a.impact; renderAll(); $('#vd-text').focus(); };
      line.append(b);
    }
    w.append(line);
  }
  return w;
}

// 答えを「結論の1行」「すぐ見せる所」「畳んでおく所（詳しく）」に分ける。
// 形を守らない答えでも崩さない。SQL・図・表のある所は畳まない（承認のボタンが隠れるため）。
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
  const special = /(```|~~~)\s*(sql|mermaid|vega-?lite|json)/;
  if (k >= 0) {
    main = lines.slice(0, k).join('\n').trim();
    more = [tail, ...lines.slice(k + 1)].join('\n').trim();
  } else if (!lead && plain(s).length > 200 && !special.test(s)) {
    const blocks = blocksOf(lines, fence);
    if (blocks.length > 1) { main = blocks[0]; more = blocks.slice(1).join('\n\n'); }
  }
  return { lead, main, more, moreOpen: special.test(more), impact };
}

// 答えの中のコードブロックを、図・結果の表・SQLの箱・行番号付きのコード・グラフにする
function enhance(div, t, m, result) {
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
          d.append(el('summary', null, `結果の表（${j.rows.length}行）`));
          d.append(tableEl(j));
          pre.replaceWith(d);
        }
      } catch (_) {}
    } else if (lang === 'sql') {
      const ph = el('div'); pre.replaceWith(ph); ph.replaceWith(sqlBox(t, m, code.textContent, pre));
    } else if (lang !== 'vega-lite' && lang !== 'vegalite' && (pre.dataset.file || lang === 'diff')) {
      numberLines(code);
    }
  });
  div.querySelectorAll('pre > code.language-vega-lite, pre > code.language-vegalite').forEach((code) => {
    const box = el('div', 'chart-box'); code.parentElement.replaceWith(box); renderChart(box, code.textContent, result, t);
  });
  return result;
}

// ======================================================================
// 移動
// ======================================================================
function go(id) {
  const t = topicById(id);
  if (!t) return;
  S.current = id;
  t.seen = true;
  pendingQuote = null;
  hideMenu();
  renderAll();
}
function step(d) {
  const i = S.topics.indexOf(cur());
  const n = S.topics[i + d];
  if (n) go(n.id);
}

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
  const head = `トピック「${t.title}」`;
  if (!quote) return `${head}\n${t.body.length > 4000 ? t.body.slice(0, 4000) + '\n…' : t.body}`;
  if (quote.code) return `${head}\n${quote.lines ? quote.lines + '\n' : ''}~~~~\n${quote.text}\n~~~~`;
  return `${head}\n${quote.text}`;
}

function askAction(action, quote) {
  if (action === 'question') {
    pendingQuote = quote;
    renderQuoteChip();
    $('#ask-input').focus();
    return;
  }
  ask(cur(), { action, quote });
}

// トピックの最初の質問は、メイン（切り出したトピックなら親のトピック）から分岐する。
// 2回目からは、そのトピックのセッションに積む。だから話がトピックの中に閉じる。
async function ask(t, { action = 'question', question = '', quote = null }) {
  if (t.busy) return;
  const parent = t.origin ? topicById(t.origin.from) : null;
  const first = !t.sessionId;
  t.messages.push({
    role: 'user', text: question || ACTIONS[action].say || '質問', action,
    quote: quote ? quote.text : '', code: !!(quote && quote.code), lines: (quote && quote.lines) || '', from: quote ? quote.from : '',
  });
  let body;
  if (first) body = { action, anchor: anchorFor(t, quote), question, sessionId: parent ? parent.sessionId : null, continueSession: false };
  else if (action === 'question' && !quote) body = { followUp: question, sessionId: t.sessionId, continueSession: true };
  else body = { action, anchor: anchorFor(t, quote), question, sessionId: t.sessionId, continueSession: true };
  t.busy = true; setPending(1); renderAll();
  const r = await post('/api/ask', body);
  t.busy = false; setPending(-1);
  if (r.ok) { t.sessionId = r.sessionId || t.sessionId; t.messages.push({ role: 'assistant', text: r.text }); }
  else t.messages.push({ role: 'error', text: r.error || '失敗しました' });
  renderAll();
  // メインが確認なしで動いているなら、提案されたSQLはそのまま実行する
  if (r.ok && autoRun) {
    const msg = t.messages[t.messages.length - 1];
    const sql = firstSql(msg.text);
    if (sql) await runSql(t, msg, sql);
  }
}

function sendQuestion() {
  const t = cur();
  const ta = $('#ask-input');
  const q = ta.value.trim();
  if (!q || t.busy) return;
  ta.value = '';
  autoGrow(ta);
  const quote = pendingQuote;
  pendingQuote = null;
  ask(t, { action: 'question', question: q, quote });
}

async function draftConclusion() {
  const t = cur();
  if (!t.sessionId || t.busy || t.drafting) return;
  t.drafting = true; setPending(1); renderAll();
  const r = await post('/api/ask', { action: 'conclude', anchor: `トピック「${t.title}」`, sessionId: t.sessionId, continueSession: true });
  t.drafting = false; setPending(-1);
  if (r.ok) {
    t.sessionId = r.sessionId || t.sessionId;
    const line = String(r.text || '').split('\n').map((s) => s.trim()).find(Boolean) || '';
    const m = line.replace(/\*\*/g, '').match(/^「?(分かった|直してほしい|問いが残る)[：:]\s*(.+?)」?$/);
    if (m) { t.verdict = VERDICT_BY_WORD[m[1]]; t.conclusion = m[2].trim(); }
    else { t.conclusion = line; if (!t.verdict) t.verdict = 'ok'; }
  } else {
    t.messages.push({ role: 'error', text: r.error || '結論の下書きを作れませんでした' });
  }
  renderAll();
}

// 回答の中の最初の ```sql を取り出す
function firstSql(text) {
  const m = (text || '').match(/```sql\s*\n([\s\S]*?)```/);
  return m ? m[1].trim() : null;
}

async function runSql(t, msg, sql) {
  if (t.busy) return;
  if (!t.sessionId) { t.messages.push({ role: 'error', text: 'このトピックにはまだセッションがありません。' }); return renderAll(); }
  msg.ranSql = (msg.ranSql || []).concat([sql.trim()]);
  t.messages.push({ role: 'user', text: autoRun ? 'このSQLを実行（メインと同じく確認なし）' : 'このSQLを承認して実行' });
  t.busy = true; setPending(1); renderAll();
  const r = await post('/api/runsql', { sessionId: t.sessionId, sql });
  t.busy = false; setPending(-1);
  if (r.ok) { t.sessionId = r.sessionId || t.sessionId; t.messages.push({ role: 'assistant', kind: 'result', at: now(), sql, auto: autoRun, text: r.text }); }
  else t.messages.push({ role: 'error', text: r.error || 'SQLを実行できませんでした' });
  renderAll();
}

// 選んだ文を、新しいトピックとして切り出す。親のトピックの議論を引き継いで話せる。
function spinOff(quote) {
  const parent = cur();
  const body = quote.code
    ? `${quote.lines ? quote.lines + '\n' : ''}~~~~\n${quote.text}\n~~~~`
    : quote.text.split('\n').map((l) => '> ' + l).join('\n');
  const t = newTopic({ title: short(quote.text, 24), body, origin: { from: parent.id, quote: quote.text, fromBody: quote.from === 'topic' } });
  let i = S.topics.indexOf(parent) + 1;
  while (i < S.topics.length && isDescendant(S.topics[i], parent.id)) i++;
  S.topics.splice(i, 0, t);
  go(t.id);
}

// ======================================================================
// 本文の印（議論の出どころ）
// ======================================================================
function rehighlight(t) {
  const root = $('#tc-body');
  root.querySelectorAll('mark.q').forEach((mk) => { mk.replaceWith(...mk.childNodes); });
  root.normalize();
  t.messages.forEach((m, i) => {
    if (m.role !== 'user' || !m.quote || m.from !== 'topic') return;
    highlightText(root, m.quote).forEach((mk) => {
      mk.className = 'q';
      mk.dataset.mi = i;
      mk.title = m.text;
      mk.onclick = () => focusMessage(i);
    });
  });
  S.topics.filter((c) => c.origin && c.origin.from === t.id && c.origin.fromBody).forEach((c) => {
    highlightText(root, c.origin.quote).forEach((mk) => {
      mk.className = 'q spin';
      mk.title = `切り出したトピック「${c.title}」へ`;
      mk.onclick = () => go(c.id);
    });
  });
}

function jumpToMark(i) {
  const mk = $(`#tc-body mark.q[data-mi="${i}"]`);
  if (!mk) return focusMessage(i);
  mk.scrollIntoView({ block: 'center', behavior: 'smooth' });
  mk.classList.remove('flash'); void mk.offsetWidth; mk.classList.add('flash');
}
function focusMessage(i) {
  const m = $(`#thread .msg[data-mi="${i}"]`);
  if (!m) return;
  const th = $('#thread');
  th.scrollTop += m.getBoundingClientRect().top - th.getBoundingClientRect().top - 12;
  m.classList.remove('flash'); void m.offsetWidth; m.classList.add('flash');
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
    pre.before(el('div', 'code-file', label));
  }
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
}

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

function sqlBox(t, m, sql, pre) {
  const ran = (m.ranSql || []).includes(sql.trim()) || m.kind === 'result';
  const box = el('div', 'sql-box' + (ran ? ' ran' : ''));
  const head = el('div', 'sql-head');
  head.append(el('span', null, ran ? '実行したSQL' : (autoRun ? '提案されたSQL（まもなく実行します）' : '提案されたSQL（まだ実行していません）')));
  head.append(el('span', 'spacer'));
  const code = pre.querySelector('code');
  if (!ran) {
    const edit = el('button', 'btn-mini', '直す');
    edit.onclick = () => {
      const on = code.getAttribute('contenteditable') === 'true';
      code.setAttribute('contenteditable', on ? 'false' : 'true');
      edit.textContent = on ? '直す' : '直し終わった';
      if (!on) code.focus();
    };
    const run = el('button', 'btn-run', '承認して実行');
    run.disabled = !!t.busy;
    run.onclick = () => runSql(t, m, code.textContent);
    head.append(edit, run);
  }
  const copy = el('button', 'btn-mini', 'コピー');
  copy.onclick = () => navigator.clipboard && navigator.clipboard.writeText(code.textContent);
  head.append(copy);
  box.append(head, pre);
  return box;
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
          if (cur() !== t) go(t.id);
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
  if (b.dataset.action === 'spin') spinOff(quote);
  else askAction(b.dataset.action, quote);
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

const vdText = $('#vd-text');
vdText.addEventListener('input', () => {
  const t = cur();
  t.conclusion = vdText.value;
  // 文を書き始めたのに種類が無ければ「分かった」にしておく（あとで変えられる）
  if (t.conclusion.trim() && !t.verdict) { t.verdict = 'ok'; $$('#vd-types .vd-type').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === 'ok'))); }
  renderRail(); renderProgress(); save();
});
vdText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); vdText.blur(); }
});
$('#btn-conclude').onclick = draftConclusion;

// キーボード：j / k で前後のトピック、/ で質問欄
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideMenu(); if (!$('#submit-modal').hidden) closeSubmit(); return; }
  if (!$('#submit-modal').hidden || !$('#done').hidden) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'textarea' || tag === 'input' || e.target.isContentEditable) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'j') { e.preventDefault(); step(1); }
  else if (e.key === 'k') { e.preventDefault(); step(-1); }
  else if (e.key === '/') { e.preventDefault(); askInput.focus(); }
});

// ======================================================================
// 結論を集めて送る
// ======================================================================
function composeReturn() {
  const pick = (k) => S.topics.filter((t) => t.verdict === k);
  const fix = pick('fix'), ask = pick('ask'), ok = pick('ok');
  const note = $('#sm-note').value.trim();
  if (!fix.length && !ask.length && !ok.length && !note) return '';
  const where = (t) => {
    const q = t.origin ? t.origin.quote : (t.messages.find((m) => m.role === 'user' && m.quote && m.from === 'topic') || {}).quote;
    if (q) return `本筋の該当箇所：「${short(q, 60)}」`;
    const head = firstSentence(t.body, 50);
    return head ? `トピックの冒頭：「${head}」` : '';
  };
  const line = (t) => `【${t.group ? t.group + ' › ' : ''}${t.title}】${t.conclusion.trim() || VERDICTS[t.verdict].label}`;
  const out = ['understand-mode で、本筋をトピックごとに確かめた結論です。'];
  if (note) out.push('', note);
  const numbered = (title, list) => {
    if (!list.length) return;
    out.push('', `## ${title}`);
    list.forEach((t, i) => { out.push(`${i + 1}. ${line(t)}`); const w = where(t); if (w) out.push(`   - ${w}`); });
  };
  numbered('直してほしいこと', fix);
  numbered('残った問い', ask);
  if (ok.length) { out.push('', '## 分かったこと'); ok.forEach((t) => out.push(`- ${line(t)}`)); }
  return out.join('\n');
}

function openSubmit() {
  hideMenu();
  const box = $('#sm-groups');
  box.innerHTML = '';
  let any = false;
  ['fix', 'ask', 'ok'].forEach((k) => {
    const items = S.topics.filter((t) => t.verdict === k);
    if (!items.length) return;
    any = true;
    const g = el('section', 'sm-group');
    const h = el('h2');
    const dot = el('span', 'state');
    dot.append(icon(VERDICTS[k].icon, 12, 2.5));
    dot.dataset.state = k;
    h.append(dot, document.createTextNode(VERDICTS[k].label), el('span', 'count', `${items.length}件`));
    g.append(h);
    items.forEach((t) => {
      const b = el('button', 'sm-item');
      b.type = 'button';
      b.append(el('span', 't', t.title), el('span', 'c', t.conclusion.trim() || '（結論の文がありません。押すと書けます）'));
      b.onclick = () => { closeSubmit(); go(t.id); setTimeout(() => vdText.focus(), 60); };
      g.append(b);
    });
    box.append(g);
  });
  const none = S.topics.filter((t) => !t.verdict).length;
  if (!any) box.append(el('p', 'sm-empty', 'まだ結論がありません。各トピックの右下で結論を残すと、ここに集まります。'));
  else if (none) box.append(el('p', 'sm-empty', `結論の無いトピック ${none}件は送りません。`));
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
