import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeReturn, type ComposeChat, type ComposeTopic } from '../../../src/web/doc/compose.ts';
import { makeTopic, splitTopics } from '../../../src/web/doc/split.ts';
import { fixture, golden } from './golden.ts';

const compose = golden('compose.json');

function topics(): ComposeTopic[] {
  return splitTopics(fixture('sample-topics.md')).topics.map((p, i) => ({ ...makeTopic(p.title, p.gist, p.body), ...p, id: `t${i + 1}`, verdict: null, conclusion: '' }));
}
const chat = (t: ComposeTopic, extra: Partial<ComposeChat>): ComposeChat => ({ topic: t.id, status: 'done', verdict: null, conclusion: '', quote: '', question: '', action: 'question', ...extra });

// 正解を作ったときの generate.mjs の例と同じ中身
const cases: Record<string, () => { ts: ComposeTopic[]; cs: ComposeChat[] }> = {
  empty: () => ({ ts: topics(), cs: [] }),
  noteOnly: () => ({ ts: topics(), cs: [] }),
  mixed: () => {
    const ts = topics();
    Object.assign(ts[0], { verdict: 'ok', conclusion: '趣旨は分かった' });
    Object.assign(ts[1], { verdict: 'fix', conclusion: '端数の扱いを直してほしい', group: '決めたいこと' });
    Object.assign(ts[2], { verdict: 'ask', conclusion: '' });
    const cs = [
      chat(ts[1], { quote: '最後に四捨五入する', action: 'detail', verdict: 'fix', conclusion: '切り捨てでよいのでは' }),
      chat(ts[2], { question: '0円のときはどうなるか', verdict: 'ask' }),
    ];
    Object.assign(ts[3], { rewritten: '前提を変えて書き直しました。', verdict: 'ok' });
    return { ts, cs };
  },
  chatOnly: () => {
    const ts = topics();
    return { ts, cs: [chat(ts[0], { action: 'gist', verdict: 'ok', conclusion: '要点は分かった' })] };
  },
};

for (const [name, c] of Object.entries<any>(compose)) {
  test(`composeReturn: ${name}`, () => {
    const { ts, cs } = cases[name]();
    assert.equal(composeReturn(ts, cs, c.note), c.text);
  });
}

test('composeReturn: 進行中のチャットと結論の無いチャットは含めない', () => {
  const ts = topics();
  const cs = [chat(ts[0], { status: 'loading', verdict: 'ok' }), chat(ts[0], { verdict: null })];
  assert.equal(composeReturn(ts, cs, ''), '');
});

test('composeReturn: 答えの画面のトピックの結論があれば、トピックごとの行を足す', () => {
  const ts = topics();
  const cs = [
    chat(ts[0], {
      action: 'review',
      quote: '最後に四捨五入する',
      verdict: 'fix',
      conclusion: '端数は切り捨て',
      replies: [
        { title: '端数の扱い', verdict: 'fix', conclusion: '端数は切り捨て' },
        { title: '0円のとき', verdict: 'ok', conclusion: '' },
      ],
    }),
    chat(ts[0], { action: 'detail', verdict: 'ask', conclusion: '比較が無い', replies: [{ title: '足りない比較', verdict: 'ask', conclusion: '比較が無い' }] }),
    chat(ts[0], { action: 'gist', verdict: 'ok', conclusion: '要点は分かった', replies: [] }),
  ];
  const lines = composeReturn(ts, cs, '').split('\n');
  const at = lines.findIndex((l) => l.includes('ここをレビューして'));
  assert.match(lines[at], /→ 直してほしい（本筋の該当箇所：「最後に四捨五入する」）$/);
  assert.equal(lines[at + 1], '     - 【端数の扱い】直してほしい：端数は切り捨て');
  assert.equal(lines[at + 2], '     - 【0円のとき】分かった');
  // 結論が1つでも、どのカードへの返事かを書く
  assert.equal(lines[at + 3], '   - 「もっと詳しく」→ 問いが残る');
  assert.equal(lines[at + 4], '     - 【足りない比較】問いが残る：比較が無い');
  // 1枚だけの答え（replies が空）は、これまでどおりチャットの行に結論を書く
  assert.equal(lines[at + 5], '   - 「要するに何？」→ 分かった：要点は分かった');
});
