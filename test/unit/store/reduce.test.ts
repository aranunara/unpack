import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { emptyState, reduce } from '../../../src/web/store/reduce.ts';
import { pendingCount, screenConclusion, topicState } from '../../../src/web/store/selectors.ts';
import type { State } from '../../../src/web/store/types.ts';
import { FORK, answer, asked, deepFreeze, done, failed, opened, run, src, sse, started } from './fixture.ts';

const topicIds = (st: State, s: string) => st.screens[s].topics.map((t) => t.id);

describe('init', () => {
  test('本筋の画面を作り、最初のカードを読んだことにする', () => {
    const st = started();
    assert.equal(st.rootId, 's1');
    assert.equal(st.currentId, 's1');
    assert.deepEqual(topicIds(st, 's1'), ['t2', 't3', 't4']);
    assert.equal(st.screens.s1.current, 't2');
    assert.equal(st.screens.s1.topics[0].seen, true);
    assert.equal(st.screens.s1.topics[1].seen, false);
    assert.deepEqual(st.prefs, { model: '', effort: 'low' });
  });

  test('同じ hash なら議論を残し、選択肢に無い prefs だけを戻す', () => {
    const st = run(asked(), { type: 'setPrefs', model: 'haiku' });
    const next = run(st, { type: 'init', hash: 'h1', title: '新しい題', topics: [src('X')], fork: FORK, autoRun: true });
    assert.equal(next.chats, st.chats);
    assert.equal(next.jobs, st.jobs);
    assert.equal(next.doc.title, '新しい題');
    assert.equal(next.autoRun, true);
    assert.deepEqual(next.prefs, { model: '', effort: 'low' });
  });

  test('hash が違えば作り直す', () => {
    const next = run(asked(), { type: 'init', hash: 'h2', title: '題', topics: [src('X')], fork: FORK, autoRun: false });
    assert.deepEqual(next.chats, {});
    assert.deepEqual(next.jobs, {});
    assert.deepEqual(topicIds(next, 's1'), ['t2']);
  });
});

describe('移動', () => {
  test('go は今のカードと読んだ印だけを変え、ほかの画面は同じ参照のまま', () => {
    const st = opened();
    const next = run(st, { type: 'go', topic: 't9' });
    assert.equal(next.screens.s6.current, 't9');
    assert.equal(next.screens.s6.topics[1].seen, true);
    assert.equal(next.screens.s1, st.screens.s1);
    assert.equal(next.chats, st.chats);
  });

  test('step は前後へ移り、端では同じ state を返す', () => {
    const st = started();
    assert.equal(run(st, { type: 'step', delta: 1 }).screens.s1.current, 't3');
    assert.equal(run(st, { type: 'step', delta: -1 }), st);
  });

  test('openXref は戻り先を覚え、別のカードへ移ると忘れる', () => {
    const st = run(started(), { type: 'openXref', topic: 't4' });
    assert.deepEqual(st.back, { screen: 's1', from: 't2', to: 't4' });
    assert.equal(st.screens.s1.current, 't4');
    const back = run(st, { type: 'go', topic: 't2' });
    assert.equal(back.back, null);
  });

  test('答えの画面を離れると、開いていたチャットは保留になる', () => {
    const st = opened();
    assert.equal(st.chats.c5.status, 'open');
    const next = run(st, { type: 'goScreen', screen: 's1' });
    assert.equal(next.currentId, 's1');
    assert.equal(next.chats.c5.status, 'pending');
    assert.equal(next.screens.s6, st.screens.s6);
  });

  test('保留の画面へ戻ると、開いている状態に戻る', () => {
    const st = run(opened(), { type: 'goScreen', screen: 's1' }, { type: 'openChat', chat: 'c5' });
    assert.equal(st.chats.c5.status, 'open');
  });

  test('setPrefs は値が同じなら同じ state を返す', () => {
    const st = started();
    assert.equal(run(st, { type: 'setPrefs', model: '' }), st);
    assert.deepEqual(run(st, { type: 'setPrefs', effort: 'high' }).prefs, { model: '', effort: 'high' });
  });
});

