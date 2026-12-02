// 段3c が差し込む Claude との接続の口（docs/rewrite/design.md の 3、7.2）。
// http.ts は要求の形を検査し、文字数を切り、SQL を検査してから、ここを呼ぶ。
import type { ModelChoice, Prompt } from '../shared/api.ts';
import type { JobSink } from './jobs.ts';

export interface ClaudeContext {
  claudeBin: string;
  mainSessionId: string | null;
  // 分身を動かす場所。メインのセッションの記録にある cwd（1.2）
  spawnCwd: string;
  // メインが bypassPermissions か（3.8）
  autoRun: boolean;
  workDir: string;
  timeoutSec: number;
  // 分岐で作ったセッションの ID を知らせる。メモリと sessions.txt に書く（3.11）
  recordSession(id: string): void;
}

export interface ClaudePort {
  // 新しいスレッドを作って ID を返す。from が null なら本筋から分岐する。from が知らないスレッドなら null
  openThread(from: string | null): string | null;
  hasThread(threadId: string): boolean;
  // ジョブの進み具合は job へ知らせる。中断は job.signal で届く
  turn(threadId: string, prompt: Prompt, choice: ModelChoice, job: JobSink): void;
  // sql は sql.ts の検査を通して正規化したもの
  sql(threadId: string, sql: string, choice: ModelChoice, job: JobSink): void;
  // すべてのプロセスを止め終えたら解決する。そのあとで記録を消す
  shutdown(): Promise<void>;
}

export type ClaudeFactory = (ctx: ClaudeContext) => ClaudePort;
