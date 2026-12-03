// サーバーとのやりとり（docs/rewrite/design.md の 4.1、4.2）。型は src/shared/api.ts から取る。
import { effect } from '@preact/signals';
import {
  API,
  TOKEN_HEADER,
  TOKEN_QUERY,
  type AckResponse,
  type CancelResponse,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type DiffQuery,
  type DiffResponse,
  type InitResponse,
  type ReturnResponse,
  type SqlRequest,
  type SqlResponse,
  type SseEventName,
  type SseMessage,
  type TurnRequest,
  type TurnResponse,
} from '../shared/api.ts';
import type { OutboundRequest, Store } from './store/index.ts';

export const OFFLINE = 'ローカルサーバーに接続できませんでした。unpackを起動し直してください。';

export interface Backend {
  init(): Promise<InitResponse>;
  createThread(body: CreateThreadRequest): Promise<CreateThreadResponse>;
  turn(threadId: string, body: TurnRequest): Promise<TurnResponse>;
  sql(threadId: string, body: SqlRequest): Promise<SqlResponse>;
  cancel(jobId: string): Promise<CancelResponse>;
  ack(jobId: string): Promise<AckResponse>;
  diff(q: DiffQuery): Promise<DiffResponse>;
  finish(text: string): Promise<ReturnResponse>;
  // SSE を受ける。返す関数で切る
  events(onMessage: (m: SseMessage) => void): () => void;
}

const EVENTS: SseEventName[] = ['hello', 'queued', 'started', 'delta', 'done', 'failed'];

export function httpBackend(token: string): Backend {
  const headers = { 'Content-Type': 'application/json', [TOKEN_HEADER]: token };
  async function call<T>(url: string, init?: RequestInit): Promise<T> {
    let r: Response;
    try {
      r = await fetch(url, { ...init, headers });
    } catch {
      throw new Error(OFFLINE);
    }
    let body: unknown = null;
    try {
      body = await r.json();
    } catch {
      // 本文が JSON でなければ、状態の番号で知らせる
    }
    if (!r.ok) {
      const msg = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : `失敗しました（${r.status}）`;
      throw new Error(msg);
    }
    return body as T;
  }
  const post = <T>(url: string, body?: unknown) => call<T>(url, { method: 'POST', body: JSON.stringify(body ?? {}) });
  return {
    init: () => call<InitResponse>(API.init),
    createThread: (b) => post<CreateThreadResponse>(API.threads, b),
    turn: (id, b) => post<TurnResponse>(API.turns(id), b),
    sql: (id, b) => post<SqlResponse>(API.sql(id), b),
    cancel: (id) => post<CancelResponse>(API.cancel(id)),
    ack: (id) => post<AckResponse>(API.ack(id)),
    diff: (q) => call<DiffResponse>(`${API.diff}?${new URLSearchParams({ base: '', head: '', pr: '', repo: '', ...q })}`),
    finish: (text) => post<ReturnResponse>(API.return, { text }),
    events(onMessage) {
      // EventSource は切れても自分でつなぎ直し、そのとき Last-Event-ID を送る（4.2）
      let es: EventSource | null = null;
      let retry: ReturnType<typeof setTimeout> | null = null;
      let stopped = false;
      const open = () => {
        es = new EventSource(`${API.events}?${TOKEN_QUERY}=${encodeURIComponent(token)}`);
        for (const name of EVENTS) {
          es.addEventListener(name, (e) => {
            const me = e as MessageEvent<string>;
            try {
              onMessage({ id: Number(me.lastEventId) || 0, event: name, data: JSON.parse(me.data) } as SseMessage);
            } catch {
              // 壊れた1件は捨てる
            }
          });
        }
        // サーバーが断った（CLOSED）ときは、少し待って作り直す。届いた分は受け取る側が番号で捨てる
        es.onerror = () => {
          if (stopped || !es || es.readyState !== EventSource.CLOSED) return;
          retry = setTimeout(open, 2000);
        };
      };
      open();
      return () => {
        stopped = true;
        if (retry) clearTimeout(retry);
        es?.close();
      };
    },
  };
}

// 同じイベントを2回受けない。作り直した EventSource は最初から送り直されるため（delta を二重に足さない）
export function dedupe(onMessage: (m: SseMessage) => void): (m: SseMessage) => void {
  let boot: string | null = null;
  let last = 0;
  return (m) => {
    if (m.event === 'hello') {
      if (m.data.bootId !== boot) {
        boot = m.data.bootId;
        last = 0;
      }
      onMessage(m);
      return;
    }
    if (m.id && m.id <= last) return;
    if (m.id) last = m.id;
    onMessage(m);
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function send(backend: Backend, r: OutboundRequest): Promise<{ jobId: string; threadId?: string } | { error: string }> {
  switch (r.api) {
    case 'threads':
      return backend.createThread(r.body);
    case 'turns':
      return backend.turn(r.threadId, r.body);
    case 'sql': {
      const res = await backend.sql(r.threadId, r.body);
      return 'rejected' in res ? { error: res.error } : res;
    }
  }
}

// state.jobs の outbox を送り、acks と cancels を送る（store/index.ts の冒頭の約束）
export function connect(store: Store, backend: Backend, now: () => number = Date.now): () => void {
  const inflight = new Set<string>();
  let scheduled = false;
  const pump = () => {
    scheduled = false;
    const st = store.state.peek();
    for (const j of Object.values(st.jobs)) {
      if (j.phase !== 'outbox' || !j.request) continue;
      const req = j.request;
      store.dispatch({ type: 'requestSent', job: j.id });
      send(backend, req)
        .then((res) => {
          if ('error' in res) store.dispatch({ type: 'requestFailed', job: j.id, error: res.error, at: now() });
          else store.dispatch({ type: 'requestAccepted', job: j.id, jobId: res.jobId, threadId: res.threadId, at: now() });
        })
        .catch((e) => store.dispatch({ type: 'requestFailed', job: j.id, error: message(e), at: now() }));
    }
    for (const id of st.acks) {
      if (inflight.has(`a:${id}`)) continue;
      inflight.add(`a:${id}`);
      // 届いた答えを保存してから、サーバーに捨ててよいと知らせる
      store.flush();
      backend
        .ack(id)
        .catch(() => {})
        .finally(() => {
          inflight.delete(`a:${id}`);
          store.dispatch({ type: 'acked', jobId: id });
        });
    }
    for (const id of st.cancels) {
      if (inflight.has(`c:${id}`)) continue;
      inflight.add(`c:${id}`);
      backend
        .cancel(id)
        .catch(() => {})
        .finally(() => {
          inflight.delete(`c:${id}`);
          store.dispatch({ type: 'cancelSent', jobId: id });
        });
    }
  };
  const stopPump = effect(() => {
    const st = store.state.value;
    st.jobs;
    st.acks;
    st.cancels;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(pump);
  });
  const stopEvents = backend.events(dedupe(store.receive));
  return () => {
    stopPump();
    stopEvents();
  };
}

export function tokenFromUrl(): string {
  return new URLSearchParams(location.search).get(TOKEN_QUERY) || '';
}

