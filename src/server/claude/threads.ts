// スレッド（分岐セッション1つ）とプロセスの対応、予備のプロセス、本数の上限、待ち行列（docs/rewrite/design.md の 3.1〜3.4、3.7〜3.11）。
// http.ts からは ClaudePort として呼ばれる
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import type { ModelChoice, Prompt } from '../../shared/api.ts';
import { DEFAULT_EFFORT, DEFAULT_MODEL } from '../../shared/limits.ts';
import type { JobSink } from '../jobs.ts';
import type { ClaudeContext, ClaudePort } from '../port.ts';
import { composeTurn, sqlText } from '../prompts.ts';
import { type ClaudeProc, DEFAULT_TUNING, type Launch, OneShotProc, type ProcTuning, ResidentProc, type TurnOutcome } from './proc.ts';
import {
  FALLBACK_DISALLOWED,
  type ProcKind,
  type SettingsPlaces,
  defaultPlaces,
  hookSettings,
  hooksDisabledReason,
  newMarker,
  versionAtLeast,
} from './settings.ts';

// 3.3 の最初の値。設定にはしない（CLAUDE.md「設定を増やさない」）
export const IDLE_MS = 5 * 60 * 1000;
export const MAX_PROCS = 6;
export const MAX_ACTIVE = 4;

export interface ThreadsTuning extends ProcTuning {
  idleMs: number;
  maxProcs: number;
  maxActive: number;
  // 設定の置き場。テストでは一時フォルダに向ける
  places?: SettingsPlaces;
  env?: NodeJS.ProcessEnv;
  log?: (msg: string) => void;
}

export type Mode = 'hook' | 'fallback';

interface Thread {
  id: string;
  parent: Thread | null; // null は本筋（メインのセッション）
  sessionId: string;
  // 記録のファイルができた（system/init が届いた）
  established: boolean;
  // 本筋から分岐したスレッドで、指示を会話に入れた（3.6）
  instructed: boolean;
  proc: ClaudeProc | null;
  // 止めている途中のプロセス。同じセッションで次のプロセスを起こす前に待つ（同じセッションに2つのプロセスを付けない。3.2）
  retiring: Promise<void> | null;
  // 頼まれて終わっていないターンの数。0 でなければ、ターンの途中か待っている
  pending: number;
  chain: Promise<void>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  idleWaiters: (() => void)[];
}

interface Spare {
  proc: ResidentProc;
  parent: Thread | null;
  sessionId: string;
}

const sameChoice = (a: ModelChoice, b: ModelChoice) => a.model === b.model && a.effort === b.effort;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

class Cancelled extends Error {}

export class Threads implements ClaudePort {
  private readonly ctx: ClaudeContext;
  private readonly t: ThreadsTuning;
  private readonly threads = new Map<string, Thread>();
  private readonly oneShots = new Set<ClaudeProc>();
  private spare: Spare | null = null;
  // 終わるのを待たずに止めたプロセス。サーバーを止めるときは、これも待つ。本数には数えない
  private readonly retiring = new Set<Promise<void>>();
  private spareTarget: { parent: Thread | null; choice: ModelChoice } = { parent: null, choice: { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT } };
  private active = 0;
  private readonly slotWaiters: { go: () => void; signal: AbortSignal }[] = [];
  private closing = false;
  // 3.5 の確かめが済んだ。済むまでは予備を起こさない（方式が決まっていないため）
  private checked = false;
  private totalCost = 0;
  mode: Mode = 'hook';
  readonly started: Promise<void>;

  constructor(ctx: ClaudeContext, tuning: Partial<ThreadsTuning> = {}) {
    this.ctx = ctx;
    this.t = { ...DEFAULT_TUNING, idleMs: IDLE_MS, maxProcs: MAX_PROCS, maxActive: MAX_ACTIVE, ...tuning };
    this.started = this.start();
  }

  get totalCostUsd(): number {
    return this.totalCost;
  }

  // 生きているプロセスの数（予備を含む。SQL を実行中のものも数える）。
  // 止めている途中のもの（約1秒で終わる。段0の計測）は数えないので、そのあいだだけ上限を超えることがある
  procCount(): number {
    let n = this.spare ? 1 : 0;
    for (const th of this.threads.values()) if (th.proc?.alive && th.proc instanceof ResidentProc) n++;
    return n + this.oneShots.size;
  }

  private log(msg: string): void {
    (this.t.log ?? ((m: string) => console.error(m)))(`unpack: ${msg}`);
  }

