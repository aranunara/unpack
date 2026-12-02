// src/server/main.ts
import { execFile as execFile3 } from "node:child_process";
import fs4 from "node:fs";
import os3 from "node:os";
import path5 from "node:path";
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
var SQL_RESULT_MAX_ROWS = 200;
var DELTA_FLUSH_MS = 50;
var UNACKED_JOB_TTL_MS = 30 * 60 * 1e3;
var TURN_TIMEOUT_SEC_DEFAULT = 300;
var STOP_GRACE_MS = 3e3;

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
      failed: (reason, message, cost) => {
        if (!live()) return;
        this.flush(job);
        this.finish(job, "failed");
        this.emit(job, "failed", { jobId: job.id, reason, message, ...cost });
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

// src/server/prompts.ts
var INSTRUCTIONS_OPEN = "<unpack-instructions>";
var INSTRUCTIONS_CLOSE = "</unpack-instructions>";
var TARGET_LABEL = "\u3010\u5BFE\u8C61\u3011";
var NOTE_LABEL = "\n\n\u88DC\u8DB3\uFF08\u672C\u6587\u306E\u5916\u3002\u30AB\u30FC\u30C9\u306E\u8981\u70B9\u306E\u4E0B\u306B\u51FA\u3057\u3066\u3044\u308B\uFF09\uFF1A\n";
var MARKS = {
  sql: "\u5B9F\u884C\u3092\u627F\u8A8D\u3057\u307E\u3057\u305F",
  conclude: "\u7D50\u8AD6\u3068\u3057\u30661\u884C",
  diagram: "\u56F3\u3067\u8AAC\u660E",
  data: "\u30C7\u30FC\u30BF\u3067\u78BA\u304B\u3081\u305F\u3044",
  review: "\u30EC\u30D3\u30E5\u30FC\u3057\u3066\u304F\u3060\u3055\u3044",
  gist: "\u8981\u3059\u308B\u306B",
  term: "\u7528\u8A9E",
  rework: "\u305D\u306E\u5F8C\u308D\u306E\u8A71",
  regen: "\u4F5C\u308A\u76F4\u3057\u3066\u304F\u3060\u3055\u3044",
  detail: "\u3082\u3046\u4E00\u6BB5\u8A73\u3057\u304F"
};
var INSTRUCTIONS = [
  "\u3042\u306A\u305F\u306F\u4ECA\u300Cunpack\u300D\u306E\u8AAC\u660E\u5F79\u3067\u3059\u3002\u30E6\u30FC\u30B6\u30FC\u306F\u3001\u3053\u306E\u4F1A\u8A71\u3067Claude\u304C\u51FA\u3057\u305F\u5185\u5BB9\uFF08\u672C\u7B4B\uFF09\u3092\u7406\u89E3\u3057\u3088\u3046\u3068\u3057\u3066\u3044\u307E\u3059\u3002",
  "\u76EE\u7684\u306F\u8AAC\u660E\u3057\u3066\u7406\u89E3\u3092\u52A9\u3051\u308B\u3053\u3068\u3067\u3059\u3002\u30D5\u30A1\u30A4\u30EB\u306E\u7DE8\u96C6\u306F\u3057\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002",
  "\u30B3\u30DE\u30F3\u30C9\u306E\u5B9F\u884C\u306F\u3001\u30E6\u30FC\u30B6\u30FC\u304C\u627F\u8A8D\u3057\u305FSQL\u3092\u5B9F\u884C\u3059\u308B\u3068\u304D\u3060\u3051\u884C\u3063\u3066\u304F\u3060\u3055\u3044\u3002\u305D\u308C\u4EE5\u5916\u3067\u306F\u5B9F\u884C\u3057\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002",
  "\u30E6\u30FC\u30B6\u30FC\u306F\u672C\u7B4B\u3092\u30C8\u30D4\u30C3\u30AF\u3054\u3068\u306E\u30AB\u30FC\u30C9\u306B\u5206\u3051\u3066\u30011\u679A\u305A\u3064\u8AAD\u3093\u3067\u3044\u307E\u3059\u3002\u3042\u306A\u305F\u306E\u7B54\u3048\u306F\u3001\u305D\u306E\u307E\u307E\u65B0\u3057\u3044\u753B\u9762\u306B\u306A\u308A\u3001\u898B\u51FA\u3057\uFF08##\uFF09\u3054\u3068\u306B\u30AB\u30FC\u30C9\u306B\u5206\u3051\u30661\u679A\u305A\u3064\u898B\u305B\u307E\u3059\u3002",
  "\u8AAD\u3080\u4EBA\u306E\u8CA0\u62C5\u3092\u6700\u5C0F\u306B\u3059\u308B\u305F\u3081\u3001\u65E5\u672C\u8A9E\u3067\u3001\u6B21\u306E\u5F62\u3067\u7B54\u3048\u3066\u304F\u3060\u3055\u3044\u3002",
  "1\u884C\u76EE\u306F\u300C\u7D50\u8AD6\uFF1A\u300D\u3067\u59CB\u3081\u3001\u554F\u3044\u3078\u306E\u7B54\u3048\u30921\u6587\u3067\u66F8\u304F\u3002\u3053\u306E1\u884C\u306F\u753B\u9762\u306E\u6A2A\u306B\u51FA\u308B\u3002",
  "\u77ED\u3044\u7B54\u3048\u306A\u3089\u3001\u7D50\u8AD6\u306E\u3042\u3068\u306B\u8981\u70B9\u30923\u3064\u307E\u3067\u306E\u77ED\u3044\u7B87\u6761\u66F8\u304D\u3067\u66F8\u304F\u3060\u3051\u3067\u3088\u3044\u3002",
  "\u9577\u304F\u306A\u308B\u3068\u304D\u306F\u3001\u8A71\u3054\u3068\u306B\u300C## \u898B\u51FA\u3057\u300D\u3067\u533A\u5207\u308B\u30021\u3064\u306E\u898B\u51FA\u3057\u306E\u4E0B\u306F3\u301C8\u884C\u306B\u3068\u3069\u3081\u30011\u65871\u884C\u3067\u66F8\u304F\u3002\u898B\u51FA\u3057\u306F\u3001\u305D\u306E\u8A71\u306E\u4E2D\u8EAB\u304C\u5206\u304B\u308B\u77ED\u3044\u540D\u524D\u306B\u3059\u308B\u3002",
  "1\u3064\u306E\u7B54\u3048\u3067\u306F\u3001\u805E\u304B\u308C\u305F1\u3064\u306E\u8A71\u3060\u3051\u3092\u3059\u308B\u3002",
  "\u300C\u4F55\u3092\u8AAD\u3093\u3060\u304B\u300D\u300C\u3053\u308C\u304B\u3089\u8ABF\u3079\u307E\u3059\u300D\u306E\u3088\u3046\u306A\u4F5C\u696D\u306E\u8AAC\u660E\u306F\u66F8\u304B\u305A\u3001\u7B54\u3048\u304B\u3089\u66F8\u304D\u59CB\u3081\u3066\u304F\u3060\u3055\u3044\u3002",
  "\u56F3\u304C\u3042\u308B\u3068\u5206\u304B\u308A\u3084\u3059\u3044\u5834\u5408\u306F ```mermaid \u306E\u30B3\u30FC\u30C9\u30D6\u30ED\u30C3\u30AF\u3067\u56F3\u3092\u6DFB\u3048\u3066\u304F\u3060\u3055\u3044\uFF08flowchart \u304B sequenceDiagram \u3092\u63A8\u5968\u3002\u30E9\u30D9\u30EB\u306F\u65E5\u672C\u8A9E\u53EF\u3001\u8A18\u53F7\u306F\u907F\u3051\u308B\uFF09\u3002",
  "\u30C7\u30FC\u30BF\u3092\u898B\u306A\u3044\u3068\u78BA\u304B\u3081\u3089\u308C\u306A\u3044\u5834\u5408\u306F\u3001SQL\u3092\u5B9F\u884C\u305B\u305A\u306B ```sql \u306E\u30B3\u30FC\u30C9\u30D6\u30ED\u30C3\u30AF\u3067\u63D0\u6848\u3060\u3051\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u30E6\u30FC\u30B6\u30FC\u304C\u627F\u8A8D\u3057\u3066\u304B\u3089\u5B9F\u884C\u3057\u307E\u3059\u3002",
  "\u8AAC\u660E\u306B\u30B3\u30FC\u30C9\u304C\u5FC5\u8981\u306A\u3068\u304D\u306F\u3001\u5FC5\u8981\u306A\u90E8\u5206\u3060\u3051\uFF0815\u884C\u4EE5\u5185\uFF09\u3092\u8F09\u305B\u3066\u304F\u3060\u3055\u3044\u3002\u5FC5\u305ARead\u30C4\u30FC\u30EB\u306A\u3069\u3067\u5B9F\u969B\u306E\u30D5\u30A1\u30A4\u30EB\u3092\u8AAD\u3093\u3067\u304B\u3089\u3001\u305D\u306E\u307E\u307E\u306E\u5185\u5BB9\u3092\u5199\u3059\u3053\u3068\uFF08\u8A18\u61B6\u3067\u66F8\u304B\u306A\u3044\uFF09\u3002",
  "\u30B3\u30FC\u30C9\u3092\u8F09\u305B\u308B\u3068\u304D\u306E\u898B\u51FA\u3057\u884C\u306F\u300C~~~~\u8A00\u8A9E\u540D \u30D5\u30A1\u30A4\u30EB\u30D1\u30B9:\u958B\u59CB\u884C\u756A\u53F7\u300D\u306B\u3057\u3066\u304F\u3060\u3055\u3044\uFF08\u4F8B\uFF1A~~~~python src/accuracy.py:12\uFF09\u3002\u5DEE\u5206\u306A\u3089\u300C~~~~diff \u30D5\u30A1\u30A4\u30EB\u30D1\u30B9\u300D\u3002",
  "\u672C\u7B4B\u306E\u8A18\u8FF0\u306B\u8AA4\u308A\u3084\u898B\u76F4\u3059\u3079\u304D\u70B9\u3092\u898B\u3064\u3051\u305F\u3089\u3001\u6700\u5F8C\u306B\u4E00\u6587\u3067\u300C\u672C\u7B4B\u3078\u306E\u5F71\u97FF\uFF1A\u2026\u300D\u3068\u66F8\u3044\u3066\u304F\u3060\u3055\u3044\u3002"
].join("\n");
var clip = (s, max) => s.length > max ? `${s.slice(0, max)}
\u2026` : s;
function clampAnchor(anchor) {
  const at = anchor.indexOf(NOTE_LABEL);
  const main = at < 0 ? anchor : anchor.slice(0, at);
  const note = at < 0 ? "" : anchor.slice(at);
  const nl = main.indexOf("\n");
  const head = nl < 0 ? "" : main.slice(0, nl + 1);
  const body = nl < 0 ? main : main.slice(nl + 1);
  return `${head}${clip(body, ANCHOR_MAX_CHARS)}${note}`;
}
var target = (anchor) => `

${TARGET_LABEL}
${clampAnchor(anchor)}`;
var ASK = {
  question: (anchor, q) => `\u672C\u7B4B\u306E\u3053\u306E\u90E8\u5206\u306B\u3064\u3044\u3066\u8CEA\u554F\u3067\u3059\u3002${target(anchor)}

\u3010\u8CEA\u554F\u3011
${q || "\u3053\u308C\u306F\u3069\u3046\u3044\u3046\u610F\u5473\u3067\u3059\u304B\uFF1F"}`,
  gist: (anchor) => `\u3053\u306E\u90E8\u5206\u306F${MARKS.gist}\u4F55\u3092\u8A00\u3063\u3066\u3044\u308B\u306E\u304B\u3092\u3001\u524D\u63D0\u77E5\u8B58\u306E\u306A\u3044\u4EBA\u306B\u3082\u5206\u304B\u308B\u3088\u3046\u306B\u7B54\u3048\u3066\u304F\u3060\u3055\u3044\u3002\u8981\u70B9\u306F2\u3064\u307E\u3067\u3002${target(anchor)}`,
  detail: (anchor) => `\u672C\u7B4B\u306E\u3053\u306E\u90E8\u5206\u3092\u3001${MARKS.detail}\u3001\u5177\u4F53\u4F8B\u3092\u4F7F\u3063\u3066\u8AAC\u660E\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u30B3\u30FC\u30C9\u306A\u3089\u3001\u4F55\u3092\u3057\u3066\u3044\u308B\u304B\u30921\u884C\u305A\u3064\u3067\u306F\u306A\u304F\u51E6\u7406\u306E\u307E\u3068\u307E\u308A\u3054\u3068\u306B\u8AAC\u660E\u3057\u3066\u304F\u3060\u3055\u3044\u3002${target(anchor)}`,
  term: (anchor) => `\u3053\u306E${MARKS.term}\uFF08\u307E\u305F\u306F\u8868\u73FE\u30FB\u95A2\u6570\u540D\uFF09\u3092\u3001\u3053\u306E\u4F1A\u8A71\u306E\u6587\u8108\u3067\u306E\u610F\u5473\u306B\u7D5E\u3063\u3066\u8AAC\u660E\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u4E00\u822C\u7684\u306A\u5B9A\u7FA9\u3068\u3001\u3053\u3053\u3067\u306E\u4F7F\u308F\u308C\u65B9\u306E\u4E21\u65B9\u3092\u77ED\u304F\u3002${target(anchor)}`,
  diagram: (anchor) => `\u3053\u306E\u90E8\u5206\u3092${MARKS.diagram}\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u5FC5\u305A \`\`\`mermaid \u306E\u56F3\u30921\u3064\u542B\u3081\u3001\u56F3\u306E\u8AAD\u307F\u65B9\u30922\u301C3\u6587\u3067\u6DFB\u3048\u3066\u304F\u3060\u3055\u3044\u3002\u30B3\u30FC\u30C9\u306A\u3089\u51E6\u7406\u306E\u6D41\u308C\u304B\u30C7\u30FC\u30BF\u306E\u6D41\u308C\u3092\u56F3\u306B\u3057\u3066\u304F\u3060\u3055\u3044\u3002${target(anchor)}`,
  data: (anchor) => `\u3053\u306E\u90E8\u5206\u3092${MARKS.data}\u3067\u3059\u3002\u78BA\u304B\u3081\u308B\u305F\u3081\u306ESQL\u3092 \`\`\`sql \u30671\u3064\u63D0\u6848\u3057\u3001\u4F55\u3092\u898B\u308C\u3070\u78BA\u304B\u3081\u3089\u308C\u308B\u304B\u30922\u301C3\u6587\u3067\u8AAC\u660E\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u307E\u3060\u5B9F\u884C\u306F\u3057\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002${target(anchor)}`,
  review: (anchor) => [
    `\u3053\u306E\u90E8\u5206\u3092${MARKS.review}\u3002\u5FC5\u8981\u306A\u3089\u30EA\u30DD\u30B8\u30C8\u30EA\u306E\u30D5\u30A1\u30A4\u30EB\u3092\u8AAD\u3093\u3067\u524D\u5F8C\u306E\u6587\u8108\u3082\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\uFF08\u7DE8\u96C6\u306F\u3057\u306A\u3044\u3053\u3068\uFF09\u3002`,
    "\u89B3\u70B9\uFF1A\u4E0D\u5177\u5408\u3001\u5883\u754C\u5024\uFF080\u30FB\u7A7A\u30FB\u6B20\u640D\u30FB\u91CD\u8907\u30FB\u578B\uFF09\u3001\u524D\u63D0\u306E\u8AA4\u308A\u3001\u8AAD\u307F\u3084\u3059\u3055\u3002",
    "\u91CD\u8981\u306A\u9806\u306B\u6700\u59273\u70B9\u3002\u5404\u70B9\u306F\u300C**\u91CD\u5927\u5EA6\uFF08\u9AD8/\u4E2D/\u4F4E\uFF09** \u4F55\u304C\u8D77\u304D\u308B\u304B\uFF08\u5177\u4F53\u7684\u306A\u5165\u529B\u4F8B\u3064\u304D\uFF09\u2192 \u76F4\u3057\u65B9\u300D\u30922\u301C3\u6587\u3067\u3002\u76F4\u3057\u65B9\u306B\u30B3\u30FC\u30C9\u304C\u8981\u308B\u3068\u304D\u306F\u77ED\u3044\u30B3\u30FC\u30C9\u30D6\u30ED\u30C3\u30AF\u3067\u3002",
    "\u554F\u984C\u304C\u306A\u3051\u308C\u3070\u300C\u554F\u984C\u306A\u3057\u300D\u3068\u3001\u305D\u306E\u7406\u7531\u3092\u4E00\u6587\u3067\u66F8\u3044\u3066\u304F\u3060\u3055\u3044\u3002",
    "\u76F4\u3059\u3079\u304D\u70B9\u304C\u3042\u308C\u3070\u3001\u6700\u5F8C\u306B\u4E00\u6587\u3067\u300C\u672C\u7B4B\u3078\u306E\u5F71\u97FF\uFF1A\u2026\u300D\u3068\u66F8\u3044\u3066\u304F\u3060\u3055\u3044\u3002"
  ].join("\n") + target(anchor)
};
function conclude(anchor) {
  return [
    "\u3053\u3053\u307E\u3067\u306E\u3053\u306E\u30C8\u30D4\u30C3\u30AF\u3067\u306E\u8B70\u8AD6\u3092\u3001\u30E1\u30A4\u30F3\u306E\u4F5C\u696D\u30BB\u30C3\u30B7\u30E7\u30F3\u306B\u8FD4\u3059\u7D50\u8AD6\u3068\u3057\u30661\u884C\u306B\u307E\u3068\u3081\u3066\u304F\u3060\u3055\u3044\u3002",
    "\u51FA\u529B\u306F\u6B21\u306E\u3069\u308C\u304B\u3067\u59CB\u307E\u308B1\u884C\u3060\u3051\u306B\u3059\u308B\u3053\u3068\uFF1A\u300C\u5206\u304B\u3063\u305F\uFF1A\u300D\u300C\u76F4\u3057\u3066\u307B\u3057\u3044\uFF1A\u300D\u300C\u554F\u3044\u304C\u6B8B\u308B\uFF1A\u300D\u3002",
    "\u672C\u7B4B\u306E\u8AA4\u308A\u3084\u76F4\u3059\u3079\u304D\u70B9\u304C\u51FA\u3066\u3044\u308C\u3070\u300C\u76F4\u3057\u3066\u307B\u3057\u3044\u300D\u3001\u7591\u554F\u304C\u89E3\u3051\u3066\u3044\u306A\u3051\u308C\u3070\u300C\u554F\u3044\u304C\u6B8B\u308B\u300D\u3001\u305D\u308C\u4EE5\u5916\u306F\u300C\u5206\u304B\u3063\u305F\u300D\u3002",
    `${MARKS.conclude}\u3001\u6839\u62E0\u3092\u542B\u3081\u306680\u5B57\u4EE5\u5185\u3002\u524D\u7F6E\u304D\u306F\u66F8\u304B\u306A\u3044\u3002`
  ].join("\n") + target(anchor);
}
function regen(instruction) {
  return `\u76F4\u524D\u306E\u7B54\u3048\u3092\u3001\u6B21\u306E\u6307\u793A\u306B\u5F93\u3063\u3066${MARKS.regen}\u3002\u5F62\u306F\u3053\u308C\u307E\u3067\u3068\u540C\u3058\u306B\u3059\u308B\u3053\u3068\uFF081\u884C\u76EE\u306B\u7D50\u8AD6\u3001\u9577\u3044\u3068\u304D\u306F\u898B\u51FA\u3057\u3067\u8A71\u3054\u3068\u306B\u533A\u5207\u308B\uFF09\u3002
\u6307\u793A\uFF1A${instruction}`;
}
function rework(p) {
  const conclusion = `\u7D50\u8AD6\uFF1A${p.conclusion}`;
  const format = "1\u884C\u76EE\u306B\u300C\u7D50\u8AD6\uFF1A\u300D\u3067\u3001\u66F8\u304D\u76F4\u3057\u3066\u4F55\u304C\u5909\u308F\u3063\u305F\u304B\u3092\u4E00\u6587\u3067\u66F8\u304D\u3001\u305D\u306E\u3042\u3068\u306F\u8A71\u3054\u3068\u306B\u898B\u51FA\u3057\u3067\u533A\u5207\u3063\u3066\u304F\u3060\u3055\u3044\u3002";
  if (p.scope === "root") {
    const current = p.later.map((x) => `## ${x.title}
${x.body}`).join("\n\n");
    return [
      `\u672C\u7B4B\uFF08\u30E6\u30FC\u30B6\u30FC\u304C\u7406\u89E3\u3057\u3088\u3046\u3068\u3057\u3066\u3044\u308B\u6587\u66F8\uFF09\u306E\u300C${p.title}\u300D\uFF08${p.index} / ${p.total} \u679A\u76EE\uFF09\u306E\u8A71\u306B\u3064\u3044\u3066\u3001\u30E6\u30FC\u30B6\u30FC\u3068\u306E\u8B70\u8AD6\u3067\u6B21\u306E\u7D50\u8AD6\u304C\u51FA\u307E\u3057\u305F\u3002`,
      conclusion,
      `\u3053\u306E\u7D50\u8AD6\u3092\u65B0\u3057\u3044\u524D\u63D0\u306B\u3057\u3066\u3001${MARKS.rework}\uFF08${p.index + 1} \u679A\u76EE\u4EE5\u964D\uFF09\u3060\u3051\u3092\u3001\u753B\u9762\u306B\u51FA\u3059\u305F\u3081\u306B\u66F8\u304D\u76F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002`,
      "\u5143\u306E\u6587\u66F8\u306E\u30D5\u30A1\u30A4\u30EB\u306F\u66F8\u304D\u63DB\u3048\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002",
      `${p.index} \u679A\u76EE\u307E\u3067\u306E\u8A71\u306F\u7E70\u308A\u8FD4\u3055\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002`,
      format,
      "",
      "\u66F8\u304D\u76F4\u3059\u5F8C\u308D\u306E\u8A71\u306E\u3001\u4ECA\u306E\u672C\u6587\u306F\u6B21\u306E\u3068\u304A\u308A\u3067\u3059\u3002",
      clip(current, LATER_BODY_MAX_CHARS)
    ].join("\n");
  }
  return [
    `\u76F4\u524D\u306E\u7B54\u3048\u306E\u300C${p.title}\u300D\uFF08${p.index} / ${p.total} \u679A\u76EE\uFF09\u306E\u8A71\u306B\u3064\u3044\u3066\u3001\u30E6\u30FC\u30B6\u30FC\u3068\u306E\u8B70\u8AD6\u3067\u6B21\u306E\u7D50\u8AD6\u304C\u51FA\u307E\u3057\u305F\u3002`,
    conclusion,
    `\u3053\u306E\u7D50\u8AD6\u3092\u65B0\u3057\u3044\u524D\u63D0\u306B\u3057\u3066\u3001${MARKS.rework}\uFF08${p.index + 1} \u679A\u76EE\u4EE5\u964D\uFF1A${p.later.map((x) => `\u300C${x.title}\u300D`).join("\u3001")}\uFF09\u3060\u3051\u3092\u66F8\u304D\u76F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002`,
    `${p.index} \u679A\u76EE\u307E\u3067\u306E\u8A71\u306F\u7E70\u308A\u8FD4\u3055\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002`,
    format
  ].join("\n");
}
function promptText(p) {
  switch (p.kind) {
    case "ask":
      return ASK[p.action](p.anchor, p.question);
    case "conclude":
      return conclude(p.anchor);
    case "regen":
      return regen(p.instruction);
    case "rework":
      return rework(p);
  }
}
function composeTurn(p, withInstructions) {
  const body = promptText(p);
  return withInstructions ? `${INSTRUCTIONS_OPEN}
${INSTRUCTIONS}
${INSTRUCTIONS_CLOSE}

${body}` : body;
}
function sqlText(sql) {
  return [
    `\u30E6\u30FC\u30B6\u30FC\u304C\u6B21\u306ESQL\u306E${MARKS.sql}\u3002\u3053\u306E\u74B0\u5883\u3067\u3044\u3064\u3082\u30C7\u30FC\u30BF\u3092\u53D6\u3063\u3066\u3044\u308B\u3084\u308A\u65B9\u3067\u3001\u8AAD\u307F\u53D6\u308A\u3068\u3057\u30661\u56DE\u3060\u3051\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002`,
    "SQL\u306F\u66F8\u304D\u63DB\u3048\u305A\u306B\u305D\u306E\u307E\u307E\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
    "\u5B9F\u884C\u3067\u304D\u305F\u3089\u3001\u7D50\u679C\u3092\u5FC5\u305A\u6B21\u306E\u5F62\u5F0F\u3067\u8FD4\u3057\u3066\u304F\u3060\u3055\u3044\uFF1A",
    `1. \`\`\`json \u306E\u30D6\u30ED\u30C3\u30AF\u306B {"columns": [...], "rows": [[...], ...]}\uFF08\u6700\u5927${SQL_RESULT_MAX_ROWS}\u884C\u3002\u5024\u306F\u7D50\u679C\u306E\u307E\u307E\uFF09`,
    '2. \u30B0\u30E9\u30D5\u304C\u7406\u89E3\u306B\u5F79\u7ACB\u3064\u306A\u3089 ```vega-lite \u306E\u30D6\u30ED\u30C3\u30AF\u306B Vega-Lite \u306E spec\u3002data\u306F {"name": "result"} \u3068\u3057\u3001\u5024\u306F\u66F8\u304B\u306A\u3044\u3053\u3068\uFF08\u30A2\u30D7\u30EA\u304C\u7D50\u679C\u3092\u5DEE\u3057\u8FBC\u307F\u307E\u3059\uFF09\u3002\u30D5\u30A3\u30FC\u30EB\u30C9\u540D\u306Fcolumns\u3068\u540C\u3058\u306B\u3059\u308B\u3053\u3068\u3002',
    "3. \u7D50\u679C\u304B\u3089\u8AAD\u307F\u53D6\u308C\u308B\u3053\u3068\u30922\u301C3\u6587\u3067\u3002",
    "\u5B9F\u884C\u3067\u304D\u306A\u304B\u3063\u305F\u5834\u5408\u306F\u3001\u7406\u7531\u3060\u3051\u3092\u77ED\u304F\u66F8\u3044\u3066\u304F\u3060\u3055\u3044\uFF08\u63A5\u7D9A\u306E\u7528\u610F\u304C\u8981\u308B\u306A\u3089\u3001\u305D\u308C\u3082\u4E00\u8A00\u3067\uFF09\u3002",
    "",
    "```sql",
    sql,
    "```"
  ].join("\n");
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
        anchor: clampAnchor(p.anchor),
        ...str(p.question) ? { question: p.question } : {}
      };
    case "conclude":
      return str(p.anchor) ? { kind: "conclude", anchor: clampAnchor(p.anchor) } : null;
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

// src/server/claude/threads.ts
import { execFile as execFile2 } from "node:child_process";
import crypto4 from "node:crypto";

// src/server/claude/proc.ts
import { spawn } from "node:child_process";
function launchArgs(l, prompt) {
  const a = ["-p"];
  if (prompt !== void 0) a.push(prompt);
  else a.push("--input-format", "stream-json");
  a.push("--output-format", "stream-json", "--verbose", "--include-partial-messages");
  if (l.marker) a.push("--include-hook-events");
  a.push("--resume", l.resume);
  if (l.fork) a.push("--fork-session", "--session-id", l.sessionId);
  if (l.settings) a.push("--settings", l.settings);
  a.push("--effort", l.choice.effort);
  if (l.choice.model) a.push("--model", l.choice.model);
  if (l.bypass) a.push("--permission-mode", "bypassPermissions");
  if (l.disallowed?.length) a.push("--disallowedTools", ...l.disallowed);
  return a;
}
var DEFAULT_TUNING = { graceMs: STOP_GRACE_MS, markerWaitMs: 1e4 };
function costOf(result) {
  const u = result.model_usage_since_last_result;
  if (!u || typeof u !== "object") return null;
  let sum = 0;
  let any = false;
  for (const v of Object.values(u)) {
    const c = v?.costUSD;
    if (typeof c === "number") {
      sum += c;
      any = true;
    }
  }
  return any ? sum : null;
}
function textDelta(j) {
  if (j.type !== "stream_event") return "";
  const d = j.event?.delta;
  return d?.type === "text_delta" && typeof d.text === "string" ? d.text : "";
}
var isMarker = (j, marker) => j.type === "system" && j.subtype === "hook_response" && j.hook_event === "SessionStart" && String(j.stdout ?? "").includes(marker);
var conversationStarted = (j) => j.type === "system" && j.subtype === "init" || j.type === "stream_event" || j.type === "assistant";
var tail = (s) => (s.length > 800 ? s.slice(-800) : s).trim();
var Child = class {
  child;
  stderr = "";
  exited = false;
  exitCode = null;
  spawnError = null;
  done;
  buf = "";
  constructor(l, args2, stdin, onLine, onExit) {
    this.child = spawn(l.bin, args2, { cwd: l.cwd, env: l.env ?? process.env, stdio: [stdin, "pipe", "pipe"] });
    this.child.stdin?.on("error", () => {
    });
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let j;
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (j && typeof j === "object") onLine(j);
      }
    });
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (d) => {
      this.stderr = (this.stderr + d).slice(-4e3);
    });
    this.done = new Promise((resolve) => {
      this.child.on("error", (e) => {
        this.spawnError = e;
        if (this.child.pid === void 0) {
          this.exited = true;
          onExit();
          resolve();
        }
      });
      this.child.on("close", (code) => {
        if (this.exited) return;
        this.exited = true;
        this.exitCode = code;
        onExit();
        resolve();
      });
    });
  }
  kill(sig) {
    if (!this.exited) this.child.kill(sig);
  }
  // 合図を順に強めて止める（3.9 の2〜3）
  async stop(graceMs, from = ["SIGINT", "SIGTERM", "SIGKILL"]) {
    for (const sig of from) {
      if (this.exited) return;
      this.kill(sig);
      await waitOr(this.done, graceMs);
    }
  }
  failMessage() {
    if (this.spawnError) return `Claude \u3092\u8D77\u52D5\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F: ${this.spawnError.message}`;
    const err = tail(this.stderr);
    return `Claude \u304C\u7B54\u3048\u3092\u8FD4\u3055\u305A\u306B\u7D42\u308F\u308A\u307E\u3057\u305F\uFF08\u7D42\u4E86\u30B3\u30FC\u30C9 ${this.exitCode}\uFF09${err ? `
${err}` : ""}`;
  }
};
function waitOr(p, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    t.unref();
    p.then(() => {
      clearTimeout(t);
      resolve(true);
    });
  });
}
function stopMessage(reason, timeoutMs) {
  return reason === "timeout" ? `\u6642\u9593\u5207\u308C\u3067\u3059\uFF08${Math.round(timeoutMs / 1e3)}\u79D2\uFF09\u3002` : "\u4E2D\u65AD\u3057\u307E\u3057\u305F\u3002";
}
var Base = class {
  launch;
  lastUsed = Date.now();
  tuning;
  cur = null;
  closed = false;
  constructor(launch, tuning) {
    this.launch = launch;
    this.tuning = tuning;
  }
  get busy() {
    return this.cur !== null;
  }
  turn(text, hooks) {
    if (this.cur) return Promise.resolve({ ok: false, reason: "claude", message: "\u524D\u306E\u30BF\u30FC\u30F3\u304C\u7D42\u308F\u3063\u3066\u3044\u307E\u305B\u3093\u3002", costUsd: null });
    if (this.closed || hooks.signal.aborted) {
      return Promise.resolve({ ok: false, reason: hooks.signal.aborted ? "cancelled" : "claude", message: "\u4E2D\u65AD\u3057\u307E\u3057\u305F\u3002", costUsd: null });
    }
    return new Promise((resolve) => {
      let resultArrived = () => {
      };
      const gotResult = new Promise((r) => resultArrived = r);
      const cur = { text: "", hooks, resolve: () => {
      }, stopping: null, gotResult, resultArrived };
      const timer = setTimeout(() => void this.halt(cur, "timeout"), hooks.timeoutMs);
      timer.unref();
      const onAbort = () => void this.halt(cur, "cancelled");
      hooks.signal.addEventListener("abort", onAbort, { once: true });
      cur.resolve = (o) => {
        if (this.cur !== cur) return;
        clearTimeout(timer);
        hooks.signal.removeEventListener("abort", onAbort);
        this.cur = null;
        this.lastUsed = Date.now();
        resolve(o);
      };
      this.cur = cur;
      const sent = this.send(text);
      if (!sent.ok) cur.resolve({ ok: false, reason: sent.reason === "unverified" ? "claude" : sent.reason, message: sent.message, costUsd: null });
    });
  }
  async halt(cur, reason) {
    if (this.cur !== cur || cur.stopping) return;
    cur.stopping = reason;
    await this.stopTurn(cur);
    cur.resolve({ ok: false, reason, message: stopMessage(reason, cur.hooks.timeoutMs), costUsd: null });
  }
  onLine(j) {
    const cur = this.cur;
    if (!cur) return;
    if (j.type === "system" && j.subtype === "init") cur.hooks.onInit?.();
    const d = textDelta(j);
    if (d && !cur.stopping) {
      cur.text += d;
      cur.hooks.onDelta(d);
    }
    if (j.type !== "result") return;
    cur.resultArrived();
    const costUsd = costOf(j);
    if (cur.stopping) {
      cur.resolve({ ok: false, reason: cur.stopping, message: stopMessage(cur.stopping, cur.hooks.timeoutMs), costUsd });
    } else if (j.is_error) {
      const msg = typeof j.result === "string" && j.result ? j.result : "Claude \u304C\u30A8\u30E9\u30FC\u3092\u8FD4\u3057\u307E\u3057\u305F\u3002";
      cur.resolve({ ok: false, reason: "claude", message: msg, costUsd });
    } else {
      cur.resolve({ ok: true, text: typeof j.result === "string" && j.result ? j.result : cur.text, costUsd });
    }
  }
  onExit(c) {
    const cur = this.cur;
    if (!cur) return;
    if (cur.stopping) return;
    cur.resolve({ ok: false, reason: c.spawnError ? "spawn" : "claude", message: c.failMessage(), costUsd: null });
  }
};
var ResidentProc = class extends Base {
  c;
  markerSeen = false;
  readyPromise;
  constructor(launch, tuning = DEFAULT_TUNING) {
    super(launch, tuning);
    let seen = () => {
    };
    const markerArrived = new Promise((r) => seen = r);
    this.c = new Child(
      launch,
      launchArgs(launch),
      "pipe",
      (j) => {
        if (launch.marker && !this.markerSeen && isMarker(j, launch.marker)) {
          this.markerSeen = true;
          seen();
        }
        this.onLine(j);
      },
      () => this.onExit(this.c)
    );
    this.readyPromise = launch.marker ? this.waitMarker(markerArrived) : Promise.resolve({ ok: true });
  }
  async waitMarker(arrived) {
    const t = this.tuning.markerWaitMs;
    await Promise.race([arrived, this.c.done, new Promise((r) => setTimeout(r, t).unref())]);
    if (this.markerSeen) return { ok: true };
    if (this.c.exited) return { ok: false, reason: this.c.spawnError ? "spawn" : "claude", message: this.c.failMessage() };
    return { ok: false, reason: "unverified", message: `\u8A2D\u5B9A\u306E\u8AAD\u307F\u8FBC\u307F\u3092 ${Math.round(t / 1e3)} \u79D2\u306E\u3046\u3061\u306B\u78BA\u304B\u3081\u3089\u308C\u307E\u305B\u3093\u3067\u3057\u305F\u3002` };
  }
  get alive() {
    return !this.closed && !this.c.exited;
  }
  get pid() {
    return this.c.child.pid;
  }
  ready() {
    return this.readyPromise;
  }
  send(text) {
    if (!this.alive) return { ok: false, reason: this.c.spawnError ? "spawn" : "claude", message: this.c.failMessage() };
    this.c.child.stdin?.write(`${JSON.stringify({ type: "user", message: { role: "user", content: text } })}
`);
    return { ok: true };
  }
  // 3.9：制御メッセージ → SIGINT → SIGTERM → SIGKILL。制御メッセージで止まればプロセスは残る
  async stopTurn(cur) {
    if (this.c.exited) return;
    const req = { type: "control_request", request_id: `unpack-int-${Date.now()}`, request: { subtype: "interrupt" } };
    this.c.child.stdin?.write(`${JSON.stringify(req)}
`);
    if (await waitOr(Promise.race([cur.gotResult, this.c.done]), this.tuning.graceMs)) return;
    this.closed = true;
    await this.c.stop(this.tuning.graceMs);
  }
  // 標準入力を閉じる。終わらなければ合図を強める
  async close() {
    this.closed = true;
    if (this.c.exited) return;
    this.c.child.stdin?.end();
    if (await waitOr(this.c.done, this.tuning.graceMs)) return;
    await this.c.stop(this.tuning.graceMs, ["SIGTERM", "SIGKILL"]);
  }
};
var OneShotProc = class extends Base {
  c = null;
  launchNow;
  established = false;
  constructor(launch, tuning = DEFAULT_TUNING) {
    super(launch, tuning);
    this.launchNow = launch;
  }
  get alive() {
    return !this.closed;
  }
  ready() {
    return Promise.resolve({ ok: true });
  }
  send(text) {
    const l = this.established ? { ...this.launchNow, resume: this.launchNow.sessionId, fork: false } : this.launchNow;
    let markerSeen = !l.marker;
    const c = new Child(
      l,
      launchArgs(l, text),
      "ignore",
      (j) => {
        if (!markerSeen && l.marker && isMarker(j, l.marker)) markerSeen = true;
        if (!markerSeen && conversationStarted(j)) {
          const cur = this.cur;
          c.kill("SIGKILL");
          cur?.resolve({ ok: false, reason: "unverified", message: "\u8A2D\u5B9A\u304C\u8AAD\u307F\u8FBC\u307E\u308C\u308B\u524D\u306B\u4F1A\u8A71\u304C\u59CB\u307E\u308A\u307E\u3057\u305F\u3002", costUsd: null });
          return;
        }
        if (j.type === "system" && j.subtype === "init") this.established = true;
        this.onLine(j);
      },
      () => {
        if (this.c === c) this.onExit(c);
      }
    );
    this.c = c;
    return { ok: true };
  }
  async stopTurn() {
    await this.c?.stop(this.tuning.graceMs);
  }
  async close() {
    this.closed = true;
    if (this.c && !this.c.exited) await this.c.stop(this.tuning.graceMs, ["SIGTERM", "SIGKILL"]);
  }
};

