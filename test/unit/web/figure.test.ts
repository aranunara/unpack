import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { CHECKED_MERMAID, choose, fold, hasDirectives, neighbors, onlyBr, svgSize, toGraph, turnDown, type FigGraph } from '../../../src/web/md/figure/graph.ts';

type Rec = Record<string, any>;
const rec = JSON.parse(readFileSync(new URL('./fixtures/layoutdata-12.4.1.json', import.meta.url), 'utf8')) as { mermaid: string; cases: { code: string; data: Rec }[] };
// 記法を混ぜた図（描けない記法を含む）と、x --> y だけの図
const mixed = rec.cases[0].data;
const plain = rec.cases[1].data;
const clone = (d: Rec): Rec => JSON.parse(JSON.stringify(d));
const pickNodes = (d: Rec, ids: string[]) => ({ ...clone(d), nodes: clone(d).nodes.filter((n: Rec) => ids.includes(n.id)), edges: [] as Rec[] });
const edgeFrom = (d: Rec, id: string): Rec => clone(d).edges.find((e: Rec) => e.id === id);
const reason = (data: unknown): string => {
  const r = toGraph(data);
  assert.ok('reason' in r, '描けない記法として扱うはず');
  return r.reason;
};
const graphOf = (data: unknown): FigGraph => {
  const r = toGraph(data);
  assert.ok('graph' in r, `描けるはず：${'reason' in r ? r.reason : ''}`);
  return r.graph;
};

describe('mermaid の版', () => {
  it('入っている mermaid は、解析結果の形を確かめた版と同じ', () => {
    const v = (createRequire(import.meta.url)('mermaid/package.json') as { version: string }).version;
    assert.equal(
      v,
      CHECKED_MERMAID,
      'mermaid を上げたら、npm run e2e の図の確かめ（自前の描画になる図）を通し、test/unit/web/fixtures の解析結果を録り直してから CHECKED_MERMAID を上げる',
    );
    assert.equal(rec.mermaid, CHECKED_MERMAID);
  });
});

describe('toGraph：自前で描ける図', () => {
  it('x --> y だけの図を写す', () => {
    const g = graphOf(plain);
    assert.equal(g.dir, 'TB');
    assert.deepEqual(g.nodes.map((n) => [n.id, n.shape, n.group]), [['x', 'rect', false], ['y', 'rect', false]]);
    assert.deepEqual(g.edges.map((e) => [e.from, e.to, e.dashed]), [['x', 'y', false]]);
  });

  it('四角・丸角・菱形・入れ子・ラベル付きと点線の辺を写す', () => {
    const d = pickNodes(mixed, ['g1', 'b', 'c', 'm', 'n', 'o', 'p']);
    d.edges = [edgeFrom(mixed, 'L_b_c_0'), edgeFrom(mixed, 'L_m_n_0'), edgeFrom(mixed, 'L_o_p_0'), { ...edgeFrom(mixed, 'L_c_d_0'), end: 'b', id: 'L_c_b_0' }];
    d.edges.push({ ...edgeFrom(mixed, 'L_e_f_0'), start: 'n', end: 'o', id: 'L_n_o_0' });
    const g = graphOf(d);
    assert.equal(g.dir, 'LR');
    const by = new Map(g.nodes.map((n) => [n.id, n]));
    assert.equal(by.get('b')?.shape, 'round');
    assert.equal(by.get('c')?.shape, 'decision');
    assert.deepEqual([by.get('g1')?.group, by.get('g1')?.dir, by.get('m')?.parent], [true, 'TB', 'g1']);
    assert.equal(g.edges.find((e) => e.id === 'L_c_b_0')?.label, 'はい');
    assert.equal(g.edges.find((e) => e.id === 'L_n_o_0')?.dashed, true);
  });

  it('引用符・& を含み <br> で改行したラベルは描ける', () => {
    const d = pickNodes(mixed, ['o', 'p']);
    d.nodes[0].label = '引用 "A" と &amp;<br>改行';
    assert.equal(graphOf(d).nodes[0].label, '引用 "A" と &amp;<br>改行');
  });
});