describe('聞く', () => {
  test('ask はチャットと生成中の答えの画面とジョブを作り、今の画面に残る', () => {
    const st = started();
    const next = run(st, { type: 'ask', action: 'question', quote: { text: 'Aの本文', code: false, lines: '', from: 'topic' }, question: 'なぜ？' });
    assert.equal(next.currentId, 's1');
    assert.equal(next.screens.s1, st.screens.s1);
    const c = next.chats.c5;
    assert.equal(c.status, 'loading');
    assert.equal(c.child, 's6');
    assert.equal(c.quote, 'Aの本文');
    assert.equal(next.screens.s6.status, 'loading');
    assert.deepEqual(next.screens.s6.parent, { screen: 's1', chat: 'c5' });
    const j = next.jobs.j7;
    assert.equal(j.phase, 'outbox');
    assert.deepEqual(j.request, {
      api: 'threads',
      body: { from: null, prompt: { kind: 'ask', action: 'question', anchor: 'トピック「A」\nAの本文', question: 'なぜ？' }, model: '', effort: 'low' },
    });
    assert.equal(topicState(next, next.screens.s1, next.screens.s1.topics[0]), 'busy');
    assert.equal(pendingCount(next), 1);
  });

  test('続けて聞くと並ぶ（並列）', () => {
    const st = run(started(), { type: 'ask', action: 'gist', quote: null, question: '' }, { type: 'ask', action: 'detail', quote: null, question: '' });
    assert.deepEqual(Object.keys(st.chats), ['c5', 'c8']);
    assert.equal(pendingCount(st), 2);
  });

  test('答えの画面で聞くと、その画面のスレッドから分岐する', () => {
    const st = run(opened(), { type: 'ask', action: 'gist', quote: null, question: '' });
    const j = Object.values(st.jobs)[0];
    assert.equal(j.request?.api, 'threads');
    assert.equal(j.request?.api === 'threads' && j.request.body.from, 'T1');
  });

  test('生成中の画面では聞けない', () => {
    const st = run(asked(), { type: 'goScreen', screen: 's6' });
    assert.equal(run(st, { type: 'ask', action: 'gist', quote: null, question: '' }), st);
  });

  test('対象の本文は上限で切る', () => {
    const st = run(emptyState(), { type: 'init', hash: 'h', title: '', topics: [src('L', 'あ'.repeat(5000))], fork: FORK, autoRun: false });
    const next = run(st, { type: 'ask', action: 'gist', quote: null, question: '' });
    const r = Object.values(next.jobs)[0].request;
    assert.ok(r?.api === 'threads' && r.body.prompt.kind === 'ask' && r.body.prompt.anchor.endsWith('あ\n…'));
  });
});

describe('要求の送信', () => {
  test('requestSent・requestAccepted で jobId とスレッドが付く', () => {
    const st = asked();
    assert.equal(st.jobs.j7.phase, 'queued');
    assert.equal(st.jobs.j7.jobId, 'J1');
    assert.equal(st.jobs.j7.request, null);
    assert.equal(st.chats.c5.threadId, 'T1');
  });

  test('requestFailed は答えの画面を失敗にし、ack は積まない', () => {
    const st = run(started(), { type: 'ask', action: 'gist', quote: null, question: '' }, { type: 'requestFailed', job: 'j7', error: '起動できません', at: 0 });
    assert.equal(st.chats.c5.status, 'error');
    assert.equal(st.screens.s6.status, 'error');
    assert.equal(st.screens.s6.error, '起動できません');
    assert.deepEqual(st.jobs, {});
    assert.deepEqual(st.acks, []);
  });

  test('POST の応答より先に届いた done は、受け付けたときに当てる', () => {
    let st = run(started(), { type: 'ask', action: 'gist', quote: null, question: '' }, { type: 'requestSent', job: 'j7' });
    st = run(st, sse({ id: 1, event: 'started', data: { jobId: 'J1' } }), sse(done('J1'), answer()));
    assert.equal(st.chats.c5.status, 'loading');
    assert.ok(st.early.J1);
    st = run(st, { type: 'requestAccepted', job: 'j7', jobId: 'J1', threadId: 'T1', at: 0 });
    assert.equal(st.screens.s6.status, 'ready');
    assert.deepEqual(st.early, {});
    assert.deepEqual(st.acks, ['J1']);
  });

  test('送っている要求が無ければ、知らない jobId のイベントは同じ state を返す', () => {
    const st = asked();
    assert.equal(run(st, sse(done('ZZ'))), st);
    assert.equal(run(st, sse({ id: 3, event: 'delta', data: { jobId: 'J1', text: 'あ' } })), st);
  });
});

