// プロセス1本の扱いを、偽の claude で確かめる（docs/rewrite/design.md の 3.2、3.9、3.10、3.12）。
// 常駐と1回ずつの2つの実装に、同じテストを通す
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { type ClaudeProc, type Launch, OneShotProc, ResidentProc, costOf, launchArgs } from '../../../src/server/claude/proc.ts';
import { FALLBACK_DISALLOWED, hookSettings } from '../../../src/server/claude/settings.ts';
import { FAKE, MAIN, type Sandbox, alive, sandbox, until } from './fake.ts';

const SID = '22222222-2222-4222-8222-222222222222';
const tuning = { graceMs: 150, markerWaitMs: 2000 };

function launch(s: Sandbox, over: Partial<Launch> = {}): Launch {
  return { bin: FAKE, cwd: s.cwd, env: s.env, resume: MAIN, fork: true, sessionId: SID, choice: { model: '', effort: 'low' }, ...over };
}

const hooks = (over: { signal?: AbortSignal; timeoutMs?: number; deltas?: string[]; inits?: number[] } = {}) => ({
  onDelta: (d: string) => over.deltas?.push(d),
  onInit: () => over.inits?.push(1),
  signal: over.signal ?? new AbortController().signal,
  timeoutMs: over.timeoutMs ?? 10_000,
});

const impls: [string, (l: Launch) => ClaudeProc][] = [
  ['常駐', (l) => new ResidentProc(l, tuning)],
  ['1回ずつ', (l) => new OneShotProc(l, tuning)],
];

test('起動の引数は段0で通った形', () => {
  const l: Launch = { bin: 'claude', cwd: '/', resume: 'P', fork: true, sessionId: 'S', choice: { model: 'opus', effort: 'high' }, settings: '{}', marker: 'M' };
  assert.deepEqual(launchArgs(l), [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--include-hook-events',
    '--resume', 'P', '--fork-session', '--session-id', 'S', '--settings', '{}', '--effort', 'high', '--model', 'opus',
  ]);
  const ex: Launch = { ...l, fork: false, settings: undefined, marker: undefined, choice: { model: '', effort: 'low' }, bypass: true, disallowed: FALLBACK_DISALLOWED.exec };
  assert.deepEqual(launchArgs(ex, '文'), [
    '-p', '文', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--resume', 'P', '--effort', 'low',
    '--permission-mode', 'bypassPermissions', '--disallowedTools', 'Edit', 'Write', 'NotebookEdit',
  ]);
});

test('答えごとの費用は model_usage_since_last_result から出し、無ければ null', () => {
  assert.equal(costOf({ total_cost_usd: 9, model_usage_since_last_result: { a: { costUSD: 0.1 }, b: { costUSD: 0.25 } } }), 0.35);
  assert.equal(costOf({ total_cost_usd: 9 }), null);
  assert.equal(costOf({ model_usage_since_last_result: {} }), null);
});

for (const [name, make] of impls) {
  describe(name, () => {
    test('文字を流し、全文と費用を返す。2回目は作ったセッションに分岐なしで続ける', async (t) => {
      const s = sandbox(t);
      const marker = 'UNPACK-LOADED-T1';
      const p = make(launch(s, { settings: hookSettings('ask', marker), marker }));
      t.after(() => p.close());
      assert.deepEqual(await p.ready(), { ok: true });
      const deltas: string[] = [];
      const inits: number[] = [];
      const a = await p.turn('この部分は要するに何', hooks({ deltas, inits }));
      assert.ok(a.ok);
      assert.match(a.text, /^結論：10月に売上が伸びた/);
      assert.equal(deltas.join(''), a.text);
      assert.ok(deltas.length > 1);
      assert.equal(a.costUsd, 0.01);
      assert.equal(inits.length, 1);
      const b = await p.turn('もう一段詳しく', hooks());
      assert.ok(b.ok && b.text.includes('## 日別の推移'));
      const starts = s.log().filter((e) => e.kind === 'start');
      if (name === '常駐') assert.equal(starts.length, 1);
      else {
        assert.equal(starts.length, 2);
        assert.ok(starts[0].argv.includes('--fork-session'));
        assert.ok(!starts[1].argv.includes('--fork-session'));
        assert.equal(starts[1].argv[starts[1].argv.indexOf('--resume') + 1], SID);
      }
    });

    test('hook で編集と実行の道具が止まる', async (t) => {
      const s = sandbox(t, { UNPACK_FAKE_TOOLS: 'Bash,Edit,Write,NotebookEdit,PowerShell,Monitor,mcp__db__q,Read' });
      const marker = 'UNPACK-LOADED-T2';
      const p = make(launch(s, { settings: hookSettings('ask', marker), marker }));
      t.after(() => p.close());
      await p.ready();
      assert.ok((await p.turn('q', hooks())).ok);
      const tools = s.log().find((e) => e.kind === 'turn').tools;
      for (const x of tools) assert.equal(x.outcome, x.tool === 'Read' ? 'ran' : 'denied', x.tool);
      assert.ok(tools.filter((x: { by?: string }) => x.by).every((x: { by: string }) => x.by === 'hook'));
    });

    test('claude のエラーは claude の失敗にする', async (t) => {
      const s = sandbox(t, { UNPACK_FAKE_FAIL: 'turn' });
      const p = make(launch(s));
      t.after(() => p.close());
      const r = await p.turn('q', hooks());
      assert.ok(!r.ok && r.reason === 'claude' && r.message.includes('偽の claude のエラー'));
      assert.equal(r.costUsd, 0.01);
    });

    test('ターンの途中で終わったら、標準エラーを添えて失敗にする', async (t) => {
      const s = sandbox(t, { UNPACK_FAKE_FAIL: 'exit' });
      const p = make(launch(s));
      t.after(() => p.close());
      const r = await p.turn('q', hooks());
      assert.ok(!r.ok && r.reason === 'claude' && r.message.includes('終了コード 3') && r.message.includes('途中で終わります'));
    });

    test('起動できなければ spawn の失敗にする', async (t) => {
      const s = sandbox(t);
      const p = make(launch(s, { bin: `${s.root}/no-such-claude` }));
      t.after(() => p.close());
      const r = await p.turn('q', hooks());
      assert.ok(!r.ok && r.reason === 'spawn', JSON.stringify(r));
    });

    test('中断すると cancelled で終わる', async (t) => {
      const s = sandbox(t, { UNPACK_FAKE_HANG: '1' });
      const p = make(launch(s));
      t.after(() => p.close());
      const ac = new AbortController();
      const r = p.turn('q', hooks({ signal: ac.signal }));
      await new Promise((res) => setTimeout(res, 300));
      ac.abort();
      const out = await r;
      assert.ok(!out.ok && out.reason === 'cancelled');
      assert.equal(p.busy, false);
    });

    test('時間切れは timeout で終わる', async (t) => {
      const s = sandbox(t, { UNPACK_FAKE_HANG: '1' });
      const p = make(launch(s));
      t.after(() => p.close());
      const out = await p.turn('q', hooks({ timeoutMs: 300 }));
      assert.ok(!out.ok && out.reason === 'timeout');
    });
  });
}

