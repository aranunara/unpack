// 追加の計測：メインと分岐の思考量（--effort）がそろっていれば、最初の分岐がメインのメッセージの分のキャッシュを読めるか。
// 1. --effort low でメインを作る。2. 聞くプロセスの引数のすべて（--effort low）で分岐する。3. 同じメインを --effort high で分岐する。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BIN, CWD, checkBudget, ledger, writeState, uniq, out, startProc, finish, usage, inits, STREAM_OUT, askSettings } from './lib.mjs';

const body = fs.readFileSync(path.join(CWD, 'docs/rewrite/design.md'), 'utf8').split('\n').slice(0, 330).join('\n');
const firstReqs = (p) => p.events.filter((e) => e.type === 'stream_event' && e.event?.type === 'message_start').map((e) => { const u = e.event.message.usage; return { input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens }; });

checkBudget('effort-main');
const word = uniq('KIWI');
const main = await new Promise((resolve) => {
  const c = spawn(BIN, ['-p', `合言葉は ${word} です。\n\n<doc>\n${body}\n</doc>\n\nこれは unpack の計測用のメインです。短く OK とだけ答えて。`, '--output-format', 'json', '--effort', 'low'], { cwd: CWD, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let s = ''; c.stdout.on('data', (d) => { s += d; });
  c.on('close', () => resolve(JSON.parse(s)));
});
ledger({ name: 'effort-main', cost_usd: main.total_cost_usd, marginal_usd: main.total_cost_usd, recorded: true, session_id: main.session_id });
writeState({ mainLow: { word, session_id: main.session_id } });
const R = { main: { session_id: main.session_id, usage: main.usage } };

for (const [k, effort, q] of [
  ['low', 'low', 'これは計測のテストです。この会話の最初のメッセージにある合言葉だけを答えてください。'],
  ['high', 'high', 'これは計測のテストです。この会話の最初のメッセージにある合言葉を、そのまま1回だけ書いてください。'],
]) {
  const sid = crypto.randomUUID();
  const args = ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--include-hook-events',
    '--resume', main.session_id, '--fork-session', '--session-id', sid,
    '--settings', JSON.stringify(askSettings({ reason: uniq('UNPACK-DENY') })), '--effort', effort];
  const p = startProc(`effort-fork-${k}`, args);
  p.send(q);
  const r = await p.turn();
  R[k] = { argv: args, requested_session_id: sid, expect: word, init: inits(p), requests: firstReqs(p), ...usage(r), eof: await p.end() };
  finish(p);
}
out('effort', R);
