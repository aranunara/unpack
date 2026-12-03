// 手元の差分・head の有無・リポジトリの根（docs/rewrite/design.md の 2.3、4.1）。読み取りだけ。
// git と gh は引数の配列で呼び、シェルを通さない。渡す値は形を検査してから使う。
import { execFile } from 'node:child_process';
import path from 'node:path';
import type { DiffQuery, DiffResponse } from '../shared/api.ts';

export interface ToolResult {
  ok: boolean;
  out: string;
  err: string;
}

export type ToolRunner = (cmd: 'git' | 'gh', args: string[]) => Promise<ToolResult>;

export const SAFE_REF = /^(?!-)[A-Za-z0-9._/^~-]{1,100}$/;
export const SAFE_REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function safeRelPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > 500 || p.includes('\0') || p.startsWith('-') || path.isAbsolute(p)) return false;
  return !p.split('/').includes('..');
}

export function execRunner(cwd: string): ToolRunner {
  return (cmd, args) =>
    new Promise((resolve) => {
      execFile(cmd, args, { cwd, maxBuffer: 8 * 1024 * 1024, timeout: 20000 }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || err?.message || '') });
      });
    });
}

export function pickFileDiff(all: string, file: string): string {
  return all.split(/^(?=diff --git )/m).find((part) => part.split('\n')[0].endsWith(` b/${file}`)) || '';
}

export class Git {
  private readonly run: ToolRunner;
  private root: string | null = null;
  private headOnRemoteCache: boolean | null | undefined;

  constructor(run: ToolRunner) {
    this.run = run;
  }

  // 画面が VS Code のリンクと vim のコマンドを作るのに使う
  async repoRoot(): Promise<string> {
    if (this.root === null) {
      const r = await this.run('git', ['rev-parse', '--show-toplevel']);
      this.root = r.ok ? r.out.trim() : '';
    }
    return this.root;
  }

  // 本筋の1行目の <!-- source: … --> の head が GitHub にあるか。分からなければ null
  async headOnRemote(markdown: string): Promise<boolean | null> {
    if (this.headOnRemoteCache !== undefined) return this.headOnRemoteCache;
    const m = /<!--\s*source:\s*([\s\S]*?)-->/.exec(markdown || '');
    const get = (k: string) => {
      const r = m && new RegExp(`\\b${k}=([^\\s>]+)`).exec(m[1]);
      return r ? r[1] : '';
    };
    const head = get('head');
    const repo = get('repo');
    let result: boolean | null = null;
    if (head && SAFE_REF.test(head)) {
      const local = await this.run('git', ['branch', '-r', '--contains', head]);
      if (local.ok && local.out.trim()) result = true;
      else if (repo && SAFE_REPO.test(repo)) result = (await this.run('gh', ['api', `repos/${repo}/commits/${head}`, '--jq', '.sha'])).ok;
      else if (local.ok) result = false;
    }
    this.headOnRemoteCache = result;
    return result;
  }

  async fileDiff(q: Partial<DiffQuery>): Promise<DiffResponse> {
    const { file, base = '', head = '', pr = '', repo = '' } = q;
    if (!safeRelPath(file)) return { ok: false, error: 'ファイルのパスが不正です。' };
    if (base && !SAFE_REF.test(base)) return { ok: false, error: 'base の形が不正です。' };
    if (head && !SAFE_REF.test(head)) return { ok: false, error: 'head の形が不正です。' };
    if (pr && !/^\d{1,7}$/.test(pr)) return { ok: false, error: 'PR の番号が不正です。' };
    if (repo && !SAFE_REPO.test(repo)) return { ok: false, error: 'リポジトリ名が不正です。' };
    const has = async (ref: string) => !ref || (await this.run('git', ['cat-file', '-e', `${ref}^{commit}`])).ok;
    if ((await has(base)) && (await has(head))) {
      const range = base ? (head ? `${base}...${head}` : base) : 'HEAD';
      const r = await this.run('git', ['diff', '--no-color', '--no-ext-diff', range, '--', file]);
      if (r.ok) return { ok: true, diff: r.out, via: `git diff ${range}（手元）` };
      if (!pr) return { ok: false, error: r.err.slice(0, 400) };
    }
    if (pr) {
      const r = await this.run('gh', ['pr', 'diff', pr, '--color', 'never', ...(repo ? ['--repo', repo] : [])]);
      if (!r.ok) return { ok: false, error: `gh pr diff で取れませんでした：${r.err.slice(0, 400)}` };
      return { ok: true, diff: pickFileDiff(r.out, file), via: `gh pr diff ${pr}` };
    }
    return { ok: false, error: '手元に該当のコミットがありません。git fetch してから開き直してください。' };
  }
}
