// SQL の検査（docs/rewrite/design.md の 1.2、1.4、3.7）。
// 検査したものと実行するものを同じにするため、正規化した SQL を返す。

// 文字列の中の -- や /* を壊さずに、コメントだけを取り除く
export function stripComments(src: string): string {
  const s = String(src);
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"') {
      out += c;
      i++;
      while (i < s.length) {
        if (s[i] === c) {
          if (s[i + 1] === c) {
            out += c + c;
            i += 2;
            continue;
          }
          out += c;
          i++;
          break;
        }
        out += s[i];
        i++;
      }
      continue;
    }
    if (c === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// 文字列の中身も含めて全体を調べる。方言ごとに引用符の扱いが違うので、中身を伏せると抜け道になる
export const WRITE_WORDS = [
  'insert', 'update', 'delete', 'drop', 'truncate', 'alter', 'create', 'grant', 'revoke', 'copy', 'vacuum', 'call', 'do',
  'into', 'merge', 'lock', 'set', 'refresh', 'upsert', 'execute', 'exec', 'reindex', 'unload', 'pragma', 'setval', 'nextval',
] as const;
const WRITE_RE = new RegExp(`\\b(${WRITE_WORDS.join('|')})\\b`, 'i');

export type SqlCheck = { ok: true; sql: string } | { ok: false; error: string };

export function checkSql(raw: unknown): SqlCheck {
  if (typeof raw !== 'string') return { ok: false, error: 'SQLが空です。' };
  const sql = stripComments(raw).trim().replace(/;\s*$/, '');
  if (!sql) return { ok: false, error: 'SQLが空です。' };
  if (sql.includes(';')) return { ok: false, error: '複数の文はまとめて実行できません。SELECT を1つにしてください。' };
  if (!/^(select|with)\b/i.test(sql)) return { ok: false, error: 'select か with で始まるSQLだけ実行できます。' };
  const m = WRITE_RE.exec(sql);
  if (m) return { ok: false, error: `参照以外の操作（${m[1]}）が含まれています。実行できるのは参照だけです。` };
  return { ok: true, sql };
}
