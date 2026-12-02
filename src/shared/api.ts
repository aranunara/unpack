// サーバーと画面の取り決め。API は docs/rewrite/design.md の 4.1、SSE は 4.2。
// 変えるときは型だけを先に入れ、両方の担当に知らせる（同 7.2）。

import type { Effort, Model } from './limits.ts';

export type { Effort, Model };

export const TOKEN_HEADER = 'X-Unpack-Token';
// EventSource はヘッダを付けられないので、SSE だけ URL で受ける（4.3）
export const TOKEN_QUERY = 't';

export const API = {
  init: '/api/init',
  events: '/api/events',
  threads: '/api/threads',
  turns: (threadId: string) => `/api/threads/${encodeURIComponent(threadId)}/turns`,
  sql: (threadId: string) => `/api/threads/${encodeURIComponent(threadId)}/sql`,
  cancel: (jobId: string) => `/api/jobs/${encodeURIComponent(jobId)}/cancel`,
  ack: (jobId: string) => `/api/jobs/${encodeURIComponent(jobId)}/ack`,
  diff: '/api/diff',
  return: '/api/return',
} as const;

// 2xx 以外の応答の本文
export interface ApiError {
  error: string;
}

export interface Ok {
  ok: boolean;
}

// ---------- GET /api/init ----------

export interface OverviewItem {
  title: string;
  text: string;
}

export interface ForkChoices {
  models: readonly Model[];
  efforts: readonly Effort[];
  model: Model;
  effort: Effort;
}

export interface InitResponse {
  markdown: string;
  title: string;
  project: string;
  hasSession: boolean;
  autoRun: boolean;
  overview: OverviewItem[];
  root: string;
  // 分からないときは null（今の server.js の headOnRemote と同じ）
  headOnRemote: boolean | null;
  fork: ForkChoices;
}

// ---------- 分身に送る中身。文はサーバーの prompts.ts が組み立てる ----------

export const ASK_ACTIONS = ['question', 'gist', 'detail', 'diagram', 'term', 'data', 'review'] as const;
export type AskAction = (typeof ASK_ACTIONS)[number];

export interface AskPrompt {
  kind: 'ask';
  action: AskAction;
  anchor: string;
  question?: string;
}

export interface ConcludePrompt {
  kind: 'conclude';
  anchor: string;
}

export interface RegenPrompt {
  kind: 'regen';
  instruction: string;
}

export interface LaterTopic {
  title: string;
  body: string;
}

export interface ReworkPrompt {
  kind: 'rework';
  scope: 'root' | 'answer';
  title: string;
  index: number;
  total: number;
  conclusion: string;
  later: LaterTopic[];
}

export type Prompt = AskPrompt | ConcludePrompt | RegenPrompt | ReworkPrompt;

// ---------- 問い合わせ。答えは SSE で届く ----------

export interface ModelChoice {
  model: Model;
  effort: Effort;
}

// POST /api/threads。from が null なら本筋から分岐する
export interface CreateThreadRequest extends ModelChoice {
  from: string | null;
  prompt: Prompt;
}

export interface CreateThreadResponse {
  threadId: string;
  jobId: string;
}

// POST /api/threads/:id/turns
export interface TurnRequest extends ModelChoice {
  prompt: Prompt;
}

export interface JobStarted {
  jobId: string;
}

export type TurnResponse = JobStarted;

// POST /api/threads/:id/sql
export interface SqlRequest extends ModelChoice {
  sql: string;
}

// 検査で断ったときは claude を呼ばない（3.7）
export interface SqlRejected {
  rejected: true;
  error: string;
}

export type SqlResponse = JobStarted | SqlRejected;

// POST /api/jobs/:id/cancel、POST /api/jobs/:id/ack
export type CancelResponse = Ok;
export type AckResponse = Ok;

// ---------- GET /api/diff ----------

export interface DiffQuery {
  file: string;
  base?: string;
  head?: string;
  pr?: string;
  repo?: string;
}

export type DiffResponse = { ok: true; diff: string; via: string } | { ok: false; error: string };

// ---------- POST /api/return ----------

export interface ReturnRequest {
  text: string;
}

export type ReturnResponse = Ok;

// ---------- SSE（GET /api/events） ----------

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface JobSummary {
  jobId: string;
  threadId: string;
  status: JobStatus;
}

export interface HelloEvent {
  bootId: string;
  // 受け取り済み（ack）になっていないジョブ。終わったものを含む
  jobs: JobSummary[];
}

export interface QueuedEvent {
  jobId: string;
}

export interface StartedEvent {
  jobId: string;
}

export interface DeltaEvent {
  jobId: string;
  text: string;
}

export interface DoneEvent extends ModelChoice {
  jobId: string;
  text: string;
  // 目安（3.10）。分からないときは null
  costUsd: number | null;
  totalCostUsd: number | null;
}

export type FailReason = 'spawn' | 'claude' | 'timeout' | 'cancelled' | 'sql';

export interface FailedEvent {
  jobId: string;
  reason: FailReason;
  message: string;
  // 中断や失敗でも、claude が使った分は請求される（3.10。段8の実機で、中断したターンに $0.17 かかった）。
  // claude を呼ばずに終わったときは無い
  costUsd?: number | null;
  totalCostUsd?: number | null;
}

export interface SseEvents {
  hello: HelloEvent;
  queued: QueuedEvent;
  started: StartedEvent;
  delta: DeltaEvent;
  done: DoneEvent;
  failed: FailedEvent;
}

export type SseEventName = keyof SseEvents;

// id は通し番号。つなぎ直しの Last-Event-ID に使う
export type SseMessage = {
  [K in SseEventName]: { id: number; event: K; data: SseEvents[K] };
}[SseEventName];
