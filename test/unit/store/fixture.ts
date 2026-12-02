import type { ForkChoices, SseMessage } from '../../../src/shared/api.ts';
import { emptyState, reduce } from '../../../src/web/store/reduce.ts';
import type { Action, ParsedAnswer, State, TopicSource } from '../../../src/web/store/types.ts';

export const FORK: ForkChoices = { models: ['', 'opus'], efforts: ['low', 'high'], model: '', effort: 'low' };

export const src = (title: string, body = `${title}の本文。`): TopicSource => ({ title, gist: '', gistAuto: true, body });

export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// 入力を凍らせてから渡し、reduce が書き換えないことも同時に確かめる
export function run(st: State, ...actions: Action[]): State {
  return actions.reduce((s, a) => reduce(deepFreeze(s), a), st);
}

// 本筋 s1（t2 A・t3 B・t4 C）、seq は 4
export function started(autoRun = false): State {
  return run(emptyState(), { type: 'init', hash: 'h1', title: '題', topics: [src('A'), src('B'), src('C')], fork: FORK, autoRun });
}

export function answer(p: Partial<ParsedAnswer> & { bodies?: string[] } = {}): ParsedAnswer {
  const bodies = p.bodies ?? ['答えの本文。'];
  return {
    lead: p.lead ?? '',
    summary: p.summary ?? '最初の文。',
    impact: p.impact ?? '',
    topics: p.topics ?? bodies.map((b, i) => src(bodies.length === 1 ? '本筋' : `話${i + 1}`, b)),
    short: p.short ?? false,
  };
}

export const sse = (message: SseMessage, ans?: ParsedAnswer): Action => ({ type: 'sse', message, answer: ans, at: 1000 });
export const done = (jobId: string, text = '答え', costUsd: number | null = 0.1, totalCostUsd: number | null = null): SseMessage => ({
  id: 1,
  event: 'done',
  data: { jobId, text, costUsd, totalCostUsd, model: 'opus', effort: 'high' },
});
export const failed = (jobId: string, message = 'だめでした', costUsd?: number | null, totalCostUsd?: number | null): SseMessage => ({
  id: 2,
  event: 'failed',
  data: { jobId, reason: 'claude', message, ...(costUsd === undefined ? {} : { costUsd, totalCostUsd }) },
});

// 本筋の今のカードで聞き、送って、受け付けられるまで。チャット c5・答えの画面 s6・ジョブ j7
export function asked(st = started(), jobId = 'J1', threadId = 'T1'): State {
  return run(
    st,
    { type: 'ask', action: 'gist', quote: null, question: '' },
    { type: 'requestSent', job: `j${st.seq + 3}` },
    { type: 'requestAccepted', job: `j${st.seq + 3}`, jobId, threadId, at: 0 },
  );
}

// asked の答えが届き、その画面を開いた状態
export function opened(ans = answer({ bodies: ['一。', '二。', '三。'] })): State {
  return run(asked(), sse(done('J1'), ans), { type: 'openChat', chat: 'c5' });
}
