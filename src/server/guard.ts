// 合言葉・Host・Origin の検査と、返すヘッダ（docs/rewrite/design.md の 4.3）。
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { TOKEN_HEADER, TOKEN_QUERY } from '../shared/api.ts';

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export const newToken = (): string => crypto.randomBytes(16).toString('hex');

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  // 長さを先に比べてから、定数時間で比べる
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 断る理由を返す。通すときは null。合言葉を URL で受けるのは SSE だけ（EventSource はヘッダを付けられない）
export function denyReason(req: IncomingMessage, url: URL, opts: { token: string; port: number; allowQueryToken: boolean }): string | null {
  const { port } = opts;
  const host = (req.headers.host || '').trim();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return 'ホスト名が違います';
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return '別のページからは操作できません';
  const header = req.headers[TOKEN_HEADER.toLowerCase()];
  const given = (typeof header === 'string' ? header : '') || (opts.allowQueryToken ? url.searchParams.get(TOKEN_QUERY) || '' : '');
  if (!sameToken(given, opts.token)) return '合言葉が違います';
  return null;
}
