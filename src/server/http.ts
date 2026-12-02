// 経路の振り分け、本文の読み取り、静的ファイル（docs/rewrite/design.md の 2.3、4.1、4.3）。
import fs from 'node:fs';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import path from 'node:path';
import {
  ASK_ACTIONS,
  type AckResponse,
  type ApiError,
  type CancelResponse,
  type CreateThreadResponse,
  type InitResponse,
  type LaterTopic,
  type ModelChoice,
  type OverviewItem,
  type Prompt,
  type ReturnResponse,
  type SqlResponse,
  type TurnResponse,
} from '../shared/api.ts';
import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  EFFORT_CHOICES,
  LATER_BODY_MAX_CHARS,
  MODEL_CHOICES,
  OVERVIEW_MAX_ITEMS,
  REQUEST_BODY_MAX_BYTES,
  type Effort,
  type Model,
} from '../shared/limits.ts';
import type { Git } from './git.ts';
import { SECURITY_HEADERS, denyReason } from './guard.ts';
import { type Jobs, formatSse } from './jobs.ts';
import type { ClaudePort } from './port.ts';
import type { MainSession } from './sessions.ts';
import { clampAnchor } from './prompts.ts';
import { checkSql } from './sql.ts';

export interface AppOptions {
  token: string;
  workDir: string;
  projectCwd: string;
  webDir: string;
  main: MainSession;
  jobs: Jobs;
  git: Git;
  claude: ClaudePort | null;
  // POST /api/return の応答を送り終えたあとに呼ぶ
  onReturn?: () => void;
  pingMs?: number;
}

export interface App {
  server: http.Server;
  listen(port?: number): Promise<number>;
  port(): number;
  // SSE をすべて閉じてから止める
  close(): Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const NOT_CONNECTED = 'Claude との接続はまだありません（段3c で差し込む）。';

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json; charset=utf-8'): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const sendError = (res: ServerResponse, status: number, error: string) => send(res, status, { error } satisfies ApiError);

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > REQUEST_BODY_MAX_BYTES) {
        over = true;
        reject(new HttpError(413, '本文が大きすぎます。'));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        const j = JSON.parse(text);
        if (j && typeof j === 'object' && !Array.isArray(j)) resolve(j);
        else reject(new HttpError(400, '本文は JSON のオブジェクトにしてください。'));
      } catch {
        reject(new HttpError(400, '本文の JSON を読めません。'));
      }
    });
    req.on('error', reject);
  });
}

