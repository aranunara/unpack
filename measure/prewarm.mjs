// 7.1 の行：メッセージを送る前の予備のプロセス（予熱）に費用がかかるか。予熱で最初の文字までの時間がどれだけ縮むか。
// あわせて、--settings に置いた SessionStart の hook で、設定が読み込まれたことをメッセージの前に確かめられるか（費用なしの確認）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readState, startProc, finish, usage, out, STREAM_OUT, askSettings, uniq, sleep, rssTree, CWD } from './lib.mjs';

const th = readState().thread2;
const projDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', CWD.replace(/[^A-Za-z0-9]/g, '-'));
const Q = 'これは計測のテストです。このスレッドの合言葉だけを答えてください。';
const R = {};
const firstText = (p, from) => p.events.slice(from).find((e) => e.type === 'stream_event' && e.event?.delta?.type === 'text_delta')?._t;

// A. 予熱あり：起動して 20 秒待ち、それから送る。
{
  const sid = crypto.randomUUID();
  const p = startProc('prewarm-warm', ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--resume', th.session_id, '--fork-session', '--session-id', sid, '--settings', JSON.stringify(askSettings({ reason: uniq('UNPACK-DENY') })), '--effort', 'low']);
  await sleep(20000);
  const idle = { events: p.events.map((e) => `${e.type}/${e.subtype ?? ''}`), session_file_exists: fs.existsSync(path.join(projDir, `${sid}.jsonl`)), rss: rssTree(p.child.pid) };
  const from = p.events.length;
  const sentAt = p.send(Q);
  const r = await p.turn();
  R.warm = { idle, first_text_after_send_ms: firstText(p, from) - sentAt, turn_ms: r._t - sentAt, ...usage(r), eof: await p.end() };
  finish(p);
}
// B. 予熱なし：起動してすぐ送る。
{
  const p = startProc('prewarm-cold', ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--resume', th.session_id, '--fork-session', '--settings', JSON.stringify(askSettings({ reason: uniq('UNPACK-DENY') })), '--effort', 'low']);
  const sentAt = p.send(Q);
  const r = await p.turn();
  R.cold = { first_text_after_send_ms: firstText(p, 0) - sentAt, turn_ms: r._t - sentAt, ...usage(r), eof: await p.end() };
  finish(p);
}
// C. 設定の読み込みの確認：SessionStart の hook が印を出すか。正しい設定と、onFailure の値を誤った設定。メッセージは送らない。
for (const [k, bad] of [['probe_ok', false], ['probe_bad', true]]) {
  const mark = uniq('UNPACK-LOADED');
  const s = askSettings({ reason: 'probe' });
  if (bad) s.hooks.PreToolUse[0].hooks[0].onFailure = 'blokc';
  s.hooks.SessionStart = [{ hooks: [{ type: 'command', command: `echo ${mark}` }] }];
  const p = startProc(`prewarm-${k}`, ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--include-hook-events', '--resume', th.session_id, '--fork-session', '--settings', JSON.stringify(s), '--effort', 'low']);
  await sleep(6000);
  const hooks = p.events.filter((e) => e.type === 'system' && /hook/.test(e.subtype || '')).map((e) => ({ t: e._t, subtype: e.subtype, hook_name: e.hook_name, stdout: e.stdout, outcome: e.outcome }));
  const eof = await p.end();
  R[k] = { mark, marker_seen: hooks.some((h) => String(h.stdout || '').includes(mark)), hooks, results: p.results.length, eof, exit: p.exit, stderr: p.err.slice(0, 300) };
  finish(p);
}
out('prewarm', R);
