// Markdown の描画のうち、DOM に触れない処理（docs/rewrite/design.md の 5.2）。振る舞いは app.js:73-117・1593-1636・1713-1757 を写す。
import { fenceMap } from '../doc/split.ts';

// 文の終わり（。！？）で改行している所は、画面でも改行する。コードの中と、次が表・リスト・見出しの行は触らない
export function keepSentenceBreaks(text: string): string {
  const lines = String(text || '').split('\n');
  const fence = fenceMap(lines);
  return lines
    .map((l, i) => {
      if (fence[i] || i + 1 >= lines.length || fence[i + 1]) return l;
      const next = lines[i + 1];
      if (!next.trim() || /^\s*([-*+]|\d+[.)])\s|^\s*(#|>|\|)/.test(next)) return l;
      return /[。．！？!?]$/.test(l.trimEnd()) && !/^\s*\|/.test(l) ? `${l.trimEnd()}  ` : l;
    })
    .join('\n');
}

export interface CodeInfo {
  lang: string;
  file: string;
  // 見出し行に行番号が無ければ 0
  start: number;
}

// コードの見出し行「~~~~python src/accuracy.py:12」
export function parseCodeInfo(info: string): CodeInfo {
  const parts = (info || '').trim().split(/\s+/);
  const lang = parts[0] || '';
  const ref = parts[1];
  if (!ref) return { lang, file: '', start: 0 };
  const m = ref.match(/^(.+?)(?::(\d+)(?:-\d+)?)?$/);
  return { lang, file: m ? m[1] : ref, start: m && m[2] ? Number(m[2]) : 0 };
}

export type LineKind = '' | 'add' | 'del' | 'hunk' | 'meta';

export interface CodeLine {
  text: string;
  // 行番号。番号を振らない行は ''
  no: string;
  kind: LineKind;
}

// 行番号を振る。diff は @@ 見出しがあれば変更後の番号、なければ番号なしで色だけ付ける
export function codeLines(text: string, lang: string, start: number): CodeLine[] {
  const isDiff = lang === 'diff';
  const first = start || 1;
  const lines = text.replace(/\n$/, '').split('\n');
  const hasHunk = isDiff && lines.some((l) => l.startsWith('@@'));
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  return lines.map((line, i) => {
    if (!isDiff) return { text: line, no: String(i + first), kind: '' };
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      inHunk = true;
      return { text: line, no: '', kind: 'hunk' };
    }
    if (/^(diff |index |--- |\+\+\+ )/.test(line)) {
      inHunk = false;
      return { text: line, no: '', kind: 'meta' };
    }
    if (line.startsWith('+')) return { text: line, no: hasHunk && inHunk ? String(newNo++) : '', kind: 'add' };
    if (line.startsWith('-')) return { text: line, no: hasHunk && inHunk ? String(oldNo++) : '', kind: 'del' };
    if (hasHunk && inHunk) {
      oldNo++;
      return { text: line, no: String(newNo++), kind: '' };
    }
    return { text: line, no: '', kind: '' };
  });
}

// 見出しのボタンに渡す行の範囲。差分の抜粋なら、変更後の行番号の範囲
export function codeRange(lines: CodeLine[], lang: string, start: number): { from: number; to: number } {
  if (lang === 'diff') {
    const nums = lines.filter((l) => l.kind !== 'del' && Number(l.no) > 0).map((l) => Number(l.no));
    return { from: nums[0] ?? 0, to: nums[nums.length - 1] ?? 0 };
  }
  const first = start || 1;
  return { from: first, to: first + lines.length - 1 };
}

export function codeFileLabel(file: string, lang: string, start: number, count: number): string {
  if (lang === 'diff' || !start) return file;
  return `${file}　${start}〜${start + count - 1}行目`;
}

export interface LineRef {
  index: number;
  text: string;
  from: number;
  to: number;
}

// 本文の「56〜62行」「63行で」
const LINE_REF = /(\d{1,5})\s*(?:〜|～|~|-|–|から)\s*(\d{1,5})\s*行目?|(\d{1,5})\s*行目|(\d{1,5})\s*行(?=[でのにをはがと、。）)\s])/g;

export function findLineRefs(text: string): LineRef[] {
  const out: LineRef[] = [];
  LINE_REF.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LINE_REF.exec(text))) {
    const from = Number(m[1] || m[3] || m[4]);
    const to = Number(m[2] || from);
    if (to >= from) out.push({ index: m.index, text: m[0], from, to });
  }
  return out;
}

// 選んだコードの「file 12〜15行目」から範囲を読む
export function parseLinesLabel(label: string): { file: string; from: number; to: number } | null {
  const m = (label || '').match(/^(?:(\S+)\s)?(\d+)(?:〜(\d+))?行目$/);
  if (!m) return null;
  return { file: m[1] || '', from: Number(m[2]), to: Number(m[3] || m[2]) };
}

// 届く途中の答えで、最後のコードのブロックが閉じていないか
export function endsInOpenFence(text: string): boolean {
  let open: string | null = null;
  for (const l of String(text || '').split('\n')) {
    if (open) {
      const t = l.trim();
      if (t.length >= open.length && [...t].every((c) => c === open![0])) open = null;
      continue;
    }
    const m = l.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (m) open = m[1];
  }
  return open !== null;
}

// 届く途中の答えの1行目の「結論：」。行が届き終わっていなければ ''
export function streamingLead(text: string): string {
  const nl = text.indexOf('\n');
  if (nl < 0) return '';
  const m = text.slice(0, nl).match(/^\s*(?:\*\*)?結論(?:\*\*)?\s*[：:]\s*(.+?)\s*$/);
  return m ? m[1].replace(/\*\*/g, '').trim() : '';
}

export const shellQuote = (s: string): string => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export interface ResultData {
  columns: unknown[];
  rows: unknown[][];
}

export function parseResult(text: string): ResultData | null {
  try {
    const j = JSON.parse(text);
    return j && Array.isArray(j.columns) && Array.isArray(j.rows) ? j : null;
  } catch {
    return null;
  }
}

export function formatUsd(v: number | null): string {
  if (v === null) return '';
  return v < 0.01 ? '$0.01 未満' : `$${v.toFixed(2)}`;
}
