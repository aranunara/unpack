// 送る文の組み立て（docs/rewrite/design.md の 3.6、3.7、7.4）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASK_ACTIONS, type Prompt } from '../../../src/shared/api.ts';
import { INSTRUCTIONS, INSTRUCTIONS_CLOSE, INSTRUCTIONS_OPEN, MARKS, NOTE_LABEL, TARGET_LABEL, clampAnchor, composeTurn, promptText, sqlText } from '../../../src/server/prompts.ts';

const rework = (scope: 'root' | 'answer'): Prompt => ({
  kind: 'rework',
  scope,
  title: '売上の伸び',
  index: 2,
  total: 5,
  conclusion: '他店舗も伸びていた',
  later: [
    { title: '見積もり', body: scope === 'root' ? '本文A' : '' },
    { title: '残り', body: scope === 'root' ? '本文B' : '' },
  ],
});

test('どの文にも、偽の claude の判定語が入る', () => {
  const expect: Record<string, string> = { gist: MARKS.gist, detail: MARKS.detail, term: MARKS.term, diagram: MARKS.diagram, data: MARKS.data, review: MARKS.review };
  for (const action of ASK_ACTIONS) {
    const text = promptText({ kind: 'ask', action, anchor: 'トピック「x」\n本文' });
    assert.ok(text.includes(`${TARGET_LABEL}\nトピック「x」\n本文`), action);
    if (expect[action]) assert.ok(text.split(TARGET_LABEL)[0].includes(expect[action]), action);
  }
  assert.ok(promptText({ kind: 'regen', instruction: '短く' }).includes(MARKS.regen));
  assert.ok(promptText(rework('root')).includes(MARKS.rework));
  assert.ok(promptText(rework('answer')).includes(MARKS.rework));
  assert.ok(sqlText('select 1').includes(MARKS.sql));
});

test('質問は対象と問いを入れ、問いが無ければ既定の問いにする', () => {
  assert.match(promptText({ kind: 'ask', action: 'question', anchor: 'a', question: 'なぜ？' }), /【質問】\nなぜ？$/);
  assert.match(promptText({ kind: 'ask', action: 'question', anchor: 'a' }), /【質問】\nこれはどういう意味ですか？$/);
});

test('指示は求められたときだけ、本文の先頭に入れる', () => {
  const p: Prompt = { kind: 'ask', action: 'gist', anchor: 'a' };
  const withI = composeTurn(p, true);
  assert.ok(withI.startsWith(`${INSTRUCTIONS_OPEN}\n${INSTRUCTIONS}\n${INSTRUCTIONS_CLOSE}\n\n`));
  assert.ok(INSTRUCTIONS.includes('コマンドの実行は、ユーザーが承認したSQLを実行するときだけ'));
  // 答えに「結論：」の1行を書かせない（画面に出す所が無い）。後ろの書き直しだけは、何が変わったかを1行目に書かせる
  assert.ok(!INSTRUCTIONS.includes('結論：'));
  assert.ok(!promptText({ kind: 'regen', instruction: '短く' }).includes('結論'));
  assert.equal(composeTurn(p, false), promptText(p));
});

test('7.4：本文だけを4000字で切り、題の行と補足は残す。2回通しても変わらない', () => {
  const anchor = `トピック「題」\n${'あ'.repeat(5000)}${NOTE_LABEL}${'い'.repeat(300)}`;
  const c = clampAnchor(anchor);
  assert.equal(c, `トピック「題」\n${'あ'.repeat(4000)}\n…${NOTE_LABEL}${'い'.repeat(300)}`);
  assert.equal(clampAnchor(c), c);
  assert.equal(clampAnchor('短い'), '短い');
  assert.ok(promptText({ kind: 'ask', action: 'gist', anchor }).endsWith(c));
});

test('本筋の後ろの書き直しは1始まりの番号で、結論に「結論：」を付け、今の本文を渡す', () => {
  const text = promptText(rework('root'));
  assert.ok(text.includes('「売上の伸び」（2 / 5 枚目）'));
  assert.ok(text.includes('\n結論：他店舗も伸びていた\n'));
  assert.ok(text.includes('その後ろの話（3 枚目以降）だけを'));
  assert.ok(text.includes('2 枚目までの話は繰り返さない'));
  assert.ok(text.endsWith('## 見積もり\n本文A\n\n## 残り\n本文B'));
});

test('答えの画面の後ろの書き直しは題だけを並べ、本文を使わない', () => {
  const text = promptText(rework('answer'));
  assert.ok(text.includes('その後ろの話（3 枚目以降：「見積もり」、「残り」）だけを'));
  assert.ok(!text.includes('今の本文'));
});

test('本筋の後ろの本文は合わせて8000字で切る', () => {
  const p = { ...rework('root'), later: [{ title: 'a', body: 'う'.repeat(9000) }] } as Prompt;
  assert.ok(promptText(p).endsWith(`${'う'.repeat(8000 - '## a\n'.length)}\n…`));
});

test('SQL の文は検査したものをそのまま入れる', () => {
  const t = sqlText('select *\nfrom t');
  assert.ok(t.endsWith('```sql\nselect *\nfrom t\n```'));
  assert.ok(t.includes('最大200行'));
});
