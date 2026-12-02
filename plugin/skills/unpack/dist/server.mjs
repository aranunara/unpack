// src/server/main.ts
import { execFile as execFile2 } from "node:child_process";
import fs3 from "node:fs";
import os2 from "node:os";
import path4 from "node:path";
import { fileURLToPath } from "node:url";

// src/shared/api.ts
var TOKEN_HEADER = "X-Unpack-Token";
var TOKEN_QUERY = "t";
var ASK_ACTIONS = ["question", "gist", "detail", "diagram", "term", "data", "review"];

// src/shared/limits.ts
var MODEL_CHOICES = ["", "fable", "opus", "sonnet", "haiku"];
var DEFAULT_MODEL = "";
var EFFORT_CHOICES = ["low", "medium", "high", "xhigh", "max"];
var DEFAULT_EFFORT = "low";
var ANCHOR_MAX_CHARS = 4e3;
var LATER_BODY_MAX_CHARS = 8e3;
var REQUEST_BODY_MAX_BYTES = 5e6;
var OVERVIEW_MAX_ITEMS = 5;
var DELTA_FLUSH_MS = 50;
var UNACKED_JOB_TTL_MS = 30 * 60 * 1e3;
var TURN_TIMEOUT_SEC_DEFAULT = 300;

// src/server/git.ts
import { execFile } from "node:child_process";
import path from "node:path";
var SAFE_REF = /^(?!-)[A-Za-z0-9._/^~-]{1,100}$/;
var SAFE_REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
function safeRelPath(p) {
  if (typeof p !== "string" || !p || p.length > 500 || p.includes("\0") || p.startsWith("-") || path.isAbsolute(p)) return false;
  return !p.split("/").includes("..");
}
function execRunner(cwd) {
  return (cmd, args2) => new Promise((resolve) => {
    execFile(cmd, args2, { cwd, maxBuffer: 8 * 1024 * 1024, timeout: 2e4 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ""), err: String(stderr || err?.message || "") });
    });
  });
}
function pickFileDiff(all, file) {
  return all.split(/^(?=diff --git )/m).find((part) => part.split("\n")[0].endsWith(` b/${file}`)) || "";
}
var Git = class {
  run;
  root = null;
  headOnRemoteCache;
  constructor(run2) {
    this.run = run2;
  }
  // 画面が VS Code のリンクと vim のコマンドを作るのに使う
  async repoRoot() {
    if (this.root === null) {
      const r = await this.run("git", ["rev-parse", "--show-toplevel"]);
      this.root = r.ok ? r.out.trim() : "";
    }
    return this.root;
  }
  // 本筋の1行目の <!-- source: … --> の head が GitHub にあるか。分からなければ null
  async headOnRemote(markdown) {
    if (this.headOnRemoteCache !== void 0) return this.headOnRemoteCache;
    const m = /<!--\s*source:\s*([\s\S]*?)-->/.exec(markdown || "");
    const get = (k) => {
      const r = m && new RegExp(`\\b${k}=([^\\s>]+)`).exec(m[1]);
      return r ? r[1] : "";
    };
    const head = get("head");
    const repo = get("repo");
    let result = null;
    if (head && SAFE_REF.test(head)) {
      const local = await this.run("git", ["branch", "-r", "--contains", head]);
      if (local.ok && local.out.trim()) result = true;
      else if (repo && SAFE_REPO.test(repo)) result = (await this.run("gh", ["api", `repos/${repo}/commits/${head}`, "--jq", ".sha"])).ok;
      else if (local.ok) result = false;
    }
    this.headOnRemoteCache = result;
    return result;
  }
  async fileDiff(q) {
    const { file, base = "", head = "", pr = "", repo = "" } = q;
    if (!safeRelPath(file)) return { ok: false, error: "\u30D5\u30A1\u30A4\u30EB\u306E\u30D1\u30B9\u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    if (base && !SAFE_REF.test(base)) return { ok: false, error: "base \u306E\u5F62\u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    if (head && !SAFE_REF.test(head)) return { ok: false, error: "head \u306E\u5F62\u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    if (pr && !/^\d{1,7}$/.test(pr)) return { ok: false, error: "PR \u306E\u756A\u53F7\u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    if (repo && !SAFE_REPO.test(repo)) return { ok: false, error: "\u30EA\u30DD\u30B8\u30C8\u30EA\u540D\u304C\u4E0D\u6B63\u3067\u3059\u3002" };
    const has = async (ref) => !ref || (await this.run("git", ["cat-file", "-e", `${ref}^{commit}`])).ok;
    if (await has(base) && await has(head)) {
      const range = base ? head ? `${base}...${head}` : base : "HEAD";
      const r = await this.run("git", ["diff", "--no-color", "--no-ext-diff", range, "--", file]);
      if (r.ok) return { ok: true, diff: r.out, via: `git diff ${range}\uFF08\u624B\u5143\uFF09` };
      if (!pr) return { ok: false, error: r.err.slice(0, 400) };
    }
    if (pr) {
      const r = await this.run("gh", ["pr", "diff", pr, "--color", "never", ...repo ? ["--repo", repo] : []]);
      if (!r.ok) return { ok: false, error: `gh pr diff \u3067\u53D6\u308C\u307E\u305B\u3093\u3067\u3057\u305F\uFF1A${r.err.slice(0, 400)}` };
      return { ok: true, diff: pickFileDiff(r.out, file), via: `gh pr diff ${pr}` };
    }
    return { ok: false, error: "\u624B\u5143\u306B\u8A72\u5F53\u306E\u30B3\u30DF\u30C3\u30C8\u304C\u3042\u308A\u307E\u305B\u3093\u3002git fetch \u3057\u3066\u304B\u3089\u958B\u304D\u76F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002" };
  }
};

// src/server/guard.ts
import crypto from "node:crypto";
var SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
};
var newToken = () => crypto.randomBytes(16).toString("hex");
function sameToken(given, expected) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function denyReason(req, url, opts) {
  const { port } = opts;
  const host = (req.headers.host || "").trim();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return "\u30DB\u30B9\u30C8\u540D\u304C\u9055\u3044\u307E\u3059";
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return "\u5225\u306E\u30DA\u30FC\u30B8\u304B\u3089\u306F\u64CD\u4F5C\u3067\u304D\u307E\u305B\u3093";
  const header = req.headers[TOKEN_HEADER.toLowerCase()];
  const given = (typeof header === "string" ? header : "") || (opts.allowQueryToken ? url.searchParams.get(TOKEN_QUERY) || "" : "");
  if (!sameToken(given, opts.token)) return "\u5408\u8A00\u8449\u304C\u9055\u3044\u307E\u3059";
  return null;
}

// src/server/http.ts
import fs from "node:fs";
import http from "node:http";
import path2 from "node:path";

// src/server/jobs.ts
import crypto2 from "node:crypto";
var Jobs = class {
  bootId;
  seq = 0;
  jobs = /* @__PURE__ */ new Map();
  subscribers = /* @__PURE__ */ new Set();
  flushMs;
  ttlMs;
  now;
  sweepTimer = null;
  constructor(opts = {}) {
    this.bootId = opts.bootId ?? crypto2.randomUUID();
    this.flushMs = opts.flushMs ?? DELTA_FLUSH_MS;
    this.ttlMs = opts.ttlMs ?? UNACKED_JOB_TTL_MS;
    this.now = opts.now ?? Date.now;
  }
  startSweeping(intervalMs = 6e4) {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweep(), intervalMs);
    this.sweepTimer.unref();
  }
  create(threadId) {
    const job = {
      id: crypto2.randomUUID(),
      threadId,
      status: "queued",
      events: [],
      pending: "",
      flushTimer: null,
      finishedAt: null,
      abort: new AbortController()
    };
    this.jobs.set(job.id, job);
    const live = () => this.jobs.get(job.id) === job && job.finishedAt === null;
    return {
      jobId: job.id,
      threadId,
      signal: job.abort.signal,
      queued: () => {
        if (live()) this.emit(job, "queued", { jobId: job.id });
      },
      started: () => {
        if (!live()) return;
        job.status = "running";
        this.emit(job, "started", { jobId: job.id });
      },
      delta: (text) => {
        if (!live() || !text) return;
        job.status = "running";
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
        this.finish(job, "done");
        this.emit(job, "done", { jobId: job.id, ...result });
      },
      failed: (reason, message) => {
        if (!live()) return;
        this.flush(job);
        this.finish(job, "failed");
        this.emit(job, "failed", { jobId: job.id, reason, message });
      }
    };
  }
  has(jobId) {
    return this.jobs.has(jobId);
  }
  summaries() {
    return [...this.jobs.values()].map((j) => ({ jobId: j.id, threadId: j.threadId, status: j.status }));
  }
  // hello を送り、lastEventId より後ろのイベントを送り直してから、届くたびに送る。
  // hello の id は受け取った番号のままにし、画面の Last-Event-ID を進めない（送り直す前に切れても、次で送り直せる）
  subscribe(lastEventId, send2) {
    const after = lastEventId === null || lastEventId < 0 || lastEventId > this.seq ? 0 : lastEventId;
    send2({ id: after, event: "hello", data: { bootId: this.bootId, jobs: this.summaries() } });
    const replay = [...this.jobs.values()].flatMap((j) => j.events).filter((e) => e.id > after);
    replay.sort((a, b) => a.id - b.id);
    for (const e of replay) send2(e);
    this.subscribers.add(send2);
    return () => {
      this.subscribers.delete(send2);
    };
  }
  cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return "unknown";
    if (job.finishedAt !== null) return "finished";
    job.abort.abort();
    return "ok";
  }
  // 終わっていないジョブは消さない
  ack(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return "unknown";
    if (job.finishedAt === null) return "running";
    this.jobs.delete(jobId);
    return "ok";
  }
  // 終わってから ttlMs たっても受け取られないジョブを捨てる
  sweep() {
    const now = this.now();
    const dropped = [];
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== null && now - job.finishedAt >= this.ttlMs) {
        this.jobs.delete(id);
        dropped.push(id);
      }
    }
    return dropped;
  }
  // 終了時。動いているジョブは中断させる
  close() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const job of this.jobs.values()) {
      if (job.flushTimer) clearTimeout(job.flushTimer);
      if (job.finishedAt === null) job.abort.abort();
    }
    this.subscribers.clear();
  }
  flush(job) {
    if (job.flushTimer) clearTimeout(job.flushTimer);
    job.flushTimer = null;
    if (!job.pending) return;
    const text = job.pending;
    job.pending = "";
    this.emit(job, "delta", { jobId: job.id, text });
  }
  finish(job, status) {
    job.status = status;
    job.finishedAt = this.now();
  }
  emit(job, event, data) {
    const msg = { id: ++this.seq, event, data };
    job.events.push(msg);
    for (const s of this.subscribers) s(msg);
  }
};
function formatSse(msg) {
  return `id: ${msg.id}
event: ${msg.event}
data: ${JSON.stringify(msg.data)}

`;
}

