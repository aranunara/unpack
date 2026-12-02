// 7.1 の行：生きているプロセスのセッションからの分岐（親が待機中・ターンの途中）、--session-id と --fork-session の併用、
// 分岐した直後の total_cost_usd に親の費用が入るか、hook の有無で分岐の最初のリクエストのキャッシュが変わるか。
import crypto from 'node:crypto';
import { readState, startProc, finish, usage, inits, out, STREAM_OUT, askSettings, uniq, rssTree } from './lib.mjs';

const st = readState().main;
const settings = JSON.stringify(askSettings({ reason: uniq('UNPACK-DENY') }));
const firstReq = (p) => p.events.filter((e) => e.type === 'stream_event' && e.event?.type === 'message_start').map((e) => { const u = e.event.message.usage; return { t: e._t, input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens }; });
const ask = (extra) => ['-p', '--input-format', 'stream-json', ...STREAM_OUT, ...extra, '--effort', 'low'];
const R = {};

// 0. hook の設定なしの分岐（基準）。メインの合言葉を答えさせる。
{
  const p = startProc('live-p0-nosettings', ask(['--resume', st.session_id, '--fork-session']));
  p.send('これは計測のテストです。この会話の最初のメッセージにある合言葉だけを答えてください。');
  const r = await p.turn();
  R.p0 = { expect: st.word, requests: firstReq(p), ...usage(r), eof: await p.end() };
  finish(p);
}

// 1. 親のプロセス（聞くときの設定）。親だけが知る合言葉を渡す。
const w2 = uniq('MANGO');
const p1 = startProc('live-p1', ask(['--resume', st.session_id, '--fork-session', '--settings', settings]));
p1.send(`これは計測のテストです。このスレッドの合言葉は ${w2} です。OK とだけ答えてください。`);
const r1 = await p1.turn();
R.p1_turn1 = { requests: firstReq(p1), ...usage(r1), rss: rssTree(p1.child.pid) };
const s1 = r1.session_id;

// 2. 親が待機中のまま、--session-id 付きで分岐する。
{
  const sid = crypto.randomUUID();
  const p = startProc('live-p2-idle-fork', ask(['--resume', s1, '--fork-session', '--session-id', sid, '--settings', settings]));
  p.send('これは計測のテストです。このスレッドの合言葉だけを答えてください。');
  const r = await p.turn();
  R.p2_idle_fork = { expect: w2, requested_session_id: sid, init: inits(p), requests: firstReq(p), parent_total_before: r1.total_cost_usd, ...usage(r), stderr: p.err.slice(0, 400), exit: p.exit };
  R.p2_idle_fork.eof = await p.end();
  R.p2_idle_fork.exit = p.exit; R.p2_idle_fork.stderr = p.err.slice(0, 400);
  finish(p);
}

// 3. 親がターンの途中で分岐する。
{
  p1.send('これは計測のテストです。1 から 80 までの数を、1行に1つずつ書いてください。ほかには何も書かないでください。');
  const firstDelta = await p1.waitFor((j) => j.type === 'stream_event' && j.event?.delta?.type === 'text_delta');
  const p = startProc('live-p3-midturn-fork', ask(['--resume', s1, '--fork-session', '--settings', settings]));
  const forkStartedAt = Date.now() - p1.t0;
  p.send('これは計測のテストです。この会話で、あなたへの直前のユーザーのメッセージを、そのまま引用してください。答えの途中のものがあれば、それも分かる範囲で書いてください。');
  const [r, rp] = await Promise.all([p.turn(), p1.turn()]);
  R.p3_midturn_fork = { parent_first_delta_t: firstDelta?._t, fork_started_t_in_parent: forkStartedAt, parent_turn_done_t: rp?._t, requests: firstReq(p), ...usage(r) };
  R.p1_turn2 = { ...usage(rp), result: String(rp?.result ?? '').slice(0, 40) };
  R.p3_midturn_fork.eof = await p.end();
  finish(p);
}

// 4. 親が壊れていないか。
p1.send('これは計測のテストです。このスレッドの合言葉だけを答えてください。');
const r4 = await p1.turn();
R.p1_turn3 = { expect: w2, ...usage(r4), rss: rssTree(p1.child.pid) };
R.p1_init = inits(p1);
R.p1_eof = await p1.end();
finish(p1);
out('live', R);
