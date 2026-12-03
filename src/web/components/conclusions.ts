// 本筋の画面の結論を集める。左の一覧の最後の送る操作と、送る前の確認の画面が使う
import { collectConclusions } from '../doc/compose.ts';
import { chatsIn, repliesOf, rootScreen, type State } from '../store/index.ts';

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
