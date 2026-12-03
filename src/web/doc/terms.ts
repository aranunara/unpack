// 用語の索引。skill/unpack/app/public/app.js:1764-1807 の移植（DOM には触れない）
import { fenceMap, plain } from './split.ts';

export interface TermTopic {
  id: string;
  title: string;
  body: string;
  terms?: string[];
  heading?: string;
  group?: string;
}

export interface TermEntry {
  id: string;
  quoted: boolean;
}

const ID_TOKEN = /#\d{1,6}|[A-Za-z]{1,8}-\d{1,4}|[一-龠々ァ-ヶー]{1,6}\d{1,4}/g;
const COUNTER = /^[件個つ回行枚本人名日週分秒字割倍点種台%％]$/;
const TITLE_STOP = new Set(['概要', 'はじめに', '背景', '補足', '前提', '全体像', '一言でいうと', '読むときのポイント', '本筋', '答え']);
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 用語 → { id: それを説明しているトピックの id, quoted: 「」で囲まれたときだけリンクにするか }（先に登録したものを残す）
export function termIndex(s: { topics: TermTopic[] }): Map<string, TermEntry> {
  const map = new Map<string, TermEntry>();
  const put = (term: unknown, id: string, quoted?: boolean) => {
    const k = String(term || '').trim();
    if (k.length >= 2 && !map.has(k)) map.set(k, { id, quoted: !!quoted });
  };
  s.topics.forEach((t) => (t.terms || []).forEach((x) => put(x, t.id)));
  s.topics.forEach((t) => {
    const title = t.title || '';
    // 「例外4件」「逸脱6件」のように数を数えている所は、ID として扱わない
    [...title.matchAll(ID_TOKEN)].forEach((m) => {
      if (!COUNTER.test(title[m.index + m[0].length] || '')) put(m[0], t.id);
    });
    // 題の頭の英字やコードの名前は、その題の主語。ただし、ほかのカードの半数を超える所に出てくる語は文書全体の主題なので拾わない
    const head = title.match(/^`?([A-Za-z_][A-Za-z0-9_.:/-]{2,})/);
    if (head && !isThemeWord(s, head[1], t)) put(head[1], t.id);
    if (title.length >= 6 && !TITLE_STOP.has(title)) put(title, t.id);
  });
  // 見出しと節の名前は、「」で囲んで指したときだけリンクにする
  s.topics.forEach((t) => headingNames(t).forEach((h) => put(h, t.id, true)));
  return map;
}

// 題のカードを除いた、ほかのカードの何枚に出てくるかで決める。3枚以上に出たときだけ主題とみなす
function isThemeWord(s: { topics: TermTopic[] }, word: string, self: TermTopic): boolean {
  const re = new RegExp(`(^|[^A-Za-z0-9_])${escRe(word)}(?![A-Za-z0-9_])`);
  const others = s.topics.filter((t) => t !== self);
  const hits = others.filter((t) => re.test(`${t.title}\n${t.body}`)).length;
  return hits >= 3 && hits > others.length / 2;
}

// トピックが持つ見出しの名前。印で外した見出し、節の名前、本文の中の見出し。「1. 」のような番号は外した形も足す
export function headingNames(t: Pick<TermTopic, 'heading' | 'group' | 'body'>): string[] {
  const names: (string | undefined)[] = [t.heading, t.group];
  const lines = String(t.body || '').split('\n');
  const fence = fenceMap(lines);
  lines.forEach((l, i) => {
    const m = !fence[i] && l.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m) names.push(plain(m[1]));
  });
  return names.filter((h): h is string => !!h).flatMap((h) => [h, h.replace(/^\d+[.)．]\s*/, '')]);
}