describe('toGraph：描けない記法は理由を返す（黙って落とさない）', () => {
  it('記法を混ぜた図は描かない', () => {
    assert.match(reason(mixed), /link|style|形|class/);
  });

  const cases: [string, () => Rec, RegExp][] = [
    ['スタジアムの形', () => pickNodes(mixed, ['d']), /形 stadium/],
    ['円柱の形', () => pickNodes(mixed, ['e']), /形 cylinder/],
    ['円の形', () => pickNodes(mixed, ['f']), /形 circle/],
    ['六角形', () => pickNodes(mixed, ['g']), /形 hexagon/],
    ['classDef と class', () => pickNodes(mixed, ['l']), /style か classDef/],
    ['style とリンク', () => pickNodes(mixed, ['a']), /link|style/],
    ['Markdown のラベル', () => pickNodes(mixed, ['k']), /ラベルの種類 markdown/],
    ['<b> を含むラベル', () => pickNodes(mixed, ['j']), /タグ/],
  ];
  for (const [name, make, re] of cases) it(name, () => assert.match(reason(make()), re));

  const edgeCases: [string, string, RegExp][] = [
    ['矢印の無い線 ---', 'L_g_h_0', /辺の矢印 arrow_open/],
    ['両向きの矢印 <-->', 'L_h_i_0', /辺の矢印 double_arrow_point/],
    ['太い線 ==>', 'L_f_g_0', /辺の線 thick/],
    ['linkStyle', 'L_a_b_0', /linkStyle/],
  ];
  for (const [name, id, re] of edgeCases) {
    it(name, () => {
      const d = pickNodes(mixed, ['o', 'p']);
      d.edges = [{ ...edgeFrom(mixed, id), start: 'o', end: 'p' }];
      assert.match(reason(d), re);
    });
  }

  it('長さを指定した辺（--->）', () => {
    const d = pickNodes(mixed, ['o', 'p']);
    d.edges = [{ ...edgeFrom(mixed, 'L_o_p_0'), minlen: 2 }];
    assert.match(reason(d), /辺の長さ/);
  });

  it('知らない項目に値があれば描かない（mermaid が新しい記法を足したとき）', () => {
    const d = pickNodes(mixed, ['o', 'p']);
    d.nodes[0].icon = 'fa:car';
    assert.match(reason(d), /ノードの項目 icon/);
    const e = pickNodes(mixed, ['o', 'p']);
    e.edges = [{ ...edgeFrom(mixed, 'L_o_p_0'), animate: true }];
    assert.match(reason(e), /辺の項目 animate/);
  });

  it('想定と違う形なら描かない（mermaid の中身が変わったとき）', () => {
    assert.match(reason(null), /形が想定と違う/);
    assert.match(reason({ nodes: 'x', edges: [] }), /形が想定と違う/);
    assert.match(reason({ ...clone(plain), direction: 'XX' }), /向き/);
    assert.match(reason({ ...clone(plain), nodes: [{ label: 'id が無い' }] }), /ノードの形/);
    assert.match(reason({ ...clone(plain), edges: [{ ...clone(plain).edges[0], end: 'zz' }] }), /端のノード/);
    assert.match(reason({ ...clone(plain), nodes: [] }), /ノードが無い/);
  });

  it('グループへの辺は描かない', () => {
    const d = pickNodes(mixed, ['g1', 'm', 'o']);
    d.edges = [{ ...edgeFrom(mixed, 'L_o_p_0'), end: 'g1' }];
    assert.match(reason(d), /グループへの辺/);
  });
});

describe('記法の文字の判定', () => {
  it('onlyBr は <br> だけを許す', () => {
    assert.equal(onlyBr('a<br>b<br/>c<br />d'), true);
    assert.equal(onlyBr('a < b かつ c > d'), true);
    assert.equal(onlyBr('<b>太字</b>'), false);
    assert.equal(onlyBr('<img src=x onerror=alert(1)>'), false);
  });

  it('frontmatter と %%{init}%% は先頭の設定とみなす', () => {
    assert.equal(hasDirectives('---\nconfig:\n  look: handDrawn\n---\nflowchart TD\n a-->b'), true);
    assert.equal(hasDirectives('%%{init: {"theme":"dark"}}%%\nflowchart TD\n a-->b'), true);
    assert.equal(hasDirectives('flowchart TD\n %% ただのコメント\n a-->b'), false);
  });

  it('turnDown は横向きの flowchart の先頭行だけを縦にする', () => {
    assert.equal(turnDown('flowchart LR\n  subgraph s\n    direction LR\n  end'), 'flowchart TD\n  subgraph s\n    direction LR\n  end');
    assert.equal(turnDown('graph RL\n a-->b'), 'graph TD\n a-->b');
    assert.equal(turnDown('flowchart TD\n a-->b'), null);
    assert.equal(turnDown('sequenceDiagram\n A->>B: x'), null);
  });

  it('svgSize は viewBox の幅と高さを読む', () => {
    assert.deepEqual(svgSize('<svg viewBox="-8 -8 640.5 200" x>'), { w: 640.5, h: 200 });
  });
});