describe('SSE', () => {
  test('started で running になり、遅れて届いた queued では戻らない', () => {
    const st = run(asked(), sse({ id: 1, event: 'started', data: { jobId: 'J1' } }));
    assert.equal(st.jobs.j7.phase, 'running');
    assert.equal(run(st, sse({ id: 2, event: 'queued', data: { jobId: 'J1' } })), st);
  });

  test('見ていない答えが届くと保留と未読の印になり、ack と費用が積まれる', () => {
    const st = run(asked(), sse(done('J1', '答え', 0.25), answer({ bodies: ['一。', '二。'] })));
    const c = st.chats.c5;
    assert.equal(c.status, 'pending');
    assert.equal(c.unread, true);
    assert.equal(c.model, 'opus');
    assert.equal(c.costUsd, 0.25);
    assert.equal(st.costTotalUsd, 0.25);
    assert.deepEqual(st.acks, ['J1']);
    assert.deepEqual(st.jobs, {});
    assert.equal(st.screens.s6.status, 'ready');
    assert.equal(st.screens.s6.topics.length, 2);
    assert.equal(topicState(st, st.screens.s1, st.screens.s1.topics[0]), 'arrived');
  });

  test('失敗や中断でも、届いた費用はチャットと合計に積む', () => {
    const st = run(asked(), sse(failed('J1', '中断しました。', 0.17, 0.42)));
    assert.equal(st.chats.c5.status, 'error');
    assert.equal(st.chats.c5.costUsd, 0.17);
    assert.equal(st.costTotalUsd, 0.17);
    assert.equal(st.serverTotalUsd, 0.42);
    const none = run(asked(), sse(failed('J1')));
    assert.equal(none.chats.c5.costUsd, null);
    assert.equal(none.serverTotalUsd, null);
  });

  test('開くと未読の印が消える', () => {
    const st = opened();
    assert.equal(st.chats.c5.unread, false);
    assert.equal(st.chats.c5.status, 'open');
  });

  test('見ている画面に届いた答えは、すぐ開いている状態になる', () => {
    const st = run(asked(), { type: 'goScreen', screen: 's6' }, sse(done('J1'), answer()));
    assert.equal(st.chats.c5.status, 'open');
    assert.equal(st.chats.c5.unread, false);
  });

  test('題の無い答えはチャットの名前を題にし、結論は付けない', () => {
    const st = run(asked(), sse(done('J1'), answer()));
    assert.equal(st.screens.s6.topics[0].title, '要するに何？');
    assert.equal(st.screens.s6.topics[0].body, '答えの本文。');
    assert.equal(st.screens.s6.topics[0].verdict, null);
    assert.equal(st.chats.c5.verdict, null);
    assert.equal(st.chats.c5.conclusion, '');
  });

  test('古い形の「結論：」の1行が届いたら、消さずに最初のカードの本文の先頭に戻す', () => {
    const st = run(asked(), sse(done('J1'), answer({ lead: '要はこう', bodies: ['一。', '二。'] })));
    assert.equal(st.screens.s6.topics[0].body, '結論：要はこう\n\n一。');
    assert.equal(st.screens.s6.topics[1].body, '二。');
    const only = run(asked(), sse(done('J1'), answer({ lead: '要はこう', topics: [] })));
    assert.equal(only.screens.s6.topics[0].body, '結論：要はこう');
  });

  test('「本筋への影響」は画面に持つだけで、結論にも前提の変化にもしない', () => {
    const st = run(asked(), sse(done('J1'), answer({ impact: '前提が違う' })));
    assert.equal(st.screens.s6.impact, '前提が違う');
    assert.equal(st.chats.c5.verdict, null);
    assert.equal(st.screens.s1.topics.some((t) => t.stale || t.rework), false);
  });

  test('空の答えは知らせのカードを1枚出す', () => {
    const st = run(asked(), sse(done('J1', ''), answer({ topics: [] })));
    assert.equal(st.screens.s6.topics[0].body, '（答えが空です）');
  });

  test('failed は答えの画面を失敗にして ack を積む', () => {
    const st = run(asked(), sse(failed('J1', '時間切れ')));
    assert.equal(st.chats.c5.status, 'error');
    assert.equal(st.screens.s6.error, '時間切れ');
    assert.deepEqual(st.acks, ['J1']);
  });

  test('hello の一覧に無いジョブは失敗にし、ある所は残す', () => {
    const two = run(asked(), { type: 'ask', action: 'detail', quote: null, question: '' }, { type: 'requestSent', job: 'j10' }, { type: 'requestAccepted', job: 'j10', jobId: 'J2', threadId: 'T2', at: 0 });
    const st = run(two, sse({ id: 0, event: 'hello', data: { bootId: 'B', jobs: [{ jobId: 'J2', threadId: 'T2', status: 'running' }] } }));
    assert.equal(st.bootId, 'B');
    assert.equal(st.chats.c5.status, 'error');
    assert.equal(st.chats.c8.status, 'loading');
    assert.equal(st.jobs.j10.phase, 'running');
    assert.deepEqual(st.acks, []);
  });

  test('done の材料が無ければ本文を1枚のカードにする', () => {
    const st = run(asked(), sse(done('J1', '本文だけ')));
    assert.equal(st.screens.s6.topics[0].body, '本文だけ');
  });
});

