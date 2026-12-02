// 描いた HTML の領域を書き換える処理（docs/rewrite/design.md の 5.2）。Preact が描いた部品の中には触れない。
// 振る舞いは app.js の linkTerms（1810-1855）・linkLineRefs（1713-1748）・highlightText（1547-1588）を写す。
import type { TermEntry } from '../doc/terms.ts';
import { findLineRefs } from './text.ts';

const OWNED = '[data-owned]';

function textNodes(roots: Element[], skip: string): Text[] {
  const out: Text[] = [];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const p = (n as Text).parentElement;
      if (p && !p.closest(`${skip}, ${OWNED}`)) out.push(n as Text);
    }
  }
  return out;
}

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface XrefTarget {
  id: string;
  no: number;
  total: number;
  title: string;
}

// ほかのカードで説明した用語をリンクにする。1枚のカードでは、用語ごとに最初の1か所だけ
export function linkTerms(roots: Element[], map: Map<string, TermEntry>, selfId: string, target: (id: string) => XrefTarget | null, onClick: (btn: HTMLElement, id: string) => void) {
  const terms = [...map.keys()].filter((k) => map.get(k)!.id !== selfId).sort((a, b) => b.length - a.length);
  if (!terms.length) return;
  const re = new RegExp(terms.map(escRe).join('|'), 'g');
  const done = new Set<string>();
  for (const node of textNodes(roots, 'pre, a, button, .code-file, .diagram-box, .chart-box, .sql-box, .sql-result')) {
    const text = node.data;
    const parts: Node[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      const term = m[0];
      const before = text[m.index - 1] || '';
      const after = text[m.index + term.length] || '';
      if (/[A-Za-z0-9_]$/.test(term) && /[A-Za-z0-9_]/.test(after)) continue;
      if (/^[A-Za-z0-9_#]/.test(term) && /[A-Za-z0-9_]/.test(before)) continue;
      const { id, quoted } = map.get(term)!;
      if (quoted && !(before === '「' && after === '」')) {
        re.lastIndex = m.index + 1;
        continue;
      }
      if (done.has(term)) continue;
      done.add(term);
      parts.push(document.createTextNode(text.slice(last, m.index)));
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'xref';
      b.textContent = term;
      const t = target(id);
      if (t) {
        b.title = `${t.no} / ${t.total}「${t.title}」で説明しています`;
        const sup = document.createElement('span');
        sup.className = 'xref-no';
        sup.textContent = String(t.no);
        sup.setAttribute('aria-hidden', 'true');
        b.append(sup);
      }
      b.onclick = (e) => {
        e.stopPropagation();
        onClick(b, id);
      };
      parts.push(b);
      last = m.index + term.length;
    }
    if (!parts.length) continue;
    parts.push(document.createTextNode(text.slice(last)));
    node.replaceWith(...parts);
  }
}

// 本文の「56〜62行」を、同じカードの抜粋の該当行へのリンクにする。lines はコードのブロックごとの行番号
export function linkLineRefs(roots: Element[], lines: Set<string>[], onClick: (block: number, from: number, to: number) => void) {
  if (!lines.length) return;
  const find = (a: number, b: number) => lines.findIndex((s) => s.has(String(a)) && s.has(String(b)));
  for (const node of textNodes(roots, 'pre, code, mark.q, .lineref, .diagram-box, .chart-box, .sql-box, .code-file')) {
    const text = node.data;
    const parts: Node[] = [];
    let last = 0;
    for (const r of findLineRefs(text)) {
      const block = find(r.from, r.to);
      if (block < 0) continue;
      parts.push(document.createTextNode(text.slice(last, r.index)));
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lineref';
      b.textContent = r.text;
      b.title = '抜粋の該当行を見る';
      b.onclick = () => onClick(block, r.from, r.to);
      parts.push(b);
      last = r.index + r.text.length;
    }
    if (!parts.length) continue;
    parts.push(document.createTextNode(text.slice(last)));
    node.replaceWith(...parts);
  }
}

// 選んだ文を本文から探して mark で包む。太字などで分かれたテキストをつなぎ、空白の種類をそろえてから比べる
export function highlightText(roots: Element[], text: string): HTMLElement[] {
  const nodes = textNodes(roots, 'mark.q, .diagram-box, .chart-box, .sql-box, textarea');
  const flat = nodes.map((x) => x.data).join('');
  let norm = '';
  const back: number[] = [];
  for (let i = 0; i < flat.length; i++) {
    if (/\s/.test(flat[i])) {
      if (norm.endsWith(' ')) continue;
      norm += ' ';
    } else {
      norm += flat[i];
    }
    back.push(i);
  }
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const firstLine = text.split('\n').map((s) => s.trim()).find(Boolean) || '';
  const candidates = [text, firstLine, firstLine.slice(0, 40)].map(squash).filter((s, i, a) => s && a.indexOf(s) === i);
  let start = -1;
  let end = -1;
  for (const c of candidates) {
    const at = norm.indexOf(c);
    if (at >= 0) {
      start = back[at];
      end = back[at + c.length - 1] + 1;
      break;
    }
  }
  if (start < 0) return [];
  const segments: { node: Text; from: number; to: number }[] = [];
  let pos = 0;
  for (const node of nodes) {
    const len = node.data.length;
    const s = Math.max(start, pos);
    const e = Math.min(end, pos + len);
    if (s < e) segments.push({ node, from: s - pos, to: e - pos });
    pos += len;
    if (pos >= end) break;
  }
  return segments.map(({ node, from, to }) => {
    const r = document.createRange();
    r.setStart(node, from);
    r.setEnd(node, to);
    const mk = document.createElement('mark');
    r.surroundContents(mk);
    return mk;
  });
}
