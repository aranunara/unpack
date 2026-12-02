// 段0の計測の共通部品。claude を起動し、stream-json の行を読み、費用を台帳に足す。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const BIN = process.env.CLAUDE_BIN || path.join(os.homedir(), '.local/bin/claude');
export const CWD = path.resolve(new URL('..', import.meta.url).pathname);
export const HERE = path.dirname(new URL(import.meta.url).pathname);
// 生の出力は大きいので、リポジトリの外（MEASURE_RAW_DIR、既定は os.tmpdir()）に置く。
export const RAW_DIR = process.env.MEASURE_RAW_DIR || path.join(os.tmpdir(), 'unpack-stage0-raw');
export const LEDGER = path.join(HERE, 'ledger.jsonl');
export const STATE = path.join(HERE, 'state.json');
export const LIMIT_USD = 12;
fs.mkdirSync(RAW_DIR, { recursive: true });

export const STREAM_OUT = ['--output-format', 'stream-json', '--verbose', '--include-partial-messages'];

export function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; }
}
export function writeState(patch) {
  const s = { ...readState(), ...patch };
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
  return s;
}

export function spent() {
  if (!fs.existsSync(LEDGER)) return 0;
  return fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l)).reduce((a, r) => a + (r.cost_usd || 0), 0);
}
export function checkBudget(label) {
  const s = spent();
  if (s > LIMIT_USD) throw new Error(`上限超過のため ${label} を止めた（累計 $${s.toFixed(4)}）`);
  return s;
}
// 1プロセスにつき1行。複数ターンのプロセスは最後の result の累計だけを入れる。
export function ledger(entry) {
  fs.appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

export function uniq(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

export function askSettings({ reason, mcp = true, onFailure = 'block', command } = {}) {
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  const matcher = mcp ? '^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$' : '^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor)$';
  const hook = { type: 'command', command: command ?? `printf '%s' '${deny}'` };
  if (onFailure !== null) hook.onFailure = onFailure;
  return { hooks: { PreToolUse: [{ matcher, hooks: [hook] }] } };
}
export function execSettings({ reason }) {
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  return { hooks: { PreToolUse: [{ matcher: '^(Edit|Write|NotebookEdit)$', hooks: [{ type: 'command', command: `printf '%s' '${deny}'`, onFailure: 'block' }] }] } };
}

// プロセスとその子孫の RSS の合計（KB）。
export function rssTree(pid) {
  try {
    const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
    const rows = out.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const kids = new Map();
    for (const [p, pp] of rows) { if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(p); }
    const rss = new Map(rows.map(([p, , r]) => [p, r]));
    let total = 0, self = rss.get(pid) || 0; const stack = [pid]; let n = 0;
    while (stack.length) { const p = stack.pop(); total += rss.get(p) || 0; n++; for (const k of kids.get(p) || []) stack.push(k); }
    return { self_kb: self, tree_kb: total, procs: n };
  } catch { return null; }
}

// 常駐の claude を1本動かす。send() でメッセージを送り、turn() で次の result を待つ。
export function startProc(name, args, { stdin = 'pipe', watchdogMs = 240000 } = {}) {
  checkBudget(name);
  const rawPath = path.join(RAW_DIR, `${name}.jsonl`);
  const raw = fs.createWriteStream(rawPath);
  const t0 = Date.now();
  const child = spawn(BIN, args, { cwd: CWD, env: process.env, stdio: [stdin, 'pipe', 'pipe'] });
  raw.write(JSON.stringify({ _argv: args, _t: 0 }) + '\n');
  const p = {
    name, child, t0, rawPath, events: [], results: [], err: '', exit: null, signal: null,
    waiters: [], lastResult: null, closed: null,
  };
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch { j = { _unparsed: line }; }
      j._t = Date.now() - t0;
      raw.write(JSON.stringify(j) + '\n');
      p.events.push(j);
      if (j.type === 'result') { p.results.push(j); p.lastResult = j; }
      for (const w of [...p.waiters]) if (w.pred(j)) { p.waiters.splice(p.waiters.indexOf(w), 1); w.resolve(j); }
    }
  });
  child.stderr.on('data', (d) => { p.err += d; });
  p.closed = new Promise((resolve) => child.on('close', (code, sig) => {
    p.exit = code; p.signal = sig; p.closed_ms = Date.now() - t0; raw.end();
    for (const w of p.waiters) w.resolve(null);
    p.waiters = [];
    resolve({ code, sig });
  }));
  const wd = setTimeout(() => { p.watchdog = true; child.kill('SIGKILL'); }, watchdogMs);
  p.closed.then(() => clearTimeout(wd));
  p.waitFor = (pred, ms = 180000) => new Promise((resolve) => {
    const w = { pred, resolve }; p.waiters.push(w);
    setTimeout(() => { const k = p.waiters.indexOf(w); if (k >= 0) { p.waiters.splice(k, 1); resolve(null); } }, ms).unref();
  });
  p.turn = (ms) => p.waitFor((j) => j.type === 'result', ms);
  p.send = (text) => {
    const msg = { type: 'user', message: { role: 'user', content: text } };
    raw.write(JSON.stringify({ _sent: msg, _t: Date.now() - t0 }) + '\n');
    child.stdin.write(JSON.stringify(msg) + '\n');
    return Date.now() - t0;
  };
  p.sendRaw = (obj) => {
    raw.write(JSON.stringify({ _sent: obj, _t: Date.now() - t0 }) + '\n');
    child.stdin.write(JSON.stringify(obj) + '\n');
  };
  p.end = async () => { p.end_ms = Date.now() - t0; try { child.stdin?.end(); } catch { /* 閉じ済み */ } await p.closed; return { exit_after_eof_ms: p.closed_ms - p.end_ms }; };
  return p;
}

