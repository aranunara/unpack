// 画面の全体（docs/rewrite/design.md の 5.1）。選んだ文のメニューとキー操作（5.5）はここで受ける
import { useEffect } from 'preact/hooks';
import { app, closePopups, setTalk, ui } from '../app.ts';
import type { Quote } from '../store/index.ts';
import { Card } from './Card.tsx';
import { DiffModal, Done, SelectionMenu, SubmitModal, XrefPopover } from './Overlays.tsx';
import { Rail } from './Rail.tsx';
import { Talk } from './Talk.tsx';
import { TopBar } from './TopBar.tsx';

const elOf = (n: Node): Element | null => (n.nodeType === 1 ? (n as Element) : n.parentElement);

// 選んだコードが何行目か（app.js:1908-1918）
function lineRangeOf(range: Range): string {
  const ln = (n: Node) => elOf(n)?.closest<HTMLElement>('.ln') ?? null;
  const a = ln(range.startContainer);
  const b = ln(range.endContainer);
  if (!a && !b) return '';
  const x = (a || b)!.dataset.line;
  const y = (b || a)!.dataset.line;
  const pre = (a || b)!.closest<HTMLElement>('pre');
  const file = pre?.dataset.file ? `${pre.dataset.file} ` : '';
  if (!x && !y) return file.trim();
  return file + (x === y || !y ? `${x}行目` : `${x}〜${y}行目`);
}

function onMouseUp(e: MouseEvent) {
  if ((e.target as Element | null)?.closest?.('#sel-menu')) return;
  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    if (!sel || !text || !sel.rangeCount) {
      ui.menu.value = null;
      return;
    }
    const range = sel.getRangeAt(0);
    const host = elOf(range.commonAncestorContainer)?.closest<HTMLElement>('.selectable');
    if (!host) {
      ui.menu.value = null;
      return;
    }
    const inCode = !!elOf(range.commonAncestorContainer)?.closest('pre') || !!elOf(range.startContainer)?.closest('pre');
    // 図のラベルを選んだときは、図のノードを押したときと同じ出どころにする
    const inFigure = !!elOf(range.commonAncestorContainer)?.closest('.diagram-box');
    const quote: Quote = { text: text.slice(0, inCode ? 3000 : 600), code: inCode, lines: inCode ? lineRangeOf(range) : '', from: inFigure ? 'figure' : 'topic' };
    const r = range.getBoundingClientRect();
    ui.xref.value = null;
    ui.menu.value = { left: r.left, top: r.top, bottom: r.bottom, quote };
  }, 0);
}

function onMouseDown(e: MouseEvent) {
  const t = e.target as Element | null;
  if (!t?.closest?.('#sel-menu')) ui.menu.value = null;
  if (!t?.closest?.('#xref-pop, .xref')) ui.xref.value = null;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    closePopups();
    if (ui.diff.value) ui.diff.value = null;
    else if (ui.submit.value) ui.submit.value = false;
    return;
  }
  if (ui.submit.value || ui.done.value || ui.diff.value) return;
  const target = e.target as HTMLElement;
  const tag = (target.tagName || '').toLowerCase();
  if (tag === 'textarea' || tag === 'input' || tag === 'select' || target.isContentEditable) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  const { store } = app();
  if (e.key === 'j' || e.key === 'k') {
    e.preventDefault();
    ui.quote.value = null;
    closePopups();
    store.dispatch({ type: 'step', delta: e.key === 'j' ? 1 : -1 });
  } else if (e.key === '/') {
    e.preventDefault();
    setTalk(true);
    ui.focusAsk.value++;
  }
}

export function App() {
  useEffect(() => {
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  const open = ui.talkOpen.value;
  useEffect(() => {
    document.body.classList.toggle('talk-closed', !open);
  }, [open]);
  return (
    <>
      <TopBar />
      <div id="layout">
        <Rail />
        <Card />
        <Talk />
      </div>
      <SelectionMenu />
      <XrefPopover />
      <DiffModal />
      <SubmitModal />
      <Done />
    </>
  );
}
