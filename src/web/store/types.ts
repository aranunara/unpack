// 議論の状態の型（docs/rewrite/design.md の 2.4）。形は app.js の newScreen・newTopic・newChat（503-529行）を引き継ぐ。
import type {
  AskAction,
  CreateThreadRequest,
  Effort,
  ForkChoices,
  Model,
  ModelChoice,
  SqlRequest,
  SseMessage,
  TurnRequest,
} from '../../shared/api.ts';

export type Verdict = 'ok' | 'fix' | 'ask';

// 文書の処理（src/web/doc/split.ts の TopicDraft）が返す1枚分。同じ形なら代入できる
export interface TopicSource {
  title: string;
  gist: string;
  gistAuto: boolean;
  body: string;
  terms?: string[];
  note?: string;
  heading?: string;
  group?: string;
  part?: number;
  parts?: number;
  wide?: boolean;
  file?: string;
  overview?: boolean;
}

// done の本文を文書の処理で分けたもの。分けるのは呼ぶ側（store は doc/ を読まない）
export interface ParsedAnswer {
  // 1行目の「結論：」。無ければ ''。後ろの書き直しでは、何が変わったかとして知らせに出す
  lead: string;
  impact: string;
  // 本文が空なら []
  topics: TopicSource[];
}

export interface SqlResult {
  sql: string;
  text: string | null;
  error: string | null;
  at: number;
  auto: boolean;
  model: Model | null;
  effort: Effort | null;
}

export interface Lost {
  verdicts: number;
  chats: number;
}

export interface Stale {
  chat: string;
  from: string;
}

export interface Rework {
  chat: string;
  // 2回押しの1回目を押した状態。消えるものの件数を持つ
  armed: Lost | null;
  error: string;
}

export interface Topic extends TopicSource {
  id: string;
  seen: boolean;
  verdict: Verdict | null;
  conclusion: string;
  results: SqlResult[];
  running: boolean;
  stale?: Stale;
  rework?: Rework;
  rewritten?: string;
}

export type ScreenStatus = 'ready' | 'loading' | 'error';

export interface ScreenParent {
  screen: string;
  chat: string;
}

export interface Screen {
  id: string;
  parent: ScreenParent | null;
  label: string;
  topics: Topic[];
  current: string | null;
  status: ScreenStatus;
  error: string;
  answer: string;
  impact: string;
  version: number;
  // 後ろを書き直しているトピックの ID
  reworking: string | null;
  // 本筋で後ろを書き直したスレッド（2回目からはここに続ける。3.4）
  reworkThread: string | null;
  // 答えの作り直しの2回押しの1回目
  regenArmed: Lost | null;
}

export type ChatStatus = 'loading' | 'open' | 'pending' | 'done' | 'error';

// 引用の出どころ。topic は本文の文やコード、chart はグラフの値、figure は図のノード（docs/rewrite/design.md の 5.3）
export type QuoteFrom = 'topic' | 'chart' | 'figure';

export interface Quote {
  text: string;
  code: boolean;
  lines: string;
  from: QuoteFrom;
}

// verdict・conclusion・status の done は、答えの画面（child）のトピックの結論から reduce が導く（store/selectors.ts の screenConclusion）
export interface Chat {
  id: string;
  screen: string;
  topic: string;
  quote: string;
  code: boolean;
  lines: string;
  // 引用が無いときは ''
  from: QuoteFrom | '';
  action: AskAction;
  question: string;
  threadId: string | null;
  status: ChatStatus;
  verdict: Verdict | null;
  conclusion: string;
  child: string;
  model: Model;
  effort: Effort;
  unread: boolean;
  // このスレッドで届いた答えの費用の和（目安。3.10）
  costUsd: number | null;
}

export interface Back {
  screen: string;
  from: string;
  to: string;
}

export type JobKind = 'ask' | 'regen' | 'rework' | 'sql';

