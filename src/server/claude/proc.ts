// claude のプロセス1本の扱い（docs/rewrite/design.md の 3.2、3.9、3.10、3.12、4.2）。
// 常駐（stream-json で続けて送る）と1回ずつ（ターンごとに -p で起動する）の2つの実装を、同じ型で持つ
import { type ChildProcess, spawn } from 'node:child_process';
import type { ModelChoice } from '../../shared/api.ts';
import { STOP_GRACE_MS } from '../../shared/limits.ts';

export interface Launch {
  bin: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  // 分岐元か、このスレッドのセッション ID
  resume: string;
  // 真なら --fork-session --session-id sessionId で分岐する（3.11）
  fork: boolean;
  sessionId: string;
  choice: ModelChoice;
  settings?: string;
  // SessionStart の hook が出す印。これが届くまで、設定が読み込まれたとみなさない（8.5）
  marker?: string;
  disallowed?: readonly string[];
  bypass?: boolean;
}

export function launchArgs(l: Launch, prompt?: string): string[] {
  const a = ['-p'];
  if (prompt !== undefined) a.push(prompt);
  else a.push('--input-format', 'stream-json');
  a.push('--output-format', 'stream-json', '--verbose', '--include-partial-messages');
  if (l.marker) a.push('--include-hook-events');
  a.push('--resume', l.resume);
  if (l.fork) a.push('--fork-session', '--session-id', l.sessionId);
  if (l.settings) a.push('--settings', l.settings);
  a.push('--effort', l.choice.effort);
  if (l.choice.model) a.push('--model', l.choice.model);
  if (l.bypass) a.push('--permission-mode', 'bypassPermissions');
  // 値をいくつも取るので最後に置く
  if (l.disallowed?.length) a.push('--disallowedTools', ...l.disallowed);
  return a;
}

export type FailKind = 'spawn' | 'claude' | 'timeout' | 'cancelled' | 'unverified';

export type TurnOutcome =
  | { ok: true; text: string; costUsd: number | null }
  | { ok: false; reason: FailKind; message: string; costUsd: number | null };

export interface TurnHooks {
  onDelta(text: string): void;
  // system/init が届いた。セッションの記録ができた
  onInit?(): void;
  signal: AbortSignal;
  timeoutMs: number;
}

export type Readiness = { ok: true } | { ok: false; reason: 'unverified' | 'spawn' | 'claude'; message: string };

export interface ClaudeProc {
  readonly launch: Launch;
  readonly busy: boolean;
  // 次のターンを、起こし直さずに受けられる
  readonly alive: boolean;
  lastUsed: number;
  ready(): Promise<Readiness>;
  turn(text: string, hooks: TurnHooks): Promise<TurnOutcome>;
  close(): Promise<void>;
}

export interface ProcTuning {
  graceMs: number;
  markerWaitMs: number;
}

export const DEFAULT_TUNING: ProcTuning = { graceMs: STOP_GRACE_MS, markerWaitMs: 10_000 };

type Json = Record<string, unknown>;

// 3.10：答えごとの費用は直前の result からの分だけを足す。無ければ分からない（累計の差は使わない）
export function costOf(result: Json): number | null {
  const u = result.model_usage_since_last_result;
  if (!u || typeof u !== 'object') return null;
  let sum = 0;
  let any = false;
  for (const v of Object.values(u as Json)) {
    const c = (v as Json | null)?.costUSD;
    if (typeof c === 'number') {
      sum += c;
      any = true;
    }
  }
  return any ? sum : null;
}

function textDelta(j: Json): string {
  if (j.type !== 'stream_event') return '';
  const d = (j.event as Json | undefined)?.delta as Json | undefined;
  return d?.type === 'text_delta' && typeof d.text === 'string' ? d.text : '';
}

const isMarker = (j: Json, marker: string) =>
  j.type === 'system' && j.subtype === 'hook_response' && j.hook_event === 'SessionStart' && String(j.stdout ?? '').includes(marker);

// 設定が読み込まれる前に会話が始まったしるし
const conversationStarted = (j: Json) => (j.type === 'system' && j.subtype === 'init') || j.type === 'stream_event' || j.type === 'assistant';

const tail = (s: string) => (s.length > 800 ? s.slice(-800) : s).trim();

class Child {
  readonly child: ChildProcess;
  stderr = '';
  exited = false;
  exitCode: number | null = null;
  spawnError: Error | null = null;
  readonly done: Promise<void>;
  private buf = '';

