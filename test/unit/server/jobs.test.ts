import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SseMessage } from '../../../src/shared/api.ts';
import { Jobs, formatSse } from '../../../src/server/jobs.ts';

const collect = (jobs: Jobs, last: number | null) => {
  const got: SseMessage[] = [];
  const off = jobs.subscribe(last, (m) => got.push(m));
  return { got, off };
};
const done = { text: '結論：はい', costUsd: 0.1, totalCostUsd: 0.3, model: '' as const, effort: 'low' as const };

test('接続すると hello に起動 ID と受け取り前のジョブが入る', () => {
  const jobs = new Jobs({ bootId: 'boot', flushMs: 0 });
  const a = jobs.create('th1');
  a.started();
  const { got } = collect(jobs, null);
  assert.equal(got[0].event, 'hello');
  assert.deepEqual(got[0].data, { bootId: 'boot', jobs: [{ jobId: a.jobId, threadId: 'th1', status: 'running' }] });
});

test('イベントに通し番号が付き、届いたら送る', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const { got } = collect(jobs, null);
  const a = jobs.create('th1');
  a.queued();
  a.started();
  a.delta('こん');
  a.delta('にちは');
  a.done(done);
  const ev = got.slice(1);
  assert.deepEqual(ev.map((m) => m.event), ['queued', 'started', 'delta', 'delta', 'done']);
  assert.deepEqual(ev.map((m) => m.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(ev[4].data, { jobId: a.jobId, ...done });
});

test('終わったあとの呼び出しは無視する', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const { got } = collect(jobs, null);
  const a = jobs.create('th1');
  a.failed('timeout', '時間切れ');
  a.delta('x');
  a.done(done);
  assert.deepEqual(got.slice(1).map((m) => m.event), ['failed']);
  assert.equal(jobs.summaries()[0].status, 'failed');
});

test('delta は間隔ごとにまとめ、done の前に残りを送る', async () => {
  const jobs = new Jobs({ flushMs: 20 });
  const { got } = collect(jobs, null);
  const a = jobs.create('th1');
  a.delta('あ');
  a.delta('い');
  assert.equal(got.length, 1);
  await new Promise((r) => setTimeout(r, 40));
  a.delta('う');
  a.done(done);
  const ev = got.slice(1);
  assert.deepEqual(
    ev.map((m) => (m.event === 'delta' ? m.data.text : m.event)),
    ['あい', 'う', 'done'],
  );
});

test('つなぎ直すと Last-Event-ID より後ろを送り直す', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const a = jobs.create('th1');
  a.started();
  a.delta('1');
  a.delta('2');
  const { got } = collect(jobs, 2);
  assert.equal(got[0].event, 'hello');
  assert.deepEqual(got.slice(1).map((m) => m.id), [3]);
});

test('Last-Event-ID が無い（読み込み直し）か範囲の外なら全部を送り直す', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const a = jobs.create('th1');
  a.started();
  a.delta('1');
  assert.deepEqual(collect(jobs, null).got.slice(1).map((m) => m.id), [1, 2]);
  assert.deepEqual(collect(jobs, 999).got.slice(1).map((m) => m.id), [1, 2]);
});

test('hello の id は画面の Last-Event-ID を進めない', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const a = jobs.create('th1');
  a.started();
  a.delta('1');
  a.delta('2');
  assert.equal(collect(jobs, null).got[0].id, 0);
  assert.equal(collect(jobs, 1).got[0].id, 1);
});

test('ack したジョブは消え、送り直さない。終わっていないジョブは消さない', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const a = jobs.create('th1');
  const b = jobs.create('th2');
  a.done(done);
  assert.equal(jobs.ack(b.jobId), 'running');
  assert.equal(jobs.ack(a.jobId), 'ok');
  assert.equal(jobs.ack(a.jobId), 'unknown');
  const { got } = collect(jobs, null);
  assert.deepEqual((got[0].data as { jobs: unknown[] }).jobs.length, 1);
  assert.equal(got.length, 1);
});

test('終わってから30分受け取られないジョブは捨てる', () => {
  let now = 1_000;
  const jobs = new Jobs({ flushMs: 0, now: () => now });
  const a = jobs.create('th1');
  const running = jobs.create('th2');
  now += 60 * 60 * 1000;
  a.done(done);
  now += 30 * 60 * 1000 - 1;
  assert.deepEqual(jobs.sweep(), []);
  now += 1;
  assert.deepEqual(jobs.sweep(), [a.jobId]);
  assert.ok(jobs.has(running.jobId));
});

test('中断は signal を abort し、終わったジョブには効かない', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const a = jobs.create('th1');
  const b = jobs.create('th1');
  b.done(done);
  assert.equal(jobs.cancel(a.jobId), 'ok');
  assert.equal(a.signal.aborted, true);
  assert.equal(jobs.cancel(b.jobId), 'finished');
  assert.equal(jobs.cancel('nope'), 'unknown');
});

test('購読をやめると送らない', () => {
  const jobs = new Jobs({ flushMs: 0 });
  const { got, off } = collect(jobs, null);
  off();
  jobs.create('th1').started();
  assert.equal(got.length, 1);
});

test('SSE の形に書き出す', () => {
  assert.equal(formatSse({ id: 3, event: 'delta', data: { jobId: 'j', text: 'a\nb' } }), 'id: 3\nevent: delta\ndata: {"jobId":"j","text":"a\\nb"}\n\n');
});
