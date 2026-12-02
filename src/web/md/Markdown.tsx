// 本文の描画（docs/rewrite/design.md の 5.2）。コードのブロックは部品にし、それ以外は HTML の領域に入れる。
// HTML の領域は Preact が中を描き直さない。用語・行参照のリンクと蛍光ペンは、描いたあとに DOM を書き換える。
import { render } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { askAction, openChat } from '../app.ts';
import { iconEl, VERDICTS } from '../components/icons.tsx';
import { CodeActions } from '../components/CodeActions.tsx';
import type { TermEntry } from '../doc/terms.ts';
import { chatLabel, type Chat, type Screen, type Topic } from '../store/index.ts';
import { toBlocks, type Block } from './blocks.ts';
import { Chart } from './Chart.tsx';
import { CodeBlock, type LineMark } from './CodeBlock.tsx';
import { highlightText, linkLineRefs, linkTerms, type XrefTarget } from './dom.ts';
import { Diagram } from './figure/Diagram.tsx';
import { ResultTable } from './ResultTable.tsx';
import { sanitize } from './sanitize.ts';
import { SqlBox } from './SqlBox.tsx';
import { codeFileLabel, codeLines, codeRange, parseLinesLabel, parseResult, type ResultData } from './text.ts';

export interface TermLinks {
  map: Map<string, TermEntry>;
  selfId: string;
  target: (id: string) => XrefTarget | null;
  onClick: (btn: HTMLElement, id: string) => void;
}

interface Props {
  text: string;
  screen: Screen;
  // SQL の箱を出すカード。null なら SQL は普通のコードとして出す
  topic: Topic | null;
  class?: string;
  id?: string;
  source?: string;
  terms?: TermLinks | null;
  // 蛍光ペンを引く、このカードで聞いたチャット
  chats?: Chat[];
  streaming?: boolean;
}

const isDone = (c: Chat) => c.status === 'done';

function chatTitle(c: Chat): string {
  if (isDone(c)) return `結論：${c.conclusion || VERDICTS[c.verdict || 'ok'].label}`;
  return `${chatLabel(c, 30)}（${c.status === 'loading' ? '答えを作成中' : c.unread ? '答えが届きました。開く' : '開く'}）`;
}

// リストの中などに残ったコードに、行番号を振る
function numberNested(root: Element) {
  root.querySelectorAll('pre > code').forEach((code) => {
    const pre = code.parentElement as HTMLPreElement;
    if (pre.classList.contains('numbered')) return;
    const lang = (code.className.match(/language-([\w-]+)/) || [])[1] || '';
    if (['mermaid', 'vega-lite', 'vegalite', 'json', 'sql'].includes(lang)) return;
    const file = pre.dataset.file || '';
    const start = Number(pre.dataset.start) || 0;
    const lines = codeLines(code.textContent || '', lang, start);
    code.textContent = '';
    for (const l of lines) {
      const span = document.createElement('span');
      span.className = ['ln', l.kind].filter(Boolean).join(' ');
      span.dataset.line = l.no;
      span.textContent = l.text;
      code.append(span);
    }
    pre.classList.add('numbered');
    if (file) {
      const head = document.createElement('div');
      head.className = 'code-file';
      const name = document.createElement('span');
      name.className = 'cf-name';
      name.textContent = codeFileLabel(file, lang, start, lines.length);
      const actions = document.createElement('span');
      head.append(name, actions);
      pre.before(head);
      const r = codeRange(lines, lang, start);
      render(<CodeActions file={file} from={r.from} to={r.to} />, actions);
    }
  });
}

