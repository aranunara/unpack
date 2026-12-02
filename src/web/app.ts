// 画面全体で使うもの。状態（store）・サーバー（backend）・起動時の情報と、画面だけの小さな signal（docs/rewrite/design.md の 2.4）。
import { signal } from '@preact/signals';
import type { AskAction, ForkChoices } from '../shared/api.ts';
import type { Backend } from './api.ts';
import type { SourceInfo } from './doc/source.ts';
import { chatOf, clear, type Quote, type Store } from './store/index.ts';

export interface Info {
  title: string;
  source: SourceInfo | null;
  root: string;
  headOnRemote: boolean | null;
  fork: ForkChoices;
}

interface Ctx {
  store: Store;
  backend: Backend;
  info: Info;
}

let ctx: Ctx | null = null;
export const setApp = (c: Ctx) => {
  ctx = c;
};
export const app = (): Ctx => {
  if (!ctx) throw new Error('画面の準備ができていません');
  return ctx;
};

export interface Menu {
  left: number;
  top: number;
  bottom: number;
  quote: Quote;
}

export interface Xref {
  left: number;
  top: number;
  bottom: number;
  topic: string;
}

export interface LineFocus {
  block: number;
  from: number;
  to: number;
  n: number;
}

const TALK_KEY = 'unpack-talk-open';
function readTalkOpen(): boolean {
  try {
    return localStorage.getItem(TALK_KEY) !== '0';
  } catch {
    return true;
  }
}

export const ui = {
  quote: signal<Quote | null>(null),
  menu: signal<Menu | null>(null),
  xref: signal<Xref | null>(null),
  diff: signal<{ file: string; from: number; to: number } | null>(null),
  submit: signal(false),
  done: signal<{ sent: boolean } | null>(null),
  talkOpen: signal(readTalkOpen()),
  lineFocus: signal<LineFocus | null>(null),
  // 質問欄へ移る合図（数が変わるたびに移る）
  focusAsk: signal(0),
  // 直前に解決して戻ったチャット。戻った先のチャット欄に知らせを出す（app.js:909-915）
  returned: signal<string | null>(null),
};

// チャット欄の開閉は、このブラウザにだけ覚えさせる（覚えられなくても動く）
export function setTalk(open: boolean) {
  ui.talkOpen.value = open;
  try {
    localStorage.setItem(TALK_KEY, open ? '1' : '0');
  } catch {
    // 覚えられなくても開閉はできる
  }
}

export function closePopups() {
  ui.menu.value = null;
  ui.xref.value = null;
}

function clearSelection() {
  try {
    getSelection()?.removeAllRanges();
  } catch {
    // 選択を外せなくても聞ける
  }
}

// 聞く。「質問する」は質問欄に引用を添えて待つ。それ以外はすぐ送る（app.js:1135-1174）
export function askAction(action: AskAction, quote: Quote | null) {
  closePopups();
  if (action === 'question') {
    ui.quote.value = quote;
    setTalk(true);
    ui.focusAsk.value++;
    return;
  }
  clearSelection();
  setTalk(true);
  ui.returned.value = null;
  app().store.dispatch({ type: 'ask', action, quote, question: '' });
}

export function sendQuestion(text: string): boolean {
  const q = text.trim();
  if (!q) return false;
  const quote = ui.quote.value;
  ui.quote.value = null;
  clearSelection();
  setTalk(true);
  ui.returned.value = null;
  app().store.dispatch({ type: 'ask', action: 'question', quote, question: q });
  return true;
}

// 移るときは、選んだ文と引用を捨てる（app.js:1053-1066）
export function goTopic(id: string) {
  ui.quote.value = null;
  closePopups();
  app().store.dispatch({ type: 'go', topic: id });
}

export function goScreen(screen: string, topic?: string) {
  ui.quote.value = null;
  closePopups();
  app().store.dispatch({ type: 'goScreen', screen, topic });
}

// 解決して戻る。戻れたときだけ、戻った先に知らせを出す
export function resolveAndReturn() {
  const { store } = app();
  const before = store.state.value.currentId;
  const c = chatOf(store.state.value, store.state.value.screens[before]);
  ui.quote.value = null;
  closePopups();
  store.dispatch({ type: 'resolve', screen: before });
  if (c && store.state.value.currentId !== before) ui.returned.value = c.id;
}

export function openChat(chat: string) {
  ui.quote.value = null;
  closePopups();
  app().store.dispatch({ type: 'openChat', chat });
}

export async function finish(text: string): Promise<string | null> {
  const { store, backend } = app();
  try {
    await backend.finish(text);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  store.dispose();
  try {
    clear(sessionStorage);
  } catch {
    // 消せなくても、照合で弾かれる
  }
  ui.submit.value = false;
  ui.done.value = { sent: !!text };
  // スクリプトで開いたタブでなければ閉じられない。閉じられなくても困らない
  setTimeout(() => {
    try {
      window.close();
    } catch {
      // そのまま
    }
  }, 1500);
  return null;
}