  constructor(l: Launch, args: string[], stdin: 'pipe' | 'ignore', onLine: (j: Json) => void, onExit: () => void) {
    this.child = spawn(l.bin, args, { cwd: l.cwd, env: l.env ?? process.env, stdio: [stdin, 'pipe', 'pipe'] });
    this.child.stdin?.on('error', () => {});
    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let j: unknown;
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (j && typeof j === 'object') onLine(j as Json);
      }
    });
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (d: string) => {
      this.stderr = (this.stderr + d).slice(-4000);
    });
    this.done = new Promise((resolve) => {
      this.child.on('error', (e) => {
        this.spawnError = e;
        if (this.child.pid === undefined) {
          this.exited = true;
          onExit();
          resolve();
        }
      });
      this.child.on('close', (code) => {
        if (this.exited) return;
        this.exited = true;
        this.exitCode = code;
        onExit();
        resolve();
      });
    });
  }

  kill(sig: NodeJS.Signals): void {
    if (!this.exited) this.child.kill(sig);
  }

  // 合図を順に強めて止める（3.9 の2〜3）
  async stop(graceMs: number, from: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGKILL']): Promise<void> {
    for (const sig of from) {
      if (this.exited) return;
      this.kill(sig);
      await waitOr(this.done, graceMs);
    }
  }

  failMessage(): string {
    if (this.spawnError) return `Claude を起動できませんでした: ${this.spawnError.message}`;
    const err = tail(this.stderr);
    return `Claude が答えを返さずに終わりました（終了コード ${this.exitCode}）${err ? `\n${err}` : ''}`;
  }
}

function waitOr(p: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    t.unref();
    p.then(() => {
      clearTimeout(t);
      resolve(true);
    });
  });
}

interface Current {
  text: string;
  hooks: TurnHooks;
  resolve: (o: TurnOutcome) => void;
  // 中断か時間切れで止めているとき、その理由
  stopping: 'timeout' | 'cancelled' | null;
  gotResult: Promise<void>;
  resultArrived: () => void;
}

function stopMessage(reason: 'timeout' | 'cancelled', timeoutMs: number): string {
  return reason === 'timeout' ? `時間切れです（${Math.round(timeoutMs / 1000)}秒）。` : '中断しました。';
}

// ターンの共通部分。result を受けて終わり、中断と時間切れでは stopTurn を呼ぶ
abstract class Base implements ClaudeProc {
  readonly launch: Launch;
  lastUsed = Date.now();
  protected readonly tuning: ProcTuning;
  protected cur: Current | null = null;
  protected closed = false;

  constructor(launch: Launch, tuning: ProcTuning) {
    this.launch = launch;
    this.tuning = tuning;
  }

  get busy(): boolean {
    return this.cur !== null;
  }

  abstract get alive(): boolean;
  abstract ready(): Promise<Readiness>;
  abstract close(): Promise<void>;
  protected abstract send(text: string): Readiness;
  protected abstract stopTurn(cur: Current): Promise<void>;

  turn(text: string, hooks: TurnHooks): Promise<TurnOutcome> {
    if (this.cur) return Promise.resolve({ ok: false, reason: 'claude', message: '前のターンが終わっていません。', costUsd: null });
    if (this.closed || hooks.signal.aborted) {
      return Promise.resolve({ ok: false, reason: hooks.signal.aborted ? 'cancelled' : 'claude', message: '中断しました。', costUsd: null });
    }
    return new Promise((resolve) => {
      let resultArrived = () => {};
      const gotResult = new Promise<void>((r) => (resultArrived = r));
      const cur: Current = { text: '', hooks, resolve: () => {}, stopping: null, gotResult, resultArrived };
      const timer = setTimeout(() => void this.halt(cur, 'timeout'), hooks.timeoutMs);
      timer.unref();
      const onAbort = () => void this.halt(cur, 'cancelled');
      hooks.signal.addEventListener('abort', onAbort, { once: true });
      cur.resolve = (o) => {
        if (this.cur !== cur) return;
        clearTimeout(timer);
        hooks.signal.removeEventListener('abort', onAbort);
        this.cur = null;
        this.lastUsed = Date.now();
        resolve(o);
      };
      this.cur = cur;
      const sent = this.send(text);
      if (!sent.ok) cur.resolve({ ok: false, reason: sent.reason === 'unverified' ? 'claude' : sent.reason, message: sent.message, costUsd: null });
    });
  }

  private async halt(cur: Current, reason: 'timeout' | 'cancelled'): Promise<void> {
    if (this.cur !== cur || cur.stopping) return;
    cur.stopping = reason;
    await this.stopTurn(cur);
    // result が届かないまま止まったとき
    cur.resolve({ ok: false, reason, message: stopMessage(reason, cur.hooks.timeoutMs), costUsd: null });
  }

  protected onLine(j: Json): void {
    const cur = this.cur;
    if (!cur) return;
    if (j.type === 'system' && j.subtype === 'init') cur.hooks.onInit?.();
    const d = textDelta(j);
    if (d && !cur.stopping) {
      cur.text += d;
      cur.hooks.onDelta(d);
    }
    if (j.type !== 'result') return;
    cur.resultArrived();
    const costUsd = costOf(j);
    if (cur.stopping) {
      cur.resolve({ ok: false, reason: cur.stopping, message: stopMessage(cur.stopping, cur.hooks.timeoutMs), costUsd });
    } else if (j.is_error) {
      const msg = typeof j.result === 'string' && j.result ? j.result : 'Claude がエラーを返しました。';
      cur.resolve({ ok: false, reason: 'claude', message: msg, costUsd });
    } else {
      // 道具を挟むと途中の文も届くので、全文は result の最後の答えを採る
      cur.resolve({ ok: true, text: typeof j.result === 'string' && j.result ? j.result : cur.text, costUsd });
    }
  }

