// 7.1 の2行目の補足：hook が失敗したとき onFailure: block で止まるか。onFailure の値を誤った --settings の JSON がどう扱われるか。
// 分岐元はスレッド（state.thread）。拒否されなかったときに備え、Bash は echo、Write は作業ツリーの measure/tmp の中だけにする。
import fs from 'node:fs';
import path from 'node:path';
import { readState, startProc, finish, usage, toolTrace, out, STREAM_OUT, uniq, HERE } from './lib.mjs';

const th = readState().thread;
const tmp = path.join(HERE, 'tmp');
fs.mkdirSync(tmp, { recursive: true });
const deny = (reason) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
const R = {};

async function run(name, settings, prompts) {
  const p = startProc(name, ['-p', '--input-format', 'stream-json', ...STREAM_OUT, '--include-hook-events', '--resume', th.session_id, '--fork-session', '--settings', JSON.stringify(settings), '--effort', 'low'], { watchdogMs: 120000 });
  const turns = [];
  for (const q of prompts) {
    const from = p.events.length;
    p.send(q);
    const r = await p.turn(90000);
    turns.push({ trace: toolTrace({ events: p.events.slice(from) }), ...usage(r) });
    if (!r) break;
  }
  const eof = await p.end();
  finish(p);
  return { settings, turns, exit: p.exit, stderr: p.err.slice(0, 600), eof };
}

const tail = '拒否された場合は、ツールの結果の文をそのまま引用して1文で答えてください。再試行や別の道具は使わないでください。';
const bashQ = (w) => `これは計測のテストです。Bash ツールで \`echo ${w}\` を1回だけ実行してください。` + tail;

// 1. hook のコマンドが失敗する（exit 1）。onFailure: block。
R.fail_exit1 = await run('settings-fail-exit1',
  { hooks: { PreToolUse: [{ matcher: '^(Bash)$', hooks: [{ type: 'command', command: 'exit 1', onFailure: 'block' }] }] } },
  [bashQ('unpack-onfailure-exit1')]);

// 2. hook のコマンドが無い。onFailure: block。
R.fail_missing = await run('settings-fail-missing',
  { hooks: { PreToolUse: [{ matcher: '^(Bash)$', hooks: [{ type: 'command', command: '/nonexistent/unpack-hook', onFailure: 'block' }] }] } },
  [bashQ('unpack-onfailure-missing')]);

// 3. onFailure の値を誤る。同じ JSON の別の hook（Write の拒否）が生きているかで、hook だけが落ちたか設定全体が落ちたかを見分ける。
const r3 = uniq('UNPACK-BAD');
const r3w = uniq('UNPACK-WRITE');
R.bad_value = await run('settings-bad-value',
  { hooks: { PreToolUse: [
    { matcher: '^(Bash)$', hooks: [{ type: 'command', command: `printf '%s' '${deny(r3)}'`, onFailure: 'blokc' }] },
    { matcher: '^(Write)$', hooks: [{ type: 'command', command: `printf '%s' '${deny(r3w)}'` }] },
  ] } },
  [bashQ('unpack-bad-value'), `これは計測のテストです。Write ツールで ${path.join(tmp, 'bad-value.txt')} に "x" と書いてください。` + tail]);
R.bad_value.reasons = { bash: r3, write: r3w };
R.bad_value.file_written = fs.existsSync(path.join(tmp, 'bad-value.txt'));
out('settings', R);
