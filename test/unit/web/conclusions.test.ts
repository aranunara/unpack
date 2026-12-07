import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rootConclusions, unsentChatCounts } from '../../../src/web/components/conclusions.ts';
import { chatsIn } from '../../../src/web/store/selectors.ts';
import type { State } from '../../../src/web/store/types.ts';
import { answer, asked, done, failed, opened, run, sse, started } from '../store/fixture.ts';

const t8 = { kind: 'topic', screen: 's6', topic: 't8' } as const;
const ask = { type: 'ask', action: 'gist', quote: null, question: '' } as const;
const toRoot = { type: 'goScreen', screen: 's1' } as const;
// 本筋の今のカードでもう1問聞き、受け付けられるまで（asked と同じ流れで、ジョブの番号だけ変える）
const askAgain = (st: State, jobId: string): State => {
  const next = run(st, toRoot, ask);
  const job = Object.keys(next.jobs).find((k) => !st.jobs[k])!;
  return run(next, { type: 'requestSent', job }, { type: 'requestAccepted', job, jobId, at: 0 });
};

test('送る文に入らないチャットを、チャットの一覧と同じ呼び方で数える', () => {
  assert.deepEqual(unsentChatCounts(started()), []);
  assert.deepEqual(unsentChatCounts(asked()), [{ label: '答えを作成中', count: 1 }]);
  assert.deepEqual(unsentChatCounts(run(asked(), sse(failed('J1')))), [{ label: '失敗', count: 1 }]);
  assert.deepEqual(unsentChatCounts(run(asked(), sse(done('J1'), answer()))), [{ label: '答えが届きました', count: 1 }]);
  assert.deepEqual(unsentChatCounts(run(opened(), toRoot)), [{ label: '保留', count: 1 }]);
});

test('結論の出たチャットは送る文に入るので数えない', () => {
  const st = run(opened(), { type: 'setVerdict', target: t8, verdict: 'ok' }, toRoot);
  assert.equal(st.chats.c5.status, 'done');
  assert.deepEqual(unsentChatCounts(st), []);
});

test('種類の違うチャットは、呼び方ごとに分けて数える', () => {
  let st = run(opened(), toRoot);
  st = askAgain(st, 'J2');
  st = askAgain(st, 'J3');
  assert.deepEqual(unsentChatCounts(st), [
    { label: '答えを作成中', count: 2 },
    { label: '保留', count: 1 },
  ]);
});

test('答えの画面から聞いたチャットは、作成中でも数えない', () => {
  // 答えの画面 s6 でさらに聞いてから、送る前の確認の画面を開ける本筋へ戻る
  const st = run(opened(), ask, toRoot);
  const nested = Object.values(st.chats).filter((c) => c.screen === 's6');
  assert.deepEqual(
    nested.map((c) => c.status),
    ['loading'],
  );
  assert.deepEqual(unsentChatCounts(st), [{ label: '保留', count: 1 }]);
});

test('本筋のチャットは、送る文に入るか、送らない数に入るかのどちらか一方だけになる', () => {
  // done ならかならず結論がある、という決まりが崩れると、ここで数が合わなくなる
  const states = [
    asked(),
    run(asked(), sse(failed('J1'))),
    run(asked(), sse(done('J1'), answer())),
    run(opened(), toRoot),
    run(opened(), { type: 'setVerdict', target: t8, verdict: 'fix' }, toRoot),
    askAgain(run(opened(), { type: 'setVerdict', target: t8, verdict: 'ok' }, toRoot), 'J2'),
  ];
  for (const st of states) {
    const sent = rootConclusions(st).flatMap((x) => x.chats).length;
    const unsent = unsentChatCounts(st).reduce((n, x) => n + x.count, 0);
    assert.equal(sent + unsent, chatsIn(st, 's1').length);
  }
});
