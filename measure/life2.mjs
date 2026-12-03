// メインのキャッシュの寿命の2回目。life.mjs が作った分岐（メッセージの部分までキャッシュが書かれた）を、
// その書き込みから AFTER_SEC 秒（既定 360 秒）たってから分岐し、最初のリクエストの cache_read を見る。
// 小さな -p のメインからの最初の分岐は、時間に関係なくメッセージの部分を読めなかったため（stage0-results.md の「キャッシュの寿命」）。
import fs from 'node:fs';
import path from 'node:path';
import { readState, startProc, finish, usage, out, STREAM_OUT, askSettings, sleep, RAW_DIR } from './lib.mjs';

const lifeRaw = fs.readFileSync(path.join(RAW_DIR, 'life.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const res = lifeRaw.find((j) => j.type === 'result');
const writtenAt = new Date(res.written_at).getTime();
const after = Number(process.env.AFTER_SEC || 360);
const wait = writtenAt + after * 1000 - Date.now();
if (wait > 0) await sleep(wait);
const startedAfterSec = (Date.now() - writtenAt) / 1000;
const p = startProc('life2', ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--resume', res.session_id, '--fork-session',
  '--settings', JSON.stringify(askSettings({ reason: 'life2' })), '--effort', 'low']);
p.send('これは計測のテストです。この会話の最初のメッセージにある合言葉だけを答えてください。');
const r = await p.turn();
const reqs = p.events.filter((e) => e.type === 'stream_event' && e.event?.type === 'message_start').map((e) => { const u = e.event.message.usage; return { input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_creation: u.cache_creation_input_tokens }; });
await p.end();
finish(p);
out('life2', { parent: res.session_id, parent_written_at: res.written_at, parent_usage: res.usage, started_after_sec: startedAfterSec, expect_word: readState().mainLife.word, requests: reqs, ...usage(r) });
