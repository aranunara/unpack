// --settings の形と、hook が効かない環境の見分け（docs/rewrite/design.md の 3.5、8.2、8.5）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ASK_MATCHER, DENY_REASON, EXEC_MATCHER, hookSettings, hooksDisabledReason, managedDir, newMarker, versionAtLeast } from '../../../src/server/claude/settings.ts';

test('聞くときの設定は段0で通った形のまま。SessionStart の印を足す', () => {
  const s = JSON.parse(hookSettings('ask', 'UNPACK-LOADED-AB'));
  assert.deepEqual(Object.keys(s), ['hooks']);
  assert.deepEqual(s.hooks.PreToolUse, [
    {
      matcher: '^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$',
      hooks: [
        {
          type: 'command',
          command: `printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"${DENY_REASON.ask}"}}'`,
          onFailure: 'block',
        },
      ],
    },
  ]);
  assert.deepEqual(s.hooks.SessionStart, [{ hooks: [{ type: 'command', command: 'echo UNPACK-LOADED-AB' }] }]);
});

test('実行するときの設定は編集の道具だけを止める', () => {
  const s = JSON.parse(hookSettings('exec', 'M'));
  assert.equal(s.hooks.PreToolUse[0].matcher, EXEC_MATCHER);
  assert.ok(s.hooks.PreToolUse[0].hooks[0].command.includes(DENY_REASON.exec));
});

test('matcher は止める道具に当たり、ほかの道具には当たらない', () => {
  const ask = new RegExp(ASK_MATCHER);
  for (const t of ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor', 'mcp__db__query']) assert.ok(ask.test(t), t);
  for (const t of ['Read', 'Grep', 'Glob', 'BashOutput', 'WebFetch']) assert.ok(!ask.test(t), t);
  const exec = new RegExp(EXEC_MATCHER);
  for (const t of ['Bash', 'mcp__db__query', 'Read']) assert.ok(!exec.test(t), t);
});

test('理由の文と印に、printf の引用を壊す文字が無い', () => {
  for (const r of Object.values(DENY_REASON)) assert.ok(!r.includes("'"));
  assert.match(newMarker(), /^UNPACK-LOADED-[0-9A-F]{12}$/);
  assert.notEqual(newMarker(), newMarker());
});

test('onFailure が使える版かを比べる', () => {
  assert.equal(versionAtLeast('2.1.334 (Claude Code)'), true);
  assert.equal(versionAtLeast('2.1.295'), true);
  assert.equal(versionAtLeast('2.1.294 (Claude Code)'), false);
  assert.equal(versionAtLeast('1.9.999'), false);
  assert.equal(versionAtLeast('3.0.0'), true);
  assert.equal(versionAtLeast('不明'), false);
});

test('管理の設定の置き場', () => {
  assert.equal(managedDir('darwin'), '/Library/Application Support/ClaudeCode');
  assert.equal(managedDir('linux'), '/etc/claude-code');
});

test('disableAllHooks は優先度の高い設定から見て、allowManagedHooksOnly は管理の設定だけ見る', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-settings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const places = { configDir: path.join(root, 'conf'), cwd: path.join(root, 'proj'), managedDir: path.join(root, 'managed') };
  for (const d of [places.configDir, path.join(places.cwd, '.claude'), path.join(places.managedDir, 'managed-settings.d')]) fs.mkdirSync(d, { recursive: true });
  const put = (file: string, j: unknown) => fs.writeFileSync(file, JSON.stringify(j));
  assert.equal(hooksDisabledReason(places), null);
  put(path.join(places.configDir, 'settings.json'), { disableAllHooks: true });
  assert.match(hooksDisabledReason(places) ?? '', /disableAllHooks/);
  put(path.join(places.cwd, '.claude', 'settings.json'), { disableAllHooks: false });
  assert.equal(hooksDisabledReason(places), null);
  put(path.join(places.cwd, '.claude', 'settings.local.json'), { disableAllHooks: true });
  assert.match(hooksDisabledReason(places) ?? '', /disableAllHooks/);
  fs.writeFileSync(path.join(places.cwd, '.claude', 'settings.local.json'), '{壊れた');
  assert.equal(hooksDisabledReason(places), null);
  put(path.join(places.configDir, 'settings.json'), { allowManagedHooksOnly: true });
  assert.equal(hooksDisabledReason(places), null);
  put(path.join(places.managedDir, 'managed-settings.d', '10-team.json'), { allowManagedHooksOnly: true });
  assert.match(hooksDisabledReason(places) ?? '', /allowManagedHooksOnly/);
});
