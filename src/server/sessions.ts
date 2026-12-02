// メインのセッションの探索と、分岐セッションの記録の削除（docs/rewrite/design.md の 2.3、3.11）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SESSIONS_FILE = 'sessions.txt';

// claude は CLAUDE_CONFIG_DIR があればそこに記録を置く（推測：設計書は ~/.claude と書いている）
export function projectsDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(base, 'projects');
}

export const slugOf = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

function sessionFile(base: string, id: string): string | null {
  if (!id || id.includes('/') || id.includes('\\') || id.includes('\0')) return null;
  let slugs: string[];
  try {
    slugs = fs.readdirSync(base);
  } catch {
    return null;
  }
  for (const slug of slugs) {
    const file = path.join(base, slug, `${id}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

export function findLatestSession(base: string, cwd: string): string | null {
  try {
    const dir = path.join(base, slugOf(cwd));
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return files.length ? files[0].f.replace(/\.jsonl$/, '') : null;
  } catch {
    return null;
  }
}

export function cwdOfSession(base: string, id: string | null): string | null {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (const line of buf.subarray(0, n).toString('utf8').split('\n')) {
      try {
        const j = JSON.parse(line);
        if (typeof j.cwd === 'string' && j.cwd) return j.cwd;
      } catch {
        // 途中で切れた行
      }
    }
  } catch {
    // 読めなければ分からない
  }
  return null;
}

export function permissionModeOf(base: string, id: string | null): string | null {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  let mode: string | null = null;
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('permissionMode')) continue;
      try {
        const j = JSON.parse(line);
        if (typeof j.permissionMode === 'string' && j.permissionMode) mode = j.permissionMode;
      } catch {
        // 壊れた行は飛ばす
      }
    }
  } catch {
    return null;
  }
  return mode;
}

export interface MainSession {
  id: string | null;
  spawnCwd: string;
  mode: string | null;
  autoRun: boolean;
}

// SKILL.md が置き換えられなかった `${…}` は渡されなかったものとして扱う
export function resolveMainSession(base: string, given: string | undefined, projectCwd: string): MainSession {
  const id = given && !given.includes('${') ? given : findLatestSession(base, projectCwd);
  const mode = permissionModeOf(base, id);
  return { id, spawnCwd: cwdOfSession(base, id) || projectCwd, mode, autoRun: mode === 'bypassPermissions' };
}

// 分岐で作ったセッションを覚え、片付けで消す。メインの ID と UUID でない ID は消さない（3.11）
export class ForkedSessions {
  readonly ids = new Set<string>();
  private readonly base: string;
  private readonly workDir: string;
  private readonly mainId: string | null;
  private readonly spawnCwd: string | null;

  constructor(opts: { base: string; workDir: string; mainId: string | null; spawnCwd: string | null }) {
    this.base = opts.base;
    this.workDir = opts.workDir;
    this.mainId = opts.mainId;
    this.spawnCwd = opts.spawnCwd;
  }

  record(id: string): void {
    if (!UUID.test(id) || id === this.mainId || this.ids.has(id)) return;
    this.ids.add(id);
    fs.appendFileSync(path.join(this.workDir, SESSIONS_FILE), `${id}\n`);
  }

  // 消す前に、プロセスをすべて止め終えておくこと（3.11）
  deleteAll(): string[] {
    const ids = new Set(this.ids);
    for (const id of readSessionsFile(this.workDir)) ids.add(id);
    const removed: string[] = [];
    for (const id of ids) {
      if (!UUID.test(id) || id === this.mainId) continue;
      if (deleteRecord(this.base, id, this.spawnCwd)) removed.push(id);
    }
    return removed;
  }
}

export function readSessionsFile(workDir: string): string[] {
  try {
    return fs
      .readFileSync(path.join(workDir, SESSIONS_FILE), 'utf8')
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => UUID.test(s));
  } catch {
    return [];
  }
}

// spawnCwd が分からない（--cleanup で自分で消す）ときは、すべてのプロジェクトから探す
function deleteRecord(base: string, id: string, spawnCwd: string | null): boolean {
  const dirs: string[] = [];
  if (spawnCwd) dirs.push(path.join(base, slugOf(spawnCwd)));
  else {
    try {
      for (const slug of fs.readdirSync(base)) dirs.push(path.join(base, slug));
    } catch {
      return false;
    }
  }
  let removed = false;
  for (const dir of dirs) {
    const file = path.join(dir, `${id}.jsonl`);
    const sub = path.join(dir, id);
    if (fs.existsSync(file) || fs.existsSync(sub)) removed = true;
    fs.rmSync(file, { force: true });
    fs.rmSync(sub, { recursive: true, force: true });
  }
  return removed;
}
