// 自前で描く flowchart（docs/rewrite/design.md の 5.3）。elkjs で並べ、ノードとラベルは HTML、辺は SVG で描く。
// ラベルは DOMPurify を通してから文字のノードとして入れるので、HTML としては解釈されない。
// 横に溢れるときは縦に並べ直し、入れ子のグループはたためる。ノードを押すと聞け、乗せると隣接を強調する。
// 配置に失敗したら onFail で mermaid の描画に切り替える
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { labelText } from '../sanitize.ts';
import { FigFrame } from './Frame.tsx';
import { fold, neighbors, OVERFLOW, type FigGraph } from './graph.ts';
import { place, type Placed } from './layout.ts';


// 直角の折れ目を少し丸めた線
function pathOf(points: { x: number; y: number }[]): string {
  const r = 6;
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1];
    const c = points[i];
    const n = points[i + 1];
    const a = Math.min(r, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    d += ` L${c.x - Math.sign(c.x - p.x) * a},${c.y - Math.sign(c.y - p.y) * a} Q${c.x},${c.y} ${c.x + Math.sign(n.x - c.x) * a},${c.y + Math.sign(n.y - c.y) * a}`;
  }
  const last = points[points.length - 1];
  return `${d} L${last.x},${last.y}`;
}

const selecting = (): boolean => !!String(window.getSelection() || '').trim();

export function GraphView({ graph, onPick, onFail }: { graph: FigGraph; onPick: (label: string) => void; onFail: (why: string) => void }) {
  const outer = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [placed, setPlaced] = useState<{ g: FigGraph; p: Placed; turned: boolean } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const text = useMemo(() => {
    const cache = new Map<string, string>();
    return (raw: string) => {
      let t = cache.get(raw);
      if (t === undefined) cache.set(raw, (t = labelText(raw)));
      return t;
    };
  }, [graph]);

  useEffect(() => {
    let live = true;
    const g = fold(graph, folded);
    const avail = (outer.current?.clientWidth || 560) - 16;
    (async () => {
      let p = await place(g, text);
      let turned = false;
      if ((g.dir === 'LR' || g.dir === 'RL') && p.w * OVERFLOW > avail) {
        const p2 = await place({ ...g, dir: 'TB' }, text);
        if (p2.w < p.w) {
          p = p2;
          turned = true;
        }
      }
      if (live) setPlaced({ g, p, turned });
    })().catch((e: unknown) => live && onFail(`配置 ${e instanceof Error ? e.message : String(e)}`));
    return () => {
      live = false;
    };
  }, [graph, folded]);

  const lit = useMemo(() => (placed && hover ? neighbors(placed.g, hover) : null), [placed, hover]);

  if (!placed) {
    return (
      <div ref={outer} class="diagram-box" data-owned data-fig="loading">
        <p class="figure-wait">図を読み込んでいます</p>
      </div>
    );
  }
  const { g, p } = placed;
  const toggle = (id: string) => {
    const s = new Set(folded);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setFolded(s);
  };
  const on = (cls: string, hit: boolean | undefined) => (lit ? `${cls}${hit ? ' on' : ''}` : cls);
  return (
    <div ref={outer} class="diagram-box fig-graph" data-owned data-fig="graph">
      <FigFrame width={p.w} height={p.h} note={placed.turned ? '幅に合わせて縦に並べています' : ''}>
        <div class={`fg${lit ? ' dim' : ''}`} style={{ width: `${p.w}px`, height: `${p.h}px` }}>
          {g.nodes.filter((n) => n.group).map((n) => {
            const b = p.nodes.get(n.id)!;
            return (
              <div key={n.id} class="fg-group" data-node={n.id} style={{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }}>
                <button type="button" class="fg-fold" title="たたむ" aria-label={`${text(n.label)}をたたむ`} onClick={() => toggle(n.id)}>▾</button>
                <span class="fg-group-title" data-fig-text>{text(n.label)}</span>
              </div>
            );
          })}
          <svg class="fg-edges" width={p.w} height={p.h} aria-hidden="true">
            <defs>
              <marker id="fg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" />
              </marker>
            </defs>
            {g.edges.map((e) => (
              <path key={e.id} class={on(`fg-edge${e.dashed ? ' dashed' : ''}`, lit?.edges.has(e.id))} d={pathOf(p.edges.get(e.id)!.points)} marker-end="url(#fg-arrow)" />
            ))}
          </svg>
          {g.edges.map((e) => {
            const l = p.edges.get(e.id)!.label;
            if (!l || !e.label) return null;
            return (
              <span key={`l${e.id}`} class={on('fg-edge-text fg-elabel', lit?.edges.has(e.id))} data-fig-text style={{ left: `${l.x}px`, top: `${l.y}px`, width: `${l.w}px` }}>
                {text(e.label)}
              </span>
            );
          })}
          {g.nodes.filter((n) => !n.group).map((n) => {
            const b = p.nodes.get(n.id)!;
            const isFolded = folded.has(n.id);
            return (
              <div
                key={n.id}
                class={on(`fg-node s-${isFolded ? 'folded' : n.shape}`, lit?.nodes.has(n.id))}
                data-node={n.id}
                style={{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover(null)}
                onClick={() => !selecting() && onPick(text(n.label))}
              >
                <span class="fg-node-text" data-fig-text>{text(n.label)}</span>
                {isFolded && (
                  <button type="button" class="fg-unfold" onClick={(ev) => (ev.stopPropagation(), toggle(n.id))}>
                    ▸ ひらく
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </FigFrame>
    </div>
  );
}
