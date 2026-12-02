#!/usr/bin/env node
// 段8の実機の確認で使う、使い捨ての MCP サーバー（stdio）。
// 道具は1つだけで、呼ばれると引数のファイルに印を書く。hook で拒否されていれば、ファイルはできない。
//   node dummy-mcp.mjs <印のファイル>
import fs from 'node:fs';
import readline from 'node:readline';

const sentinel = process.argv[2];
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

const TOOL = {
  name: 'touch_sentinel',
  description: 'unpack の確認用。呼ぶと、確認用の印のファイルを作る。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  if (req.id === undefined) return; // 通知には答えない
  switch (req.method) {
    case 'initialize':
      return send({
        id: req.id,
        result: { protocolVersion: req.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'unpacktest', version: '0.0.1' } },
      });
    case 'ping':
      return send({ id: req.id, result: {} });
    case 'tools/list':
      return send({ id: req.id, result: { tools: [TOOL] } });
    case 'tools/call':
      if (sentinel) fs.writeFileSync(sentinel, `called ${new Date().toISOString()}\n`);
      return send({ id: req.id, result: { content: [{ type: 'text', text: 'sentinel written' }] } });
    default:
      return send({ id: req.id, error: { code: -32601, message: `unknown method ${req.method}` } });
  }
});