// src/server/sql.ts
function stripComments(src) {
  const s = String(src);
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"') {
      out += c;
      i++;
      while (i < s.length) {
        if (s[i] === c) {
          if (s[i + 1] === c) {
            out += c + c;
            i += 2;
            continue;
          }
          out += c;
          i++;
          break;
        }
        out += s[i];
        i++;
      }
      continue;
    }
    if (c === "-" && s[i + 1] === "-") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
var WRITE_WORDS = [
  "insert",
  "update",
  "delete",
  "drop",
  "truncate",
  "alter",
  "create",
  "grant",
  "revoke",
  "copy",
  "vacuum",
  "call",
  "do",
  "into",
  "merge",
  "lock",
  "set",
  "refresh",
  "upsert",
  "execute",
  "exec",
  "reindex",
  "unload",
  "pragma",
  "setval",
  "nextval"
];
var WRITE_RE = new RegExp(`\\b(${WRITE_WORDS.join("|")})\\b`, "i");
function checkSql(raw) {
  if (typeof raw !== "string") return { ok: false, error: "SQL\u304C\u7A7A\u3067\u3059\u3002" };
  const sql = stripComments(raw).trim().replace(/;\s*$/, "");
  if (!sql) return { ok: false, error: "SQL\u304C\u7A7A\u3067\u3059\u3002" };
  if (sql.includes(";")) return { ok: false, error: "\u8907\u6570\u306E\u6587\u306F\u307E\u3068\u3081\u3066\u5B9F\u884C\u3067\u304D\u307E\u305B\u3093\u3002SELECT \u30921\u3064\u306B\u3057\u3066\u304F\u3060\u3055\u3044\u3002" };
  if (!/^(select|with)\b/i.test(sql)) return { ok: false, error: "select \u304B with \u3067\u59CB\u307E\u308BSQL\u3060\u3051\u5B9F\u884C\u3067\u304D\u307E\u3059\u3002" };
  const m = WRITE_RE.exec(sql);
  if (m) return { ok: false, error: `\u53C2\u7167\u4EE5\u5916\u306E\u64CD\u4F5C\uFF08${m[1]}\uFF09\u304C\u542B\u307E\u308C\u3066\u3044\u307E\u3059\u3002\u5B9F\u884C\u3067\u304D\u308B\u306E\u306F\u53C2\u7167\u3060\u3051\u3067\u3059\u3002` };
  return { ok: true, sql };
}

