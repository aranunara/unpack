// ジョブの状態と、SSE の配信・つなぎ直しの再送（docs/rewrite/design.md の 4.2）。
import crypto from 'node:crypto';
import type { DoneEvent, FailedEvent, FailReason, JobStatus, JobSummary, SseEventName, SseEvents, SseMessage } from '../shared/api.ts';
import { DELTA_FLUSH_MS, UNACKED_JOB_TTL_MS } from '../shared/limits.ts';

export type DoneResult = Omit<DoneEvent, 'jobId'>;
export type FailedCost = Pick<FailedEvent, 'costUsd' | 'totalCostUsd'>;

// 段3c はこれを通してジョブの進み具合を知らせる。終わったあとの呼び出しは無視する
export interface JobSink {
  readonly jobId: string;
  readonly threadId: string;
  // 中断（POST /api/jobs/:id/cancel）で abort される。止めたら failed('cancelled', …) を呼ぶ
  readonly signal: AbortSignal;
  queued(): void;
  started(): void;
  delta(text: string): void;
  done(result: DoneResult): void;
  failed(reason: FailReason, message: string, cost?: FailedCost): void;
}

interface Job {
  id: string;
  threadId: string;
  status: JobStatus;
  events: SseMessage[];
  pending: string;
  flushTimer: ReturnType<typeof setTimeout> | null;
  finishedAt: number | null;
  abort: AbortController;
}

export type Subscriber = (msg: SseMessage) => void;

export interface JobsOptions {
  bootId?: string;
  flushMs?: number;
  ttlMs?: number;
  now?: () => number;
}

export class Jobs {
  readonly bootId: string;
  private seq = 0;
  private readonly jobs = new Map<string, Job>();
  private readonly subscribers = new Set<Subscriber>();
  private readonly flushMs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: JobsOptions = {}) {
    this.bootId = opts.bootId ?? crypto.randomUUID();
    this.flushMs = opts.flushMs ?? DELTA_FLUSH_MS;
    this.ttlMs = opts.ttlMs ?? UNACKED_JOB_TTL_MS;
    this.now = opts.now ?? Date.now;
  }

  startSweeping(intervalMs = 60_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweep(), intervalMs);
    this.sweepTimer.unref();
  }

  create(threadId: string): JobSink {
    const job: Job = {
      id: crypto.randomUUID(),
      threadId,
      status: 'queued',
      events: [],
      pending: '',
      flushTimer: null,
      finishedAt: null,
      abort: new AbortController(),
    };
    this.jobs.set(job.id, job);
    const live = () => this.jobs.get(job.id) === job && job.finishedAt === null;
    return {
      jobId: job.id,
      threadId,
      signal: job.abort.signal,
      queued: () => {
        if (live()) this.emit(job, 'queued', { jobId: job.id });
      },
      started: () => {
        if (!live()) return;
        job.status = 'running';
        this.emit(job, 'started', { jobId: job.id });
      },
      delta: (text) => {
        if (!live() || !text) return;
        job.status = 'running';
        job.pending += text;
        if (this.flushMs <= 0) this.flush(job);
        else if (!job.flushTimer) {
          job.flushTimer = setTimeout(() => this.flush(job), this.flushMs);
          job.flushTimer.unref();
        }
      },
      done: (result) => {
        if (!live()) return;
        this.flush(job);
        this.finish(job, 'done');
        this.emit(job, 'done', { jobId: job.id, ...result });
      },
      failed: (reason, message, cost) => {
        if (!live()) return;
        this.flush(job);
        this.finish(job, 'failed');
        this.emit(job, 'failed', { jobId: job.id, reason, message, ...cost });
      },
    };
  }

  has(jobId: string): boolean {
    return this.jobs.has(jobId);
  }

  summaries(): JobSummary[] {
    return [...this.jobs.values()].map((j) => ({ jobId: j.id, threadId: j.threadId, status: j.status }));
  }

  // hello を送り、lastEventId より後ろのイベントを送り直してから、届くたびに送る。
  // hello の id は受け取った番号のままにし、画面の Last-Event-ID を進めない（送り直す前に切れても、次で送り直せる）
  subscribe(lastEventId: number | null, send: Subscriber): () => void {
    // 合言葉は起動ごとに変わるので、ほかの起動の番号は届かない。範囲の外の番号は全部を送り直す
    const after = lastEventId === null || lastEventId < 0 || lastEventId > this.seq ? 0 : lastEventId;
    send({ id: after, event: 'hello', data: { bootId: this.bootId, jobs: this.summaries() } });
    const replay = [...this.jobs.values()].flatMap((j) => j.events).filter((e) => e.id > after);
    replay.sort((a, b) => a.id - b.id);
    for (const e of replay) send(e);
    this.subscribers.add(send);
    return () => {
      this.subscribers.delete(send);
    };
  }

  cancel(jobId: string): 'ok' | 'unknown' | 'finished' {
    const job = this.jobs.get(jobId);
    if (!job) return 'unknown';
    if (job.finishedAt !== null) return 'finished';
    job.abort.abort();
    return 'ok';
  }

  // 終わっていないジョブは消さない
  ack(jobId: string): 'ok' | 'unknown' | 'running' {
    const job = this.jobs.get(jobId);
    if (!job) return 'unknown';
    if (job.finishedAt === null) return 'running';
    this.jobs.delete(jobId);
    return 'ok';
  }

  // 終わってから ttlMs たっても受け取られないジョブを捨てる
  sweep(): string[] {
    const now = this.now();
    const dropped: string[] = [];
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== null && now - job.finishedAt >= this.ttlMs) {
        this.jobs.delete(id);
        dropped.push(id);
      }
    }
    return dropped;
  }

  // 終了時。動いているジョブは中断させる
  close(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const job of this.jobs.values()) {
      if (job.flushTimer) clearTimeout(job.flushTimer);
      if (job.finishedAt === null) job.abort.abort();
    }
    this.subscribers.clear();
  }

  private flush(job: Job): void {
    if (job.flushTimer) clearTimeout(job.flushTimer);
    job.flushTimer = null;
    if (!job.pending) return;
    const text = job.pending;
    job.pending = '';
    this.emit(job, 'delta', { jobId: job.id, text });
  }

  private finish(job: Job, status: 'done' | 'failed'): void {
    job.status = status;
    job.finishedAt = this.now();
  }

  private emit<K extends SseEventName>(job: Job, event: K, data: SseEvents[K]): void {
    const msg = { id: ++this.seq, event, data } as SseMessage;
    job.events.push(msg);
    for (const s of this.subscribers) s(msg);
  }
}

export function formatSse(msg: SseMessage): string {
  return `id: ${msg.id}\nevent: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`;
}