const str = (v: unknown): v is string => typeof v === 'string';
const clamp = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n…` : s);

// 画面から届いた値は、一覧にあるときだけ使い、それ以外は既定に戻す（今の server.js の pickModel・pickEffort）
export function pickChoice(b: Record<string, unknown>): ModelChoice {
  const model = (MODEL_CHOICES as readonly unknown[]).includes(b.model) ? (b.model as Model) : DEFAULT_MODEL;
  const effort = (EFFORT_CHOICES as readonly unknown[]).includes(b.effort) ? (b.effort as Effort) : DEFAULT_EFFORT;
  return { model, effort };
}

// 形を検査し、文字数の上限で切る（4.1、7.4）。合わなければ null
export function parsePrompt(v: unknown): Prompt | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  switch (p.kind) {
    case 'ask':
      if (!(ASK_ACTIONS as readonly unknown[]).includes(p.action) || !str(p.anchor)) return null;
      if (p.question !== undefined && !str(p.question)) return null;
      return {
        kind: 'ask',
        action: p.action as (typeof ASK_ACTIONS)[number],
        anchor: clampAnchor(p.anchor),
        ...(str(p.question) ? { question: p.question } : {}),
      };
    case 'conclude':
      return str(p.anchor) ? { kind: 'conclude', anchor: clampAnchor(p.anchor) } : null;
    case 'regen':
      return str(p.instruction) ? { kind: 'regen', instruction: p.instruction } : null;
    case 'rework': {
      if (p.scope !== 'root' && p.scope !== 'answer') return null;
      if (!str(p.title) || !str(p.conclusion) || !Number.isInteger(p.index) || !Number.isInteger(p.total)) return null;
      if (!Array.isArray(p.later)) return null;
      const later: LaterTopic[] = [];
      for (const x of p.later as unknown[]) {
        const t = x as Record<string, unknown> | null;
        if (!t || !str(t.title) || !str(t.body)) return null;
        later.push({ title: t.title, body: clamp(t.body, LATER_BODY_MAX_CHARS) });
      }
      return { kind: 'rework', scope: p.scope, title: p.title, index: p.index as number, total: p.total as number, conclusion: p.conclusion, later };
    }
    default:
      return null;
  }
}

function readOverview(workDir: string): OverviewItem[] {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(workDir, 'overview.json'), 'utf8'));
    if (!Array.isArray(j)) return [];
    return j
      .slice(0, OVERVIEW_MAX_ITEMS)
      .filter((s) => s && typeof s.text === 'string')
      .map((s) => ({ title: typeof s.title === 'string' ? s.title : '', text: s.text }));
  } catch {
    return [];
  }
}

export function createApp(opts: AppOptions): App {
  const { jobs, git, claude } = opts;
  const webDir = path.resolve(opts.webDir);
  let port = 0;
  const streams = new Set<ServerResponse>();
  const sockets = new Set<Socket>();

  async function init(res: ServerResponse) {
    const mdPath = path.join(opts.workDir, 'main.md');
    const markdown = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '# 本筋がありません\n\nmain.md が見つかりませんでした。';
    let title = '';
    try {
      title = fs.readFileSync(path.join(opts.workDir, 'title.txt'), 'utf8').trim();
    } catch {
      // 無ければ空
    }
    const body: InitResponse = {
      markdown,
      title,
      project: path.basename(opts.projectCwd),
      hasSession: !!opts.main.id,
      autoRun: opts.main.autoRun,
      overview: readOverview(opts.workDir),
      root: await git.repoRoot(),
      headOnRemote: await git.headOnRemote(markdown),
      fork: { models: MODEL_CHOICES, efforts: EFFORT_CHOICES, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT },
    };
    send(res, 200, body);
  }

  function events(req: IncomingMessage, res: ServerResponse) {
    const raw = req.headers['last-event-id'];
    const n = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
    res.flushHeaders();
    streams.add(res);
    const unsubscribe = jobs.subscribe(n, (msg) => res.write(formatSse(msg)));
    const ping = setInterval(() => res.write(': ping\n\n'), opts.pingMs ?? 25_000);
    ping.unref();
    const end = () => {
      clearInterval(ping);
      unsubscribe();
      streams.delete(res);
    };
    req.on('close', end);
    res.on('close', end);
  }

  function requireClaude(res: ServerResponse): ClaudePort | null {
    if (!claude) sendError(res, 501, NOT_CONNECTED);
    return claude;
  }

  async function createThread(req: IncomingMessage, res: ServerResponse) {
    const b = await readJson(req);
    const prompt = parsePrompt(b.prompt);
    if (!prompt) return sendError(res, 400, 'prompt の形が不正です。');
    if (b.from !== null && !str(b.from)) return sendError(res, 400, 'from はスレッドの ID か null にしてください。');
    const c = requireClaude(res);
    if (!c) return;
    if (!opts.main.id) return sendError(res, 409, 'メインのセッションが見つかりません。スキルからもう一度起動してください。');
    const threadId = c.openThread(b.from);
    if (!threadId) return sendError(res, 404, '分岐元のスレッドがありません。');
    const job = jobs.create(threadId);
    c.turn(threadId, prompt, pickChoice(b), job);
    send(res, 200, { threadId, jobId: job.jobId } satisfies CreateThreadResponse);
  }

  async function turn(req: IncomingMessage, res: ServerResponse, threadId: string) {
    const b = await readJson(req);
    const prompt = parsePrompt(b.prompt);
    if (!prompt) return sendError(res, 400, 'prompt の形が不正です。');
    const c = requireClaude(res);
    if (!c) return;
    if (!c.hasThread(threadId)) return sendError(res, 404, 'スレッドがありません。');
    const job = jobs.create(threadId);
    c.turn(threadId, prompt, pickChoice(b), job);
    send(res, 200, { jobId: job.jobId } satisfies TurnResponse);
  }

  // 検査で断るときは claude を呼ばない（3.7）
  async function sql(req: IncomingMessage, res: ServerResponse, threadId: string) {
    const b = await readJson(req);
    const checked = checkSql(b.sql);
    if (!checked.ok) return send(res, 200, { rejected: true, error: checked.error } satisfies SqlResponse);
    const c = requireClaude(res);
    if (!c) return;
    if (!c.hasThread(threadId)) return sendError(res, 404, 'スレッドがありません。');
    const job = jobs.create(threadId);
    c.sql(threadId, checked.sql, pickChoice(b), job);
    send(res, 200, { jobId: job.jobId } satisfies SqlResponse);
  }

  async function doReturn(req: IncomingMessage, res: ServerResponse) {
    const b = await readJson(req);
    const text = str(b.text) ? b.text.trim() : '';
    fs.writeFileSync(path.join(opts.workDir, 'return.md'), text ? `${text}\n` : '(本筋に返すことはありません)\n');
    res.on('finish', () => opts.onReturn?.());
    send(res, 200, { ok: true } satisfies ReturnResponse);
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', 'text/plain; charset=utf-8');
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = path.resolve(webDir, rel);
    if (!file.startsWith(webDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(res, 404, 'not found', 'text/plain; charset=utf-8');
    }
    const body = fs.readFileSync(file);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    if (!p.startsWith('/api/')) return serveStatic(req, res, url);

    const deny = denyReason(req, url, { token: opts.token, port, allowQueryToken: p === '/api/events' });
    if (deny) return sendError(res, 403, `${deny}。unpackのURLから開き直してください。`);

    const m = req.method;
    if (m === 'GET' && p === '/api/init') return init(res);
    if (m === 'GET' && p === '/api/events') return events(req, res);
    if (m === 'GET' && p === '/api/diff') {
      const q = url.searchParams;
      return send(res, 200, await git.fileDiff({ file: q.get('file') || '', base: q.get('base') || '', head: q.get('head') || '', pr: q.get('pr') || '', repo: q.get('repo') || '' }));
    }
    if (m === 'POST' && p === '/api/threads') return createThread(req, res);
    if (m === 'POST' && p === '/api/return') return doReturn(req, res);

    let r = /^\/api\/threads\/([^/]+)\/(turns|sql)$/.exec(p);
    if (m === 'POST' && r) {
      const id = decodeURIComponent(r[1]);
      return r[2] === 'turns' ? turn(req, res, id) : sql(req, res, id);
    }
    r = /^\/api\/jobs\/([^/]+)\/(cancel|ack)$/.exec(p);
    if (m === 'POST' && r) {
      const id = decodeURIComponent(r[1]);
      if (r[2] === 'cancel') {
        const c = jobs.cancel(id);
        if (c === 'unknown') return sendError(res, 404, 'ジョブがありません。');
        return send(res, 200, { ok: c === 'ok' } satisfies CancelResponse);
      }
      const a = jobs.ack(id);
      if (a === 'unknown') return sendError(res, 404, 'ジョブがありません。');
      return send(res, 200, { ok: a === 'ok' } satisfies AckResponse);
    }
    return sendError(res, 404, 'その API はありません。');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) return sendError(res, e.status, e.message);
      sendError(res, 500, e instanceof Error ? e.message : String(e));
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });

  return {
    server,
    port: () => port,
    listen: (p = 0) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(p, '127.0.0.1', () => {
          server.off('error', reject);
          const a = server.address();
          port = typeof a === 'object' && a ? a.port : 0;
          resolve(port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        for (const s of streams) s.end();
        server.close(() => resolve());
        // Node 18.0〜18.1 には closeAllConnections が無いので、自分で持ったソケットを閉じる
        for (const s of sockets) s.destroy();
      }),
  };
}