// result の model_usage_since_last_result は直前の result からの分だけを持つ。プロセスの中の実費はその合計で出す。
export function turnCost(r) {
  return Object.values(r?.model_usage_since_last_result || {}).reduce((a, m) => a + (m.costUSD || 0), 0);
}
export function finish(p, extra = {}) {
  const r = p.lastResult;
  const marginal = p.results.reduce((a, x) => a + turnCost(x), 0);
  ledger({ name: p.name, cost_usd: r?.total_cost_usd ?? 0, marginal_usd: marginal, recorded: !!r, session_id: r?.session_id ?? sessionFromEvents(p), exit: p.exit, signal: p.signal, ...extra });
}

export function sessionFromEvents(p) {
  for (const e of p.events) if (e.session_id) return e.session_id;
  return null;
}

export function usage(r) {
  if (!r) return null;
  const u = r.usage || {};
  return {
    subtype: r.subtype, is_error: r.is_error, session_id: r.session_id, total_cost_usd: r.total_cost_usd,
    input: u.input_tokens, cache_creation: u.cache_creation_input_tokens, cache_read: u.cache_read_input_tokens, output: u.output_tokens,
    turn_cost_usd: turnCost(r), cache_creation_detail: u.cache_creation, num_turns: r.num_turns, duration_ms: r.duration_ms,
    modelUsage: r.modelUsage, result: String(r.result ?? '').slice(0, 300),
  };
}

// 道具の呼び出しと結果、自前の hook のイベントを拾う。
export function toolTrace(p) {
  const out = [];
  for (const e of p.events) {
    if (e.type === 'assistant') for (const c of e.message?.content || []) if (c.type === 'tool_use') out.push({ t: e._t, tool_use: c.name, input: JSON.stringify(c.input).slice(0, 160) });
    if (e.type === 'user') for (const c of e.message?.content || []) if (c.type === 'tool_result') out.push({ t: e._t, tool_result: String(typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 240), is_error: c.is_error });
    if (e.type === 'system' && /hook/.test(e.subtype || '')) out.push({ t: e._t, hook: e.subtype, hook_name: e.hook_name, hook_event: e.hook_event, outcome: e.outcome, exit_code: e.exit_code, stdout: String(e.stdout ?? e.output ?? '').slice(0, 200) });
  }
  return out;
}

export function inits(p) {
  return p.events.filter((e) => e.type === 'system' && e.subtype === 'init').map((e) => ({ t: e._t, session_id: e.session_id, permissionMode: e.permissionMode, model: e.model, ntools: e.tools?.length, has: { PowerShell: e.tools?.includes('PowerShell'), Monitor: e.tools?.includes('Monitor'), mcp: (e.tools || []).filter((x) => x.startsWith('mcp__')).length } }));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function out(name, obj) {
  const f = path.join(HERE, 'results', `${name}.json`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2));
  console.log(JSON.stringify(obj).slice(0, 4000));
}
