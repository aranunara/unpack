// mermaid の SVG で描く図（docs/rewrite/design.md の 5.3）。シーケンス図など、自前で描けない記法の図はすべてここで描く。
// 枠に入れ、横に溢れる flowchart は縦に描き直し、ノードを押すと聞け、乗せると隣接を強調する
import { useEffect, useRef, useState } from 'preact/hooks';
import { FigFrame } from './Frame.tsx';
import { OVERFLOW, svgSize, turnDown } from './graph.ts';
import { renderSvg } from './mermaid.ts';

// flowchart の SVG のノードの id は「<図の id>-flowchart-<ノード>-<番号>」、辺は「L_<始点>_<終点>_<番号>」（mermaid 12.4.1 の出力で確かめた）。
// 形が違えば、押して聞く・隣接の強調が付かないだけで、図はそのまま見える
function wire(svg: SVGSVGElement, onPick: (label: string) => void) {
  const nodes = new Map<string, Element>();
  svg.querySelectorAll('g.node').forEach((n) => {
    const m = /-flowchart-(.+)-\d+$/.exec(n.id);
    if (m) nodes.set(m[1], n);
  });
  const edges: { el: Element; from: string; to: string }[] = [];
  svg.querySelectorAll('path[data-id]').forEach((p) => {
    const m = /^L_(.+)_\d+$/.exec(p.getAttribute('data-id') || '');
    if (!m) return;
    // 始点と終点の区切りは「_」なので、知っているノードの名前で切る（名前に「_」を含んでもよい）
    for (const a of nodes.keys()) {
      const b = m[1].slice(a.length + 1);
      if (m[1].startsWith(`${a}_`) && nodes.has(b)) {
        edges.push({ el: p, from: a, to: b });
        break;
      }
    }
  });
  const clear = () => {
    svg.classList.remove('fig-dim');
    svg.querySelectorAll('.fig-on').forEach((e) => e.classList.remove('fig-on'));
  };
  const focus = (k: string) => {
    clear();
    svg.classList.add('fig-dim');
    nodes.get(k)?.classList.add('fig-on');
    for (const e of edges) {
      if (e.from !== k && e.to !== k) continue;
      e.el.classList.add('fig-on');
      nodes.get(e.from)?.classList.add('fig-on');
      nodes.get(e.to)?.classList.add('fig-on');
    }
  };
  const pick = (el: Element) => {
    // 文字を選んだあとのクリックは、聞く操作にしない（選んだ文の質問に任せる）
    if (String(window.getSelection() || '').trim()) return;
    const label = (el.textContent || '').trim();
    if (label) onPick(label);
  };
  for (const [k, n] of nodes) {
    n.classList.add('fig-pick');
    n.addEventListener('mouseenter', () => focus(k));
    n.addEventListener('mouseleave', clear);
    n.addEventListener('click', () => pick(n));
  }
  // シーケンス図は、登場人物と矢印の文を押せる
  svg.querySelectorAll('text.actor, text.messageText').forEach((t) => {
    t.classList.add('fig-pick');
    t.addEventListener('click', () => pick(t));
  });
}

// reason は自前で描かなかった理由（data-fig-reason に出す。確かめと調べもの用）
export function MermaidView({ code, onPick, reason = '' }: { code: string; onPick: (label: string) => void; reason?: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [res, setRes] = useState<{ svg: string; w: number; h: number; turned: boolean } | 'error' | null>(null);

  useEffect(() => {
    let live = true;
    const avail = (outer.current?.clientWidth || 560) - 16;
    (async () => {
      let svg = await renderSvg(code);
      let size = svgSize(svg);
      let turned = false;
      const down = size.w * OVERFLOW > avail ? turnDown(code) : null;
      if (down) {
        const svg2 = await renderSvg(down);
        const size2 = svgSize(svg2);
        if (size2.w < size.w) {
          svg = svg2;
          size = size2;
          turned = true;
        }
      }
      if (live) setRes({ svg, ...size, turned });
    })().catch(() => live && setRes('error'));
    return () => {
      live = false;
    };
  }, [code]);

  useEffect(() => {
    if (!res || res === 'error' || !box.current) return;
    box.current.innerHTML = res.svg;
    const svg = box.current.querySelector('svg');
    if (!svg) return;
    svg.setAttribute('width', String(res.w));
    svg.setAttribute('height', String(res.h));
    svg.style.maxWidth = 'none';
    wire(svg, onPick);
  }, [res]);

  if (res === 'error') {
    return (
      <div ref={outer} class="diagram-box" data-owned data-fig="error" data-fig-reason={reason}>
        <p>図を描けませんでした。元の記述：</p>
        <pre>{code}</pre>
      </div>
    );
  }
  return (
    <div ref={outer} class="diagram-box fig-mermaid" data-owned data-fig={res ? 'mermaid' : 'loading'} data-fig-reason={reason}>
      {!res && <p class="figure-wait">図を読み込んでいます</p>}
      {res && (
        <FigFrame width={res.w} height={res.h} note={res.turned ? '幅に合わせて縦に並べています' : ''}>
          <div ref={box} />
        </FigFrame>
      )}
    </div>
  );
}
