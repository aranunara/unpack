// 行番号付きのコード。diff は追加・削除に色を付け、変更後の行番号を振る（app.js:1593-1636）
import { useEffect, useMemo, useRef } from 'preact/hooks';
import { CodeActions } from '../components/CodeActions.tsx';
import { codeFileLabel, codeLines, codeRange, type CodeLine } from './text.ts';

export interface LineMark {
  from: number;
  to: number;
  // コードを引用した質問の行（蛍光ペン）。from と to が 0 なら text で照らし合わせる
  text?: string;
  title?: string;
}

function marked(l: CodeLine, m: LineMark): boolean {
  const body = l.text.trim();
  if (m.from && m.to) return !!l.no && Number(l.no) >= m.from && Number(l.no) <= m.to && (!m.text || !body || m.text.includes(body));
  return !!m.text && !!body && m.text.split('\n').some((x) => x.trim() === body);
}

export function CodeBlock({ lang, file, start, text, focus, quotes = [] }: { lang: string; file: string; start: number; text: string; focus?: LineMark | null; quotes?: LineMark[] }) {
  const lines = useMemo(() => codeLines(text, lang, start), [text, lang, start]);
  const pre = useRef<HTMLPreElement>(null);
  const range = codeRange(lines, lang, start);
  // 本文の「56〜62行」から指された行。差分なら消した行より変更後の行を選ぶ
  const hl = useMemo(() => {
    if (!focus) return new Set<number>();
    let idx = lines.map((l, i) => (marked(l, focus) ? i : -1)).filter((i) => i >= 0);
    const kept = idx.filter((i) => lines[i].kind !== 'del');
    if (kept.length) idx = kept;
    return new Set(idx);
  }, [lines, focus]);
  useEffect(() => {
    if (!hl.size || !pre.current) return;
    const first = pre.current.querySelector('.ln.hl');
    first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [hl]);
  return (
    <div class="code-wrap" data-owned>
      {file && (
        <div class="code-file">
          <span class="cf-name">{codeFileLabel(file, lang, start, lines.length)}</span>
          <CodeActions file={file} from={range.from} to={range.to} />
        </div>
      )}
      <pre ref={pre} class="numbered" data-file={file || undefined} data-start={start || undefined}>
        <code class={lang ? `language-${lang}` : undefined}>
          {lines.map((l, i) => {
            const q = quotes.find((m) => marked(l, m));
            const cls = ['ln', l.kind, hl.has(i) ? 'hl' : '', q ? 'q' : ''].filter(Boolean).join(' ');
            return (
              <span key={i} class={cls} data-line={l.no} title={q?.title}>
                {l.text}
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}