describe('聞き直しと中断', () => {
  test('retry は古いスレッドを捨て、同じ親から分岐し直す', () => {
    const st = run(asked(), sse(failed('J1')), { type: 'retry', chat: 'c5' });
    assert.equal(st.chats.c5.status, 'loading');
    assert.equal(st.chats.c5.threadId, null);
    assert.equal(st.screens.s6.status, 'loading');
    const j = Object.values(st.jobs)[0];
    assert.equal(j.request?.api === 'threads' && j.request.body.from, null);
  });

  test('失敗していないチャットは聞き直さない', () => {
    const st = asked();
    assert.equal(run(st, { type: 'retry', chat: 'c5' }), st);
  });

  test('cancel は送ったジョブの jobId を cancel に積む', () => {
    const st = run(asked(), { type: 'cancel', job: 'j7', at: 0 });
    assert.deepEqual(st.cancels, ['J1']);
    assert.equal(run(st, { type: 'cancelSent', jobId: 'J1' }).cancels.length, 0);
  });

  test('送る前のジョブの cancel は、その場で失敗にする', () => {
    const st = run(started(), { type: 'ask', action: 'gist', quote: null, question: '' }, { type: 'cancel', job: 'j7', at: 0 });
    assert.equal(st.chats.c5.status, 'error');
    assert.deepEqual(st.cancels, []);
  });

  test('acked は ack の積み荷から消す', () => {
    const st = run(asked(), sse(done('J1'), answer()));
    assert.deepEqual(run(st, { type: 'acked', jobId: 'J1' }).acks, []);
  });
});

describe('結論', () => {
  const on = (topic: string, screen = 's6') => ({ kind: 'topic', screen, topic }) as const;

  test('setVerdict は押し直すと外れる', () => {
    const target = on('t2', 's1');
    const st = run(started(), { type: 'setVerdict', target, verdict: 'ask' });
    assert.equal(st.screens.s1.topics[0].verdict, 'ask');
    assert.equal(run(st, { type: 'setVerdict', target, verdict: 'ask' }).screens.s1.topics[0].verdict, null);
  });

  test('setConclusion は同じ文なら同じ state を返す', () => {
    const st = run(opened(), { type: 'setConclusion', target: on('t8'), text: '分かった' });
    assert.equal(st.screens.s6.topics[0].conclusion, '分かった');
    assert.equal(run(st, { type: 'setConclusion', target: on('t8'), text: '分かった' }), st);
  });

  test('答えの画面のトピックの結論から、チャットの結論を一番重い種類で導く', () => {
    let st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'ok' }, { type: 'setConclusion', target: on('t8'), text: '納得' });
    assert.equal(st.chats.c5.verdict, 'ok');
    assert.equal(st.chats.c5.conclusion, '納得');
    assert.equal(st.chats.c5.status, 'done');
    st = run(st, { type: 'setVerdict', target: on('t9'), verdict: 'ask' }, { type: 'setConclusion', target: on('t9'), text: '残る' });
    st = run(st, { type: 'setVerdict', target: on('t10'), verdict: 'ask' }, { type: 'setConclusion', target: on('t10'), text: 'もう一つ' });
    assert.equal(st.chats.c5.verdict, 'ask');
    assert.equal(st.chats.c5.conclusion, '残る / もう一つ');
  });

  test('結論が1つも無くなると、見ている間は開いた状態、離れると保留になる', () => {
    let st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'ok' }, { type: 'setVerdict', target: on('t8'), verdict: 'ok' });
    assert.equal(st.chats.c5.verdict, null);
    assert.equal(st.chats.c5.status, 'open');
    st = run(st, { type: 'goScreen', screen: 's1' });
    assert.equal(st.chats.c5.status, 'pending');
  });

  test('結論を付けたまま離れても保留にならない', () => {
    const st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'ok' }, { type: 'goScreen', screen: 's1' });
    assert.equal(st.currentId, 's1');
    assert.equal(st.chats.c5.status, 'done');
    assert.equal(st.screens.s1.current, 't2');
  });

  test('「直してほしい」になると後ろのカードに前提の変化の印を付け、外れると消す', () => {
    const st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'fix' });
    const [a, b, c] = st.screens.s1.topics;
    assert.deepEqual(a.rework, { chat: 'c5', armed: null, error: '' });
    assert.deepEqual(b.stale, { chat: 'c5', from: 't2' });
    assert.deepEqual(c.stale, { chat: 'c5', from: 't2' });
    const off = run(st, { type: 'setVerdict', target: on('t8'), verdict: 'fix' });
    assert.equal(off.screens.s1.topics.some((t) => t.rework || t.stale), false);
  });

  test('「直してほしい」のまま結論の文を変えても、閉じた知らせは戻らない', () => {
    let st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'fix' }, { type: 'dismissStale', screen: 's1', topic: 't3' });
    st = run(st, { type: 'setConclusion', target: on('t8'), text: 'Aは誤り' }, { type: 'setVerdict', target: on('t9'), verdict: 'ok' });
    assert.equal(st.screens.s1.topics[1].stale, undefined);
    assert.ok(st.screens.s1.topics[2].stale);
    assert.equal(st.chats.c5.conclusion, 'Aは誤り');
  });

  test('作り直しを始めると、この画面の結論をチャットからも外す', () => {
    let st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'fix' });
    st = run(st, { type: 'regenerate', instruction: '' }, { type: 'regenerate', instruction: '' });
    assert.equal(st.chats.c5.verdict, null);
    assert.equal(st.chats.c5.status, 'open');
    assert.equal(st.screens.s1.topics.some((t) => t.rework || t.stale), false);
  });

  test('draftTopicConclusion はチャットの結論を、一番重い種類で束ねる', () => {
    let st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'ask' }, { type: 'setConclusion', target: on('t8'), text: '残る' }, { type: 'goScreen', screen: 's1' });
    st = run(st, { type: 'draftTopicConclusion' });
    assert.equal(st.screens.s1.topics[0].verdict, 'ask');
    assert.equal(st.screens.s1.topics[0].conclusion, '残る');
  });

  test('答えの画面の答えの画面でも、結論は1つ上のチャットに届く', () => {
    let st = run(opened(), { type: 'ask', action: 'gist', quote: null, question: '' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'J6', threadId: 'T6', at: 0 }, sse(done('J6'), answer()));
    const c = j.chat!;
    const child = st.chats[c].child;
    st = run(st, { type: 'openChat', chat: c }, { type: 'setVerdict', target: on(st.screens[child].topics[0].id, child), verdict: 'fix' });
    assert.equal(st.chats[c].verdict, 'fix');
    assert.equal(st.chats.c5.verdict, null);
    assert.deepEqual(st.screens.s6.topics[1].stale, { chat: c, from: 't8' });
  });

  test('保存した結論は、どのチャットでも答えの画面から導いた値と一致する', () => {
    const st = run(
      opened(),
      { type: 'setVerdict', target: on('t8'), verdict: 'fix' },
      { type: 'setConclusion', target: on('t8'), text: '直す' },
      { type: 'setVerdict', target: on('t9'), verdict: 'ok' },
      { type: 'goScreen', screen: 's1' },
      { type: 'ask', action: 'detail', quote: null, question: '' },
    );
    for (const c of Object.values(st.chats)) {
      if (c.status === 'loading') continue;
      assert.deepEqual(screenConclusion(st.screens[c.child]), { verdict: c.verdict, conclusion: c.conclusion }, c.id);
    }
  });
});

