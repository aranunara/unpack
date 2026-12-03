// 取得元と GitHub の URL。skill/unpack/app/public/app.js:1641-1668 の移植。
// 取得元と head の有無は、グローバルに持たず引数で受ける。
import { maskCode } from './split.ts';

export interface SourceInfo {
  repo?: string;
  pr?: string;
  base?: string;
  head?: string;
}

const REF_RE = /^(?!-)[A-Za-z0-9._/^~-]{1,100}$/;

// 本筋の1行目の <!-- source: repo=… pr=… base=… head=… -->。値は形を検査してから使う
export function parseSource(markdown: unknown): SourceInfo | null {
  const text = String(markdown || '');
  const m = /<!--\s*source:\s*([\s\S]*?)-->/.exec(maskCode(text));
  if (!m) return null;
  const o: Record<string, string> = {};
  text.slice(m.index, m.index + m[0].length).replace(/\b(repo|pr|base|head)=([^\s>]+)/g, (_, k: string, v: string) => {
    o[k] = v;
    return '';
  });
  if (o.repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(o.repo)) delete o.repo;
  if (o.pr && !/^\d{1,7}$/.test(o.pr)) delete o.pr;
  (['base', 'head'] as const).forEach((k) => {
    if (o[k] && !REF_RE.test(o[k])) delete o[k];
  });
  return Object.keys(o).length ? o : null;
}

async function sha256hex(s: string): Promise<string> {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// PR でなく、head が GitHub に無い（push 前）なら、ファイルのリンクは作れない
export const headMissingOnGithub = (source: SourceInfo | null, headOnRemote: boolean | null): boolean =>
  !!(source && !source.pr && source.head && headOnRemote === false);

export const headMissingNote = (source: SourceInfo & { head: string }): string =>
  `コミット ${source.head.slice(0, 7)} は GitHub にまだありません（push すると開けます）`;

// GitHub の該当行。PR なら Files changed の行（アンカーはファイルパスの SHA-256）、なければ head のコミットのファイル
export async function githubUrl(source: SourceInfo | null, headOnRemote: boolean | null, file: string, from: number, to: number): Promise<string | null> {
  if (!source || !source.repo || !file || headMissingOnGithub(source, headOnRemote)) return null;
  const rng = (p: string) => (from ? `${p}${from}${to && to !== from ? `-${p}${to}` : ''}` : '');
  if (source.pr) return `https://github.com/${source.repo}/pull/${source.pr}/files#diff-${await sha256hex(file)}${rng('R')}`;
  if (source.head) return `https://github.com/${source.repo}/blob/${source.head}/${file.split('/').map(encodeURIComponent).join('/')}${from ? '#' + rng('L') : ''}`;
  return null;
}