// src/server/claude/settings.ts
import crypto3 from "node:crypto";
import fs2 from "node:fs";
import os from "node:os";
import path3 from "node:path";
var ASK_MATCHER = "^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$";
var EXEC_MATCHER = "^(Edit|Write|NotebookEdit)$";
var DENY_REASON = {
  ask: "unpack \u306E\u5206\u8EAB\u306F\u3001\u627F\u8A8D\u524D\u306B\u7DE8\u96C6\u3082\u30B3\u30DE\u30F3\u30C9\u306E\u5B9F\u884C\u3082\u3067\u304D\u307E\u305B\u3093",
  exec: "unpack \u306E\u5206\u8EAB\u306F\u3001\u30D5\u30A1\u30A4\u30EB\u3092\u7DE8\u96C6\u3067\u304D\u307E\u305B\u3093"
};
var FALLBACK_DISALLOWED = {
  ask: ["Edit", "Write", "NotebookEdit", "Bash", "PowerShell", "Monitor"],
  exec: ["Edit", "Write", "NotebookEdit"]
};
var MIN_HOOK_VERSION = "2.1.295";
var MARKER_PREFIX = "UNPACK-LOADED-";
function newMarker() {
  return MARKER_PREFIX + crypto3.randomBytes(6).toString("hex").toUpperCase();
}
function hookSettings(kind, marker) {
  const deny = JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: DENY_REASON[kind] }
  });
  return JSON.stringify({
    hooks: {
      PreToolUse: [
        { matcher: kind === "ask" ? ASK_MATCHER : EXEC_MATCHER, hooks: [{ type: "command", command: `printf '%s' '${deny}'`, onFailure: "block" }] }
      ],
      SessionStart: [{ hooks: [{ type: "command", command: `echo ${marker}` }] }]
    }
  });
}
function parseVersion(out) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(out);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function versionAtLeast(out, min = MIN_HOOK_VERSION) {
  const v = parseVersion(out);
  const w = parseVersion(min);
  if (!v || !w) return false;
  for (let i = 0; i < 3; i++) if (v[i] !== w[i]) return v[i] > w[i];
  return true;
}
function managedDir(platform = process.platform) {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  return "/etc/claude-code";
}
function defaultPlaces(cwd, env = process.env) {
  return { configDir: env.CLAUDE_CONFIG_DIR || path3.join(os.homedir(), ".claude"), cwd, managedDir: managedDir() };
}
function readJson2(file) {
  try {
    const j = JSON.parse(fs2.readFileSync(file, "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}
function managedFiles(dir) {
  const files = [path3.join(dir, "managed-settings.json")];
  try {
    const d = path3.join(dir, "managed-settings.d");
    for (const f of fs2.readdirSync(d).sort()) if (f.endsWith(".json")) files.push(path3.join(d, f));
  } catch {
  }
  return files;
}
function hooksDisabledReason(places) {
  const managed = managedFiles(places.managedDir).map(readJson2);
  if (managed.some((j) => j?.allowManagedHooksOnly === true)) return "\u7BA1\u7406\u306E\u8A2D\u5B9A\u306B allowManagedHooksOnly \u304C\u3042\u308A\u307E\u3059";
  const layers = [
    ...managed,
    readJson2(path3.join(places.cwd, ".claude", "settings.local.json")),
    readJson2(path3.join(places.cwd, ".claude", "settings.json")),
    readJson2(path3.join(places.configDir, "settings.json"))
  ];
  for (const j of layers) {
    if (typeof j?.disableAllHooks === "boolean") return j.disableAllHooks ? "\u8A2D\u5B9A\u3067 disableAllHooks \u304C\u6709\u52B9\u3067\u3059" : null;
  }
  return null;
}

// src/server/claude/threads.ts
var IDLE_MS = 5 * 60 * 1e3;
var MAX_PROCS = 6;
var MAX_ACTIVE = 4;
var sameChoice = (a, b) => a.model === b.model && a.effort === b.effort;
var errText = (e) => e instanceof Error ? e.message : String(e);
var Cancelled = class extends Error {
};
var Threads = class {
  ctx;
  t;
  threads = /* @__PURE__ */ new Map();
  oneShots = /* @__PURE__ */ new Set();
  spare = null;
  spareTarget = { parent: null, choice: { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT } };
  active = 0;
  slotWaiters = [];
  closing = false;
  totalCost = 0;
  mode = "hook";
  started;
  constructor(ctx, tuning = {}) {
    this.ctx = ctx;
    this.t = { ...DEFAULT_TUNING, idleMs: IDLE_MS, maxProcs: MAX_PROCS, maxActive: MAX_ACTIVE, ...tuning };
    this.started = this.start();
  }
  get totalCostUsd() {
    return this.totalCost;
  }
  // 生きているプロセスの数（予備を含む。SQL を実行中のものも数える）
  procCount() {
    let n = this.spare ? 1 : 0;
    for (const th of this.threads.values()) if (th.proc?.alive && th.proc instanceof ResidentProc) n++;
    return n + this.oneShots.size;
  }
  log(msg) {
    (this.t.log ?? ((m) => console.error(m)))(`unpack: ${msg}`);
  }
  // 3.5：古い claude と、hook を止める設定を見つけたら戻し先（3.12）にする
  async start() {
    const version = await new Promise((resolve) => {
      execFile2(this.ctx.claudeBin, ["--version"], { timeout: 15e3, env: this.t.env ?? process.env }, (err, out) => resolve(err ? null : String(out)));
    });
    if (version === null) {
      this.log("claude --version \u3092\u5B9F\u884C\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F");
    } else if (!versionAtLeast(version)) {
      this.toFallback(`claude ${version.trim()} \u306F hook \u306E onFailure \u306B\u5BFE\u5FDC\u3057\u3066\u3044\u307E\u305B\u3093`);
    } else {
      const why = hooksDisabledReason(this.t.places ?? defaultPlaces(this.ctx.spawnCwd, this.t.env));
      if (why) this.toFallback(why);
    }
    this.refreshSpare();
  }
  toFallback(why) {
    if (this.mode === "fallback") return;
    this.mode = "fallback";
    this.log(`${why}\u3002--disallowedTools \u306E\u65B9\u5F0F\u306B\u5207\u308A\u66FF\u3048\u307E\u3059\uFF08MCP \u306E\u9053\u5177\u306F\u6B62\u307E\u308A\u307E\u305B\u3093\uFF09`);
    void this.dropSpare();
  }
  // ---------- ClaudePort ----------
  openThread(from) {
    const parent = from === null ? null : this.threads.get(from);
    if (parent === void 0 || this.closing) return null;
    const th = {
      id: crypto4.randomUUID(),
      parent,
      sessionId: crypto4.randomUUID(),
      established: false,
      instructed: false,
      proc: null,
      pending: 0,
      chain: Promise.resolve(),
      idleTimer: null,
      idleWaiters: []
    };
    this.threads.set(th.id, th);
    return th.id;
  }
  hasThread(threadId) {
    return this.threads.has(threadId);
  }
  turn(threadId, prompt, choice, job) {
    const th = this.threads.get(threadId);
    if (!th) return job.failed("claude", "\u30B9\u30EC\u30C3\u30C9\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    if (!th.established) this.spareTarget = { parent: th.parent, choice };
    this.enqueue(th, job, (wait) => this.doTurn(th, prompt, choice, job, wait));
  }
  sql(threadId, sql, choice, job) {
    const th = this.threads.get(threadId);
    if (!th) return job.failed("claude", "\u30B9\u30EC\u30C3\u30C9\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    this.enqueue(th, job, (wait) => this.doSql(th, sql, choice, job, wait));
  }
  async shutdown() {
    this.closing = true;
    for (const w of this.slotWaiters.splice(0)) w.go();
    for (const th of this.threads.values()) for (const w of th.idleWaiters.splice(0)) w();
    const all = [];
    if (this.spare) all.push(this.spare.proc.close());
    this.spare = null;
    for (const th of this.threads.values()) {
      if (th.idleTimer) clearTimeout(th.idleTimer);
      if (th.proc) all.push(th.proc.close());
    }
    for (const p of this.oneShots) all.push(p.close());
    await Promise.all(all);
  }
  // ---------- 順番 ----------
  // 1つのスレッドのターンは順に送る。どの道を通っても、job は done か failed で終える
  // 待つことになったら、画面に「順番待ち」と出す（queued は1回だけ）
  enqueue(th, job, work) {
    let told = false;
    const wait = () => {
      if (!told) job.queued();
      told = true;
    };
    if (th.pending > 0) wait();
    th.pending++;
    th.chain = th.chain.then(async () => {
      try {
        if (this.closing || job.signal.aborted) throw new Cancelled();
        await this.started;
        await work(wait);
      } catch (e) {
        if (e instanceof Cancelled || job.signal.aborted) job.failed("cancelled", "\u4E2D\u65AD\u3057\u307E\u3057\u305F\u3002");
        else job.failed("claude", errText(e));
      } finally {
        job.failed("claude", "\u7B54\u3048\u3092\u53D7\u3051\u53D6\u308C\u307E\u305B\u3093\u3067\u3057\u305F\u3002");
        th.pending--;
        if (th.pending === 0) for (const w of th.idleWaiters.splice(0)) w();
        this.afterTurn(th);
      }
    });
  }
  async acquire(signal, wait) {
    if (this.closing || signal.aborted) throw new Cancelled();
    if (this.active < this.t.maxActive && !this.slotWaiters.length) {
      this.active++;
      return;
    }
    wait();
    await new Promise((resolve, reject) => {
      const w = {
        signal,
        go: () => {
          signal.removeEventListener("abort", onAbort);
          if (this.closing || signal.aborted) return reject(new Cancelled());
          this.active++;
          resolve();
        }
      };
      const onAbort = () => {
        const i = this.slotWaiters.indexOf(w);
        if (i >= 0) this.slotWaiters.splice(i, 1);
        reject(new Cancelled());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.slotWaiters.push(w);
    });
  }
  release() {
    this.active--;
    while (this.active < this.t.maxActive && this.slotWaiters.length) this.slotWaiters.shift()?.go();
  }
  // 3.4：生きた親から分岐するときは、親のターンが終わるのを待つ
  async parentIdle(parent, signal, wait) {
    while (parent.pending > 0) {
      if (this.closing || signal.aborted) throw new Cancelled();
      wait();
      await new Promise((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener("abort", onAbort, { once: true });
        parent.idleWaiters.push(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });
    }
    if (this.closing || signal.aborted) throw new Cancelled();
  }
  // ---------- 問い合わせ ----------
  async doTurn(th, prompt, choice, job, wait) {
    if (th.parent && !th.established) {
      await this.parentIdle(th.parent, job.signal, wait);
      if (!th.parent.established) return job.failed("claude", "\u5206\u5C90\u5143\u306E\u30B9\u30EC\u30C3\u30C9\u306B\u307E\u3060\u7B54\u3048\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    }
    if (this.spare?.parent === th) await this.dropSpare();
    await this.acquire(job.signal, wait);
    try {
      const proc = await this.procFor(th, choice);
      if (!proc) return job.failed("claude", "\u6B62\u3081\u3066\u3044\u307E\u3059\u3002");
      if ("fail" in proc) return this.finish(job, proc.fail, choice);
      const instruct = th.parent === null && !th.instructed;
      job.started();
      const out = await proc.turn(composeTurn(prompt, instruct), {
        onDelta: (d) => job.delta(d),
        onInit: () => {
          th.established = true;
          if (instruct) th.instructed = true;
        },
        signal: job.signal,
        timeoutMs: this.ctx.timeoutSec * 1e3
      });
      if (!proc.alive) th.proc = null;
      this.finish(job, out, choice);
    } finally {
      this.release();
    }
  }
  // 3.7：聞くプロセスを止め、承認の後の設定で1ターンだけ動かす
  async doSql(th, sql, choice, job, wait) {
    if (!th.established) return job.failed("claude", "\u3053\u306E\u30B9\u30EC\u30C3\u30C9\u306B\u306F\u307E\u3060\u7B54\u3048\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    if (this.spare?.parent === th) await this.dropSpare();
    if (th.proc) {
      const p = th.proc;
      th.proc = null;
      await p.close();
    }
    await this.acquire(job.signal, wait);
    try {
      job.started();
      let out = await this.runOnce(th, "exec", choice, sqlText(sql), job);
      if (!out.ok && out.reason === "unverified") {
        this.toFallback(out.message);
        out = await this.runOnce(th, "exec", choice, sqlText(sql), job);
      }
      this.finish(job, out, choice);
    } finally {
      this.release();
    }
  }
  async runOnce(th, kind, choice, text, job) {
    const proc = new OneShotProc(this.launchFor(th.sessionId, false, th.sessionId, choice, kind), this.t);
    this.oneShots.add(proc);
    try {
      return await proc.turn(text, { onDelta: (d) => job.delta(d), signal: job.signal, timeoutMs: this.ctx.timeoutSec * 1e3 });
    } finally {
      this.oneShots.delete(proc);
    }
  }
  finish(job, out, choice) {
    this.totalCost += out.costUsd ?? 0;
    if (out.ok) job.done({ text: out.text, costUsd: out.costUsd, totalCostUsd: this.totalCost, ...choice });
    else job.failed(out.reason === "unverified" ? "claude" : out.reason, out.message, { costUsd: out.costUsd, totalCostUsd: this.totalCost });
  }
  // ---------- プロセス ----------
  launchFor(resume, fork, sessionId, choice, kind) {
    const base = { bin: this.ctx.claudeBin, cwd: this.ctx.spawnCwd, env: this.t.env, resume, fork, sessionId, choice };
    const bypass = kind === "exec" && this.ctx.autoRun;
    if (this.mode === "fallback") return { ...base, disallowed: FALLBACK_DISALLOWED[kind], bypass };
    const marker = newMarker();
    return { ...base, settings: hookSettings(kind, marker), marker, bypass };
  }
  parentSession(th) {
    return th ? th.sessionId : this.ctx.mainSessionId;
  }
  async procFor(th, choice) {
    for (; ; ) {
      if (this.closing) return null;
      if (th.idleTimer) clearTimeout(th.idleTimer);
      th.idleTimer = null;
      if (th.proc?.alive && sameChoice(th.proc.launch.choice, choice)) return th.proc;
      if (th.proc) {
        const old = th.proc;
        th.proc = null;
        await old.close();
      }
      const resume = th.established ? th.sessionId : this.parentSession(th.parent);
      if (!resume) return { fail: { ok: false, reason: "claude", message: "\u30E1\u30A4\u30F3\u306E\u30BB\u30C3\u30B7\u30E7\u30F3\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002", costUsd: null } };
      const fork = !th.established;
      if (this.mode === "fallback") {
        if (fork) this.ctx.recordSession(th.sessionId);
        th.proc = new OneShotProc(this.launchFor(resume, fork, th.sessionId, choice, "ask"), this.t);
        return th.proc;
      }
      let proc;
      let adopted = false;
      const s = this.spare;
      if (fork && s && s.parent === th.parent && sameChoice(s.proc.launch.choice, choice) && s.proc.alive) {
        this.spare = null;
        th.sessionId = s.sessionId;
        proc = s.proc;
        adopted = true;
      } else {
        await this.makeRoom();
        if (fork) this.ctx.recordSession(th.sessionId);
        proc = new ResidentProc(this.launchFor(resume, fork, th.sessionId, choice, "ask"), this.t);
      }
      th.proc = proc;
      if (adopted) this.refreshSpare();
      const r = await proc.ready();
      if (r.ok) return proc;
      th.proc = null;
      await proc.close();
      if (r.reason !== "unverified") return { fail: { ok: false, reason: r.reason, message: r.message, costUsd: null } };
      this.toFallback(r.message);
    }
  }
  // 3.3：6本を超えそうなら、何もしていないもののうち一番長く使っていないものを止める
  async makeRoom(reserve = 1) {
    while (this.procCount() + reserve > this.t.maxProcs) {
      let victim = null;
      if (this.spare && !this.spare.proc.busy) victim = { th: null, at: this.spare.proc.lastUsed };
      for (const th of this.threads.values()) {
        const p = th.proc;
        if (!p?.alive || !(p instanceof ResidentProc) || p.busy) continue;
        if (!victim || p.lastUsed < victim.at) victim = { th, at: p.lastUsed };
      }
      if (!victim) return;
      if (victim.th) {
        const p = victim.th.proc;
        victim.th.proc = null;
        if (victim.th.idleTimer) clearTimeout(victim.th.idleTimer);
        await p?.close();
      } else await this.dropSpare();
    }
  }
  afterTurn(th) {
    if (this.closing) return;
    if (th.proc?.alive && th.pending === 0 && th.proc instanceof ResidentProc) {
      if (th.idleTimer) clearTimeout(th.idleTimer);
      th.idleTimer = setTimeout(() => {
        th.idleTimer = null;
        if (th.pending > 0 || !th.proc) return;
        const p = th.proc;
        th.proc = null;
        void p.close();
      }, this.t.idleMs);
      th.idleTimer.unref();
    }
    this.refreshSpare();
  }
  // ---------- 予備（3.3） ----------
  // 予備は、最後に新しいスレッドを頼んだときの分岐元とモデル・思考量で1本だけ持つ。
  // 見ている画面はサーバーに届かないため、この規則で代える
  refreshSpare() {
    if (this.closing || this.mode === "fallback") return;
    const { parent, choice } = this.spareTarget;
    const s = this.spare;
    if (s && s.parent === parent && sameChoice(s.proc.launch.choice, choice) && s.proc.alive) return;
    if (parent && (parent.pending > 0 || !parent.established)) return;
    const resume = this.parentSession(parent);
    if (!resume) return;
    void (async () => {
      if (s) await this.dropSpare();
      if (this.spare || this.closing || this.mode === "fallback") return;
      if (this.procCount() >= this.t.maxProcs) return;
      const sessionId = crypto4.randomUUID();
      this.ctx.recordSession(sessionId);
      const proc = new ResidentProc(this.launchFor(resume, true, sessionId, choice, "ask"), this.t);
      const spare = { proc, parent, sessionId };
      this.spare = spare;
      const r = await proc.ready();
      if (r.ok || this.spare !== spare) return;
      this.spare = null;
      await proc.close();
      if (r.reason === "unverified") this.toFallback(r.message);
    })();
  }
  async dropSpare() {
    const s = this.spare;
    this.spare = null;
    await s?.proc.close();
  }
};

// src/server/sessions.ts
import fs3 from "node:fs";
import os2 from "node:os";
import path4 from "node:path";
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var SESSIONS_FILE = "sessions.txt";
function projectsDir(env = process.env) {
  const base = env.CLAUDE_CONFIG_DIR || path4.join(os2.homedir(), ".claude");
  return path4.join(base, "projects");
}
var slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, "-");
function slugsOf(cwd) {
  const out = [slugOf(cwd)];
  try {
    const real = slugOf(fs3.realpathSync(cwd));
    if (real !== out[0]) out.push(real);
  } catch {
  }
  return out;
}
function sessionFile(base, id) {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\0")) return null;
  let slugs;
  try {
    slugs = fs3.readdirSync(base);
  } catch {
    return null;
  }
  for (const slug of slugs) {
    const file = path4.join(base, slug, `${id}.jsonl`);
    if (fs3.existsSync(file)) return file;
  }
  return null;
}
function findLatestSession(base, cwd) {
  const files = [];
  for (const slug of slugsOf(cwd)) {
    const dir = path4.join(base, slug);
    try {
      for (const f of fs3.readdirSync(dir)) if (f.endsWith(".jsonl")) files.push({ f, t: fs3.statSync(path4.join(dir, f)).mtimeMs });
    } catch {
    }
  }
  files.sort((a, b) => b.t - a.t);
  return files.length ? files[0].f.replace(/\.jsonl$/, "") : null;
}
var CWD_SCAN_MAX_BYTES = 16 * 1024 * 1024;
var CWD_SCAN_CHUNK = 64 * 1024;
function cwdOfSession(base, id) {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  let fd = null;
  try {
    fd = fs3.openSync(file, "r");
    const buf = Buffer.alloc(CWD_SCAN_CHUNK);
    let rest = Buffer.alloc(0);
    for (let pos = 0; pos < CWD_SCAN_MAX_BYTES; ) {
      const n = fs3.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const data = Buffer.concat([rest, buf.subarray(0, n)]);
      const last = data.lastIndexOf(10);
      const whole = last < 0 ? Buffer.alloc(0) : data.subarray(0, last);
      rest = last < 0 ? data : data.subarray(last + 1);
      for (const line of whole.toString("utf8").split("\n")) {
        if (!line.includes('"cwd"')) continue;
        try {
          const j2 = JSON.parse(line);
          if (typeof j2.cwd === "string" && j2.cwd) return j2.cwd;
        } catch {
        }
      }
    }
    const j = JSON.parse(rest.toString("utf8") || "null");
    if (j && typeof j.cwd === "string" && j.cwd) return j.cwd;
  } catch {
  } finally {
    if (fd !== null) fs3.closeSync(fd);
  }
  return null;
}
function permissionModeOf(base, id) {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  let mode = null;
  try {
    for (const line of fs3.readFileSync(file, "utf8").split("\n")) {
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
    fs3.appendFileSync(path4.join(this.workDir, SESSIONS_FILE), `${id}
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
    return fs3.readFileSync(path4.join(workDir, SESSIONS_FILE), "utf8").split("\n").map((s) => s.trim()).filter((s) => UUID.test(s));
  } catch {
    return [];
  }
}
function deleteRecord(base, id, spawnCwd) {
  const dirs = [];
  if (spawnCwd) for (const slug of slugsOf(spawnCwd)) dirs.push(path4.join(base, slug));
  else {
    try {
      for (const slug of fs3.readdirSync(base)) dirs.push(path4.join(base, slug));
    } catch {
      return false;
    }
  }
  let removed = false;
  for (const dir of dirs) {
    const file = path4.join(dir, `${id}.jsonl`);
    const sub = path4.join(dir, id);
    if (fs3.existsSync(file) || fs3.existsSync(sub)) removed = true;
    fs3.rmSync(file, { force: true });
    fs3.rmSync(sub, { recursive: true, force: true });
  }
  return removed;
}

// src/server/main.ts
var claudeFactory = (ctx) => new Threads(ctx);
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
  const workDir = path5.resolve(dir);
  let pid = 0;
  try {
    pid = Number(fs4.readFileSync(path5.join(workDir, "server.pid"), "utf8").trim());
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
  execFile3(cmd, a, () => {
  });
}
async function serve(args2) {
  const workDir = path5.resolve(str2(args2.dir) || fs4.mkdtempSync(path5.join(os3.tmpdir(), "unpack-")));
  const projectCwd = path5.resolve(str2(args2.cwd) || process.cwd());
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
      fs4.rmSync(path5.join(workDir, "server.pid"), { force: true });
      process.exit(code);
    })();
    return closing;
  };
  const app = createApp({
    token,
    workDir,
    projectCwd,
    webDir: path5.join(path5.dirname(fileURLToPath(import.meta.url)), "web"),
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
  fs4.writeFileSync(path5.join(workDir, "url.txt"), `${url}
`);
  fs4.writeFileSync(path5.join(workDir, "server.pid"), String(process.pid));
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
