// 束ねたサーバー（dist/server.mjs）の起動の確認（docs/rewrite/design.md の 6.3、6.4）。CI の Node 18 のジョブで使う。
// 依存を持たず、使う人と同じ Node（18 以上）で動かす。
// 偽の claude は .mts なので、型を外せる Node（22.18 以上）で動かす。
//   UNPACK_SMOKE_FAKE_NODE=<Node 22 の node> node scripts/smoke.mjs   偽の claude をその node で動かし、1問聞く
//   node scripts/smoke.mjs                                          今の node が 22.18 以上なら同じ。それ未満なら /api/init だけを確かめる
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'plugin/skills/unpack/dist/server.mjs');
const FAKE = path.join(ROOT, 'dev/fake-claude.mts');
const TMP = realpathSync(tmpdir());

const [major, minor] = process.versions.node.split('.').map(Number);
const canStrip = major > 22 || (major === 22 && minor >= 18);
const fakeNode = process.env.UNPACK_SMOKE_FAKE_NODE || (canStrip ? process.execPath : '');

const fail = (msg) => {
  console.error(`✖ ${msg}`);
  process.exit(1);
};

function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: opts.method || 'GET', headers: opts.headers }, (res) => {
      if (opts.stream) return resolve(res);
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

// SSE を読み、jobId の done か failed が届いたら返す
function waitJob(url, jobId, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('答えが届きませんでした')), ms);
    request(url, { stream: true }).then((res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!data || (event !== 'done' && event !== 'failed')) continue;
          const d = JSON.parse(data);
          if (d.jobId !== jobId) continue;
          clearTimeout(timer);
          res.destroy();
          resolve({ event, data: d });
        }
      });
    }, reject);
  });
}

const work = mkdtempSync(path.join(TMP, 'unpack-smoke-'));
const conf = mkdtempSync(path.join(TMP, 'unpack-smoke-conf-'));
const project = mkdtempSync(path.join(TMP, 'unpack-smoke-project-'));
const mainId = randomUUID();
const sessions = path.join(conf, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'));
mkdirSync(sessions, { recursive: true });
writeFileSync(path.join(sessions, `${mainId}.jsonl`), `${JSON.stringify({ cwd: project, permissionMode: 'default' })}\n`);
writeFileSync(path.join(work, 'main.md'), '# 起動の確認\n\n<!-- topic: 確かめること | サーバーが動くか -->\n\nサーバーが起動して答えを返すかを確かめます。\n');

let bin = path.join(work, 'no-claude');
if (fakeNode) {
  bin = path.join(work, 'fake-claude.sh');
  writeFileSync(bin, `#!/bin/sh\nexec "${fakeNode}" "${FAKE}" "$@"\n`);
  chmodSync(bin, 0o755);
}

const env = { ...process.env, CLAUDE_CONFIG_DIR: conf, UNPACK_CLAUDE_BIN: bin, UNPACK_FAKE_DELAY_MS: '10' };
const server = spawn(process.execPath, [SERVER, '--dir', work, '--session', mainId, '--cwd', project, '--port', '0', '--no-open'], { env, stdio: ['ignore', 'inherit', 'inherit'] });
const exited = new Promise((r) => server.on('exit', (code) => r(code)));

try {
  const urlFile = path.join(work, 'url.txt');
  for (let i = 0; i < 200 && !existsSync(urlFile); i++) await new Promise((r) => setTimeout(r, 50));
  if (!existsSync(urlFile)) fail('url.txt が書かれませんでした');
  const page = new URL(readFileSync(urlFile, 'utf8').trim());
  const token = page.searchParams.get('t');
  const headers = { 'X-Unpack-Token': token, 'Content-Type': 'application/json' };

  const init = await request(new URL('/api/init', page), { headers });
  if (init.status !== 200) fail(`/api/init が ${init.status} を返しました: ${init.body}`);
  const body = JSON.parse(init.body);
  if (!body.markdown.includes('起動の確認') || !body.hasSession) fail(`/api/init の中身が違います: ${init.body}`);
  console.log(`✔ Node ${process.versions.node} で /api/init が返った`);

  if (!fakeNode) {
    console.log('- 偽の claude を動かせる Node が無いので、質問は確かめません（UNPACK_SMOKE_FAKE_NODE で指定できます）');
  } else {
    const prompt = { kind: 'ask', action: 'gist', anchor: 'トピック「確かめること」\nサーバーが起動して答えを返すかを確かめます。' };
    const created = await request(new URL('/api/threads', page), { method: 'POST', headers, body: JSON.stringify({ from: null, prompt }) });
    if (created.status !== 200) fail(`/api/threads が ${created.status} を返しました: ${created.body}`);
    const { jobId } = JSON.parse(created.body);
    const r = await waitJob(new URL(`/api/events?t=${token}`, page), jobId, 30_000);
    if (r.event !== 'done' || !r.data.text.startsWith('結論：')) fail(`答えが違います: ${JSON.stringify(r)}`);
    console.log('✔ 偽の claude に1問聞いて、答えが届いた');
  }
} catch (e) {
  server.kill('SIGTERM');
  fail(e instanceof Error ? e.message : String(e));
}

server.kill('SIGTERM');
const code = await exited;
if (code !== 0) fail(`サーバーが終了コード ${code} で終わりました`);
console.log('✔ SIGTERM で片付けて終わった');
