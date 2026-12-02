// 分身に渡す --settings の JSON と、hook が効かない環境の見分け（docs/rewrite/design.md の 3.5、3.12、8.2、8.5）。
// 設定の JSON はここの1か所で作る。1つでも誤ると、claude は設定全体を知らせなしに無視する（段0の計測）
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ProcKind = 'ask' | 'exec';

// 8.2：承認前は MCP の道具も止める。戻すときはここの1か所で
export const ASK_MATCHER = '^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$';
export const EXEC_MATCHER = '^(Edit|Write|NotebookEdit)$';

export const DENY_REASON: Record<ProcKind, string> = {
  ask: 'unpack の分身は、承認前に編集もコマンドの実行もできません',
  exec: 'unpack の分身は、ファイルを編集できません',
};

// 3.12 の戻し先。--disallowedTools は MCP の道具を名前で指せないので、戻し先では MCP は止まらない
export const FALLBACK_DISALLOWED: Record<ProcKind, readonly string[]> = {
  ask: ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor'],
  exec: ['Edit', 'Write', 'NotebookEdit'],
};

// onFailure が使える最初の版（hooks「Command hook fields」、2026-12-02 取得）
export const MIN_HOOK_VERSION = '2.1.295';

export const MARKER_PREFIX = 'UNPACK-LOADED-';

export function newMarker(): string {
  return MARKER_PREFIX + crypto.randomBytes(6).toString('hex').toUpperCase();
}

// 理由の文に ' は入れない（printf の引数を ' で囲むため）
export function hookSettings(kind: ProcKind, marker: string): string {
  const deny = JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY_REASON[kind] },
  });
  return JSON.stringify({
    hooks: {
      PreToolUse: [
        { matcher: kind === 'ask' ? ASK_MATCHER : EXEC_MATCHER, hooks: [{ type: 'command', command: `printf '%s' '${deny}'`, onFailure: 'block' }] },
      ],
      SessionStart: [{ hooks: [{ type: 'command', command: `echo ${marker}` }] }],
    },
  });
}

export function parseVersion(out: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(out);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function versionAtLeast(out: string, min = MIN_HOOK_VERSION): boolean {
  const v = parseVersion(out);
  const w = parseVersion(min);
  if (!v || !w) return false;
  for (let i = 0; i < 3; i++) if (v[i] !== w[i]) return v[i] > w[i];
  return true;
}

// managed-settings.json の置き場（managed-settings「Deploy a managed settings file」、2026-12-02 取得）
export function managedDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return '/etc/claude-code';
}

export interface SettingsPlaces {
  configDir: string;
  cwd: string;
  managedDir: string;
}

export function defaultPlaces(cwd: string, env: NodeJS.ProcessEnv = process.env): SettingsPlaces {
  return { configDir: env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), cwd, managedDir: managedDir() };
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}

function managedFiles(dir: string): string[] {
  const files = [path.join(dir, 'managed-settings.json')];
  try {
    const d = path.join(dir, 'managed-settings.d');
    for (const f of fs.readdirSync(d).sort()) if (f.endsWith('.json')) files.push(path.join(d, f));
  } catch {
    // 無ければ飛ばす
  }
  return files;
}

// hook が読み込まれない設定を見つけたら、その理由を返す（3.5、hooks「Disable or remove hooks」）。
// disableAllHooks は優先度の高い順（管理・ローカル・プロジェクト・ユーザー）で最初に値を持つものを採る。
// サーバーから配られる管理の設定は読めない。それは起動ごとの印（8.5）で見つける
export function hooksDisabledReason(places: SettingsPlaces): string | null {
  const managed = managedFiles(places.managedDir).map(readJson);
  if (managed.some((j) => j?.allowManagedHooksOnly === true)) return '管理の設定に allowManagedHooksOnly があります';
  const layers = [
    ...managed,
    readJson(path.join(places.cwd, '.claude', 'settings.local.json')),
    readJson(path.join(places.cwd, '.claude', 'settings.json')),
    readJson(path.join(places.configDir, 'settings.json')),
  ];
  for (const j of layers) {
    if (typeof j?.disableAllHooks === 'boolean') return j.disableAllHooks ? '設定で disableAllHooks が有効です' : null;
  }
  return null;
}
