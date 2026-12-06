import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unsentChats } from '../../../src/web/components/conclusions.ts';
import type { State } from '../../../src/web/store/types.ts';
import { answer, asked, done, failed, opened, run, sse, started } from '../store/fixture.ts';

const t8 = { kind: 'topic', screen: 's6', topic: 't8' } as const;
const ask = { type: 'ask', action: 'gist', quote: null, question: '' } as const;
// 本筋の今のカードでもう1問聞き、受け付けられるまで（asked と同じ流れで、ジョブの番号だけ変える）
const askAgain = (st: State, jobId: string): State => {
  const next = run(st, { type: 'goScreen', screen: 's1' }, ask);
  const job = Object.keys(next.jobs).find((k) => !st.jobs[k])!;
  return run(next, { type: 'requestSent', job }, { type: 'requestAccepted', job, jobId, at: 0 });
};

test('送る文に入らないチャットを、チャットの一覧と同じ呼び方で数える', () => {
  assert.deepEqual(unsentChats(started()), []);
  assert.deepEqual(unsentChats(asked()), [{ label: '答えを作成中', count: 1 }]);
  assert.deepEqual(unsentChats(run(asked(), sse(failed('J1')))), [{ label: '失敗', count: 1 }]);
  assert.deepEqual(unsentChats(run(asked(), sse(done('J1'), answer()))), [{ label: '答えが届いた', count: 1 }]);
  assert.deepEqual(unsentChats(run(opened(), { type: 'goScreen', screen: 's1' })), [{ label: '保留', count: 1 }]);
});

test('結論の出たチャットは送る文に入るので数えない', () => {
  const st = run(opened(), { type: 'setVerdict', target: t8, verdict: 'ok' }, { type: 'goScreen', screen: 's1' });
  assert.equal(st.chats.c5.status, 'done');
  assert.deepEqual(unsentChats(st), []);
});

test('種類の違うチャットは、呼び方ごとに分けて数える', () => {
  let st = run(opened(), { type: 'goScreen', screen: 's1' });
  st = askAgain(st, 'J2');
  st = askAgain(st, 'J3');
  assert.deepEqual(unsentChats(st), [
    { label: '答えを作成中', count: 2 },
    { label: '保留', count: 1 },
  ]);
});

test('答えの画面から聞いたチャットは、送る文に直接は入らないので数えない', () => {
  // 答えの画面 s6 を開いたまま、そこでさらに聞く
  const st = run(opened(), ask);
  assert.equal(Object.values(st.chats).filter((c) => c.screen === 's6').length, 1);
  assert.deepEqual(unsentChats(st), [{ label: '検討中', count: 1 }]);
});