  // 3.5：古い claude と、hook を止める設定を見つけたら戻し先（3.12）にする
  private async start(): Promise<void> {
    const version = await new Promise<string | null>((resolve) => {
      execFile(this.ctx.claudeBin, ['--version'], { timeout: 15_000, env: this.t.env ?? process.env }, (err, out) => resolve(err ? null : String(out)));
    });
    if (version === null) {
      // 起動できないなら、問い合わせのたびに起動の失敗として知らせる
      this.log('claude --version を実行できませんでした');
    } else if (!versionAtLeast(version)) {
      this.toFallback(`claude ${version.trim()} は hook の onFailure に対応していません`);
    } else {
      const why = hooksDisabledReason(this.t.places ?? defaultPlaces(this.ctx.spawnCwd, this.t.env));
      if (why) this.toFallback(why);
    }
    this.checked = true;
    this.refreshSpare();
  }

  private toFallback(why: string): void {
    if (this.mode === 'fallback') return;
    this.mode = 'fallback';
    this.log(`${why}。--disallowedTools の方式に切り替えます（MCP の道具は止まりません）`);
    this.dropSpare();
  }

  // ---------- ClaudePort ----------

  openThread(from: string | null): string | null {
    const parent = from === null ? null : this.threads.get(from);
    if (parent === undefined || this.closing) return null;
    const th: Thread = {
      id: crypto.randomUUID(),
      parent,
      sessionId: crypto.randomUUID(),
      established: false,
      instructed: false,
      proc: null,
      retiring: null,
      pending: 0,
      chain: Promise.resolve(),
      idleTimer: null,
      idleWaiters: [],
    };
    this.threads.set(th.id, th);
    return th.id;
  }

  hasThread(threadId: string): boolean {
    return this.threads.has(threadId);
  }

  turn(threadId: string, prompt: Prompt, choice: ModelChoice, job: JobSink): void {
    const th = this.threads.get(threadId);
    if (!th) return job.failed('claude', 'スレッドがありません。');
    if (!th.established) {
      this.spareTarget = { parent: th.parent, choice };
      // 分岐元が変わったら、ターンの終わりを待たずに予備を起こす。このターンが使い、次の予備もすぐ起きる
      this.refreshSpare();
    }
    this.enqueue(th, job, (wait) => this.doTurn(th, prompt, choice, job, wait));
  }

  sql(threadId: string, sql: string, choice: ModelChoice, job: JobSink): void {
    const th = this.threads.get(threadId);
    if (!th) return job.failed('claude', 'スレッドがありません。');
    this.enqueue(th, job, (wait) => this.doSql(th, sql, choice, job, wait));
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    for (const w of this.slotWaiters.splice(0)) w.go();
    for (const th of this.threads.values()) for (const w of th.idleWaiters.splice(0)) w();
    const all: Promise<void>[] = [];
    if (this.spare) all.push(this.spare.proc.close());
    this.spare = null;
    for (const th of this.threads.values()) {
      if (th.idleTimer) clearTimeout(th.idleTimer);
      if (th.proc) all.push(th.proc.close());
    }
    for (const p of this.oneShots) all.push(p.close());
    all.push(...this.retiring);
    await Promise.all(all);
  }

  // ---------- 順番 ----------