describe('隣接とたたみ', () => {
  const g: FigGraph = {
    dir: 'TB',
    nodes: [
      { id: 'G', label: 'グループ', shape: 'rect', parent: null, group: true, dir: null },
      { id: 'a', label: 'a', shape: 'rect', parent: 'G', group: false, dir: null },
      { id: 'b', label: 'b', shape: 'rect', parent: 'G', group: false, dir: null },
      { id: 'c', label: 'c', shape: 'rect', parent: null, group: false, dir: null },
      { id: 'd', label: 'd', shape: 'rect', parent: null, group: false, dir: null },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', label: '', dashed: false },
      { id: 'ac', from: 'a', to: 'c', label: '', dashed: false },
      { id: 'bc', from: 'b', to: 'c', label: '', dashed: false },
      { id: 'cd', from: 'c', to: 'd', label: '', dashed: false },
    ],
  };

  it('neighbors はつながるノードと辺を返す', () => {
    const n = neighbors(g, 'c');
    assert.deepEqual([...n.nodes].sort(), ['a', 'b', 'c', 'd']);
    assert.deepEqual([...n.edges].sort(), ['ac', 'bc', 'cd']);
  });

  it('fold はグループの中を隠し、外への辺をつなぎ直して1本にする', () => {
    const f = fold(g, new Set(['G']));
    assert.deepEqual(f.nodes.map((n) => [n.id, n.group]), [['G', false], ['c', false], ['d', false]]);
    assert.deepEqual(f.edges.map((e) => `${e.from}>${e.to}`), ['G>c', 'c>d']);
    assert.equal(fold(g, new Set()), g);
  });
});

describe('choose：壊れたら mermaid の描画に切り替える', () => {
  const ok = async () => ({ type: 'flowchart-v2', data: plain });
  it('描ける flowchart は自前で描く', async () => {
    assert.equal((await choose('flowchart TD\n x --> y', ok)).kind, 'graph');
  });
  it('flowchart でない図と先頭の設定は、受け取らずに mermaid', async () => {
    let called = 0;
    const spy = async () => (called++, ok());
    assert.deepEqual(await choose('sequenceDiagram\n A->>B: x', spy), { kind: 'mermaid', reason: 'flowchart ではない' });
    assert.deepEqual(await choose('%%{init: {}}%%\nflowchart TD\n x-->y', spy), { kind: 'mermaid', reason: '先頭の設定' });
    assert.equal(called, 0);
  });
  it('受け取りで例外が出たら mermaid', async () => {
    const c = await choose('flowchart TD\n x --> y', async () => {
      throw new Error('registerLayoutLoaders が無い');
    });
    assert.deepEqual(c, { kind: 'mermaid', reason: '受け取り registerLayoutLoaders が無い' });
  });
  it('解析結果が届かない・形が違うときも mermaid', async () => {
    assert.equal((await choose('flowchart TD\n x --> y', async () => ({ type: 'flowchart-v2', data: null }))).kind, 'mermaid');
    assert.equal((await choose('flowchart TD\n x --> y', async () => ({ type: 'flowchart-v2', data: { nodes: [{}], edges: [] } }))).kind, 'mermaid');
    assert.equal((await choose('flowchart TD\n x --> y', async () => ({ type: 'flowchart-elk', data: plain }))).kind, 'graph');
    assert.equal((await choose('graph TD\n x --> y', async () => ({ type: 'class', data: plain }))).kind, 'mermaid');
  });
});
