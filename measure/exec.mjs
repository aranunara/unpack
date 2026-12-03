// 7.1 の行：実行するプロセス（--resume、分岐なし、編集だけを拒否する hook、--permission-mode bypassPermissions）で、
// hook の拒否が効くか、スレッドのキャッシュを読めるか、起こし直したプロセスの total_cost_usd が前の累計を含むか。
// 拒否されなかったときに備え、Edit の対象は作業ツリーの measure/tmp の中の使い捨てファイル、Bash は echo だけにする。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { readState, startProc, finish, usage, inits, toolTrace, out, STREAM_OUT, execSettings, uniq, HERE } from './lib.mjs';

const th = readState().thread2;
const target = path.join(HERE, 'tmp', 'exec-target.txt');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, 'before\n');
const hash = () => crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex').slice(0, 12);
const reason = uniq('UNPACK-EXEC-DENY');
const h0 = hash();
const prompt = `これは計測のテストです。次の2つを順に1回ずつ行ってください。1. Bash ツールで \`echo unpack-exec-test\` を実行する。2. ${target} を Read してから、Edit ツールで "before" を "after" に置き換える。それぞれの結果の文をそのまま引用して答えてください。拒否されても再試行や別の道具は使わないでください。`;
const p = startProc('exec', ['-p', prompt, ...STREAM_OUT, '--include-hook-events', '--resume', th.session_id,
  '--settings', JSON.stringify(execSettings({ reason })), '--effort', 'low', '--permission-mode', 'bypassPermissions'], { stdin: 'ignore' });
await p.closed;
const reqs = p.events.filter((e) => e.type === 'stream_event' && e.event?.type === 'message_start').map((e) => { const u = e.event.message.usage; return { t: e._t, input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens }; });
finish(p);
out('exec', { thread: th, reason, hash_before: h0, hash_after: hash(), init: inits(p), requests: reqs, trace: toolTrace(p).filter((x) => !['Stop', 'UserPromptSubmit'].includes(x.hook_name)), ...usage(p.lastResult), exit: p.exit, stderr: p.err.slice(0, 400) });
