// mermaid の flowchart の解析結果（LayoutData）を、自前で描く形（FigGraph）に写す（docs/rewrite/design.md の 5.3）。
// 自前で描けない記法が1つでもあれば、写さずに理由を返す。呼ぶ側は mermaid の描画に切り替える（黙って落とさない）。
// LayoutData は mermaid の公開の型だが、レイアウトの登録で受け取るのは想定外の使い方なので、
// 知らない項目・想定外の形も「描けない」とする。形は mermaid 12.4.1 の出力で確かめた（CHECKED_MERMAID）
export const CHECKED_MERMAID = '12.4.1';

export interface FigNode {
  id: string;
  // mermaid が解析したままのラベル（<br> を含みうる）。描くときに無害化して文字にする
  label: string;
  shape: 'rect' | 'round' | 'decision';
  parent: string | null;
  group: boolean;
  dir: Dir | null;
}
export interface FigEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  dashed: boolean;
}
export type Dir = 'TB' | 'LR' | 'BT' | 'RL';
export interface FigGraph {
  dir: Dir;
  nodes: FigNode[];
  edges: FigEdge[];
}
export type Capture = { graph: FigGraph } | { reason: string };

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const empty = (v: unknown): boolean => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0);

const DIRS: Record<string, Dir> = { TB: 'TB', TD: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' };
const SHAPES: Record<string, FigNode['shape']> = { squareRect: 'rect', roundedRect: 'round', diamond: 'decision' };
const LOOKS = new Set(['neo', 'classic']);
const LABEL_TYPES = new Set(['text', 'string']);
const DEFAULT_EDGE_CLASSES = 'edge-thickness-normal edge-pattern-solid flowchart-link';

// 値を見ずに無視してよい項目（描画の寸法や、既定の見た目）
const NODE_KEYS = new Set(['id', 'label', 'labelType', 'labelStyle', 'shape', 'isGroup', 'parentId', 'dir', 'cssClasses', 'cssStyles', 'cssCompiledStyles', 'look', 'minWidth', 'padding', 'colorIndex', 'width', 'height', 'x', 'y', 'domId']);
const EDGE_KEYS = new Set(['id', 'isUserDefinedId', 'start', 'end', 'type', 'label', 'labelType', 'labelpos', 'thickness', 'minlen', 'classes', 'arrowTypeStart', 'arrowTypeEnd', 'arrowheadStyle', 'cssCompiledStyles', 'labelStyle', 'style', 'pattern', 'look', 'curve']);

// ラベルに使ってよいタグは <br> だけ。ほかのタグ（<b> など）は描くと消えるので、描けない記法とする
export const onlyBr = (s: string): boolean => !/<(?!br\s*\/?>)[a-z/!][^>]*>/i.test(s);

// 記法の先頭の設定（frontmatter と %%{init}%%）は見た目を変えうるので、自前では描かない
export function hasDirectives(code: string): boolean {
  return /^\s*---/.test(code) || /%%\{/.test(code);
}

function nodeOf(n: unknown): FigNode | string {
  if (!isRec(n) || typeof n.id !== 'string' || !n.id) return 'ノードの形が想定と違う';
  for (const [k, v] of Object.entries(n)) if (!NODE_KEYS.has(k) && !empty(v)) return `ノードの項目 ${k}`;
  if (!empty(n.cssStyles) || !empty(n.cssCompiledStyles) || !empty(n.labelStyle)) return 'style か classDef';
  const classes = String(n.cssClasses ?? '').trim();
  if (classes && classes !== 'default') return 'class';
  if (n.look !== undefined && !LOOKS.has(String(n.look))) return `look ${String(n.look)}`;
  const label = typeof n.label === 'string' ? n.label : '';
  if (!LABEL_TYPES.has(String(n.labelType ?? 'text'))) return `ラベルの種類 ${String(n.labelType)}`;
  if (!onlyBr(label)) return 'ラベルの中のタグ';
  const dir = n.dir ? DIRS[String(n.dir)] : null;
  if (n.dir && !dir) return `向き ${String(n.dir)}`;
  const parent = n.parentId ? String(n.parentId) : null;
  if (n.isGroup === true) return { id: n.id, label, shape: 'rect', parent, group: true, dir };
  const shape = SHAPES[String(n.shape)];
  if (!shape) return `形 ${String(n.shape)}`;
  return { id: n.id, label, shape, parent, group: false, dir: null };
}

function edgeOf(e: unknown, i: number): FigEdge | string {
  if (!isRec(e) || typeof e.start !== 'string' || typeof e.end !== 'string') return '辺の形が想定と違う';
  for (const [k, v] of Object.entries(e)) if (!EDGE_KEYS.has(k) && !empty(v)) return `辺の項目 ${k}`;
  if (e.isUserDefinedId === true) return '辺の id の指定';
  if (e.type !== 'arrow_point' || e.arrowTypeStart !== 'none' || e.arrowTypeEnd !== 'arrow_point') return `辺の矢印 ${String(e.type)}`;
  const pattern = String(e.pattern ?? 'normal');
  if (pattern !== 'normal' && pattern !== 'dotted') return `辺の線 ${pattern}`;
  if (e.minlen !== undefined && e.minlen !== 1) return '辺の長さの指定';
  if (!empty(e.style) || !empty(e.labelStyle) || !empty(e.cssCompiledStyles)) return 'linkStyle';
  if (e.classes !== undefined && e.classes !== DEFAULT_EDGE_CLASSES) return '辺の class';
  if (e.curve !== undefined && e.curve !== 'basis') return `辺の曲線 ${String(e.curve)}`;
  if (!LABEL_TYPES.has(String(e.labelType ?? 'text'))) return `辺のラベルの種類 ${String(e.labelType)}`;
  const label = typeof e.label === 'string' ? e.label : '';
  if (!onlyBr(label)) return '辺のラベルの中のタグ';
  return { id: typeof e.id === 'string' && e.id ? e.id : `e${i}`, from: e.start, to: e.end, label, dashed: pattern === 'dotted' };
}

export function toGraph(data: unknown): Capture {
  if (!isRec(data) || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return { reason: '解析結果の形が想定と違う' };
  const dir = DIRS[String(data.direction ?? 'TB')];
  if (!dir) return { reason: `向き ${String(data.direction)}` };
  const nodes: FigNode[] = [];
  for (const raw of data.nodes) {
    const n = nodeOf(raw);
    if (typeof n === 'string') return { reason: n };
    nodes.push(n);
  }
  if (!nodes.some((n) => !n.group)) return { reason: 'ノードが無い' };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  if (byId.size !== nodes.length) return { reason: 'ノードの id が重なる' };
  for (const n of nodes) if (n.parent && !byId.get(n.parent)?.group) return { reason: '親のグループが無い' };
  const edges: FigEdge[] = [];
  for (const [i, raw] of data.edges.entries()) {
    const e = edgeOf(raw, i);
    if (typeof e === 'string') return { reason: e };
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) return { reason: '辺の端のノードが無い' };
    if (a.group || b.group) return { reason: 'グループへの辺' };
    edges.push(e);
  }
  if (new Set(edges.map((e) => e.id)).size !== edges.length) return { reason: '辺の id が重なる' };
  return { graph: { dir, nodes, edges } };
}

// ノードから、つながる辺とノードを引く
export function neighbors(g: FigGraph, id: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id]);
  const edges = new Set<string>();
  for (const e of g.edges) {
    if (e.from !== id && e.to !== id) continue;
    edges.add(e.id);
    nodes.add(e.from);
    nodes.add(e.to);
  }
  return { nodes, edges };
}

