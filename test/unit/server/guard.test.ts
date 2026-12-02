import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { denyReason } from '../../../src/server/guard.ts';

const token = 'a'.repeat(32);
const port = 4321;
const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;
const url = (q = '') => new URL(`http://localhost/api/init${q}`);
const opts = { token, port, allowQueryToken: false };

test('正しい Host と合言葉なら通す', () => {
  assert.equal(denyReason(req({ host: `127.0.0.1:${port}`, 'x-unpack-token': token }), url(), opts), null);
  assert.equal(denyReason(req({ host: `localhost:${port}`, 'x-unpack-token': token }), url(), opts), null);
});

test('Host が違えば断る', () => {
  assert.match(denyReason(req({ host: `evil.example.com`, 'x-unpack-token': token }), url(), opts) ?? '', /ホスト/);
  assert.match(denyReason(req({ host: `127.0.0.1:${port + 1}`, 'x-unpack-token': token }), url(), opts) ?? '', /ホスト/);
});

test('別の Origin は断る', () => {
  const r = denyReason(req({ host: `127.0.0.1:${port}`, origin: 'http://127.0.0.1:9876', 'x-unpack-token': token }), url(), opts);
  assert.match(r ?? '', /別のページ/);
});

test('合言葉が無い・違う・長さが違う・多バイトなら断る', () => {
  const h = { host: `127.0.0.1:${port}` };
  assert.match(denyReason(req(h), url(), opts) ?? '', /合言葉/);
  assert.match(denyReason(req({ ...h, 'x-unpack-token': 'b'.repeat(32) }), url(), opts) ?? '', /合言葉/);
  assert.match(denyReason(req({ ...h, 'x-unpack-token': 'a' }), url(), opts) ?? '', /合言葉/);
  // 文字数は同じでもバイト数が違う
  assert.match(denyReason(req({ ...h, 'x-unpack-token': 'あ'.repeat(32) }), url(), opts) ?? '', /合言葉/);
});

test('URL の合言葉は SSE のときだけ受ける', () => {
  const h = { host: `127.0.0.1:${port}` };
  assert.match(denyReason(req(h), url(`?t=${token}`), opts) ?? '', /合言葉/);
  assert.equal(denyReason(req(h), url(`?t=${token}`), { ...opts, allowQueryToken: true }), null);
});
