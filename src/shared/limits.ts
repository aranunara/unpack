// サーバーと画面が共有する定数（docs/rewrite/design.md の 2.3）。

// '' は --model を渡さない
export const MODEL_CHOICES = ['', 'fable', 'opus', 'sonnet', 'haiku'] as const;
export type Model = (typeof MODEL_CHOICES)[number];
export const DEFAULT_MODEL: Model = '';

// claude --help の --effort の値
export const EFFORT_CHOICES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORT_CHOICES)[number];
export const DEFAULT_EFFORT: Effort = 'low';

export const ANCHOR_MAX_CHARS = 4000;
export const LATER_BODY_MAX_CHARS = 8000;
export const REQUEST_BODY_MAX_BYTES = 5_000_000;
export const OVERVIEW_MAX_ITEMS = 5;
export const SQL_RESULT_MAX_ROWS = 200;

export const DELTA_FLUSH_MS = 50;
export const UNACKED_JOB_TTL_MS = 30 * 60 * 1000;
export const TURN_TIMEOUT_SEC_DEFAULT = 300;
export const STOP_GRACE_MS = 3000;