  // 1つのスレッドのターンは順に送る。どの道を通っても、job は done か failed で終える
  // 待つことになったら、画面に「順番待ち」と出す（queued は1回だけ）
  private enqueue(th: Thread, job: JobSink, work: (wait: () => void) => Promise<void>): void {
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
        if (e instanceof Cancelled || job.signal.aborted) job.failed('cancelled', '中断しました。');
        else job.failed('claude', errText(e));
      } finally {
        job.failed('claude', '答えを受け取れませんでした。');
        th.pending--;
        if (th.pending === 0) for (const w of th.idleWaiters.splice(0)) w();
        this.afterTurn(th);
      }
    });
  }

  private async acquire(signal: AbortSignal, wait: () => void): Promise<void> {
    if (this.closing || signal.aborted) throw new Cancelled();
    if (this.active < this.t.maxActive && !this.slotWaiters.length) {
      this.active++;
      return;
    }
    wait();
    await new Promise<void>((resolve, reject) => {
      const w = {
        signal,
        go: () => {
          signal.removeEventListener('abort', onAbort);
          if (this.closing || signal.aborted) return reject(new Cancelled());
          this.active++;
          resolve();
        },
      };
      const onAbort = () => {
        const i = this.slotWaiters.indexOf(w);
        if (i >= 0) this.slotWaiters.splice(i, 1);
        reject(new Cancelled());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.slotWaiters.push(w);
    });
  }

  private release(): void {
    this.active--;
    while (this.active < this.t.maxActive && this.slotWaiters.length) this.slotWaiters.shift()?.go();
  }

  // 3.4：生きた親から分岐するときは、親のターンが終わるのを待つ
  private async parentIdle(parent: Thread, signal: AbortSignal, wait: () => void): Promise<void> {
    while (parent.pending > 0) {
      if (this.closing || signal.aborted) throw new Cancelled();
      wait();
      await new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener('abort', onAbort, { once: true });
        parent.idleWaiters.push(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
    if (this.closing || signal.aborted) throw new Cancelled();
  }

  // ---------- 問い合わせ ----------

  private async doTurn(th: Thread, prompt: Prompt, choice: ModelChoice, job: JobSink, wait: () => void): Promise<void> {
    if (th.parent && !th.established) {
      await this.parentIdle(th.parent, job.signal, wait);
      if (!th.parent.established) return job.failed('claude', '分岐元のスレッドにまだ答えがありません。');
    }
    // 親にターンが足される前に起動した予備は、使わない（3.3）。別のセッションなので、止まるのを待たない
    if (this.spare?.parent === th) this.dropSpare();
    await this.acquire(job.signal, wait);
    try {
      const proc = await this.procFor(th, choice);
      if (!proc) return job.failed('claude', '止めています。');
      if ('fail' in proc) return this.finish(job, proc.fail, choice);
      const instruct = th.parent === null && !th.instructed;
      job.started();
      const out = await proc.turn(composeTurn(prompt, instruct), {
        onDelta: (d) => job.delta(d),
        onInit: () => {
          th.established = true;
          if (instruct) th.instructed = true;
        },
        signal: job.signal,
        timeoutMs: this.ctx.timeoutSec * 1000,
      });
      if (!proc.alive) th.proc = null;
      this.finish(job, out, choice);
    } finally {
      this.release();
    }
  }

  // 3.7：聞くプロセスを止め、承認の後の設定で1ターンだけ動かす
  private async doSql(th: Thread, sql: string, choice: ModelChoice, job: JobSink, wait: () => void): Promise<void> {
    if (!th.established) return job.failed('claude', 'このスレッドにはまだ答えがありません。');
    if (this.spare?.parent === th) this.dropSpare();
    // 同じセッションで実行するので、聞くプロセスは止まるまで待つ（3.2）
    this.retireThreadProc(th);
    await th.retiring;
    await this.acquire(job.signal, wait);
    try {
      job.started();
      let out = await this.runOnce(th, 'exec', choice, sqlText(sql), job);
      if (!out.ok && out.reason === 'unverified') {
        this.toFallback(out.message);
        out = await this.runOnce(th, 'exec', choice, sqlText(sql), job);
      }
      this.finish(job, out, choice);
    } finally {
      this.release();
    }
  }

  private async runOnce(th: Thread, kind: ProcKind, choice: ModelChoice, text: string, job: JobSink): Promise<TurnOutcome> {
    const proc = new OneShotProc(this.launchFor(th.sessionId, false, th.sessionId, choice, kind), this.t);
    this.oneShots.add(proc);
    try {
      return await proc.turn(text, { onDelta: (d) => job.delta(d), signal: job.signal, timeoutMs: this.ctx.timeoutSec * 1000 });
    } finally {
      this.oneShots.delete(proc);
    }
  }

  private finish(job: JobSink, out: TurnOutcome, choice: ModelChoice): void {
    this.totalCost += out.costUsd ?? 0;
    if (out.ok) job.done({ text: out.text, costUsd: out.costUsd, totalCostUsd: this.totalCost, ...choice });
    else job.failed(out.reason === 'unverified' ? 'claude' : out.reason, out.message, { costUsd: out.costUsd, totalCostUsd: this.totalCost });
  }

  // ---------- プロセス ----------

  private launchFor(resume: string, fork: boolean, sessionId: string, choice: ModelChoice, kind: ProcKind): Launch {
    const base = { bin: this.ctx.claudeBin, cwd: this.ctx.spawnCwd, env: this.t.env, resume, fork, sessionId, choice };
    const bypass = kind === 'exec' && this.ctx.autoRun;
    if (this.mode === 'fallback') return { ...base, disallowed: FALLBACK_DISALLOWED[kind], bypass };
    const marker = newMarker();
    return { ...base, settings: hookSettings(kind, marker), marker, bypass };
  }

  private parentSession(th: Thread | null): string | null {
    return th ? th.sessionId : this.ctx.mainSessionId;
  }

  private async procFor(th: Thread, choice: ModelChoice): Promise<ClaudeProc | { fail: TurnOutcome & { ok: false } } | null> {
    for (;;) {
      if (this.closing) return null;
      if (th.idleTimer) clearTimeout(th.idleTimer);
      th.idleTimer = null;
      if (th.proc?.alive && sameChoice(th.proc.launch.choice, choice)) return th.proc;
      this.retireThreadProc(th);
      // 同じセッションのプロセスが止まり終えてから起こし直す（3.2）
      await th.retiring;
      if (this.closing) return null;
      const resume = th.established ? th.sessionId : this.parentSession(th.parent);
      if (!resume) return { fail: { ok: false, reason: 'claude', message: 'メインのセッションが見つかりません。', costUsd: null } };
      const fork = !th.established;
      if (this.mode === 'fallback') {
        if (fork) this.ctx.recordSession(th.sessionId);
        th.proc = new OneShotProc(this.launchFor(resume, fork, th.sessionId, choice, 'ask'), this.t);
        return th.proc;
      }
      let proc: ResidentProc;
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
        proc = new ResidentProc(this.launchFor(resume, fork, th.sessionId, choice, 'ask'), this.t);
      }
      th.proc = proc;
      if (adopted) this.refreshSpare();
      const r = await proc.ready();
      if (r.ok) return proc;
      th.proc = null;
      await proc.close();
      if (r.reason !== 'unverified') return { fail: { ok: false, reason: r.reason, message: r.message, costUsd: null } };
      this.toFallback(r.message);
    }
  }

  // 3.3：6本を超えそうなら、何もしていないもののうち一番長く使っていないものを止める
  private async makeRoom(reserve = 1): Promise<void> {
    while (this.procCount() + reserve > this.t.maxProcs) {
      let victim: { th: Thread | null; at: number } | null = null;
      if (this.spare && !this.spare.proc.busy) victim = { th: null, at: this.spare.proc.lastUsed };
      for (const th of this.threads.values()) {
        const p = th.proc;
        if (!p?.alive || !(p instanceof ResidentProc) || p.busy) continue;
        if (!victim || p.lastUsed < victim.at) victim = { th, at: p.lastUsed };
      }
      if (!victim) return;
      // 止まるのを待たない。そのスレッドで次に起こすときは、procFor が止まり終えるのを待つ
      if (victim.th) {
        if (victim.th.idleTimer) clearTimeout(victim.th.idleTimer);
        this.retireThreadProc(victim.th);
      } else this.dropSpare();
    }
  }

  private afterTurn(th: Thread): void {
    if (this.closing) return;
    if (th.proc?.alive && th.pending === 0 && th.proc instanceof ResidentProc) {
      if (th.idleTimer) clearTimeout(th.idleTimer);
      th.idleTimer = setTimeout(() => {
        th.idleTimer = null;
        if (th.pending > 0 || !th.proc) return;
        this.retireThreadProc(th);
      }, this.t.idleMs);
      th.idleTimer.unref();
    }
    this.refreshSpare();
  }

  // ---------- 予備（3.3） ----------

  // 予備は、最後に新しいスレッドを頼んだときの分岐元とモデル・思考量で1本だけ持つ。
  // 見ている画面はサーバーに届かないため、この規則で代える
  private refreshSpare(): void {
    if (this.closing || !this.checked || this.mode === 'fallback') return;
    const { parent, choice } = this.spareTarget;
    const s = this.spare;
    if (s && s.parent === parent && sameChoice(s.proc.launch.choice, choice) && s.proc.alive) return;
    if (parent && (parent.pending > 0 || !parent.established)) return;
    const resume = this.parentSession(parent);
    if (!resume) return;
    // 前の予備は別のセッションなので、止まるのを待たずに次を起こす
    if (s) this.dropSpare();
    if (this.procCount() >= this.t.maxProcs) return;
    const sessionId = crypto.randomUUID();
    this.ctx.recordSession(sessionId);
    const proc = new ResidentProc(this.launchFor(resume, true, sessionId, choice, 'ask'), this.t);
    const spare: Spare = { proc, parent, sessionId };
    this.spare = spare;
    void (async () => {
      const r = await proc.ready();
      if (r.ok || this.spare !== spare) return;
      this.spare = null;
      this.retire(proc);
      if (r.reason === 'unverified') this.toFallback(r.message);
    })();
  }

  // 予備を外し、止まるのを待たない。予備のセッションはほかのプロセスが使わない
  private dropSpare(): void {
    const s = this.spare;
    this.spare = null;
    if (s) this.retire(s.proc);
  }

  // スレッドのプロセスを外し、止まるのを待たない。終わりは th.retiring で待てる
  private retireThreadProc(th: Thread): void {
    const p = th.proc;
    th.proc = null;
    if (!p) return;
    const prev = th.retiring;
    const done = Promise.all([prev, this.retire(p)]).then(() => {
      if (th.retiring === done) th.retiring = null;
    });
    th.retiring = done;
  }

  private retire(p: ClaudeProc): Promise<void> {
    const done: Promise<void> = p.close().finally(() => this.retiring.delete(done));
    this.retiring.add(done);
    return done;
  }
}
