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