// outbox は送る前、posting は POST の応答待ち。queued・running は SSE の queued・started
export type JobPhase = 'outbox' | 'posting' | 'queued' | 'running';

export type OutboundRequest =
  | { api: 'threads'; body: CreateThreadRequest }
  | { api: 'turns'; threadId: string; body: TurnRequest }
  | { api: 'sql'; threadId: string; body: SqlRequest };

export interface Job {
  // 画面の中の ID。サーバーの jobId は POST の応答で付く
  id: string;
  kind: JobKind;
  phase: JobPhase;
  jobId: string | null;
  request: OutboundRequest | null;
  screen: string;
  chat: string | null;
  topic: string | null;
  sql: string | null;
  auto: boolean;
  // 宛先のチャットか画面が捨てられた
  orphan: boolean;
}

export type Settled =
  | { event: 'done'; data: Extract<SseMessage, { event: 'done' }>['data']; answer: ParsedAnswer | null }
  | { event: 'failed'; data: Extract<SseMessage, { event: 'failed' }>['data'] };

// POST の応答より先に SSE が届いたジョブ。保存しない
export interface Early {
  phase: 'queued' | 'running' | null;
  settled: Settled | null;
}

export interface State {
  hash: string;
  doc: { title: string };
  screens: Record<string, Screen>;
  chats: Record<string, Chat>;
  rootId: string;
  currentId: string;
  back: Back | null;
  prefs: ModelChoice;
  seq: number;
  autoRun: boolean;
  jobs: Record<string, Job>;
  // 送る ack と cancel（サーバーの jobId）
  acks: string[];
  cancels: string[];
  bootId: string | null;
  // 画面が受け取った答えの費用の和（捨てたチャットの分も含む）
  costTotalUsd: number | null;
  // 最後に届いた DoneEvent.totalCostUsd。意味は api.ts で決まっていない
  serverTotalUsd: number | null;
  early: Record<string, Early>;
}

export type Target = { kind: 'topic'; screen: string; topic: string };

export type Action =
  | { type: 'init'; hash: string; title: string; topics: TopicSource[]; fork: ForkChoices; autoRun: boolean }
  | { type: 'go'; topic: string }
  | { type: 'step'; delta: 1 | -1 }
  | { type: 'goScreen'; screen: string; topic?: string }
  // 答えの画面を解決して戻る。結論の無いトピックにチャットの結論か「分かった」を付けて、親の画面の聞いたトピックへ戻る
  | { type: 'resolve'; screen: string }
  | { type: 'openChat'; chat: string }
  | { type: 'openXref'; topic: string }
  | { type: 'setPrefs'; model?: Model; effort?: Effort }
  | { type: 'ask'; action: AskAction; quote: Quote | null; question: string }
  | { type: 'retry'; chat: string }
  | { type: 'setVerdict'; target: Target; verdict: Verdict }
  | { type: 'setConclusion'; target: Target; text: string }
  | { type: 'draftTopicConclusion' }
  | { type: 'regenerate'; instruction: string }
  | { type: 'disarmRegen'; screen: string }
  | { type: 'rework'; screen: string; topic: string }
  | { type: 'disarmRework'; screen: string; topic: string }
  | { type: 'keepPremise'; screen: string; topic: string }
  | { type: 'dismissStale'; screen: string; topic: string }
  | { type: 'runSql'; screen: string; topic: string; sql: string }
  | { type: 'cancel'; job: string; at: number }
  | { type: 'requestSent'; job: string }
  | { type: 'requestAccepted'; job: string; jobId: string; threadId?: string; at: number }
  | { type: 'requestFailed'; job: string; error: string; at: number }
  | { type: 'sse'; message: SseMessage; answer?: ParsedAnswer; at: number }
  | { type: 'acked'; jobId: string }
  | { type: 'cancelSent'; jobId: string };

// sessionStorage と同じ形。DOM の型に頼らないために自前で持つ
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