describe('解決して戻る', () => {
  const on = (topic: string, screen = 's6') => ({ kind: 'topic', screen, topic }) as const;

  test('結論の無いトピックを「分かった」にし、付けた結論は残して、聞いたトピックへ戻る', () => {
    let st = run(opened(), { type: 'setVerdict', target: on('t8'), verdict: 'fix' }, { type: 'setConclusion', target: on('t8'), text: '比較が足りない' });
    st = run(st, { type: 'goScreen', screen: 's1', topic: 't4' }, { type: 'openChat', chat: 'c5' }, { type: 'resolve', screen: 's6' });
    assert.deepEqual(
      st.screens.s6.topics.map((t) => [t.verdict, t.conclusion]),
      [
        ['fix', '比較が足りない'],
        ['ok', ''],
        ['ok', ''],
      ],
    );
    assert.equal(st.currentId, 's1');
    assert.equal(st.screens.s1.current, 't2');
    assert.deepEqual([st.chats.c5.status, st.chats.c5.verdict, st.chats.c5.conclusion], ['done', 'fix', '比較が足りない']);
    assert.deepEqual(st.screens.s1.topics[1].stale, { chat: 'c5', from: 't2' });
  });

  test('結論が1つも無ければ、すべて「分かった」で1行は空のまま。種類を外して残した1行は残す', () => {
    let st = run(opened(), { type: 'resolve', screen: 's6' });
    assert.deepEqual([st.chats.c5.status, st.chats.c5.verdict, st.chats.c5.conclusion], ['done', 'ok', '']);
    assert.equal(st.screens.s6.topics.every((t) => t.verdict === 'ok' && t.conclusion === ''), true);
    st = run(opened(), { type: 'setConclusion', target: on('t9'), text: 'メモ' }, { type: 'resolve', screen: 's6' });
    assert.deepEqual([st.screens.s6.topics[1].verdict, st.screens.s6.topics[1].conclusion], ['ok', 'メモ']);
  });

  test('本筋への影響がある答えでも、結論の無いトピックは「分かった」になる', () => {
    const st = run(asked(), sse(done('J1'), answer({ impact: '前提が違う', bodies: ['一。'] })), { type: 'openChat', chat: 'c5' }, { type: 'resolve', screen: 's6' });
    assert.equal(st.chats.c5.verdict, 'ok');
    assert.equal(st.screens.s1.topics.some((t) => t.rework || t.stale), false);
  });

  test('答えの画面の答えの画面からは1つ上の答えの画面へ戻る。さらに聞いた先の「直してほしい」は、解決して戻るたびに本筋まで届く', () => {
    let st = run(opened(), { type: 'step', delta: 1 }, { type: 'ask', action: 'gist', quote: null, question: '' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'J6', threadId: 'T6', at: 0 }, sse(done('J6'), answer()));
    const child = st.chats[j.chat!].child;
    const ct = on(st.screens[child].topics[0].id, child);
    st = run(st, { type: 'openChat', chat: j.chat! }, { type: 'setVerdict', target: ct, verdict: 'fix' }, { type: 'setConclusion', target: ct, text: '比較が足りない' });
    st = run(st, { type: 'resolve', screen: child });
    assert.equal(st.currentId, 's6');
    assert.equal(st.screens.s6.current, 't9');
    assert.equal(st.chats.c5.verdict, null);
    st = run(st, { type: 'resolve', screen: 's6' });
    assert.deepEqual(
      st.screens.s6.topics.map((t) => [t.verdict, t.conclusion]),
      [
        ['ok', ''],
        ['fix', '比較が足りない'],
        ['ok', ''],
      ],
    );
    assert.deepEqual([st.chats.c5.verdict, st.chats.c5.conclusion], ['fix', '比較が足りない']);
    assert.equal(st.currentId, 's1');
    assert.deepEqual(st.screens.s1.topics[1].stale, { chat: 'c5', from: 't2' });
  });

  test('結論の無いトピックに結論を返したチャットが複数あれば、一番重い種類の結論をつなぐ。1行が書いてあれば残す', () => {
    let st = opened();
    const kids: string[] = [];
    for (const [verdict, text] of [['ask', '残る1'], ['ok', '分かった'], ['ask', '残る2']] as const) {
      st = run(st, { type: 'ask', action: 'gist', quote: null, question: '' });
      const j = Object.values(st.jobs).at(-1)!;
      st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: `K${kids.length}`, threadId: `U${kids.length}`, at: 0 }, sse(done(`K${kids.length}`), answer()));
      const child = st.chats[j.chat!].child;
      kids.push(child);
      const ct = on(st.screens[child].topics[0].id, child);
      st = run(st, { type: 'openChat', chat: j.chat! }, { type: 'setVerdict', target: ct, verdict }, { type: 'setConclusion', target: ct, text }, { type: 'goScreen', screen: 's6' });
    }
    const resolved = run(st, { type: 'resolve', screen: 's6' });
    assert.deepEqual([resolved.screens.s6.topics[0].verdict, resolved.screens.s6.topics[0].conclusion], ['ask', '残る1 / 残る2']);
    const kept = run(st, { type: 'setConclusion', target: on('t8'), text: '自分の1行' }, { type: 'resolve', screen: 's6' });
    assert.deepEqual([kept.screens.s6.topics[0].verdict, kept.screens.s6.topics[0].conclusion], ['ask', '自分の1行']);
  });

  test('本筋の画面・生成中・失敗の画面では何もしない', () => {
    const root = started();
    assert.equal(run(root, { type: 'resolve', screen: 's1' }), root);
    const loading = run(asked(), { type: 'openChat', chat: 'c5' });
    assert.equal(run(loading, { type: 'resolve', screen: 's6' }), loading);
    const error = run(asked(), sse(failed('J1')), { type: 'openChat', chat: 'c5' });
    assert.equal(run(error, { type: 'resolve', screen: 's6' }), error);
  });
});

