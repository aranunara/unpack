// 議論の状態を sessionStorage に書き、同じ本筋なら読み戻す（docs/rewrite/design.md の 2.4、5.6）。
// hash は呼ぶ側が本筋と全体像と分け方の版から作る（今の app.js:608-611 と同じ照合）。
import { failUnsent } from './reduce.ts';
import type { Screen, State, StorageLike } from './types.ts';

// v3：チャットの結論を答えの画面のトピックから導く形に変えた。v2 の保存は形が違うので読まない
export const STORE_KEY = 'unpack:v3';

interface Saved {
  hash: string;
  state: State;
}

// 2回押しの途中と、POST の応答より先に届いた SSE は保存しない
function forSave(st: State): State {
  const screens: Record<string, Screen> = {};
  for (const [id, s] of Object.entries(st.screens)) {
    const armed = s.regenArmed !== null || s.topics.some((t) => t.rework?.armed);
    screens[id] = armed
      ? { ...s, regenArmed: null, topics: s.topics.map((t) => (t.rework?.armed ? { ...t, rework: { ...t.rework, armed: null } } : t)) }
      : s;
  }
  return { ...st, screens, early: {} };
}

export function serialize(st: State): string {
  const saved: Saved = { hash: st.hash, state: forSave(st) };
  return JSON.stringify(saved);
}

export function save(storage: StorageLike, st: State): boolean {
  try {
    storage.setItem(STORE_KEY, serialize(st));
    return true;
  } catch {
    return false;
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function looksLikeState(x: unknown): x is State {
  if (!isObj(x)) return false;
  const { screens, chats, jobs, rootId, currentId, acks, cancels } = x;
  return (
    isObj(screens) &&
    isObj(chats) &&
    isObj(jobs) &&
    Array.isArray(acks) &&
    Array.isArray(cancels) &&
    typeof rootId === 'string' &&
    typeof currentId === 'string' &&
    isObj(screens[rootId]) &&
    isObj(screens[currentId])
  );
}

// 照合が合わない・壊れているときは捨てて null を返す。at は失敗にした SQL の結果の時刻に使う
export function load(storage: StorageLike, hash: string, at: number): State | null {
  let raw: string | null;
  try {
    raw = storage.getItem(STORE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    saved = null;
  }
  if (!isObj(saved) || saved.hash !== hash || !looksLikeState(saved.state) || saved.state.hash !== hash) {
    clear(storage);
    return null;
  }
  return failUnsent({ ...saved.state, early: {} }, at);
}

export function clear(storage: StorageLike): void {
  try {
    storage.removeItem(STORE_KEY);
  } catch {
    // 消せなくても、照合で弾かれる
  }
}
