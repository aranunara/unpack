// 本筋をトピックに分ける。skill/unpack/app/public/app.js:141-495 の移植（DOM には触れない）

// 分け方を変えたら上げる。保存した議論の照合に使う（docs/rewrite/design.md の 7.4）
export const SPLIT_VERSION = 7;

export interface TopicDraft {
  title: string;
  gist: string;
  gistAuto: boolean;
  body: string;
  terms?: string[];
  note?: string;
  heading?: string;
  group?: string;
  part?: number;
  parts?: number;
  wide?: boolean;
  file?: string;
  overview?: boolean;
}

export interface Split {
  title: string;
  topics: TopicDraft[];
}

interface Meta {
  title?: string;
  gist?: string;
  terms?: string[];
}

interface Cut {
  i: number;
  title: string;
}

interface Section {
  level: number;
  title: string;
}

const TOPIC_MARK = /<!--\s*topic\b([\s\S]*?)-->/g;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;

export function splitTopics(src: unknown): Split {
  const text = String(src || '').replace(/\r\n?/g, '\n');
  const out = splitByMarkers(text) || splitByStructure(text);
  out.topics.forEach((t) => {
    if (!t.title) t.title = out.topics.length === 1 && out.title ? out.title : '本筋';
    t.wide = t.wide || hasWideCode(t.body);
  });
  if (!out.topics.length) out.topics.push({ title: out.title || '本筋', gist: '', gistAuto: true, body: '（本筋が空です）' });
  return out;
}

