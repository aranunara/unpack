// 偽の claude（dev/fake-claude.mts）を使うテストの共通部品。本物の claude は呼ばない
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DoneEvent, FailReason } from '../../../src/shared/api.ts';
import type { DoneResult, FailedCost, JobSink } from '../../../src/server/jobs.ts';

export const FAKE = fileURLToPath(new URL('../../../dev/fake-claude.mts', import.meta.url));
export const MAIN = '11111111-1111-4111-8111-111111111111';

export interface Sandbox {
  root: string;
  cwd: string;
  conf: string;
  logFile: string;
  env: NodeJS.ProcessEnv;
  // 偽の claude の記録。形はテストごとに見る
  log(): any[];
}

// 記録の場所と偽の claude の記録を一時フォルダに向ける
export function sandbox(t: { after: (fn: () => void) => void }, extra: Record<string, string> = {}): Sandbox {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-fake-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'proj');
  const conf = path.join(root, 'conf');
  fs.mkdirSync(cwd);
  fs.mkdirSync(conf);
  const logFile = path.join(root, 'fake.log');
  const env = { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: conf, UNPACK_FAKE_LOG: logFile, UNPACK_FAKE_DELAY_MS: '5', UNPACK_FAKE_RECORDS: '1', ...extra };
  const log = () => {
    try {
      return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { root, cwd, conf, logFile, env, log };
}

export type Outcome = { done: DoneResult } | { failed: { reason: FailReason; message: string } & FailedCost };

export interface TestJob extends JobSink {
  events: string[];
  deltas: string;
  settled: Promise<Outcome>;
  abort(): void;
  doneAt: number;
}

let n = 0;
export function job(threadId = 'th'): TestJob {
  const ac = new AbortController();
  let settle: (o: Outcome) => void = () => {};
  const settled = new Promise<Outcome>((r) => (settle = r));
  let over = false;
  const j: TestJob = {
    jobId: `job-${++n}`,
    threadId,
    signal: ac.signal,
    events: [],
    deltas: '',
    settled,
    doneAt: 0,
    abort: () => ac.abort(),
    queued: () => void (!over && j.events.push('queued')),
    started: () => void (!over && j.events.push('started')),
    delta: (text) => {
      if (!over) j.deltas += text;
    },
    done: (result) => {
      if (over) return;
      over = true;
      j.doneAt = Date.now();
      j.events.push('done');
      settle({ done: result });
    },
    failed: (reason, message, cost) => {
      if (over) return;
      over = true;
      j.doneAt = Date.now();
      j.events.push('failed');
      settle({ failed: { reason, message, ...cost } });
    },
  };
  return j;
}

export async function doneOf(j: TestJob): Promise<Omit<DoneEvent, 'jobId'>> {
  const o = await j.settled;
  if ('failed' in o) throw new Error(`failed: ${o.failed.reason} ${o.failed.message}`);
  return o.done;
}

export async function failOf(j: TestJob): Promise<{ reason: FailReason; message: string } & FailedCost> {
  const o = await j.settled;
  if ('done' in o) throw new Error(`done: ${o.done.text}`);
  return o.failed;
}

export async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('待ちきれませんでした');
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
