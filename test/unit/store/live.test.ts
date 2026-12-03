import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reduceLive } from '../../../src/web/store/live.ts';
import { done, failed } from './fixture.ts';

test('delta を足し、done と failed で消す', () => {
  let live = reduceLive({}, { id: 1, event: 'delta', data: { jobId: 'J1', text: '結論：' } });
  live = reduceLive(live, { id: 2, event: 'delta', data: { jobId: 'J1', text: 'はい' } });
  live = reduceLive(live, { id: 3, event: 'delta', data: { jobId: 'J2', text: 'x' } });
  assert.deepEqual(live, { J1: '結論：はい', J2: 'x' });
  live = reduceLive(live, done('J1'));
  live = reduceLive(live, failed('J2'));
  assert.deepEqual(live, {});
});

test('関係の無いイベントは同じ参照を返す', () => {
  const live = { J1: 'a' };
  assert.equal(reduceLive(live, { id: 1, event: 'started', data: { jobId: 'J1' } }), live);
  assert.equal(reduceLive(live, done('J9')), live);
  assert.equal(reduceLive(live, { id: 0, event: 'hello', data: { bootId: 'B', jobs: [{ jobId: 'J1', threadId: 'T', status: 'running' }] } }), live);
});

test('hello の一覧に無いジョブの途中の文字は捨てる', () => {
  const live = reduceLive({ J1: 'a', J2: 'b' }, { id: 0, event: 'hello', data: { bootId: 'B', jobs: [{ jobId: 'J2', threadId: 'T', status: 'running' }] } });
  assert.deepEqual(live, { J2: 'b' });
});