describe('続きの失敗', () => {
  test('作り直しが失敗したら、画面を失敗にして聞き直せるようにする', () => {
    let st = run(opened(), { type: 'regenerate', instruction: '' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'J3', at: 0 }, sse(failed('J3', '時間切れ')));
    assert.equal(st.screens.s6.status, 'error');
    assert.equal(st.screens.s6.error, '時間切れ');
    assert.equal(run(st, { type: 'retry', chat: 'c5' }).screens.s6.status, 'loading');
  });
});

describe('作り直し', () => {
  test('消える結論とチャットがあれば、1回目は件数を出すだけ', () => {
    const st = run(opened(), { type: 'setVerdict', target: { kind: 'topic', screen: 's6', topic: 't8' }, verdict: 'ok' });
    const armed = run(st, { type: 'regenerate', instruction: '' });
    assert.deepEqual(armed.screens.s6.regenArmed, { verdicts: 1, chats: 0 });
    assert.deepEqual(armed.jobs, {});
    assert.equal(run(armed, { type: 'disarmRegen', screen: 's6' }).screens.s6.regenArmed, null);
  });

  test('2回目で、この画面のチャットを捨てて作り直す', () => {
    let st = run(opened(), { type: 'ask', action: 'gist', quote: null, question: '' });
    const childChat = Object.keys(st.chats).find((id) => id !== 'c5')!;
    const childScreen = st.chats[childChat].child;
    st = run(st, { type: 'regenerate', instruction: '短く' }, { type: 'regenerate', instruction: '短く' });
    assert.equal(st.chats[childChat], undefined);
    assert.equal(st.screens[childScreen], undefined);
    assert.equal(st.screens.s6.status, 'loading');
    const j = Object.values(st.jobs).find((x) => x.kind === 'regen')!;
    assert.deepEqual(j.request, { api: 'turns', threadId: 'T1', body: { prompt: { kind: 'regen', instruction: '短く' }, model: '', effort: 'low' } });
    assert.equal(Object.values(st.jobs).some((x) => x.kind === 'ask'), false);
  });

  test('捨てたチャットの送り済みのジョブは cancel に積み、届いた答えは費用だけ数えて捨てる', () => {
    let st = run(opened(), { type: 'ask', action: 'gist', quote: null, question: '' });
    const askJob = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: askJob.id }, { type: 'requestAccepted', job: askJob.id, jobId: 'J5', threadId: 'T5', at: 0 });
    st = run(st, { type: 'regenerate', instruction: '' }, { type: 'regenerate', instruction: '' });
    assert.equal(st.jobs[askJob.id].orphan, true);
    assert.deepEqual(st.cancels, ['J5']);
    assert.equal(pendingCount(st), 1);
    const after = run(st, sse(done('J5', '答え', 0.5, 2), answer()));
    assert.equal(after.costTotalUsd, 0.6);
    assert.equal(after.serverTotalUsd, 2);
    assert.equal(after.jobs[askJob.id], undefined);
    assert.equal(after.screens.s6, st.screens.s6);
    assert.deepEqual(after.acks, ['J1', 'J5']);
  });

  test('作り直しの答えで画面を組み直す', () => {
    let st = run(opened(), { type: 'regenerate', instruction: '' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'J3', at: 0 }, sse(done('J3'), answer({ bodies: ['新'] })));
    assert.equal(st.screens.s6.status, 'ready');
    assert.equal(st.screens.s6.version, 2);
    assert.equal(st.screens.s6.topics.length, 1);
  });
});

