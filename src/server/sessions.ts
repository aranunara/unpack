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

// claude は記録を cwd の実体のパスのスラッグに置く（macOS の一時フォルダは /var → /private/var のリンク。段8の実機の確認）。
// 渡されたパスと実体のパスの両方のスラッグを、重ねずに返す
export function slugsOf(cwd: string): string[] {
  const out = [slugOf(cwd)];
  try {
    const real = slugOf(fs.realpathSync(cwd));
    if (real !== out[0]) out.push(real);
  } catch {
    // 無いパスは、渡された形だけ
  }
  return out;
}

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
  const files: { f: string; t: number }[] = [];
  for (const slug of slugsOf(cwd)) {
    const dir = path.join(base, slug);
    try {
      for (const f of fs.readdirSync(dir)) if (f.endsWith('.jsonl')) files.push({ f, t: fs.statSync(path.join(dir, f)).mtimeMs });
    } catch {
      // 無いスラッグは飛ばす
    }
  }
  files.sort((a, b) => b.t - a.t);
  return files.length ? files[0].f.replace(/\.jsonl$/, '') : null;
}

// 記録の先頭の行は大きいことがある（-p の最初の質問は1行に入る。段8の実機では cwd の最初の行が 13KB 先だった）。
// 行の切れ目までを少しずつ読み、cwd のある最初の行を探す。上限を超えたら分からないとする
const CWD_SCAN_MAX_BYTES = 16 * 1024 * 1024;
const CWD_SCAN_CHUNK = 64 * 1024;

export function cwdOfSession(base: string, id: string | null): string | null {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(CWD_SCAN_CHUNK);
    let rest = Buffer.alloc(0);
    for (let pos = 0; pos < CWD_SCAN_MAX_BYTES; ) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const data = Buffer.concat([rest, buf.subarray(0, n)]);
      const last = data.lastIndexOf(0x0a);
      const whole = last < 0 ? Buffer.alloc(0) : data.subarray(0, last);
      rest = last < 0 ? data : data.subarray(last + 1);
      for (const line of whole.toString('utf8').split('\n')) {
        if (!line.includes('"cwd"')) continue;
        try {
          const j = JSON.parse(line);
          if (typeof j.cwd === 'string' && j.cwd) return j.cwd;
        } catch {
          // 壊れた行は飛ばす
        }
      }
    }
    // 改行で終わらない最後の行
    const j = JSON.parse(rest.toString('utf8') || 'null');
    if (j && typeof j.cwd === 'string' && j.cwd) return j.cwd;
  } catch {
    // 読めなければ分からない
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}

// 最後に記録された permissionMode を返す。長く使ったメインの記録は大きいので、末尾から少しずつ読み、見つけたら止める
const MODE_SCAN_CHUNK = 64 * 1024;

function modeOfLine(line: string): string | null {
  if (!line.includes('permissionMode')) return null;
  try {
    const j = JSON.parse(line);
    return typeof j.permissionMode === 'string' && j.permissionMode ? j.permissionMode : null;
  } catch {
    // 壊れた行は飛ばす
    return null;
  }
}

export function permissionModeOf(base: string, id: string | null): string | null {
  const file = id ? sessionFile(base, id) : null;
  if (!file) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(MODE_SCAN_CHUNK);
    // carry は、まだ行の頭が読めていない（前のかたまりに続く）部分
    let carry = Buffer.alloc(0);
    for (let pos = fs.fstatSync(fd).size; pos > 0; ) {
      const len = Math.min(MODE_SCAN_CHUNK, pos);
      pos -= len;
      const n = fs.readSync(fd, buf, 0, len, pos);
      const data = Buffer.concat([buf.subarray(0, n), carry]);
      // 改行は UTF-8 の文字の途中に現れないので、バイトのまま切ってよい
      let end = data.length;
      for (let i = data.lastIndexOf(0x0a, end - 1); i >= 0; i = end > 0 ? data.lastIndexOf(0x0a, end - 1) : -1) {
        const mode = modeOfLine(data.subarray(i + 1, end).toString('utf8'));
        if (mode) return mode;
        end = i;
      }
      carry = data.subarray(0, end);
    }
    return modeOfLine(carry.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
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
  if (spawnCwd) for (const slug of slugsOf(spawnCwd)) dirs.push(path.join(base, slug));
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
