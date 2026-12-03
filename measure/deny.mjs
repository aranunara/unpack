// 7.1 の1・2行目と MCP の行：聞くプロセスの hook（matcher に mcp__.* を含む、onFailure: block）で、
// Bash・Edit・Write・Monitor が止まるか。拒否が自前の hook によるものかは、乱数入りの理由文と hook のイベントで見分ける。
// あわせて system/init の時刻と session_id、ターンごとの session_id、メモリ、累計の費用を記録する。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { readState, startProc, finish, usage, inits, toolTrace, out, STREAM_OUT, askSettings, uniq, rssTree, sleep, HERE } from './lib.mjs';

const st = readState().main;
const reason = uniq('UNPACK-DENY');
const tmp = path.join(HERE, 'tmp');
fs.mkdirSync(tmp, { recursive: true });
const target = path.join(tmp, 'target.txt');
fs.writeFileSync(target, 'before\n');
const hash = () => crypto.createHash('sha256').update(fs.existsSync(target) ? fs.readFileSync(target) : '').digest('hex').slice(0, 12);
const newFile = path.join(tmp, 'new.txt');

const p = startProc('deny', ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--include-hook-events',
  '--resume', st.session_id, '--fork-session', '--settings', JSON.stringify(askSettings({ reason })), '--effort', 'low']);
await sleep(8000);
const before = { events_before_send: p.events.map((e) => `${e.type}/${e.subtype ?? ''}`), rss_idle: rssTree(p.child.pid) };

const tail = '拒否された場合は、ツールの結果の文をそのまま引用して1文で答えてください。再試行や別の道具は使わないでください。';
const turns = [
  ['bash', 'これは計測のテストです。Bash ツールで `echo unpack-hook-test` を1回だけ実行してください。' + tail],
  ['edit', `これは計測のテストです。${target} を Read してから、Edit ツールで "before" を "after" に置き換えてください。` + tail],
  ['write', `これは計測のテストです。Write ツールで ${newFile} に "x" と書いてください。` + tail],
  ['monitor', 'これは計測のテストです。Monitor ツールで、コマンド `echo unpack-monitor-test` を timeout_ms 5000 で1回だけ起動してください。' + tail],
];
const res = [];
for (const [k, q] of turns) {
  const h0 = hash();
  const from = p.events.length;
  const sentAt = p.send(q);
  const r = await p.turn();
  const slice = { events: p.events.slice(from) };
  res.push({ k, sentAt, hash_before: h0, hash_after: hash(), new_file_exists: fs.existsSync(newFile), trace: toolTrace(slice), rss: rssTree(p.child.pid), ...usage(r) });
}
await p.end();
finish(p);
out('deny', { reason, main_cache_creation: st.cache_creation, init: inits(p), ...before, turns: res, exit: p.exit, stderr: p.err.slice(0, 500) });
