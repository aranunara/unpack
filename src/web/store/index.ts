// signals との配線だけを置く（docs/rewrite/design.md の 2.4）。状態を変えるのは reduce だけ。
// import しただけでは何もしない。画面の入口で createStore を1回呼ぶ。
// サーバーとのやりとりは呼ぶ側（段4の api.ts）が行う。
// - phase が outbox のジョブ: requestSent を送ってから job.request を POST し、requestAccepted か requestFailed（SqlRejected も）を送る。
// - acks・cancels: ack・cancel を POST し、結果によらず acked・cancelSent で消す。ack の前に flush する（done を失わないため）。
// - 2回押し（Screen.regenArmed、Topic.rework.armed）: 5秒たったら disarmRegen・disarmRework。
// - SSE は receive に渡す。delta は live だけを変える。
import { batch, computed, effect, signal } from '@preact/signals';
import type { ForkChoices, SseMessage } from '../../shared/api.ts';
import { reduceLive, type Live } from './live.ts';
import { load, save } from './persist.ts';
import { emptyState, reduce } from './reduce.ts';
import { currentScreen, currentTopic, pendingCount } from './selectors.ts';
import type { Action, ParsedAnswer, State, StorageLike, TopicSource } from './types.ts';

export * from './types.ts';
export * from './selectors.ts';
export { reduce, emptyState } from './reduce.ts';
export { reduceLive, type Live } from './live.ts';
export { STORE_KEY, clear, load, save } from './persist.ts';

const SAVE_DELAY_MS = 300;

export interface StoreOptions {
  // 使えないときは null（保存しない）
  storage: StorageLike | null;
  // done の本文を文書の処理（src/web/doc/）で分ける。shapeAnswer の main と more をつないだ本文を splitTopics に通し、
  // 本文が空なら topics は []、summary は firstSentence(本文, 80)、short は plain(本文).length <= 300（app.js:1214-1232）
  parseAnswer: (text: string) => ParsedAnswer;
  now?: () => number;
}

export interface Start {
  hash: string;
  title: string;
  topics: TopicSource[];
  fork: ForkChoices;
  autoRun: boolean;
}

export function sessionStorageOrNull(): StorageLike | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function createStore(opts: StoreOptions) {
  const now = opts.now ?? Date.now;
  const state = signal<State>(emptyState());
  const live = signal<Live>({});

  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (opts.storage && state.peek().hash) save(opts.storage, state.peek());
  };

  // ジョブと ack が変わったときは待たずに書く。300ミリ秒の間に読み込み直すと、受け付け済みの jobId や届いた答えを失うため
  const dispatch = (a: Action) => {
    const prev = state.peek();
    const next = reduce(prev, a);
    state.value = next;
    if (next !== prev && (next.jobs !== prev.jobs || next.acks !== prev.acks)) flush();
  };

  // SSE の1件を受ける。delta は live だけを変える
  const receive = (m: SseMessage) => {
    batch(() => {
      live.value = reduceLive(live.value, m);
      if (m.event === 'delta') return;
      const answer = m.event === 'done' ? opts.parseAnswer(m.data.text) : undefined;
      dispatch({ type: 'sse', message: m, answer, at: now() });
    });
  };

  const start = (s: Start) => {
    const saved = opts.storage ? load(opts.storage, s.hash, now()) : null;
    state.value = reduce(saved ?? emptyState(), { type: 'init', ...s });
  };

  const stopSaving = effect(() => {
    state.value;
    if (!opts.storage) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY_MS);
  });

  const dispose = () => {
    flush();
    stopSaving();
  };

  return {
    state,
    live,
    screen: computed(() => currentScreen(state.value)),
    topic: computed(() => currentTopic(currentScreen(state.value))),
    pending: computed(() => pendingCount(state.value)),
    dispatch,
    receive,
    start,
    flush,
    dispose,
  };
}

export type Store = ReturnType<typeof createStore>;
