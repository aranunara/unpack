// 7.1 の行：SIGINT でターンだけが終わり、プロセスが残るか。stream-json の制御メッセージ（interrupt）で止められるか。
// 分岐元は state.thread2。
import { readState, startProc, finish, usage, out, STREAM_OUT, askSettings, uniq, sleep } from './lib.mjs';

const th = readState().thread2;
const settings = JSON.stringify(askSettings({ reason: uniq('UNPACK-DENY') }));
const LONG = 'これは計測のテストです。1 から 300 までの数を、1行に1つずつ書いてください。ほかには何も書かないでください。';
const AFTER = 'これは計測のテストです。このスレッドの合言葉だけを答えてください。';
const ask = () => ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--resume', th.session_id, '--fork-session', '--settings', settings, '--effort', 'low'];
const kinds = (p, from) => p.events.slice(from).filter((e) => e.type !== 'stream_event').map((e) => ({ t: e._t, type: e.type, subtype: e.subtype, extra: e.type === 'control_response' ? e.response : (e.type === 'result' ? { subtype: e.subtype, is_error: e.is_error, terminal_reason: e.terminal_reason, result: String(e.result ?? '').slice(0, 60) } : undefined) }));
const R = {};

// A. SIGINT
{
  const p = startProc('int-sigint', ask(), { watchdogMs: 120000 });
  p.send(LONG);
  const d = await p.waitFor((j) => j.type === 'stream_event' && j.event?.delta?.type === 'text_delta');
  await sleep(300);
  const from = p.events.length;
  const sigAt = Date.now() - p.t0;
  p.child.kill('SIGINT');
  const r = await p.turn(15000);
  await sleep(3000);
  const aliveAfter3s = p.exit === null;
  let after = null;
  if (aliveAfter3s) { p.send(AFTER); after = usage(await p.turn(60000)); }
  const eof = aliveAfter3s ? await p.end() : null;
  R.sigint = { first_delta_t: d?._t, sigint_t: sigAt, events_after: kinds(p, from).slice(0, 30), result_after_sigint: usage(r), alive_after_3s: aliveAfter3s, exit: p.exit, signal: p.signal, closed_ms: p.closed_ms, next_turn: after, eof, stderr: p.err.slice(0, 400) };
  finish(p);
  // 止めたセッションを、分岐なしの --resume で起こし直せるか。
  const sid = r?.session_id || p.events.find((e) => e.session_id)?.session_id;
  const q = startProc('int-sigint-resume', ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--resume', sid, '--settings', settings, '--effort', 'low']);
  q.send('これは計測のテストです。直前のあなたの答えは、最後にどの数で終わっていましたか。数だけを答えてください。答えが無ければ NONE と答えてください。');
  R.sigint_resume = { session_id: sid, ...usage(await q.turn(60000)), eof: await q.end(), exit: q.exit, stderr: q.err.slice(0, 300) };
  finish(q);
}

// B. 制御メッセージ。形は Agent SDK の stream-json の制御の形（control_request / subtype: interrupt）。文書では形を確かめられなかった。
{
  const p = startProc('int-control', ask(), { watchdogMs: 120000 });
  p.send(LONG);
  const d = await p.waitFor((j) => j.type === 'stream_event' && j.event?.delta?.type === 'text_delta');
  await sleep(300);
  const from = p.events.length;
  const reqAt = Date.now() - p.t0;
  const ctl = { type: 'control_request', request_id: 'unpack-int-1', request: { subtype: 'interrupt' } };
  p.sendRaw(ctl);
  const resp = await p.waitFor((j) => j.type === 'control_response', 15000);
  const r = await p.turn(15000);
  await sleep(1500);
  const alive = p.exit === null;
  let after = null;
  if (alive) { p.send(AFTER); after = usage(await p.turn(60000)); }
  const eof = alive ? await p.end() : null;
  R.control = { sent: ctl, first_delta_t: d?._t, request_t: reqAt, control_response: resp, events_after: kinds(p, from).slice(0, 30), result_after_interrupt: usage(r), alive_after: alive, next_turn: after, eof, exit: p.exit, stderr: p.err.slice(0, 400) };
  finish(p);
}
out('interrupt', R);
