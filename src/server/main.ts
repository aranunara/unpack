// 引数の解釈、起動、終了の合図での片付け（docs/rewrite/design.md の 1.1、2.3、3.11）。
// 使い方
//   node server.mjs --dir <作業フォルダ> --session <メインのセッション ID> --cwd <プロジェクト> [--port 0] [--no-open]
//   node server.mjs --cleanup <作業フォルダ>
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOKEN_QUERY } from '../shared/api.ts';
import { TURN_TIMEOUT_SEC_DEFAULT } from '../shared/limits.ts';
import { Git, execRunner } from './git.ts';
import { newToken } from './guard.ts';
import { createApp } from './http.ts';
import { Jobs } from './jobs.ts';
import { Threads } from './claude/threads.ts';
import type { ClaudeFactory } from './port.ts';
import { ForkedSessions, projectsDir, readSessionsFile, resolveMainSession } from './sessions.ts';

// null にすると、claude を呼ぶ API は 501 を返す
const claudeFactory: ClaudeFactory | null = (ctx) => new Threads(ctx);

type Args = Record<string, string | true>;

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// 動いているサーバーがあれば SIGTERM で片付けを任せ、無ければ sessions.txt を読んで自分で消す（3.11）
async function cleanup(dir: string): Promise<void> {
  const workDir = path.resolve(dir);
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(path.join(workDir, 'server.pid'), 'utf8').trim());
  } catch {
    // 無ければ止まっている
  }
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid)) {
    process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 100 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  }
  const forked = new ForkedSessions({ base: projectsDir(), workDir, mainId: null, spawnCwd: null });
  const removed = readSessionsFile(workDir).length ? forked.deleteAll() : [];
  console.log(`片付けました（消した分岐セッション ${removed.length} 件）`);
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const a = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  execFile(cmd, a, () => {});
}

async function serve(args: Args): Promise<void> {
  const workDir = path.resolve(str(args.dir) || fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-')));
  const projectCwd = path.resolve(str(args.cwd) || process.cwd());
  const base = projectsDir();
  const main = resolveMainSession(base, str(args.session), projectCwd);
  const forked = new ForkedSessions({ base, workDir, mainId: main.id, spawnCwd: main.spawnCwd });
  const token = newToken();
  const jobs = new Jobs();
  jobs.startSweeping();
  const claude =
    claudeFactory?.({
      claudeBin: process.env.UNPACK_CLAUDE_BIN || 'claude',
      mainSessionId: main.id,
      spawnCwd: main.spawnCwd,
      autoRun: main.autoRun,
      workDir,
      timeoutSec: Number(process.env.UNPACK_TIMEOUT_SEC) || TURN_TIMEOUT_SEC_DEFAULT,
      recordSession: (id) => forked.record(id),
    }) ?? null;

  let closing: Promise<void> | null = null;
  // 結論の受け取り・SIGTERM・SIGINT の片付けを1つにまとめる。プロセスを止め終えてから記録を消す（3.11）
  const shutdown = (code: number) => {
    closing ??= (async () => {
      jobs.close();
      try {
        await claude?.shutdown();
      } catch (e) {
        console.error(`claude のプロセスを止められませんでした: ${e instanceof Error ? e.message : e}`);
      }
      forked.deleteAll();
      await app.close();
      fs.rmSync(path.join(workDir, 'server.pid'), { force: true });
      process.exit(code);
    })();
    return closing;
  };

  const app = createApp({
    token,
    workDir,
    projectCwd,
    webDir: path.join(path.dirname(fileURLToPath(import.meta.url)), 'web'),
    main,
    jobs,
    git: new Git(execRunner(projectCwd)),
    claude,
    onReturn: () => void shutdown(0),
  });
  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGINT', () => void shutdown(0));

  const port = await app.listen(Number(str(args.port) || 0));
  const url = `http://127.0.0.1:${port}/?${TOKEN_QUERY}=${token}`;
  fs.writeFileSync(path.join(workDir, 'url.txt'), `${url}\n`);
  fs.writeFileSync(path.join(workDir, 'server.pid'), String(process.pid));
  console.log(`unpack: ${url}`);
  console.log(`作業フォルダ: ${workDir}`);
  console.log(`メインのセッション: ${main.id || '(見つかりません)'}`);
  console.log(`分身を動かす場所: ${main.spawnCwd}`);
  console.log(`メインの権限モード: ${main.mode || '(分かりません)'}${main.autoRun ? ' → SQLは確認なしで実行します' : ''}`);
  if (!claude) console.log('Claude との接続: まだありません（質問の API は 501 を返します）');
  if (!args['no-open']) openBrowser(url);
}

const args = parseArgs(process.argv.slice(2));
const run = typeof args.cleanup === 'string' ? cleanup(args.cleanup) : serve(args);
run.catch((e: unknown) => {
  console.error(e instanceof Error ? e.stack || e.message : e);
  process.exit(1);
});