export function Markdown({ text, screen, topic, class: cls = 'md', id, source, terms = null, chats = [], streaming = false }: Props) {
  const blocks = useMemo(() => toBlocks(text, streaming), [text, streaming]);
  const regions = useRef<(HTMLDivElement | null)[]>([]);
  const [focus, setFocus] = useState<(LineMark & { block: number; n: number }) | null>(null);
  // 結果の表は、同じ本文のグラフの値になる（app.js:1932-1945）
  const result = useMemo<ResultData | null>(() => {
    let r: ResultData | null = null;
    for (const b of blocks) if (b.kind === 'code' && !b.open && b.lang === 'json') r = parseResult(b.text) ?? r;
    return r;
  }, [blocks]);
  const codeIndex = useMemo(() => {
    const idx: number[] = [];
    blocks.forEach((b, i) => {
      if (b.kind === 'code' && isPlainCode(b, topic)) idx.push(i);
    });
    return idx;
  }, [blocks, topic]);
  const textChats = chats.filter((c) => c.quote && c.from === 'topic' && !c.code);
  const highlightKey = textChats.map((c) => `${c.id}:${c.status}:${c.unread}:${c.verdict}:${c.conclusion}`).join('|');

  useLayoutEffect(() => {
    const roots: HTMLDivElement[] = [];
    blocks.forEach((b, i) => {
      const el = regions.current[i];
      if (b.kind !== 'html' || !el) return;
      el.innerHTML = sanitize(b.html);
      roots.push(el);
    });
    roots.forEach(numberNested);
    if (terms) linkTerms(roots, terms.map, terms.selfId, terms.target, terms.onClick);
    const sets = codeIndex.map((i) => {
      const b = blocks[i] as Extract<Block, { kind: 'code' }>;
      return new Set(codeLines(b.text, b.lang, b.start).map((l) => l.no).filter(Boolean));
    });
    linkLineRefs(roots, sets, (k, from, to) => setFocus({ block: codeIndex[k], from, to, n: Date.now() }));
    for (const c of textChats) {
      const marks = highlightText(roots, c.quote);
      for (const mk of marks) {
        mk.className = `q${isDone(c) ? ' resolved' : ''}`;
        mk.dataset.chat = c.id;
        mk.title = chatTitle(c);
        mk.onclick = () => openChat(c.id);
      }
      const last = marks[marks.length - 1];
      if (last && isDone(c) && c.verdict) {
        const badge = document.createElement('button');
        badge.type = 'button';
        badge.className = `q-badge v-${c.verdict}`;
        badge.title = `結論：${c.conclusion || VERDICTS[c.verdict].label}`;
        badge.setAttribute('aria-label', badge.title);
        badge.append(iconEl(VERDICTS[c.verdict].icon, 10, 3));
        badge.onclick = () => openChat(c.id);
        last.after(badge);
      }
    }
  }, [blocks, terms, highlightKey]);

  const codeQuotes: LineMark[] = chats
    .filter((c) => c.quote && c.from === 'topic' && c.code)
    .map((c) => {
      const r = parseLinesLabel(c.lines);
      return { from: r?.from ?? 0, to: r?.to ?? 0, text: c.quote, title: chatTitle(c) };
    });

  return (
    <div class={cls} id={id} data-source={source}>
      {blocks.map((b, i) => {
        if (b.kind === 'html') return <div key={`h${i}`} class="md-html" ref={(el) => {
              regions.current[i] = el;
            }} />;
        return <BlockView key={`c${i}`} b={b} screen={screen} topic={topic} result={result} focus={focus && focus.block === i ? focus : null} quotes={codeQuotes} />;
      })}
    </div>
  );
}

function isPlainCode(b: Extract<Block, { kind: 'code' }>, topic: Topic | null): boolean {
  if (b.open) return true;
  if (b.lang === 'mermaid' || b.lang === 'vega-lite' || b.lang === 'vegalite') return false;
  if (b.lang === 'sql' && topic) return false;
  if (b.lang === 'json' && parseResult(b.text)) return false;
  return true;
}

function BlockView({ b, screen, topic, result, focus, quotes }: { b: Extract<Block, { kind: 'code' }>; screen: Screen; topic: Topic | null; result: ResultData | null; focus: LineMark | null; quotes: LineMark[] }) {
  if (!isPlainCode(b, topic)) {
    if (b.lang === 'mermaid') return <Diagram code={b.text} />;
    if (b.lang === 'vega-lite' || b.lang === 'vegalite') {
      const pick = result
        ? (datum: Record<string, unknown>) => askAction('question', { text: `グラフの値：${JSON.stringify(datum)}`, code: false, lines: '', from: 'chart' })
        : undefined;
      return <Chart code={b.text} result={result} onPick={pick} />;
    }
    if (b.lang === 'sql' && topic) return <SqlBox sql={b.text} screen={screen} topic={topic} />;
    const data = parseResult(b.text);
    if (data) return <ResultTable data={data} />;
  }
  return <CodeBlock lang={b.lang} file={b.file} start={b.start} text={b.text} focus={focus} quotes={quotes} />;
}
