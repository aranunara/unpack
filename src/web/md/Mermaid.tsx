// mermaid の図。最初に描くときに読む（docs/rewrite/design.md の 5.3）。描けなければ元の記述を出す
import { useEffect, useRef, useState } from 'preact/hooks';

type MermaidApi = (typeof import('mermaid'))['default'];
let loading: Promise<MermaidApi> | null = null;
let seq = 0;

function loadMermaid(): Promise<MermaidApi> {
  loading ??= import('mermaid').then((m) => {
    m.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' });
    return m.default;
  });
  return loading;
}

export function Mermaid({ code }: { code: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'done' | 'error'>('loading');
  useEffect(() => {
    let live = true;
    const id = `mm${++seq}`;
    loadMermaid()
      .then((m) => m.render(id, code))
      .then(({ svg }) => {
        if (!live || !box.current) return;
        box.current.innerHTML = svg;
        setState('done');
      })
      .catch(() => {
        document.getElementById(`d${id}`)?.remove();
        if (live) setState('error');
      });
    return () => {
      live = false;
    };
  }, [code]);
  return (
    <div class="diagram-box" data-owned>
      {state === 'loading' && <p class="figure-wait">図を読み込んでいます</p>}
      {state === 'error' && (
        <>
          <p>図を描けませんでした。元の記述：</p>
          <pre>{code}</pre>
        </>
      )}
      <div ref={box} hidden={state !== 'done'} />
    </div>
  );
}
