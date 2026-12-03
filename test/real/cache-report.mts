// 段8：メインからの最初の分岐で、メインのメッセージの分のキャッシュを読めたかを、記録の写しから並べる（費用はかからない）。
//   node test/real/cache-report.mts <accept.mts の記録のフォルダ>
// 記録の写し（<記録>/records/<スラッグ>/*.jsonl）の api-request・api-request-blob・assistant の行を読み、
// 各リクエストのメッセージの並び（blob のハッシュ）、キャッシュの区切りの位置、usage を出す。
// メインの最後のリクエストと各分岐の最初のリクエストで、メッセージの先頭が何件同じか、区切りのあいだに何ブロックあるかを比べる。
import fs from 'node:fs';
import path from 'node:path';

type Json = Record<string, any>;
const dir = process.argv[2];
if (!dir) throw new Error('記録のフォルダを渡してください');
const results: Json = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
const mainId: string = results.mainId;

interface Req {
  at: string;
  querySource: string;
  thread: Json;
  hashes: string[];
  cacheControl: Json[];
  params: Json;
  shapeHash: string;
  usage: Json | null;
}

function load(file: string) {
  const blobs = new Map<string, Json>();
  const reqs: Req[] = [];
  let prev: string[] = [];
  let cur: Req | null = null;
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l) continue;
    let j: Json;
    try {
      j = JSON.parse(l);
    } catch {
      continue;
    }
    if (j.type === 'api-request-blob') blobs.set(j.hash, j.message);
    else if (j.type === 'api-request') {
      const keep = j.keep ?? 0;
      const hashes = [...prev.slice(0, keep), ...(j.tail ?? [])];
      prev = hashes;
      cur = { at: j.timestamp, querySource: j.querySource, thread: j.thread, hashes, cacheControl: j.cacheControl ?? [], params: j.params ?? {}, shapeHash: j.shapeHash, usage: null };
      reqs.push(cur);
    } else if (j.type === 'assistant' && cur && !cur.usage) {
      const u = j.message?.usage ?? {};
      cur.usage = { cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens, input: u.input_tokens, ttl: u.cache_creation };
    }
  }
  return { blobs, reqs };
}

const files: string[] = [];
const recDir = path.join(dir, 'records');
for (const slug of fs.existsSync(recDir) ? fs.readdirSync(recDir) : []) {
  for (const f of fs.readdirSync(path.join(recDir, slug))) if (f.endsWith('.jsonl')) files.push(path.join(recDir, slug, f));
}
const sessions = new Map(files.map((f) => [path.basename(f, '.jsonl'), load(f)]));
const allBlobs = new Map<string, Json>();
for (const s of sessions.values()) for (const [h, m] of s.blobs) allBlobs.set(h, m);

const blocks = (h: string): number => {
  const m = allBlobs.get(h);
  if (!m) return NaN;
  return Array.isArray(m.content) ? m.content.length : 1;
};
const bp = (r: Req) => r.cacheControl.filter((c) => c.path?.[0] === 'messages').map((c) => ({ msg: c.path[1], block: c.path[3] ?? null }));
const describe = (r: Req) => ({
  at: r.at,
  querySource: r.querySource,
  thread: r.thread?.type,
  messages: r.hashes.length,
  blocksPerMessage: r.hashes.map(blocks),
  roles: r.hashes.map((h) => allBlobs.get(h)?.role?.[0] ?? '?').join(''),
  breakpoints: bp(r),
  effort: r.params.output_config?.effort,
  thinking: r.params.thinking,
  context_management: r.params.context_management,
  betas: (r.params.betas ?? []).length,
  shapeHash: r.shapeHash?.slice(0, 12),
  usage: r.usage,
});

const main = sessions.get(mainId);
const out: Json = { mainId, main: main ? main.reqs.map(describe) : null, forks: [] as Json[] };
const mainLast = main?.reqs[main.reqs.length - 1];
for (const [id, s] of sessions) {
  if (id === mainId || !s.reqs.length) continue;
  const first = s.reqs[0];
  const entry: Json = { id, first: describe(first), requests: s.reqs.length };
  if (mainLast) {
    let common = 0;
    while (common < Math.min(first.hashes.length, mainLast.hashes.length) && first.hashes[common] === mainLast.hashes[common]) common++;
    const mb = bp(mainLast).at(-1);
    const fb = bp(first).at(-1);
    // 分岐の区切りから、メインの区切りまで遡るあいだのブロック数（区切りのブロックを含む）
    let between: number | null = null;
    if (mb && fb && common > mb.msg) {
      between = 0;
      for (let i = mb.msg; i <= fb.msg; i++) {
        const n = blocks(first.hashes[i]);
        const from = i === mb.msg ? (mb.block ?? 0) : 0;
        const to = i === fb.msg ? (fb.block ?? n - 1) : n - 1;
        between += to - from + 1;
      }
    }
    entry.vsMain = {
      commonPrefixMessages: common,
      mainMessages: mainLast.hashes.length,
      mainBreakpoint: mb ?? null,
      forkBreakpoint: fb ?? null,
      blocksFromMainBreakpointToForkBreakpoint: between,
      sameShape: first.shapeHash === mainLast.shapeHash,
      sameParams: JSON.stringify({ ...first.params, betas: undefined }) === JSON.stringify({ ...mainLast.params, betas: undefined }),
      sameBetas: JSON.stringify(first.params.betas) === JSON.stringify(mainLast.params.betas),
      paramsDiff: Object.fromEntries(
        [...new Set([...Object.keys(first.params), ...Object.keys(mainLast.params)])]
          .filter((k) => JSON.stringify(first.params[k]) !== JSON.stringify(mainLast.params[k]))
          .map((k) => [k, { main: mainLast.params[k], fork: first.params[k] }]),
      ),
    };
  }
  out.forks.push(entry);
}
out.forks.sort((a: Json, b: Json) => String(a.first.at).localeCompare(String(b.first.at)));
const file = path.join(dir, 'cache-report.json');
fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
for (const f of out.forks) {
  console.log(
    `${f.first.at} ${f.id.slice(0, 8)} ${f.first.thread} msgs=${f.first.messages} roles=${f.first.roles} bp=${JSON.stringify(f.first.breakpoints)} read=${f.first.usage?.cache_read} write=${f.first.usage?.cache_creation} common=${f.vsMain?.commonPrefixMessages} between=${f.vsMain?.blocksFromMainBreakpointToForkBreakpoint} shape=${f.vsMain?.sameShape} params=${f.vsMain?.sameParams}`,
  );
}
if (out.main) for (const r of out.main) console.log(`main ${r.at} ${r.thread} msgs=${r.messages} roles=${r.roles} bp=${JSON.stringify(r.breakpoints)} read=${r.usage?.cache_read} write=${r.usage?.cache_creation} effort=${r.effort}`);
console.log(`→ ${file}`);
