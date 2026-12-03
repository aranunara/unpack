// メインへ送る文を組み立てる。skill/unpack/app/public/app.js:2133-2167 の移植。
// 状態は持たず、トピックとチャットと「ひとこと」を引数で受ける。
import type { AskAction } from '../../shared/api.ts';
import { firstSentence } from './split.ts';

export type Verdict = 'ok' | 'fix' | 'ask';

export interface ComposeTopic {
  id: string;
  title: string;
  body: string;
  group?: string;
  rewritten?: string;
  verdict: Verdict | null;
  conclusion?: string;
}

// 答えの画面のトピックごとの結論。チャットの verdict と conclusion は、ここから導いたもの。
// 答えの画面のカードが2枚以上のときだけ渡す
export interface ComposeReply {
  title: string;
  verdict: Verdict;
  conclusion: string;
}

// 本筋の画面のチャット（作った順）
export interface ComposeChat {
  topic: string;
  status: string;
  verdict: Verdict | null;
  conclusion?: string;
  quote?: string;
  question?: string;
  action: AskAction;
  replies?: ComposeReply[];
}

const VERDICT_LABEL: Record<Verdict, string> = { ok: '分かった', fix: '直してほしい', ask: '問いが残る' };
const ACTION_SAY: Record<AskAction, string> = {
  question: '',
  gist: '要するに何？',
  detail: 'もっと詳しく',
  diagram: '図で見せて',
  term: 'この用語は？',
  data: 'データで確かめたい',
  review: 'ここをレビューして',
};
const VERDICT_RANK: Record<string, number> = { fix: 3, ask: 2, ok: 1 };

export const short = (t: unknown, n = 28): string => {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
};

export function chatLabel(c: Pick<ComposeChat, 'question' | 'action' | 'quote'>, n = 24): string {
  if (c.question) return short(c.question, n);
  const say = ACTION_SAY[c.action] || '質問';
  return c.quote ? `${short(c.quote, Math.max(8, n - say.length - 3))}：${say}` : say;
}

export const worstVerdict = (list: (Verdict | null)[]): Verdict | null =>
  list.slice().sort((a, b) => (VERDICT_RANK[b || ''] || 0) - (VERDICT_RANK[a || ''] || 0))[0] || null;

export interface ConclusionItem {
  t: ComposeTopic;
  chats: ComposeChat[];
  verdict: Verdict | null;
  text: string;
  label: string;
}

export function collectConclusions(topics: ComposeTopic[], chats: ComposeChat[]): ConclusionItem[] {
  const items: ConclusionItem[] = [];
  topics.forEach((t) => {
    const mine = chats.filter((c) => c.topic === t.id && c.status === 'done' && c.verdict);
    if (!t.verdict && !mine.length) return;
    items.push({
      t,
      chats: mine,
      verdict: t.verdict || worstVerdict(mine.map((c) => c.verdict)),
      text: (t.conclusion || '').trim(),
      label: `${t.group ? t.group + ' › ' : ''}${t.title}${t.rewritten ? '（前提を変えて書き直したカード）' : ''}`,
    });
  });
  return items;
}

// 答えの画面のトピックの結論があれば、チャットの行には種類だけを書き、トピックごとの行を下に足す
const multi = (c: ComposeChat): boolean => (c.replies?.length ?? 0) > 0;

const chatLine = (c: ComposeChat): string =>
  `「${chatLabel(c, 40)}」→ ${VERDICT_LABEL[c.verdict as Verdict]}${c.conclusion && !multi(c) ? `：${c.conclusion}` : ''}`;

export const replyLine = (r: ComposeReply): string => `【${r.title}】${VERDICT_LABEL[r.verdict]}${r.conclusion ? `：${r.conclusion}` : ''}`;

export function composeReturn(topics: ComposeTopic[], chats: ComposeChat[], note: string): string {
  const items = collectConclusions(topics, chats);
  const memo = String(note || '').trim();
  if (!items.length && !memo) return '';
  const out = ['unpack で、本筋をトピックごとに確かめた結論です。'];
  if (memo) out.push('', memo);
  const head = (x: ConclusionItem) => `【${x.label}】${x.text || (x.t.verdict ? VERDICT_LABEL[x.t.verdict] : 'トピックの結論なし')}`;
  const subs = (x: ConclusionItem) => {
    const lines: string[] = [];
    if (!x.chats.length) {
      const h = firstSentence(x.t.body, 50);
      if (h) lines.push(`   - トピックの冒頭：「${h}」`);
    }
    x.chats.forEach((c) => {
      lines.push(`   - ${chatLine(c)}${c.quote ? `（本筋の該当箇所：「${short(c.quote, 50)}」）` : ''}`);
      if (multi(c)) c.replies!.forEach((r) => lines.push(`     - ${replyLine(r)}`));
    });
    return lines;
  };
  const section = (title: string, list: ConclusionItem[], numbered: boolean) => {
    if (!list.length) return;
    out.push('', `## ${title}`);
    list.forEach((x, i) => {
      out.push(`${numbered ? `${i + 1}.` : '-'} ${head(x)}`);
      subs(x).forEach((l) => out.push(l));
    });
  };
  section('直してほしいこと', items.filter((x) => x.verdict === 'fix'), true);
  section('残った問い', items.filter((x) => x.verdict === 'ask'), true);
  section('分かったこと', items.filter((x) => x.verdict === 'ok'), false);
  return out.join('\n');
}
