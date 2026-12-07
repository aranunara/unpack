// 本筋の画面の結論を集める。左の一覧の最後の送る操作と、送る前の確認の画面が使う
import { collectConclusions } from '../doc/compose.ts';
import { chatStatusLabel, chatsIn, repliesOf, rootScreen, type State } from '../store/index.ts';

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

// 内訳を並べる順（急ぐものを先にする）。呼び方が変わっても数は落ちず、並びが後ろになるだけ
const ORDER = ['答えを作成中', '失敗', '答えが届きました', '検討中', '保留'];

// 本筋のカードで聞いたのに、まだ結論が無いので送る文に入らないチャットを、チャットの一覧と同じ呼び方ごとに数える（送る前の確認の画面が使う）。
// 送る文に入るのは状態が done のチャットだけ（doc/compose.ts の collectConclusions。done には必ず結論がある）。
// 答えの画面から聞いたチャットは数えない。その結論は、答えの画面のトピックの結論を通してしか送る文に入らないため。
// 確認の画面は本筋からしか開けないので、検討中（答えの画面を開いている）はふだん出ない
export function unsentChatCounts(st: State): { label: string; count: number }[] {
  const root = rootScreen(st);
  if (!root) return [];
  const counts = new Map(ORDER.map((label) => [label, 0]));
  for (const c of chatsIn(st, root.id)) {
    if (c.status === 'done') continue;
    const label = chatStatusLabel(c);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 0).map(([label, count]) => ({ label, count }));
}