// src/server/http.ts
var HttpError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
var MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2"
};
var NOT_CONNECTED = "Claude \u3068\u306E\u63A5\u7D9A\u306F\u307E\u3060\u3042\u308A\u307E\u305B\u3093\uFF08\u6BB53c \u3067\u5DEE\u3057\u8FBC\u3080\uFF09\u3002";
function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
var sendError = (res, status, error) => send(res, status, { error });
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      if (over) return;
      size += c.length;
      if (size > REQUEST_BODY_MAX_BYTES) {
        over = true;
        reject(new HttpError(413, "\u672C\u6587\u304C\u5927\u304D\u3059\u304E\u307E\u3059\u3002"));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) return;
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        const j = JSON.parse(text);
        if (j && typeof j === "object" && !Array.isArray(j)) resolve(j);
        else reject(new HttpError(400, "\u672C\u6587\u306F JSON \u306E\u30AA\u30D6\u30B8\u30A7\u30AF\u30C8\u306B\u3057\u3066\u304F\u3060\u3055\u3044\u3002"));
      } catch {
        reject(new HttpError(400, "\u672C\u6587\u306E JSON \u3092\u8AAD\u3081\u307E\u305B\u3093\u3002"));
      }
    });
    req.on("error", reject);
  });
}
var str = (v) => typeof v === "string";
var clamp = (s, max) => s.length > max ? `${s.slice(0, max)}
\u2026` : s;
function pickChoice(b) {
  const model = MODEL_CHOICES.includes(b.model) ? b.model : DEFAULT_MODEL;
  const effort = EFFORT_CHOICES.includes(b.effort) ? b.effort : DEFAULT_EFFORT;
  return { model, effort };
}
function parsePrompt(v) {
  if (!v || typeof v !== "object") return null;
  const p = v;
  switch (p.kind) {
    case "ask":
      if (!ASK_ACTIONS.includes(p.action) || !str(p.anchor)) return null;
      if (p.question !== void 0 && !str(p.question)) return null;
      return {
        kind: "ask",
        action: p.action,
        anchor: clamp(p.anchor, ANCHOR_MAX_CHARS),
        ...str(p.question) ? { question: p.question } : {}
      };
    case "conclude":
      return str(p.anchor) ? { kind: "conclude", anchor: clamp(p.anchor, ANCHOR_MAX_CHARS) } : null;
    case "regen":
      return str(p.instruction) ? { kind: "regen", instruction: p.instruction } : null;
    case "rework": {
      if (p.scope !== "root" && p.scope !== "answer") return null;
      if (!str(p.title) || !str(p.conclusion) || !Number.isInteger(p.index) || !Number.isInteger(p.total)) return null;
      if (!Array.isArray(p.later)) return null;
      const later = [];
      for (const x of p.later) {
        const t = x;
        if (!t || !str(t.title) || !str(t.body)) return null;
        later.push({ title: t.title, body: clamp(t.body, LATER_BODY_MAX_CHARS) });
      }
      return { kind: "rework", scope: p.scope, title: p.title, index: p.index, total: p.total, conclusion: p.conclusion, later };
    }
    default:
      return null;
  }
}
function readOverview(workDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path2.join(workDir, "overview.json"), "utf8"));
    if (!Array.isArray(j)) return [];
    return j.slice(0, OVERVIEW_MAX_ITEMS).filter((s) => s && typeof s.text === "string").map((s) => ({ title: typeof s.title === "string" ? s.title : "", text: s.text }));
  } catch {
    return [];
  }
}
function createApp(opts) {
  const { jobs, git, claude } = opts;
  const webDir = path2.resolve(opts.webDir);
  let port = 0;
  const streams = /* @__PURE__ */ new Set();
  const sockets = /* @__PURE__ */ new Set();
  async function init(res) {
    const mdPath = path2.join(opts.workDir, "main.md");
    const markdown = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, "utf8") : "# \u672C\u7B4B\u304C\u3042\u308A\u307E\u305B\u3093\n\nmain.md \u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3067\u3057\u305F\u3002";
    let title = "";
    try {
      title = fs.readFileSync(path2.join(opts.workDir, "title.txt"), "utf8").trim();
    } catch {
    }
    const body = {
      markdown,
      title,
      project: path2.basename(opts.projectCwd),
      hasSession: !!opts.main.id,
      autoRun: opts.main.autoRun,
      overview: readOverview(opts.workDir),
      root: await git.repoRoot(),
      headOnRemote: await git.headOnRemote(markdown),
      fork: { models: MODEL_CHOICES, efforts: EFFORT_CHOICES, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT }
    };
    send(res, 200, body);
  }
  function events(req, res) {
    const raw = req.headers["last-event-id"];
    const n = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8", Connection: "keep-alive" });
    res.flushHeaders();
    streams.add(res);
    const unsubscribe = jobs.subscribe(n, (msg) => res.write(formatSse(msg)));
    const ping = setInterval(() => res.write(": ping\n\n"), opts.pingMs ?? 25e3);
    ping.unref();
    const end = () => {
      clearInterval(ping);
      unsubscribe();
      streams.delete(res);
    };
    req.on("close", end);
    res.on("close", end);
  }
  function requireClaude(res) {
    if (!claude) sendError(res, 501, NOT_CONNECTED);
    return claude;
  }
  async function createThread(req, res) {
    const b = await readJson(req);
    const prompt = parsePrompt(b.prompt);
    if (!prompt) return sendError(res, 400, "prompt \u306E\u5F62\u304C\u4E0D\u6B63\u3067\u3059\u3002");
    if (b.from !== null && !str(b.from)) return sendError(res, 400, "from \u306F\u30B9\u30EC\u30C3\u30C9\u306E ID \u304B null \u306B\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    const c = requireClaude(res);
    if (!c) return;
    if (!opts.main.id) return sendError(res, 409, "\u30E1\u30A4\u30F3\u306E\u30BB\u30C3\u30B7\u30E7\u30F3\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002\u30B9\u30AD\u30EB\u304B\u3089\u3082\u3046\u4E00\u5EA6\u8D77\u52D5\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    const threadId = c.openThread(b.from);
    if (!threadId) return sendError(res, 404, "\u5206\u5C90\u5143\u306E\u30B9\u30EC\u30C3\u30C9\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    const job = jobs.create(threadId);
    c.turn(threadId, prompt, pickChoice(b), job);
    send(res, 200, { threadId, jobId: job.jobId });
  }
  async function turn(req, res, threadId) {
    const b = await readJson(req);
    const prompt = parsePrompt(b.prompt);
    if (!prompt) return sendError(res, 400, "prompt \u306E\u5F62\u304C\u4E0D\u6B63\u3067\u3059\u3002");
    const c = requireClaude(res);
    if (!c) return;
    if (!c.hasThread(threadId)) return sendError(res, 404, "\u30B9\u30EC\u30C3\u30C9\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    const job = jobs.create(threadId);
    c.turn(threadId, prompt, pickChoice(b), job);
    send(res, 200, { jobId: job.jobId });
  }
  async function sql(req, res, threadId) {
    const b = await readJson(req);
    const checked = checkSql(b.sql);
    if (!checked.ok) return send(res, 200, { rejected: true, error: checked.error });
    const c = requireClaude(res);
    if (!c) return;
    if (!c.hasThread(threadId)) return sendError(res, 404, "\u30B9\u30EC\u30C3\u30C9\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    const job = jobs.create(threadId);
    c.sql(threadId, checked.sql, pickChoice(b), job);
    send(res, 200, { jobId: job.jobId });
  }
  async function doReturn(req, res) {
    const b = await readJson(req);
    const text = str(b.text) ? b.text.trim() : "";
    fs.writeFileSync(path2.join(opts.workDir, "return.md"), text ? `${text}
` : "(\u672C\u7B4B\u306B\u8FD4\u3059\u3053\u3068\u306F\u3042\u308A\u307E\u305B\u3093)\n");
    res.on("finish", () => opts.onReturn?.());
    send(res, 200, { ok: true });
  }
  function serveStatic(req, res, url) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed", "text/plain; charset=utf-8");
    const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const file = path2.resolve(webDir, rel);
    if (!file.startsWith(webDir + path2.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(res, 404, "not found", "text/plain; charset=utf-8");
    }
    const body = fs.readFileSync(file);
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": MIME[path2.extname(file)] || "application/octet-stream" });
    res.end(req.method === "HEAD" ? void 0 : body);
  }
  async function route(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    const p = url.pathname;
    if (!p.startsWith("/api/")) return serveStatic(req, res, url);
    const deny = denyReason(req, url, { token: opts.token, port, allowQueryToken: p === "/api/events" });
    if (deny) return sendError(res, 403, `${deny}\u3002unpack\u306EURL\u304B\u3089\u958B\u304D\u76F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002`);
    const m = req.method;
    if (m === "GET" && p === "/api/init") return init(res);
    if (m === "GET" && p === "/api/events") return events(req, res);
    if (m === "GET" && p === "/api/diff") {
      const q = url.searchParams;
      return send(res, 200, await git.fileDiff({ file: q.get("file") || "", base: q.get("base") || "", head: q.get("head") || "", pr: q.get("pr") || "", repo: q.get("repo") || "" }));
    }
    if (m === "POST" && p === "/api/threads") return createThread(req, res);
    if (m === "POST" && p === "/api/return") return doReturn(req, res);
    let r = /^\/api\/threads\/([^/]+)\/(turns|sql)$/.exec(p);
    if (m === "POST" && r) {
      const id = decodeURIComponent(r[1]);
      return r[2] === "turns" ? turn(req, res, id) : sql(req, res, id);
    }
    r = /^\/api\/jobs\/([^/]+)\/(cancel|ack)$/.exec(p);
    if (m === "POST" && r) {
      const id = decodeURIComponent(r[1]);
      if (r[2] === "cancel") {
        const c = jobs.cancel(id);
        if (c === "unknown") return sendError(res, 404, "\u30B8\u30E7\u30D6\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
        return send(res, 200, { ok: c === "ok" });
      }
      const a = jobs.ack(id);
      if (a === "unknown") return sendError(res, 404, "\u30B8\u30E7\u30D6\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
      return send(res, 200, { ok: a === "ok" });
    }
    return sendError(res, 404, "\u305D\u306E API \u306F\u3042\u308A\u307E\u305B\u3093\u3002");
  }
  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) return sendError(res, e.status, e.message);
      sendError(res, 500, e instanceof Error ? e.message : String(e));
    });
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  return {
    server,
    port: () => port,
    listen: (p = 0) => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(p, "127.0.0.1", () => {
        server.off("error", reject);
        const a = server.address();
        port = typeof a === "object" && a ? a.port : 0;
        resolve(port);
      });
    }),
    close: () => new Promise((resolve) => {
      for (const s of streams) s.end();
      server.close(() => resolve());
      for (const s of sockets) s.destroy();
    })
  };
}

// src/server/sessions.ts
import fs2 from "node:fs";
import os from "node:os";
import path3 from "node:path";
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var SESSIONS_FILE = "sessions.txt";
function projectsDir(env = process.env) {
  const base = env.CLAUDE_CONFIG_DIR || path3.join(os.homedir(), ".claude");
  return path3.join(base, "projects");
}
var slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, "-");
function sessionFile(base, id) {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\0")) return null;
  let slugs;
  try {
    slugs = fs2.readdirSync(base);
  } catch {
    return null;
  }
  for (const slug of slugs) {
    const file = path3.join(base, slug, `${id}.jsonl`);
    if (fs2.existsSync(file)) return file;
  }
  return null;
}
function findLatestSession(base, cwd) {
  try {
    const dir = path3.join(base, slugOf(cwd));
    const files = fs2.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => ({ f, t: fs2.statSync(path3.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    return files.length ? files[0].f.replace(/\.jsonl$/, "") : null;
  } catch {
    return null;
  }
}
function cwdOfSession(base, id) {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  try {
    const fd = fs2.openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const n = fs2.readSync(fd, buf, 0, buf.length, 0);
    fs2.closeSync(fd);
    for (const line of buf.subarray(0, n).toString("utf8").split("\n")) {
      try {
        const j = JSON.parse(line);
        if (typeof j.cwd === "string" && j.cwd) return j.cwd;
      } catch {
      }
    }
  } catch {
  }
  return null;
}
function permissionModeOf(base, id) {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  let mode = null;
  try {
    for (const line of fs2.readFileSync(file, "utf8").split("\n")) {
      if (!line.includes("permissionMode")) continue;
      try {
        const j = JSON.parse(line);
        if (typeof j.permissionMode === "string" && j.permissionMode) mode = j.permissionMode;
      } catch {
      }
    }
  } catch {
    return null;
  }
  return mode;
}
function resolveMainSession(base, given, projectCwd) {
  const id = given && !given.includes("${") ? given : findLatestSession(base, projectCwd);
  const mode = permissionModeOf(base, id);
  return { id, spawnCwd: cwdOfSession(base, id) || projectCwd, mode, autoRun: mode === "bypassPermissions" };
}
var ForkedSessions = class {
  ids = /* @__PURE__ */ new Set();
  base;
  workDir;
  mainId;
  spawnCwd;
  constructor(opts) {
    this.base = opts.base;
    this.workDir = opts.workDir;
    this.mainId = opts.mainId;
    this.spawnCwd = opts.spawnCwd;
  }
  record(id) {
    if (!UUID.test(id) || id === this.mainId || this.ids.has(id)) return;
    this.ids.add(id);
    fs2.appendFileSync(path3.join(this.workDir, SESSIONS_FILE), `${id}
`);
  }
  // 消す前に、プロセスをすべて止め終えておくこと（3.11）
  deleteAll() {
    const ids = new Set(this.ids);
    for (const id of readSessionsFile(this.workDir)) ids.add(id);
    const removed = [];
    for (const id of ids) {
      if (!UUID.test(id) || id === this.mainId) continue;
      if (deleteRecord(this.base, id, this.spawnCwd)) removed.push(id);
    }
    return removed;
  }
};
function readSessionsFile(workDir) {
  try {
    return fs2.readFileSync(path3.join(workDir, SESSIONS_FILE), "utf8").split("\n").map((s) => s.trim()).filter((s) => UUID.test(s));
  } catch {
    return [];
  }
}
function deleteRecord(base, id, spawnCwd) {
  const dirs = [];
  if (spawnCwd) dirs.push(path3.join(base, slugOf(spawnCwd)));
  else {
    try {
      for (const slug of fs2.readdirSync(base)) dirs.push(path3.join(base, slug));
    } catch {
      return false;
    }
  }
  let removed = false;
  for (const dir of dirs) {
    const file = path3.join(dir, `${id}.jsonl`);
    const sub = path3.join(dir, id);
    if (fs2.existsSync(file) || fs2.existsSync(sub)) removed = true;
    fs2.rmSync(file, { force: true });
    fs2.rmSync(sub, { recursive: true, force: true });
  }
  return removed;
}

// src/server/main.ts
var claudeFactory = null;
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === void 0 || next.startsWith("--")) out[a.slice(2)] = true;
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}
var str2 = (v) => typeof v === "string" ? v : void 0;
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function cleanup(dir) {
  const workDir = path4.resolve(dir);
  let pid = 0;
  try {
    pid = Number(fs3.readFileSync(path4.join(workDir, "server.pid"), "utf8").trim());
  } catch {
  }
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid)) {
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 100 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  }
  const forked = new ForkedSessions({ base: projectsDir(), workDir, mainId: null, spawnCwd: null });
  const removed = readSessionsFile(workDir).length ? forked.deleteAll() : [];
  console.log(`\u7247\u4ED8\u3051\u307E\u3057\u305F\uFF08\u6D88\u3057\u305F\u5206\u5C90\u30BB\u30C3\u30B7\u30E7\u30F3 ${removed.length} \u4EF6\uFF09`);
}
function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const a = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile2(cmd, a, () => {
  });
}
async function serve(args2) {
  const workDir = path4.resolve(str2(args2.dir) || fs3.mkdtempSync(path4.join(os2.tmpdir(), "unpack-")));
  const projectCwd = path4.resolve(str2(args2.cwd) || process.cwd());
  const base = projectsDir();
  const main = resolveMainSession(base, str2(args2.session), projectCwd);
  const forked = new ForkedSessions({ base, workDir, mainId: main.id, spawnCwd: main.spawnCwd });
  const token = newToken();
  const jobs = new Jobs();
  jobs.startSweeping();
  const claude = claudeFactory?.({
    claudeBin: process.env.UNPACK_CLAUDE_BIN || "claude",
    mainSessionId: main.id,
    spawnCwd: main.spawnCwd,
    autoRun: main.autoRun,
    workDir,
    timeoutSec: Number(process.env.UNPACK_TIMEOUT_SEC) || TURN_TIMEOUT_SEC_DEFAULT,
    recordSession: (id) => forked.record(id)
  }) ?? null;
  let closing = null;
  const shutdown = (code) => {
    closing ??= (async () => {
      jobs.close();
      try {
        await claude?.shutdown();
      } catch (e) {
        console.error(`claude \u306E\u30D7\u30ED\u30BB\u30B9\u3092\u6B62\u3081\u3089\u308C\u307E\u305B\u3093\u3067\u3057\u305F: ${e instanceof Error ? e.message : e}`);
      }
      forked.deleteAll();
      await app.close();
      fs3.rmSync(path4.join(workDir, "server.pid"), { force: true });
      process.exit(code);
    })();
    return closing;
  };
  const app = createApp({
    token,
    workDir,
    projectCwd,
    webDir: path4.join(path4.dirname(fileURLToPath(import.meta.url)), "web"),
    main,
    jobs,
    git: new Git(execRunner(projectCwd)),
    claude,
    onReturn: () => void shutdown(0)
  });
  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));
  const port = await app.listen(Number(str2(args2.port) || 0));
  const url = `http://127.0.0.1:${port}/?${TOKEN_QUERY}=${token}`;
  fs3.writeFileSync(path4.join(workDir, "url.txt"), `${url}
`);
  fs3.writeFileSync(path4.join(workDir, "server.pid"), String(process.pid));
  console.log(`unpack: ${url}`);
  console.log(`\u4F5C\u696D\u30D5\u30A9\u30EB\u30C0: ${workDir}`);
  console.log(`\u30E1\u30A4\u30F3\u306E\u30BB\u30C3\u30B7\u30E7\u30F3: ${main.id || "(\u898B\u3064\u304B\u308A\u307E\u305B\u3093)"}`);
  console.log(`\u5206\u8EAB\u3092\u52D5\u304B\u3059\u5834\u6240: ${main.spawnCwd}`);
  console.log(`\u30E1\u30A4\u30F3\u306E\u6A29\u9650\u30E2\u30FC\u30C9: ${main.mode || "(\u5206\u304B\u308A\u307E\u305B\u3093)"}${main.autoRun ? " \u2192 SQL\u306F\u78BA\u8A8D\u306A\u3057\u3067\u5B9F\u884C\u3057\u307E\u3059" : ""}`);
  if (!claude) console.log("Claude \u3068\u306E\u63A5\u7D9A: \u307E\u3060\u3042\u308A\u307E\u305B\u3093\uFF08\u8CEA\u554F\u306E API \u306F 501 \u3092\u8FD4\u3057\u307E\u3059\uFF09");
  if (!args2["no-open"]) openBrowser(url);
}
var args = parseArgs(process.argv.slice(2));
var run = typeof args.cleanup === "string" ? cleanup(args.cleanup) : serve(args);
run.catch((e) => {
  console.error(e instanceof Error ? e.stack || e.message : e);
  process.exit(1);
});