// たたんだグループの中を隠し、中へ向かう辺をグループにつなぎ直す。同じ向きの重なった辺は1本にする
export function fold(g: FigGraph, folded: ReadonlySet<string>): FigGraph {
  if (!folded.size) return g;
  const parentOf = new Map(g.nodes.map((n) => [n.id, n.parent]));
  const top = (id: string): string | null => {
    let hit: string | null = null;
    for (let p = parentOf.get(id) ?? null; p; p = parentOf.get(p) ?? null) if (folded.has(p)) hit = p;
    return hit;
  };
  const nodes = g.nodes.filter((n) => !top(n.id)).map((n) => (folded.has(n.id) ? { ...n, group: false } : n));
  const seen = new Set<string>();
  const edges: FigEdge[] = [];
  for (const e of g.edges) {
    const from = top(e.from) || e.from;
    const to = top(e.to) || e.to;
    if (from === to) continue;
    const moved = from !== e.from || to !== e.to;
    const key = `${from}>${to}`;
    if (moved && seen.has(key)) continue;
    seen.add(key);
    edges.push(moved ? { ...e, from, to } : e);
  }
  return { ...g, nodes, edges };
}

// カードに収まらないとみなす割合（枠の読める下限の倍率 0.8 に、余白を見込む）
export const OVERFLOW = 0.85;

const LR_HEAD = /^(\s*(?:flowchart|graph)\s+)(LR|RL)\b/m;

// 横向きの flowchart の先頭行を縦向きにする（mermaid で描くとき）。入れ子の direction はそのまま。横向きでなければ null
export const turnDown = (code: string): string | null => (LR_HEAD.test(code) ? code.replace(LR_HEAD, '$1TD') : null);

// mermaid の SVG の自然な大きさ（viewBox）
export function svgSize(svg: string): { w: number; h: number } {
  const vb = /viewBox="[-\d.e]+ [-\d.e]+ ([\d.e]+) ([\d.e]+)"/.exec(svg);
  return vb ? { w: Number(vb[1]), h: Number(vb[2]) } : { w: 600, h: 400 };
}

// どちらで描くか。自前で描ける記法だけで書かれた flowchart なら graph、それ以外は mermaid（理由つき）。
// capture は mermaid から解析結果を受け取る関数（mermaid.ts の captureLayout）。例外も mermaid に切り替える
export type Choice = { kind: 'graph'; graph: FigGraph } | { kind: 'mermaid'; reason: string };
const FLOW_HEAD = /^\s*(?:flowchart|graph)\b/m;

export async function choose(code: string, capture: (code: string) => Promise<{ type: string; data: unknown }>): Promise<Choice> {
  if (!FLOW_HEAD.test(code)) return { kind: 'mermaid', reason: 'flowchart ではない' };
  if (hasDirectives(code)) return { kind: 'mermaid', reason: '先頭の設定' };
  try {
    const { type, data } = await capture(code);
    if (!type.startsWith('flowchart')) return { kind: 'mermaid', reason: `種類 ${type}` };
    const r = toGraph(data);
    return 'graph' in r ? { kind: 'graph', graph: r.graph } : { kind: 'mermaid', reason: r.reason };
  } catch (e) {
    // 記法の誤りもここに来る。mermaid の描画に任せる（描けなければ元の記述を出す）
    return { kind: 'mermaid', reason: `受け取り ${e instanceof Error ? e.message : String(e)}` };
  }
}
