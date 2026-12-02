// 画面の入口。本筋を読み、状態を作り、サーバーとつないでから描く（docs/rewrite/design.md の 2.4、5.1）
import { render } from 'preact';
import type { InitResponse } from '../shared/api.ts';
import { DEFAULT_EFFORT, DEFAULT_MODEL, EFFORT_CHOICES, MODEL_CHOICES } from '../shared/limits.ts';
import { connect, httpBackend, OFFLINE, tokenFromUrl } from './api.ts';
import { setApp } from './app.ts';
import { App } from './components/App.tsx';
import { shapeAnswer } from './doc/answer.ts';
import { parseSource } from './doc/source.ts';
import { SPLIT_VERSION, firstSentence, hashStr, overviewTopics, plain, splitTopics } from './doc/split.ts';
import { createStore, sessionStorageOrNull, type ParsedAnswer } from './store/index.ts';
import './style.css';

// 答えを結論の1行・本文・影響に分け、本文をトピックに分ける（app.js:1214-1232）
export function parseAnswer(text: string): ParsedAnswer {
  const a = shapeAnswer(text);
  const body = [a.main, a.more].filter(Boolean).join('\n\n');
  return {
    lead: a.lead,
    summary: firstSentence(body, 80),
    impact: a.impact,
    topics: body ? splitTopics(body).topics : [],
    short: plain(body).length <= 300,
  };
}

async function start() {
  const root = document.getElementById('app');
  if (!root) return;
  const backend = httpBackend(tokenFromUrl());
  let data: InitResponse;
  try {
    data = await backend.init();
  } catch (e) {
    data = {
      markdown: `# 接続できません\n\n${e instanceof Error ? e.message : OFFLINE}`,
      title: '',
      project: '',
      hasSession: true,
      autoRun: false,
      overview: [],
      root: '',
      headOnRemote: null,
      fork: { models: MODEL_CHOICES, efforts: EFFORT_CHOICES, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT },
    };
  }
  const parsed = splitTopics(data.markdown);
  const overview = Array.isArray(data.overview) ? data.overview : [];
  const hash = `${hashStr(data.markdown + JSON.stringify(overview))}:${SPLIT_VERSION}`;
  const title = data.title || parsed.title || (data.project ? `プロジェクト：${data.project}` : '');
  document.title = title ? `${title} — unpack` : 'unpack';
  const store = createStore({ storage: sessionStorageOrNull(), parseAnswer });
  store.start({ hash, title, topics: [...overviewTopics(overview), ...parsed.topics], fork: data.fork, autoRun: !!data.autoRun });
  setApp({
    store,
    backend,
    info: {
      title: title + (data.hasSession ? '' : '（メインのセッションが見つかりません）'),
      source: parseSource(data.markdown),
      root: typeof data.root === 'string' && data.root.startsWith('/') ? data.root : '',
      headOnRemote: typeof data.headOnRemote === 'boolean' ? data.headOnRemote : null,
      fork: data.fork,
    },
  });
  connect(store, backend);
  addEventListener('pagehide', () => store.flush());
  render(<App />, root);
}

void start();