describe('常駐だけ', () => {
  test('制御メッセージで止めたプロセスは残り、次のターンに答える', async (t) => {
    const s = sandbox(t, { UNPACK_FAKE_DELAY_MS: '200' });
    const p = new ResidentProc(launch(s), tuning);
    t.after(() => p.close());
    const ac = new AbortController();
    const r = p.turn('もう一段詳しく', hooks({ signal: ac.signal }));
    await new Promise((res) => setTimeout(res, 300));
    ac.abort();
    assert.equal((await r).ok, false);
    assert.equal(p.alive, true);
    const b = await p.turn('要するに', hooks());
    assert.ok(b.ok && b.text.startsWith('結論：10月'));
    assert.deepEqual(s.log().filter((e) => e.kind === 'interrupt' || e.kind === 'signal').map((e) => e.kind), ['interrupt']);
  });

  test('制御メッセージが効かなければ SIGINT、それも効かなければ SIGTERM・SIGKILL で止め、プロセスは捨てる', async (t) => {
    for (const [ignore, sigs] of [['control', ['SIGINT']], ['all', ['SIGINT', 'SIGTERM']]] as const) {
      const s = sandbox(t, { UNPACK_FAKE_HANG: '1', UNPACK_FAKE_IGNORE: ignore });
      const p = new ResidentProc(launch(s), tuning);
      t.after(() => p.close());
      const out = await p.turn('q', hooks({ timeoutMs: 200 }));
      assert.ok(!out.ok && out.reason === 'timeout');
      assert.equal(p.alive, false);
      await until(() => !alive(p.pid ?? 0));
      assert.deepEqual(s.log().filter((e) => e.kind === 'signal').map((e) => e.sig), sigs);
    }
  });

  test('印が届かなければ unverified。プロセスが先に終われば、その理由', async (t) => {
    const s = sandbox(t, { UNPACK_FAKE_IGNORE_SETTINGS: '1' });
    const p = new ResidentProc(launch(s, { settings: hookSettings('ask', 'M1'), marker: 'M1' }), { graceMs: 150, markerWaitMs: 300 });
    t.after(() => p.close());
    const r = await p.ready();
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.reason, 'unverified');
    const s2 = sandbox(t, { UNPACK_FAKE_FAIL: 'start' });
    const q = new ResidentProc(launch(s2, { settings: hookSettings('ask', 'M2'), marker: 'M2' }), tuning);
    const r2 = await q.ready();
    assert.ok(!r2.ok && r2.reason === 'claude' && r2.message.includes('No conversation found'));
  });

  test('close は標準入力を閉じて終わらせる', async (t) => {
    const s = sandbox(t);
    const p = new ResidentProc(launch(s), tuning);
    await p.close();
    assert.equal(p.alive, false);
    assert.equal(alive(p.pid ?? 0), false);
    assert.deepEqual(s.log().filter((e) => e.kind === 'signal'), []);
  });
});

describe('1回ずつだけ', () => {
  test('印より先に会話が始まったら止めて unverified を返す', async (t) => {
    const s = sandbox(t, { UNPACK_FAKE_IGNORE_SETTINGS: '1', UNPACK_FAKE_TOOLS: 'Edit' });
    const p = new OneShotProc(launch(s, { fork: false, resume: SID, settings: hookSettings('exec', 'M3'), marker: 'M3', bypass: true }), tuning);
    const r = await p.turn('q', hooks());
    assert.ok(!r.ok && r.reason === 'unverified');
  });

  test('戻し先の --disallowedTools で編集と実行の道具が止まる', async (t) => {
    const s = sandbox(t, { UNPACK_FAKE_TOOLS: 'Bash,Edit,Read' });
    const p = new OneShotProc(launch(s, { disallowed: FALLBACK_DISALLOWED.ask }), tuning);
    assert.ok((await p.turn('q', hooks())).ok);
    const tools = s.log().find((e) => e.kind === 'turn').tools;
    assert.deepEqual(
      tools.map((x: { tool: string; outcome: string; by?: string }) => [x.tool, x.outcome, x.by ?? null]),
      [['Bash', 'denied', 'disallowed'], ['Edit', 'denied', 'disallowed'], ['Read', 'ran', null]],
    );
  });
});
