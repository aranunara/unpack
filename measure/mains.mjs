// 計測用のメインを作る。
// main は各行の分岐元、mainLife はキャッシュの寿命の行だけに使う（ほかの行で読むと寿命が延びるため）。
// どちらも先頭に一意な合言葉を置き、数千トークンの本文を続ける。分岐の cache_read が「共通部分だけ」か「メインの分も」かを見分けるためである。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BIN, CWD, checkBudget, ledger, writeState, uniq, out } from './lib.mjs';

const body = fs.readFileSync(path.join(CWD, 'docs/rewrite/design.md'), 'utf8').split('\n').slice(0, 330).join('\n');

function make(key) {
  checkBudget(key);
  const word = uniq('KIWI');
  const prompt = `合言葉は ${word} です。\n\n<doc>\n${body}\n</doc>\n\nこれは unpack の計測用のメインです。短く OK とだけ答えて。`;
  const t0 = Date.now();
  return new Promise((resolve) => {
    const c = spawn(BIN, ['-p', prompt, '--output-format', 'json'], { cwd: CWD, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let s = ''; c.stdout.on('data', (d) => { s += d; });
    c.on('close', () => {
      const r = JSON.parse(s);
      ledger({ name: `mains-${key}`, cost_usd: r.total_cost_usd, recorded: true, session_id: r.session_id });
      const u = r.usage;
      resolve({ key, word, session_id: r.session_id, created_at: new Date().toISOString(), wall_ms: Date.now() - t0, total_cost_usd: r.total_cost_usd, input: u.input_tokens, cache_creation: u.cache_creation_input_tokens, cache_read: u.cache_read_input_tokens, cache_creation_detail: u.cache_creation, output: u.output_tokens, result: r.result });
    });
  });
}

const which = process.argv.slice(2);
const res = {};
for (const k of which) res[k] = await make(k);
writeState(res);
out(`mains-${which.join('-')}`, res);