describe('後ろの書き直し', () => {
  function fixed(): State {
    const t8 = { kind: 'topic', screen: 's6', topic: 't8' } as const;
    return run(opened(), { type: 'setVerdict', target: t8, verdict: 'fix' }, { type: 'setConclusion', target: t8, text: 'Aは誤り' }, { type: 'goScreen', screen: 's1' });
  }

  test('本筋では、消えるものが無ければ1回で、本筋から分岐して頼む', () => {
    const st = run(fixed(), { type: 'rework', screen: 's1', topic: 't2' });
    assert.equal(st.screens.s1.reworking, 't2');
    const j = Object.values(st.jobs)[0];
    assert.deepEqual(j.request, {
      api: 'threads',
      body: {
        from: null,
        prompt: { kind: 'rework', scope: 'root', title: 'A', index: 1, total: 3, conclusion: 'Aは誤り', later: [{ title: 'B', body: 'Bの本文。' }, { title: 'C', body: 'Cの本文。' }] },
        model: '',
        effort: 'low',
      },
    });
  });

  test('消える結論があれば2回押しで確かめる', () => {
    const st = run(fixed(), { type: 'setVerdict', target: { kind: 'topic', screen: 's1', topic: 't3' }, verdict: 'ok' });
    const armed = run(st, { type: 'rework', screen: 's1', topic: 't2' });
    assert.deepEqual(armed.screens.s1.topics[0].rework?.armed, { verdicts: 1, chats: 0 });
    assert.deepEqual(armed.jobs, {});
    assert.equal(run(armed, { type: 'disarmRework', screen: 's1', topic: 't2' }).screens.s1.topics[0].rework?.armed, null);
    assert.equal(run(armed, { type: 'rework', screen: 's1', topic: 't2' }).screens.s1.reworking, 't2');
  });

  test('届いたら後ろだけを差し替え、2回目からは同じスレッドに続ける', () => {
    let st = run(fixed(), { type: 'rework', screen: 's1', topic: 't2' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'J4', threadId: 'R1', at: 0 });
    assert.equal(st.screens.s1.reworkThread, 'R1');
    st = run(st, sse(done('J4'), answer({ lead: 'Bが変わる', bodies: ['新B'] })));
    const ts = st.screens.s1.topics;
    assert.equal(ts.length, 2);
    assert.equal(ts[0].id, 't2');
    assert.equal(ts[0].rework, undefined);
    assert.equal(ts[1].title, '書き直した話');
    assert.equal(ts[1].rewritten, 'Bが変わる');
    assert.equal(st.screens.s1.reworking, null);
    // 答えの画面で「直してほしい」を付け直すと、前提の変化の印がまた付く
    const t8 = { kind: 'topic', screen: 's6', topic: 't8' } as const;
    st = run(st, { type: 'goScreen', screen: 's6' }, { type: 'setVerdict', target: t8, verdict: 'fix' }, { type: 'setVerdict', target: t8, verdict: 'fix' }, { type: 'rework', screen: 's1', topic: 't2' });
    const again = Object.values(st.jobs)[0];
    assert.equal(again.request?.api === 'turns' && again.request.threadId, 'R1');
  });

  test('失敗したら印を残して理由を出す', () => {
    let st = run(fixed(), { type: 'rework', screen: 's1', topic: 't2' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestFailed', job: j.id, error: '失敗', at: 0 });
    assert.equal(st.screens.s1.reworking, null);
    assert.equal(st.screens.s1.topics[0].rework?.error, '失敗');
  });

  test('keepPremise は印を消し、dismissStale は1枚の知らせだけを消す', () => {
    const st = fixed();
    const kept = run(st, { type: 'keepPremise', screen: 's1', topic: 't2' });
    assert.equal(kept.screens.s1.topics.some((t) => t.rework || t.stale), false);
    const one = run(st, { type: 'dismissStale', screen: 's1', topic: 't3' });
    assert.equal(one.screens.s1.topics[1].stale, undefined);
    assert.ok(one.screens.s1.topics[2].stale);
  });

  test('答えの画面では、その画面のスレッドに題だけを送る', () => {
    let st = run(opened(), { type: 'ask', action: 'gist', quote: null, question: '' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'J6', threadId: 'T6', at: 0 }, sse(done('J6'), answer()));
    const c = j.chat!;
    const child = st.chats[c].child;
    st = run(st, { type: 'openChat', chat: c }, { type: 'setVerdict', target: { kind: 'topic', screen: child, topic: st.screens[child].topics[0].id }, verdict: 'fix' }, { type: 'goScreen', screen: 's6' }, { type: 'rework', screen: 's6', topic: 't8' });
    const r = Object.values(st.jobs)[0].request;
    assert.ok(r?.api === 'turns');
    assert.equal(r.threadId, 'T1');
    assert.ok(r.body.prompt.kind === 'rework' && r.body.prompt.scope === 'answer');
    assert.deepEqual(r.body.prompt.kind === 'rework' && r.body.prompt.later, [{ title: '話2', body: '' }, { title: '話3', body: '' }]);
  });
});

describe('SQL', () => {
  test('答えの画面で実行し、結果をカードに足す', () => {
    let st = run(opened(), { type: 'runSql', screen: 's6', topic: 't8', sql: ' select 1 ' });
    assert.equal(st.screens.s6.topics[0].running, true);
    const j = Object.values(st.jobs)[0];
    assert.deepEqual(j.request, { api: 'sql', threadId: 'T1', body: { sql: ' select 1 ', model: '', effort: 'low' } });
    assert.equal(run(st, { type: 'runSql', screen: 's6', topic: 't8', sql: 'select 2' }), st);
    st = run(st, { type: 'requestSent', job: j.id }, { type: 'requestAccepted', job: j.id, jobId: 'JS', at: 0 }, sse(done('JS', '結果')));
    const t = st.screens.s6.topics[0];
    assert.equal(t.running, false);
    assert.deepEqual(t.results, [{ sql: 'select 1', text: '結果', error: null, at: 1000, auto: false, model: 'opus', effort: 'high' }]);
  });

  test('本筋の SQL は実行しない', () => {
    const st = started();
    assert.equal(run(st, { type: 'runSql', screen: 's1', topic: 't2', sql: 'select 1' }), st);
  });

  test('検査で断られたら、理由を結果に残す', () => {
    let st = run(opened(), { type: 'runSql', screen: 's6', topic: 't8', sql: 'delete from x' });
    const j = Object.values(st.jobs)[0];
    st = run(st, { type: 'requestFailed', job: j.id, error: '参照だけにしてください', at: 5 });
    assert.equal(st.screens.s6.topics[0].results[0].error, '参照だけにしてください');
    assert.equal(st.screens.s6.topics[0].running, false);
  });

  test('autoRun なら、答えの中の SQL をそのまま実行する', () => {
    const st = run(asked(started(true)), sse(done('J1'), answer({ bodies: ['```sql\nselect 1\n```'] })));
    const j = Object.values(st.jobs)[0];
    assert.equal(j.kind, 'sql');
    assert.equal(j.auto, true);
    assert.equal(j.sql, 'select 1');
  });
});

test('reduce は入力を書き換えない', () => {
  const st = deepFreeze(opened());
  assert.doesNotThrow(() => reduce(st, { type: 'ask', action: 'gist', quote: null, question: '' }));
});
