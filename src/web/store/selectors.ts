// 状態から読むだけの関数。app.js の scr・cur・chatOf・chatsIn・topicState・canAsk・canRework（530-563行、1121行、1263行）
import type { AskAction } from '../../shared/api.ts';
import type { Chat, Screen, State, Topic, Verdict } from './types.ts';

export const VERDICT_LABEL: Record<Verdict, string> = { ok: '分かった', fix: '直してほしい', ask: '問いが残る' };

export const ACTION_SAY: Record<AskAction, string> = {
  question: '',
  gist: '要するに何？',
  detail: 'もっと詳しく',
  diagram: '図で見せて',
  term: 'この用語は？',
  data: 'データで確かめたい',
  review: 'ここをレビューして',
};

export function short(t: string, n = 28): string {
  const s = (t || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export function chatLabel(c: Chat, n = 24): string {
  if (c.question) return short(c.question, n);
  const say = ACTION_SAY[c.action] || '質問';
  return c.quote ? `${short(c.quote, Math.max(8, n - say.length - 3))}：${say}` : say;
}

export const currentScreen = (st: State): Screen | undefined => st.screens[st.currentId];
export const rootScreen = (st: State): Screen | undefined => st.screens[st.rootId];

export function currentTopic(s: Screen | undefined): Topic | undefined {
  if (!s) return undefined;
  return s.topics.find((t) => t.id === s.current) ?? s.topics[0];
}

// この画面を作ったチャット
export const chatOf = (st: State, s: Screen | undefined): Chat | null => (s && s.parent ? (st.chats[s.parent.chat] ?? null) : null);

export const chatsIn = (st: State, screenId: string, topicId?: string): Chat[] =>
  Object.values(st.chats).filter((c) => c.screen === screenId && (!topicId || c.topic === topicId));

export function pathOf(st: State, s: Screen): Screen[] {
  const out = [s];
  let p: Screen | undefined = s;
  while (p.parent) {
    p = st.screens[p.parent.screen];
    if (!p) break;
    out.unshift(p);
  }
  return out;
}

export type TopicState = 'new' | 'seen' | 'talk' | 'busy' | 'arrived' | Verdict;

export function topicState(st: State, s: Screen, t: Topic): TopicState {
  const cs = chatsIn(st, s.id, t.id);
  if (cs.some((c) => c.status === 'loading')) return 'busy';
  if (cs.some((c) => c.unread)) return 'arrived';
  if (t.verdict) return t.verdict;
  if (cs.length) return 'talk';
  return t.seen ? 'seen' : 'new';
}

// 子の画面で聞くには、その画面を作ったチャットのスレッドが要る
export const canAsk = (st: State, s: Screen): boolean => !s.parent || !!chatOf(st, s)?.threadId;
export const canRework = canAsk;

const VERDICT_RANK: Record<Verdict, number> = { fix: 3, ask: 2, ok: 1 };
export const worstVerdict = (list: Verdict[]): Verdict | null =>
  list.slice().sort((a, b) => VERDICT_RANK[b] - VERDICT_RANK[a])[0] ?? null;

// 考え中の数（上のバー）
export const pendingCount = (st: State): number => Object.values(st.jobs).filter((j) => !j.orphan).length;

export const jobsOfChat = (st: State, chatId: string) => Object.values(st.jobs).filter((j) => j.chat === chatId && !j.orphan);

// 進捗「結論 d / n」
export function progress(st: State): { done: number; total: number } {
  const root = rootScreen(st);
  if (!root) return { done: 0, total: 0 };
  const done = root.topics.filter((t) => t.verdict || chatsIn(st, root.id, t.id).some((c) => c.status === 'done')).length;
  return { done, total: root.topics.length };
}

// 回答の中の最初の sql のコードのブロック（app.js:1487-1490）
export function firstSql(text: string): string | null {
  const m = (text || '').match(/(?:```|~~~)sql\s*\n([\s\S]*?)(?:```|~~~)/);
  return m ? m[1].trim() : null;
}
