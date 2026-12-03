// 自前で描く図の配置（docs/rewrite/design.md の 5.3）。文字の大きさを DOM で測り、elkjs で並べる。
// elkjs は mermaid も使っている（mermaid の elk のレイアウト）。同じファイルを読むので、束ねたときに1つのチャンクを共有する
import type { Dir, FigGraph } from './graph.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Placed {
  w: number;
  h: number;
  nodes: Map<string, Box>;
  edges: Map<string, { points: { x: number; y: number }[]; label: Box | null }>;
}

interface Elk {
  layout(g: unknown): Promise<ElkNode>;
}
interface ElkNode {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNode[];
  edges?: ElkEdge[];
}
interface ElkEdge {
  id: string;
  sections?: { startPoint: { x: number; y: number }; endPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[] }[];
  labels?: { x?: number; y?: number; width?: number; height?: number }[];
}

let elkP: Promise<Elk> | null = null;
const loadElk = (): Promise<Elk> =>
  (elkP ??= import('elkjs/lib/elk.bundled.js').then((m) => {
    const ELK = (m as unknown as { default: new () => Elk }).default;
    return new ELK();
  }));

// 描くときと同じ class の要素に入れて測る。幅は文字に合わせて縮め、max-width で折り返す
export function measure(items: { key: string; text: string; cls: string }[]): Map<string, { w: number; h: number }> {
  const host = document.createElement('div');
  host.className = 'fg-measure';
  document.body.append(host);
  const out = new Map<string, { w: number; h: number }>();
  for (const it of items) {
    const el = document.createElement('div');
    el.className = it.cls;
    el.style.width = 'max-content';
    el.textContent = it.text;
    host.append(el);
    const r = el.getBoundingClientRect();
    out.set(it.key, { w: Math.ceil(r.width), h: Math.ceil(r.height) });
  }
  host.remove();
  return out;
}

const ELK_DIR: Record<Dir, string> = { TB: 'DOWN', BT: 'UP', LR: 'RIGHT', RL: 'LEFT' };
// ノードの内側の余白と枠線（fig.css の .fg-node と合わせる）
const PAD_X = 20;
const PAD_Y = 10;
const BORDER = 2;

export async function place(g: FigGraph, text: (raw: string) => string): Promise<Placed> {
  const sizes = measure([
    ...g.nodes.map((n) => ({ key: `n:${n.id}`, text: text(n.label) || n.id, cls: n.group ? 'fg-group-title' : 'fg-node-text' })),
    ...g.edges.filter((e) => e.label).map((e) => ({ key: `e:${e.id}`, text: text(e.label), cls: 'fg-edge-text' })),
  ]);
  const kids = new Map<string | null, string[]>();
  for (const n of g.nodes) kids.set(n.parent, [...(kids.get(n.parent) || []), n.id]);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const elkNode = (id: string): unknown => {
    const n = byId.get(id)!;
    const s = sizes.get(`n:${id}`)!;
    if (n.group) {
      return {
        id,
        layoutOptions: {
          'elk.padding': `[top=${s.h + 20},left=16,bottom=16,right=16]`,
          ...(n.dir ? { 'elk.direction': ELK_DIR[n.dir] } : {}),
        },
        children: (kids.get(id) || []).map(elkNode),
      };
    }
    return { id, width: s.w + PAD_X * 2 + BORDER * 2, height: s.h + PAD_Y * 2 + BORDER * 2 };
  };
  const root = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': ELK_DIR[g.dir],
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.layered.spacing.nodeNodeBetweenLayers': '44',
      'elk.spacing.nodeNode': '28',
      'elk.spacing.edgeLabel': '4',
      'elk.edgeLabels.inline': 'false',
      'elk.edgeLabels.placement': 'CENTER',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.json.shapeCoords': 'ROOT',
      'elk.json.edgeCoords': 'ROOT',
    },
    children: (kids.get(null) || []).map(elkNode),
    edges: g.edges.map((e) => {
      const s = sizes.get(`e:${e.id}`);
      return { id: e.id, sources: [e.from], targets: [e.to], labels: s ? [{ text: e.label, width: s.w + 8, height: s.h + 4 }] : [] };
    }),
  };
  const r = await (await loadElk()).layout(root);
  const nodes = new Map<string, Box>();
  const edges: Placed['edges'] = new Map();
  const walk = (n: ElkNode) => {
    for (const e of n.edges || []) {
      const sec = e.sections?.[0];
      if (!sec) continue;
      const l = e.labels?.[0];
      edges.set(e.id, {
        points: [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint],
        label: l ? { x: l.x || 0, y: l.y || 0, w: l.width || 0, h: l.height || 0 } : null,
      });
    }
    for (const c of n.children || []) {
      nodes.set(c.id, { x: c.x || 0, y: c.y || 0, w: c.width || 0, h: c.height || 0 });
      walk(c);
    }
  };
  walk(r);
  for (const n of g.nodes) if (!nodes.has(n.id)) throw new Error(`配置されなかったノード ${n.id}`);
  for (const e of g.edges) if (!edges.has(e.id)) throw new Error(`配置されなかった辺 ${e.id}`);
  return { w: Math.ceil(r.width || 0), h: Math.ceil(r.height || 0), nodes, edges };
}
