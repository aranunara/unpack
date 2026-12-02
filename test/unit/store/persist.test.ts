import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { STORE_KEY, load, save, serialize } from '../../../src/web/store/persist.ts';
import type { StorageLike } from '../../../src/web/store/types.ts';
import { answer, asked, done, opened, run, sse, started } from './fixture.ts';

function memory(init: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...init };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

const broken: StorageLike = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

describe('保存と読み戻し', () => {
  test('鍵は unpack:v2', () => {
    const m = memory();
    assert.equal(save(m, started()), true);
    assert.deepEqual(Object.keys(m.data), [STORE_KEY]);
    assert.equal(STORE_KEY, 'unpack:v2');
  });

  test('往復で同じ状態に戻る', () => {
    const st = run(opened(), { type: 'goScreen', screen: 's1' }, { type: 'setConclusion', target: { kind: 'topic', screen: 's1', topic: 't3' }, text: 'メモ' });
    const m = memory();
    save(m, st);
    assert.deepEqual(load(m, 'h1', 0), st);
  });

  test('受け付け済みのジョブは残し、hello を待つ', () => {
    const m = memory();
    save(m, asked());
    const back = load(m, 'h1', 0)!;
    assert.equal(back.jobs.j7.jobId, 'J1');
    assert.equal(back.chats.c5.status, 'loading');
  });

  test('送ったか分からない要求は失敗にする', () => {
    const m = memory();
    save(m, run(started(), { type: 'ask', action: 'gist', quote: null, question: '' }, { type: 'requestSent', job: 'j7' }));
    const back = load(m, 'h1', 0)!;
    assert.deepEqual(back.jobs, {});
    assert.equal(back.chats.c5.status, 'error');
    assert.equal(back.screens.s6.error, '画面を読み込み直したため、答えを受け取れませんでした。');
  });

  test('2回押しの途中と先に届いた SSE は保存しない', () => {
    const st = run(opened(), { type: 'setVerdict', target: { kind: 'topic', screen: 's6', topic: 't8' }, verdict: 'ok' }, { type: 'regenerate', instruction: '' });
    assert.ok(st.screens.s6.regenArmed);
    const saved = JSON.parse(serialize(st));
    assert.equal(saved.state.screens.s6.regenArmed, null);
    assert.deepEqual(saved.state.early, {});
  });

  test('照合が合わなければ捨てる', () => {
    const m = memory();
    save(m, started());
    assert.equal(load(m, 'h2', 0), null);
    assert.equal(m.data[STORE_KEY], undefined);
  });

  test('壊れた JSON と形の違うものは捨てる', () => {
    const m = memory({ [STORE_KEY]: '{' });
    assert.equal(load(m, 'h1', 0), null);
    assert.equal(m.data[STORE_KEY], undefined);
    const w = memory({ [STORE_KEY]: JSON.stringify({ hash: 'h1', state: { hash: 'h1' } }) });
    assert.equal(load(w, 'h1', 0), null);
  });

  test('無ければ null', () => {
    assert.equal(load(memory(), 'h1', 0), null);
  });

  test('storage が例外を投げても止まらない', () => {
    assert.equal(save(broken, started()), false);
    assert.equal(load(broken, 'h1', 0), null);
  });

  test('読み戻したあとの done も受け取れる', () => {
    const m = memory();
    save(m, asked());
    const back = run(load(m, 'h1', 0)!, sse(done('J1'), answer()));
    assert.equal(back.screens.s6.status, 'ready');
  });
});
