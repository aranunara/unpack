// 予備の起動が重なると、印が届くまで（ready）が遅れるかを測る（docs/rewrite/wait-results.md の5章）。
// メッセージは送らないので費用はかからず、分岐の記録も作られない。
//   node measure/spawn-overlap.mts <分岐元のセッション ID> [回数] > measure/results/spawn-overlap.json
// 分岐元は、このリポジトリを cwd にした手元のセッションを使う。起動する claude は ~/.local/bin/claude
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARENT = process.argv[2];
const N = Number(process.argv[3] || 10);
const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const parentFile = fs.readdirSync(projects).map((d) => path.join(projects, d, `${PARENT}.jsonl`)).find((f) => fs.existsSync(f));
if (!parentFile) throw new Error(`分岐元の記録が見つかりません: ${PARENT}`);
const { ResidentProc, DEFAULT_TUNING } = await import(`${ROOT}/src/server/claude/proc.ts`);
const { hookSettings, newMarker } = await import(`${ROOT}/src/server/claude/settings.ts`);
const bin = `${process.env.HOME}/.local/bin/claude`;
const ids: string[] = [];
function launch() {
  const marker = newMarker();
  const sessionId = crypto.randomUUID();
  ids.push(sessionId);
  return new ResidentProc({ bin, cwd: ROOT, env: process.env, resume: PARENT, fork: true, sessionId, choice: { model: '', effort: 'low' }, settings: hookSettings('ask', marker), marker }, DEFAULT_TUNING);
}
async function timed(p: any, t0: number) {
  const r = await p.ready();
  if (!r.ok) throw new Error(`ready 失敗: ${r.message}`);
  return Date.now() - t0;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const out: Record<string, number[]> = { alone: [], pairFirst: [], pairSecond: [], withExit: [] };
for (let i = 0; i < N; i++) {
  // 1本だけ
  {
    const t0 = Date.now();
    const p = launch();
    out.alone.push(await timed(p, t0));
    await p.close();
  }
  await sleep(1500);
  // 2本を同時に（1本目の予備を使い、次の予備をすぐ起こす場面）
  {
    const t0 = Date.now();
    const a = launch();
    const b = launch();
    const [ta, tb] = await Promise.all([timed(a, t0), timed(b, t0)]);
    out.pairFirst.push(ta);
    out.pairSecond.push(tb);
    await Promise.all([a.close(), b.close()]);
  }
  await sleep(1500);
  // 1本の起動と、別の1本の終了が重なる（前の予備を止めながら起こす場面）
  {
    const x = launch();
    await timed(x, Date.now());
    await sleep(1500);
    const t0 = Date.now();
    const closing = x.close();
    const y = launch();
    out.withExit.push(await timed(y, t0));
    await closing;
    await y.close();
  }
  await sleep(1500);
  console.error(`round ${i + 1}/${N}`);
}
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const res = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { median: med(v), min: Math.min(...v), max: Math.max(...v), all: v }]));
console.log(JSON.stringify({ measuredAt: new Date().toISOString(), claude: '2.1.337', parentBytes: fs.statSync(parentFile).size, n: N, ...res, sessionIds: ids }, null, 1));
