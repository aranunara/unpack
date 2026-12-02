#!/usr/bin/env node
// 段8の実機の確認で、サーバーの UNPACK_CLAUDE_BIN に指定する包み。本物の claude（または偽の claude）をそのまま動かし、
// 引数・標準入力・標準出力の行を時刻つきで記録し、result ごとに費用を台帳に足す。
// サーバーは道具の拒否や usage の行を捨てるので、確認の根拠はこの記録から取る。
// 環境変数
//   UNPACK_TAP_BIN     包む claude（必須）
//   UNPACK_TAP_DIR     記録を書くフォルダ（必須）。1プロセス1ファイル
//   UNPACK_TAP_LEDGER  費用の台帳（JSON の行）。result ごとに1行
//   UNPACK_TAP_STOP_USD  台帳の合計（プロセスごとの最後の total_cost_usd の和）がこの値以上なら起動しない
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const BIN = env.UNPACK_TAP_BIN;
const DIR = env.UNPACK_TAP_DIR;
const LEDGER = env.UNPACK_TAP_LEDGER;
const STOP = Number(env.UNPACK_TAP_STOP_USD || 0);
const args = process.argv.slice(2);

if (!BIN || !DIR) {
  process.stderr.write('claude-tap: UNPACK_TAP_BIN と UNPACK_TAP_DIR が要ります\n');
  process.exit(2);
}

// 台帳の合計。total はプロセスごとの最後の total_cost_usd の和（依頼の数え方）、marginal は costUSD の和（実費）
function spent(ledger) {
  const last = new Map();
  let marginal = 0;
  if (!ledger || !fs.existsSync(ledger)) return { total: 0, marginal: 0 };
  for (const l of fs.readFileSync(ledger, 'utf8').split('\n')) {
    if (!l) continue;
    const r = JSON.parse(l);
    last.set(r.log, r.total_cost_usd ?? 0);
    marginal += r.marginal_usd ?? 0;
  }
  return { total: [...last.values()].reduce((a, b) => a + b, 0), marginal };
}

const isVersion = args.includes('--version');
if (!isVersion && STOP > 0) {
  const s = spent(LEDGER);
  if (s.total >= STOP) {
    process.stderr.write(`claude-tap: 台帳の合計 $${s.total.toFixed(4)} が上限 $${STOP} に達したので起動しません\n`);
    process.exit(3);
  }
}

fs.mkdirSync(DIR, { recursive: true });
const log = path.join(DIR, `proc-${Date.now()}-${process.pid}.jsonl`);
const write = (o) => fs.appendFileSync(log, `${JSON.stringify({ t: Date.now(), ...o })}\n`);

// stream-json で読むときだけ標準入力をつなぐ。-p <文> のときは、サーバーと同じく何も渡さない
const streamIn = args.includes('--input-format');
const child = spawn(BIN, args, { stdio: [streamIn ? 'pipe' : 'ignore', 'pipe', 'pipe'], env });
write({ kind: 'start', args, cwd: process.cwd(), pid: child.pid, wrapperPid: process.pid });

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    write({ kind: 'signal', sig });
    child.kill(sig);
  });
}

function lines(stream, onLine) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  stream.on('end', () => buf && onLine(buf));
}

if (streamIn) {
  child.stdin.on('error', () => {});
  lines(process.stdin, (line) => {
    write({ kind: 'in', line });
    child.stdin.write(`${line}\n`);
  });
  process.stdin.on('end', () => {
    write({ kind: 'stdin-closed' });
    child.stdin.end();
  });
}

child.stdout.on('data', (d) => process.stdout.write(d));
lines(child.stdout, (line) => {
  let j = null;
  try {
    j = JSON.parse(line);
  } catch {
    write({ kind: 'out-raw', line });
    return;
  }
  write({ kind: 'out', j });
  if (j?.type === 'result' && LEDGER) {
    let marginal = 0;
    for (const v of Object.values(j.model_usage_since_last_result ?? {})) marginal += v?.costUSD ?? 0;
    fs.appendFileSync(
      LEDGER,
      `${JSON.stringify({ at: new Date().toISOString(), log: path.basename(log), session_id: j.session_id, subtype: j.subtype, total_cost_usd: j.total_cost_usd ?? 0, marginal_usd: marginal })}\n`,
    );
  }
});
child.stderr.on('data', (d) => {
  process.stderr.write(d);
  write({ kind: 'err', text: String(d) });
});

child.on('error', (e) => {
  write({ kind: 'spawn-error', message: e.message });
  process.exit(127);
});
child.on('close', (code, signal) => {
  write({ kind: 'exit', code, signal });
  process.exitCode = code ?? 1;
  // 標準出力を吐き出してから終わる
  process.stdout.write('', () => process.exit(code ?? 1));
});
