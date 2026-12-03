// 追加の計測の2：入力の形の違い。--effort low のメイン（state.mainLow）を、--input-format stream-json ではなく
// -p の引数に問いを渡す形（今の実装と同じ）で分岐し、最初のリクエストの cache_read を見る。
import { readState, startProc, finish, usage, out, STREAM_OUT, askSettings, uniq } from './lib.mjs';

const m = readState().mainLow;
const args = ['-p', 'これは計測のテストです。この会話の最初のメッセージにある合言葉だけを、1行で答えてください。', ...STREAM_OUT,
  '--resume', m.session_id, '--fork-session', '--settings', JSON.stringify(askSettings({ reason: uniq('UNPACK-DENY') })), '--effort', 'low'];
const p = startProc('effort-fork-textprompt', args, { stdin: 'ignore' });
await p.closed;
const reqs = p.events.filter((e) => e.type === 'stream_event' && e.event?.type === 'message_start').map((e) => { const u = e.event.message.usage; return { input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens }; });
finish(p);
out('effort2', { argv: args, expect: m.word, requests: reqs, ...usage(p.lastResult) });
