// 図の枠（docs/rewrite/design.md の 5.3）。描き方に依らず、拡大縮小・パン・全画面・「全体」と「幅」の切り替えを受け持つ。
// 中身は自然な大きさ（width × height）で描き、枠が倍率と位置だけを変える
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

// カードの中で文字が読める下限の倍率（15px の文字が 12px を下回らない）
const MIN_READABLE = 0.8;
const MAX_SCALE = 1.1;
const MAX_INLINE_H = 520;
const TOP = 36;
// ここで押したときはパンを始めない。文字の選択とノードのクリックに任せる
const NO_PAN = '[data-fig-text], foreignObject, text, button, g.node, .fg-node, .fig-resize';
// 右下のつまみで縮めるときの高さの下限
const MIN_H = 120;

interface View {
  s: number;
  x: number;
  y: number;
}

export function FigFrame({ width, height, note = '', children }: { width: number; height: number; note?: string; children: ComponentChildren }) {
  const view = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [t, setT] = useState<View>({ s: 1, x: 0, y: TOP });
  const frame = useRef<HTMLDivElement>(null);
  // 右下のつまみで決めた大きさ。grow はカードの最大幅に足す幅、h は図の高さ（null は中身に合わせて MAX_INLINE_H まで）
  const [size, setSize] = useState<{ grow: number; h: number | null }>({ grow: 0, h: null });
  const cardBase = useRef(0);

  // all：全体を収める。そうでなければ幅に合わせ、カードの中では読める下限より小さくしない
  const fit = (all: boolean) => {
    const el = view.current;
    if (!el || !width) return;
    const w = el.clientWidth;
    const h = full || size.h ? el.clientHeight : MAX_INLINE_H;
    let s = Math.min(MAX_SCALE, (w - 16) / width);
    if (all) s = Math.min(s, (h - TOP - 8) / height);
    else if (!full) s = Math.max(s, MIN_READABLE);
    setT({ s, x: Math.max(8, (w - width * s) / 2), y: TOP });
  };

  useLayoutEffect(() => fit(full), [width, height, full]);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setFull(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [full]);

  const zoomAt = (k: number, cx: number, cy: number) =>
    setT((p) => {
      const s = Math.min(3, Math.max(0.2, p.s * k));
      return { s, x: cx - ((cx - p.x) * s) / p.s, y: cy - ((cy - p.y) * s) / p.s };
    });

  // ホイールはページのスクロールに残す。Ctrl / ⌘ を押しているとき（トラックパッドのピンチも含む）だけ拡大する。全画面ではホイールでパンする
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey || full)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top);
      else setT((p) => ({ ...p, x: p.x - e.deltaX, y: p.y - e.deltaY }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [full]);

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest(NO_PAN)) return;
    const el = view.current!;
    const sx = e.clientX;
    const sy = e.clientY;
    const start = t;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setT({ ...start, x: start.x + m.clientX - sx, y: start.y + m.clientY - sy });
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  // 図を横に広げるときは、図だけをはみ出させず、カードごと広げる
  const cardOf = () => frame.current?.closest<HTMLElement>('.topic-card') ?? null;
  useLayoutEffect(() => {
    const c = cardOf();
    if (c) c.style.maxWidth = size.grow ? `${cardBase.current + size.grow}px` : '';
  }, [size.grow]);
  useEffect(() => () => {
    const c = cardOf();
    if (c) c.style.maxWidth = '';
  }, []);

  // 右下のつまみ。カードは中央に寄せて置くので、広げた幅の半分だけ右端が動く。つまみがカーソルに付いてくるよう、動かした量の2倍を足す。
  // カードが読む欄いっぱいになったら止める
  const onResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const v = view.current!;
    const handle = e.currentTarget as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    const g0 = size.grow;
    const h0 = v.clientHeight;
    const card = cardOf();
    let maxGrow = 0;
    if (card?.parentElement) {
      if (!g0) cardBase.current = parseFloat(getComputedStyle(card).maxWidth) || 0;
      const ps = getComputedStyle(card.parentElement);
      const room = card.parentElement.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight);
      if (cardBase.current) maxGrow = Math.max(0, room - cardBase.current);
    }
    handle.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) =>
      setSize({ grow: Math.round(Math.min(maxGrow, Math.max(0, g0 + 2 * (m.clientX - sx)))), h: Math.round(Math.max(MIN_H, h0 + m.clientY - sy)) });
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  };

  const center = (): [number, number] => [(view.current?.clientWidth || 0) / 2, (view.current?.clientHeight || 0) / 2];
  const inlineH = size.h ?? Math.min(MAX_INLINE_H, Math.ceil(height * t.s) + TOP + 8);
  return (
    <div ref={frame} class={`fig-frame${full ? ' full' : ''}`}>
      <div class="fig-tools">
        {note && <span class="fig-note">{note}</span>}
        <button type="button" title="縮小" aria-label="縮小" onClick={() => zoomAt(1 / 1.2, ...center())}>−</button>
        <span class="fig-pct">{Math.round(t.s * 100)}%</span>
        <button type="button" title="拡大" aria-label="拡大" onClick={() => zoomAt(1.2, ...center())}>＋</button>
        <button type="button" title="全体を表示" onClick={() => fit(true)}>全体</button>
        <button type="button" title="幅に合わせる" onClick={() => fit(false)}>幅</button>
        <button type="button" class="fig-full" title={full ? '閉じる（Esc）' : '全画面'} onClick={() => setFull(!full)}>{full ? '閉じる' : '全画面'}</button>
      </div>
      <div ref={view} class="fig-view" style={full ? undefined : { height: `${inlineH}px` }} onPointerDown={onDown}>
        <div class="fig-stage" style={{ width: `${width}px`, height: `${height}px`, transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})` }}>
          {children}
        </div>
        {!full && <div class="fig-resize" title="ドラッグで広げる（ダブルクリックで元の大きさ）" aria-hidden="true" onPointerDown={onResize} onDblClick={() => setSize({ grow: 0, h: null })} />}
      </div>
      {!full && height * t.s + TOP > inlineH && <p class="fig-hint">ドラッグで動かせます。Ctrl / ⌘ + ホイールで拡大、「全画面」で大きく見られます</p>}
    </div>
  );
}
