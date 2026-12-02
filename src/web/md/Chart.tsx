// Vega-Lite のグラフ。最初に描くときに読む（docs/rewrite/design.md の 5.3）。
// SQL の結果があれば、その値を差し込む。値を押すと、その値について質問できる（app.js:1985-2006）
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ResultData } from './text.ts';

type Embed = (typeof import('vega-embed'))['default'];
let loading: Promise<Embed> | null = null;
const loadEmbed = (): Promise<Embed> => (loading ??= import('vega-embed').then((m) => m.default));

export function Chart({ code, result, onPick }: { code: string; result: ResultData | null; onPick?: (datum: Record<string, unknown>) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState<string | null>('図を読み込んでいます');
  useEffect(() => {
    let live = true;
    let finalize: (() => void) | null = null;
    let spec: Record<string, unknown> & { data?: { values?: unknown; url?: unknown } };
    try {
      spec = JSON.parse(code);
      if (result) {
        spec.data = { values: result.rows.map((r) => Object.fromEntries(result.columns.map((c, i) => [String(c), r[i]]))) };
      } else if (!spec.data || (!spec.data.values && !spec.data.url)) {
        throw new Error('グラフのデータがありません');
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
      return;
    }
    spec.width = 'container';
    spec.autosize = { type: 'fit', contains: 'padding' };
    if (!spec.height) spec.height = 220;
    spec.$schema ??= 'https://vega.github.io/schema/vega-lite/v6.json';
    loadEmbed()
      .then((embed) => {
        if (!live || !box.current) return null;
        setMsg(null);
        return embed(box.current, spec as never, { actions: false, renderer: 'svg' });
      })
      .then((r) => {
        if (!r) return;
        finalize = () => r.finalize();
        if (!result || !onPick) return;
        box.current!.title = '点や棒をクリックすると、その値について質問できます';
        r.view.addEventListener('click', (_e, item) => {
          const datum = (item as { datum?: Record<string, unknown> } | null | undefined)?.datum;
          if (!datum) return;
          const cols = result.columns.map(String);
          onPick(Object.fromEntries(Object.entries(datum).filter(([k]) => !k.startsWith('Symbol') && cols.includes(k))));
        });
      })
      .catch((err: unknown) => live && setMsg(`グラフを描けませんでした：${err instanceof Error ? err.message : String(err)}`));
    return () => {
      live = false;
      finalize?.();
    };
  }, [code, result]);
  return (
    <div class="chart-box" data-owned>
      {msg && <p class="figure-wait">{msg}</p>}
      <div ref={box} />
    </div>
  );
}
