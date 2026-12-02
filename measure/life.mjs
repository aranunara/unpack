// メインのキャッシュの寿命。mainLife を作ってから AFTER_SEC 秒（既定 345 秒）たつまで待ち、最初の分岐の cache_read を見る。
import { readState, startProc, finish, usage, inits, out, STREAM_OUT, askSettings, sleep } from './lib.mjs';

const st = readState().mainLife;
const after = Number(process.env.AFTER_SEC || 345);
const wait = new Date(st.created_at).getTime() + after * 1000 - Date.now();
if (wait > 0) await sleep(wait);
const startedAfterSec = (Date.now() - new Date(st.created_at).getTime()) / 1000;
const p = startProc('life', ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--resume', st.session_id, '--fork-session',
  '--settings', JSON.stringify(askSettings({ reason: 'life' })), '--effort', 'low']);
p.send('これは計測のテストです。このメインの最初のメッセージにある合言葉だけを答えてください。');
const r = await p.turn();
await p.end();
finish(p);
out('life', { started_after_sec: startedAfterSec, expect_word: st.word, main_cache_creation: st.cache_creation, main_cache_read: st.cache_read, init: inits(p), ...usage(r) });