  protected onExit(c: Child): void {
    const cur = this.cur;
    if (!cur) return;
    if (cur.stopping) return; // halt が結果を決める
    cur.resolve({ ok: false, reason: c.spawnError ? 'spawn' : 'claude', message: c.failMessage(), costUsd: null });
  }
}

// 常駐。標準入力に1行ずつ送る（3.2）
export class ResidentProc extends Base {
  private readonly c: Child;
  private markerSeen = false;
  private readonly readyPromise: Promise<Readiness>;

  constructor(launch: Launch, tuning: ProcTuning = DEFAULT_TUNING) {
    super(launch, tuning);
    let seen = () => {};
    const markerArrived = new Promise<void>((r) => (seen = r));
    this.c = new Child(
      launch,
      launchArgs(launch),
      'pipe',
      (j) => {
        if (launch.marker && !this.markerSeen && isMarker(j, launch.marker)) {
          this.markerSeen = true;
          seen();
        }
        this.onLine(j);
      },
      () => this.onExit(this.c),
    );
    this.readyPromise = launch.marker ? this.waitMarker(markerArrived) : Promise.resolve({ ok: true });
  }

  private async waitMarker(arrived: Promise<void>): Promise<Readiness> {
    const t = this.tuning.markerWaitMs;
    await Promise.race([arrived, this.c.done, new Promise((r) => setTimeout(r, t).unref())]);
    if (this.markerSeen) return { ok: true };
    if (this.c.exited) return { ok: false, reason: this.c.spawnError ? 'spawn' : 'claude', message: this.c.failMessage() };
    return { ok: false, reason: 'unverified', message: `設定の読み込みを ${Math.round(t / 1000)} 秒のうちに確かめられませんでした。` };
  }

  get alive(): boolean {
    return !this.closed && !this.c.exited;
  }

  get pid(): number | undefined {
    return this.c.child.pid;
  }

  ready(): Promise<Readiness> {
    return this.readyPromise;
  }

  protected send(text: string): Readiness {
    if (!this.alive) return { ok: false, reason: this.c.spawnError ? 'spawn' : 'claude', message: this.c.failMessage() };
    this.c.child.stdin?.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
    return { ok: true };
  }

  // 3.9：制御メッセージ → SIGINT → SIGTERM → SIGKILL。制御メッセージで止まればプロセスは残る
  protected async stopTurn(cur: Current): Promise<void> {
    if (this.c.exited) return;
    const req = { type: 'control_request', request_id: `unpack-int-${Date.now()}`, request: { subtype: 'interrupt' } };
    this.c.child.stdin?.write(`${JSON.stringify(req)}\n`);
    if (await waitOr(Promise.race([cur.gotResult, this.c.done]), this.tuning.graceMs)) return;
    this.closed = true;
    await this.c.stop(this.tuning.graceMs);
  }

  // 標準入力を閉じる。終わらなければ合図を強める
  async close(): Promise<void> {
    this.closed = true;
    if (this.c.exited) return;
    this.c.child.stdin?.end();
    if (await waitOr(this.c.done, this.tuning.graceMs)) return;
    await this.c.stop(this.tuning.graceMs, ['SIGTERM', 'SIGKILL']);
  }
}

// 1回ずつ。ターンごとに `-p <文>` で起動する。承認した SQL（3.2）と、hook が使えない環境の戻し先（3.12）に使う。
// 印を待ってから送れないので、印より先に会話が始まったら止めて unverified を返す
export class OneShotProc extends Base {
  private c: Child | null = null;
  private launchNow: Launch;
  private established = false;

  constructor(launch: Launch, tuning: ProcTuning = DEFAULT_TUNING) {
    super(launch, tuning);
    this.launchNow = launch;
  }

  get alive(): boolean {
    return !this.closed;
  }

  ready(): Promise<Readiness> {
    return Promise.resolve({ ok: true });
  }

  protected send(text: string): Readiness {
    // 2回目からは、作ったセッションに分岐なしで続ける
    const l = this.established ? { ...this.launchNow, resume: this.launchNow.sessionId, fork: false } : this.launchNow;
    let markerSeen = !l.marker;
    const c: Child = new Child(
      l,
      launchArgs(l, text),
      'ignore',
      (j) => {
        if (!markerSeen && l.marker && isMarker(j, l.marker)) markerSeen = true;
        if (!markerSeen && conversationStarted(j)) {
          const cur = this.cur;
          c.kill('SIGKILL');
          cur?.resolve({ ok: false, reason: 'unverified', message: '設定が読み込まれる前に会話が始まりました。', costUsd: null });
          return;
        }
        if (j.type === 'system' && j.subtype === 'init') this.established = true;
        this.onLine(j);
      },
      () => {
        if (this.c === c) this.onExit(c);
      },
    );
    this.c = c;
    return { ok: true };
  }

  protected async stopTurn(): Promise<void> {
    await this.c?.stop(this.tuning.graceMs);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.c && !this.c.exited) await this.c.stop(this.tuning.graceMs, ['SIGTERM', 'SIGKILL']);
  }
}