function splitByMarkers(text: string): Split | null {
  const marks: { start: number; end: number; meta: Meta }[] = [];
  // コードの中（フェンスとインラインコード）に書かれた印は、書き方の例なので印とみなさない
  const masked = maskCode(text);
  TOPIC_MARK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOPIC_MARK.exec(masked))) {
    const raw = text.slice(m.index, TOPIC_MARK.lastIndex);
    marks.push({ start: m.index, end: TOPIC_MARK.lastIndex, meta: parseMeta(raw.replace(/^<!--\s*topic\b/, '').replace(/-->$/, '')) });
  }
  if (!marks.length) return null;
  const pre = takeDocTitle(text.slice(0, marks[0].start));
  const topics: TopicDraft[] = [];
  if (hasContent(pre.rest)) topics.push(makeTopic('概要', '', pre.rest));
  let section: Section | null = null; // 節（取り残された親の見出し）。深さが同じか浅い見出しで始まるカードの手前まで続く
  marks.forEach((mk, i) => {
    // 補足を先に外す。印と見出しのあいだに補足があっても、見出しを題と重なるものとして扱えるようにする
    const taken = takeNotes(text.slice(mk.end, i + 1 < marks.length ? marks[i + 1].start : text.length));
    let body = taken.body;
    let title = mk.meta.title || '';
    // 印の直後の見出しは題と重なるので本文から外す（題が無ければ、見出しを題にする）
    const hm = body.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*(?:\n|$)/);
    if (hm) {
      if (!title) title = plain(hm[2]);
      body = body.slice(hm[0].length);
    }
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
function takeTrailingHeadings(body: string): { body: string; heading: Section | null } {
  const lines = trimBlank(stripComments(body)).split('\n');
  const fence = fenceMap(lines);
  let heading: Section | null = null;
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
const splitTerms = (v: unknown): string[] => String(v || '').split(/\s*[,、，]\s*/).map((x) => x.trim()).filter(Boolean);
function parseMeta(s: unknown): Meta {
  const t = String(s || '').trim();
  if (t.startsWith(':') || t.startsWith('：')) {
    const parts = t.slice(1).split(/\s*[|｜]\s*/);
    const termPart = parts.find((p, i) => i > 0 && TERMS_HEAD.test(p));
    const rest = parts.filter((p) => p !== termPart);
    return { title: (rest[0] || '').trim(), gist: rest.slice(1).join(' ').trim(), terms: splitTerms(termPart ? termPart.replace(TERMS_HEAD, '') : '') };
  }
  const o: Record<string, string> = {};
  const alias: Record<string, string> = { 題: 'title', 要点: 'gist', 用語: 'terms' };
  t.split('\n').forEach((l) => {
    const mm = l.match(/^\s*(title|gist|terms|題|要点|用語)\s*[:：]\s*(.*)$/i);
    if (mm) o[alias[mm[1]] || mm[1].toLowerCase()] = mm[2].trim();
  });
  return { title: o.title, gist: o.gist, terms: splitTerms(o.terms) };
}

function splitByStructure(text: string): Split {
  const { title, rest } = takeDocTitle(text);
  const lines = rest.split('\n');
  const fence = fenceMap(lines);
  // 見出しで分ける（同じ深さの見出しが2つ以上ある、いちばん浅い深さ）
  const heads: { i: number; level: number; title: string }[] = [];
  lines.forEach((l, i) => {
    if (fence[i]) return;
    const m = l.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ i, level: m[1].length, title: plain(m[2]) });
  });
  let cuts: Cut[] | null = null;
  for (const lv of [1, 2, 3]) {
    const hs = heads.filter((h) => h.level === lv);
    if (hs.length >= 2) {
      cuts = hs;
      break;
    }
  }
  // 見出しが無い文書は、太字だけの行（「**入れたもの**」）を見出しとみなす
  if (!cuts) {
    const labels: Cut[] = [];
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
function splitLarge(t: TopicDraft): TopicDraft[] {
  if (plain(t.body).length <= TOPIC_LIMIT) return [t];
  const lines = t.body.split('\n');
  const fence = fenceMap(lines);
  const heads: { i: number; level: number; title: string }[] = [];
  lines.forEach((l, i) => {
    if (fence[i]) return;
    const m = l.match(/^(#{2,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ i, level: m[1].length, title: plain(m[2]) });
  });
  let parts: TopicDraft[] | null = null;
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
  const total = parts.length;
  return parts.map((p, k) => ({ title: p.title, gist: p.gist, gistAuto: true, body: p.body, group: t.title, part: k + 1, parts: total, note: k === 0 ? t.note : '' }));
}

// 本文を箇条・段落のまとまりで分ける。最初のまとまりには、もとの題があれば引き継ぐ
function unitsOf(body: string, firstTitle: string): TopicDraft[] {
  const lines = body.split('\n');
  return byUnits(lines, fenceMap(lines), 600).map((b, k) => makeTopic(k === 0 ? firstTitle : '', '', b));
}

// 箇条のいちばん外の1項目（入れ子を含む）と、空行で区切られた段落を1つの単位にして、
// 目安の文字数ごとにまとめる。行の範囲で切るので、空行や入れ子はそのまま残る。
function byUnits(lines: string[], fence: boolean[], target: number): string[] {
  const starts = [0];
  let prevBlank = false;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    const opener = fence[i] && !fence[i - 1];
    if (fence[i] && !opener) {
      prevBlank = false;
      continue;
    }
    const topItem = /^([-*+]|\d+[.)])\s/.test(l);
    const newPara = prevBlank && l.trim() && !/^\s/.test(l);
    if (topItem || newPara || (opener && prevBlank)) starts.push(i);
    prevBlank = !l.trim();
  }
  starts.push(lines.length);
  const out: [number, number][] = [];
  let from = 0;
  let size = 0;
  for (let k = 0; k + 1 < starts.length; k++) {
    size += plain(lines.slice(starts[k], starts[k + 1]).join('\n')).length;
    if (size >= target) {
      out.push([from, starts[k + 1]]);
      from = starts[k + 1];
      size = 0;
    }
  }
  if (from < lines.length) {
    // 残りが小さければ、ひとつ前にくっつける
    if (out.length && size < target / 3) out[out.length - 1][1] = lines.length;
    else out.push([from, lines.length]);
  }
  return out.map(([a, b]) => trimBlank(lines.slice(a, b).join('\n'))).filter((s) => s.trim());
}

function fromCuts(lines: string[], cuts: Cut[]): TopicDraft[] {
  const topics: TopicDraft[] = [];
  const pre = lines.slice(0, cuts[0].i).join('\n');
  if (hasContent(pre)) topics.push(makeTopic('概要', '', pre));
  cuts.forEach((c, k) => {
    const body = lines.slice(c.i + 1, k + 1 < cuts.length ? cuts[k + 1].i : lines.length).join('\n');
    topics.push(makeTopic(c.title, '', body));
  });
  return topics;
}

// 差分は1ファイル＝1トピック
function splitDiff(lines: string[]): TopicDraft[] | null {
  const starts: { i: number; file: string }[] = [];
  lines.forEach((l, i) => {
    const m = l.match(/^diff --git a\/(\S+) b\/(\S+)/);
    if (m) starts.push({ i, file: m[2] });
  });
  if (!starts.length) return null;
  let open = -1;
  for (let i = starts[0].i - 1; i >= 0; i--) {
    if (FENCE_OPEN.test(lines[i])) {
      open = i;
      break;
    }
  }
  let close = lines.length;
  if (open >= 0) {
    const ch = lines[open].trim()[0];
    for (let i = starts[starts.length - 1].i + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t.length >= 3 && [...t].every((c) => c === ch)) {
        close = i;
        break;
      }
    }
  }
  const topics: TopicDraft[] = [];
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
function byParagraphs(lines: string[], fence: boolean[]): TopicDraft[] {
  const blocks = blocksOf(lines, fence);
  const total = blocks.reduce((n, b) => n + plain(b).length, 0);
  if (total < 500 || blocks.length < 3) return [makeTopic('', '', blocks.join('\n\n'))];
  const topics: TopicDraft[] = [];
  let acc: string[] = [];
  const flush = () => {
    if (acc.length) {
      topics.push(makeTopic('', '', acc.join('\n\n')));
      acc = [];
    }
  };
  blocks.forEach((b) => {
    acc.push(b);
    if (acc.reduce((n, x) => n + plain(x).length, 0) >= 320) flush();
  });
  flush();
  return topics;
}

function blocksOf(lines: string[], fence: boolean[]): string[] {
  const blocks: string[] = [];
  let cur: string[] = [];
  lines.forEach((l, i) => {
    if (!fence[i] && !l.trim()) {
      if (cur.length) {
        blocks.push(cur.join('\n'));
        cur = [];
      }
    } else cur.push(l);
  });
  if (cur.length) blocks.push(cur.join('\n'));
  return blocks;
}

export function makeTopic(title: string, gist: string, body: string, terms?: string[], note?: string): TopicDraft {
  const taken = takeNotes(body);
  const text = trimBlank(stripComments(taken.body));
  const notes = [note, taken.note].filter(Boolean).join('\n\n');
  const autoTitle = !title;
  if (autoTitle) title = firstSentence(text, 26).replace(/[。．]$/, '');
  // 題を本文の最初の文から作ったときは、要点に同じ文を重ねない
  return { title, gist: gist || (autoTitle ? '' : firstSentence(text, 70)), gistAuto: !gist, body: text, terms: terms || [], note: notes };
}

function takeDocTitle(s: string): { title: string; rest: string } {
  const lines = stripComments(s).split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i >= 0) {
    const m = lines[i].match(/^#\s+(.+?)\s*#*\s*$/);
    if (m) {
      lines.splice(i, 1);
      return { title: plain(m[1]), rest: lines.join('\n') };
    }
  }
  return { title: '', rest: lines.join('\n') };
}

// フェンスで囲まれたコードの中の行（開きと閉じの行を含む）に true を立てる
export function fenceMap(lines: string[]): boolean[] {
  const out: boolean[] = new Array(lines.length).fill(false);
  let open: string | null = null;
  lines.forEach((l, i) => {
    if (open) {
      out[i] = true;
      const t = l.trim();
      if (t.length >= open.length && [...t].every((c) => c === open![0])) open = null;
      return;
    }
    const m = l.match(FENCE_OPEN);
    if (m) {
      open = m[1];
      out[i] = true;
    }
  });
  return out;
}

// コードの中の文字を、同じ長さの空白に置き換えた写しを作る（位置はそのまま）。
// 印やコメントを探すときに、コードの中を見ないために使う。
export function maskCode(text: unknown): string {
  const lines = String(text || '').split('\n');
  const fence = fenceMap(lines);
  return lines.map((l, i) => (fence[i] ? ' '.repeat(l.length) : l.replace(/(`+)(?:(?!\1)[^\n])+?\1/g, (s) => ' '.repeat(s.length)))).join('\n');
}

// HTML のコメントを外す。コードの中のコメントは本文の一部なので残す
export function stripComments(src: unknown): string {
  const s = String(src || '');
  const masked = maskCode(s);
  const re = /<!--[\s\S]*?-->/g;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    out += s.slice(last, m.index);
    last = re.lastIndex;
  }
  return out + s.slice(last);
}

// 補足：「<!-- note … -->」か「<!-- 補足 … -->」に書いた、本文の外の説明。カードの要点の下に枠で出す。
// 本文から外し、中身（Markdown）を返す。コードの中のコメントは本文の一部なので残す
const NOTE_MARK = /<!--\s*(?:note|補足)(?=[\s:：]|-->)[\s\S]*?-->/g;
export function takeNotes(src: unknown): { body: string; note: string } {
  const s = String(src || '');
  const masked = maskCode(s);
  const notes: string[] = [];
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  NOTE_MARK.lastIndex = 0;
  while ((m = NOTE_MARK.exec(masked))) {
    notes.push(s.slice(m.index, NOTE_MARK.lastIndex).replace(/^<!--\s*(?:note|補足)\s*[:：]?/, '').replace(/-->$/, '').trim());
    out += s.slice(last, m.index);
    last = NOTE_MARK.lastIndex;
  }
  return { body: out + s.slice(last), note: notes.filter(Boolean).join('\n\n') };
}

const hasContent = (s: string): boolean => !!stripComments(s).trim();
const trimBlank = (s: unknown): string => String(s || '').replace(/^(\s*\n)+/, '').replace(/\s+$/, '');

export function plain(s: unknown): string {
  return String(s || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/==/g, '').replace(/[*_`~]+/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

export function firstSentence(src: unknown, n: number): string {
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

function hasWideCode(body: unknown): boolean {
  const lines = String(body || '').split('\n');
  const fence = fenceMap(lines);
  return lines.some((l, i) => fence[i] && l.length > 76);
}

export function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

// `-o` の全体像。メインの Claude が書いた「本筋を読む前の地図」を、本筋の先頭の「全体像」のカードにする（app.js:503-563 の overviewTopics）
export function overviewTopics(given: ({ title?: unknown; text?: unknown } | null | undefined)[]): TopicDraft[] {
  const list = given
    .map((src) => ({ title: String((src && src.title) || '').trim() || '全体像', text: String((src && src.text) || '').trim() }))
    .filter((x) => x.text);
  return list.map((x, k) => Object.assign(makeTopic(x.title, '', x.text), { overview: true, group: '全体像', part: k + 1, parts: list.length }));
}
