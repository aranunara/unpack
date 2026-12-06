// 本筋の画面の結論を集める。左の一覧の最後の送る操作と、送る前の確認の画面が使う
import { collectConclusions } from '../doc/compose.ts';
import { type Chat, chatsIn, repliesOf, rootScreen, type State } from '../store/index.ts';

// 本筋の画面のチャットに、答えの画面のトピックごとの結論を添える
export function rootChats(st: State) {
  const root = rootScreen(st);
  return root ? chatsIn(st, root.id).map((c) => ({ ...c, replies: repliesOf(st, c) })) : [];
}

// 本筋の画面のトピックとチャットから、送る結論を集める（doc/compose.ts と同じ数え方）
export function rootConclusions(st: State) {
  const root = rootScreen(st);
  if (!root) return [];
  return collectConclusions(root.topics, rootChats(st));
}

// 送る文に入らないチャットの呼び方。チャットの一覧（Talk.tsx）の状態の文字に合わせ、上から先に当てはまるものを使う
const UNSENT: [string, (c: Chat) => boolean][] = [
  ['答えを作成中', (c) => c.status === 'loading'],
  ['失敗', (c) => c.status === 'error'],
  ['答えが届いた', (c) => c.unread],
  ['検討中', (c) => c.status === 'open'],
  ['保留', () => true],
];

// 本筋のカードで聞いたのに、まだ結論が無いので送る文に入らないチャットを、呼び方ごとに数える（送る前の確認の画面が使う）。
// 送る文に入るのは状態が done のチャットだけ（doc/compose.ts の collectConclusions。done には必ず結論がある）。
// 答えの画面から聞いたチャットは、送る文に直接は入らないので数えない
export function unsentChats(st: State): { label: string; count: number }[] {
  const root = rootScreen(st);
  if (!root) return [];
  const counts = new Map(UNSENT.map(([label]) => [label, 0]));
  for (const c of chatsIn(st, root.id)) {
    if (c.status === 'done') continue;
    const label = UNSENT.find(([, is]) => is(c))![0];
    counts.set(label, counts.get(label)! + 1);
  }
  return [...counts].filter(([, count]) => count > 0).map(([label, count]) => ({ label, count }));
}
