// 状態を変える純粋な関数（docs/rewrite/design.md の 2.4）。振る舞いは app.js の同名の処理（1056-1508行）を写す。
// サーバーへの要求は Job として state.jobs に積み、送るのは呼ぶ側（index.ts の利用者）が行う。
import { ANCHOR_MAX_CHARS, LATER_BODY_MAX_CHARS } from '../../shared/limits.ts';
import type { ForkChoices, ModelChoice, Prompt } from '../../shared/api.ts';
import {
  VERDICT_LABEL,
  canAsk,
  canRework,
  chatLabel,
  chatOf,
  chatsIn,
  currentScreen,
  currentTopic,
  firstSql,
  pathOf,
  worstVerdict,
} from './selectors.ts';
import type {
  Action,
  Chat,
  Job,
  Lost,
  OutboundRequest,
  ParsedAnswer,
  Quote,
  Screen,
  Settled,
  State,
  Target,
  Topic,
  TopicSource,
} from './types.ts';

const RELOADED = '画面を読み込み直したため、答えを受け取れませんでした。';
const NOT_ON_SERVER = 'サーバーに答えが残っていないため、受け取れませんでした。';
const CANCELLED = '中断しました。';
const EMPTY_ANSWER = '（答えが空です）';
const REGEN_DEFAULT = 'もっと分かりやすく';

export function emptyState(): State {
  return {
    hash: '',
    doc: { title: '' },
    screens: {},
    chats: {},
    rootId: '',
    currentId: '',
    back: null,
    prefs: { model: '', effort: 'low' },
    seq: 0,
    autoRun: false,
    jobs: {},
    acks: [],
    cancels: [],
    bootId: null,
    costTotalUsd: null,
    serverTotalUsd: null,
    lastReturned: null,
    early: {},
  };
}

export function reduce(st: State, a: Action): State {
  switch (a.type) {
    case 'init':
      return init(st, a.hash, a.title, a.topics, a.fork, a.autoRun);
    case 'go':
      return go(st, a.topic);
    case 'step': {
      const s = currentScreen(st);
      if (!s || s.status !== 'ready') return st;
      const t = currentTopic(s);
      const n = t ? s.topics[s.topics.indexOf(t) + a.delta] : undefined;
      return n ? go(st, n.id) : st;
    }
    case 'goScreen':
      return goScreen(st, a.screen, a.topic);
    case 'openChat': {
      const c = st.chats[a.chat];
      return c ? goScreen(st, c.child) : st;
    }
    case 'openXref': {
      const s = currentScreen(st);
      const from = currentTopic(s);
      if (!s || !from || !s.topics.some((t) => t.id === a.topic)) return st;
      return go({ ...st, back: { screen: s.id, from: from.id, to: a.topic } }, a.topic);
    }
    case 'setPrefs': {
      const prefs = { model: a.model ?? st.prefs.model, effort: a.effort ?? st.prefs.effort };
      return prefs.model === st.prefs.model && prefs.effort === st.prefs.effort ? st : { ...st, prefs };
    }
    case 'ask':
      return ask(st, a.action, a.quote, a.question);
    case 'retry':
      return retry(st, a.chat);
    case 'setVerdict':
      return editTarget(st, a.target, (o) => ({ verdict: o.verdict === a.verdict ? null : a.verdict }));
    case 'setConclusion':
      return editTarget(st, a.target, (o) => (o.conclusion === a.text ? null : { conclusion: a.text }));
    case 'draftTopicConclusion':
      return draftTopicConclusion(st);
    case 'draftScreenConclusion':
      return draftScreenConclusion(st);
    case 'returnChat':
      return returnChat(st);
    case 'quickReturn': {
      const s = currentScreen(st);
      const c = chatOf(st, s);
      if (!s || !c || s.status !== 'ready') return st;
      return returnChat(putChat(st, { ...c, verdict: 'ok', conclusion: c.conclusion.trim() ? c.conclusion : s.lead }));
    }
    case 'regenerate':
      return regenerate(st, a.instruction);
    case 'disarmRegen': {
      const s = st.screens[a.screen];
      return s && s.regenArmed ? putScreen(st, { ...s, regenArmed: null }) : st;
    }
    case 'rework':
      return rework(st, a.screen, a.topic);
    case 'disarmRework':
      return editTopic(st, a.screen, a.topic, (t) => (t.rework?.armed ? { ...t, rework: { ...t.rework, armed: null } } : t));
    case 'keepPremise': {
      const t = st.screens[a.screen]?.topics.find((x) => x.id === a.topic);
      return t?.rework ? clearPremise(st, a.screen, t.rework.chat) : st;
    }
    case 'dismissStale':
      return editTopic(st, a.screen, a.topic, (t) => (t.stale ? without(t, 'stale') : t));
    case 'runSql':
      return runSql(st, a.screen, a.topic, a.sql, false);
    case 'cancel': {
      const j = st.jobs[a.job];
      if (!j) return st;
      if (j.phase === 'outbox') return settle(st, j, failedOf(j, 'cancelled', CANCELLED), a.at, false);
      if (!j.jobId || st.cancels.includes(j.jobId)) return st;
      return { ...st, cancels: [...st.cancels, j.jobId] };
    }
    case 'requestSent': {
      const j = st.jobs[a.job];
      return j && j.phase === 'outbox' ? putJob(st, { ...j, phase: 'posting' }) : st;
    }
    case 'requestAccepted':
      return accepted(st, a.job, a.jobId, a.threadId ?? null, a.at);
    case 'requestFailed': {
      const j = st.jobs[a.job];
      if (!j || (j.phase !== 'outbox' && j.phase !== 'posting')) return st;
      return settle(st, j, failedOf(j, j.kind === 'sql' ? 'sql' : 'spawn', a.error), a.at, false);
    }
    case 'sse':
      return sse(st, a);
    case 'acked':
      return st.acks.includes(a.jobId) ? { ...st, acks: st.acks.filter((x) => x !== a.jobId) } : st;
    case 'cancelSent':
      return st.cancels.includes(a.jobId) ? { ...st, cancels: st.cancels.filter((x) => x !== a.jobId) } : st;
  }
}

// ---------- 小さな道具 ----------

function without<T extends object, K extends keyof T>(o: T, key: K): T {
  const out = { ...o };
  delete out[key];
  return out;
}

const putScreen = (st: State, s: Screen): State => ({ ...st, screens: { ...st.screens, [s.id]: s } });
const putChat = (st: State, c: Chat): State => ({ ...st, chats: { ...st.chats, [c.id]: c } });
const putJob = (st: State, j: Job): State => ({ ...st, jobs: { ...st.jobs, [j.id]: j } });

function editTopic(st: State, screenId: string, topicId: string, f: (t: Topic) => Topic): State {
  const s = st.screens[screenId];
  const i = s ? s.topics.findIndex((t) => t.id === topicId) : -1;
  if (!s || i < 0) return st;
  const next = f(s.topics[i]);
  if (next === s.topics[i]) return st;
  const topics = s.topics.slice();
  topics[i] = next;
  return putScreen(st, { ...s, topics });
}

type Conclusion = Pick<Topic, 'verdict' | 'conclusion'>;

function editTarget(st: State, target: Target, f: (o: Conclusion) => Partial<Conclusion> | null): State {
  if (target.kind === 'topic') {
    return editTopic(st, target.screen, target.topic, (t) => {
      const p = f(t);
      return p ? { ...t, ...p } : t;
    });
  }
  const c = st.chats[target.chat];
  const p = c ? f(c) : null;
  return c && p ? putChat(st, { ...c, ...p }) : st;
}

function newTopic(id: string, src: TopicSource): Topic {
  const t: Topic = { title: src.title, gist: src.gist, gistAuto: src.gistAuto, body: src.body, id, seen: false, verdict: null, conclusion: '', results: [], running: false };
  for (const k of ['terms', 'note', 'heading', 'group', 'part', 'parts', 'wide', 'file', 'overview'] as const) {
    if (src[k] !== undefined) Object.assign(t, { [k]: src[k] });
  }
  return t;
}

function newScreen(id: string, p: Partial<Screen>): Screen {
  return {
    id,
    parent: null,
    label: '',
    topics: [],
    current: null,
    status: 'ready',
    error: '',
    answer: '',
    lead: '',
    impact: '',
    quick: false,
    version: 0,
    reworking: null,
    reworkThread: null,
    regenArmed: null,
    ...p,
  };
}

function addJob(st: State, p: Omit<Job, 'id' | 'phase' | 'jobId' | 'orphan' | 'auto' | 'sql' | 'topic'> & Partial<Pick<Job, 'auto' | 'sql' | 'topic'>>): State {
  const seq = st.seq + 1;
  const j: Job = { id: `j${seq}`, phase: 'outbox', jobId: null, orphan: false, auto: false, sql: null, topic: null, ...p };
  return { ...putJob(st, j), seq };
}

const findByJobId = (st: State, jobId: string): Job | undefined => Object.values(st.jobs).find((j) => j.jobId === jobId);
const waitingPost = (st: State): boolean => Object.values(st.jobs).some((j) => j.phase === 'posting');
const choice = (st: State): ModelChoice => ({ model: st.prefs.model, effort: st.prefs.effort });

function failedOf(j: Job, reason: 'spawn' | 'cancelled' | 'sql', message: string): Settled {
  return { event: 'failed', data: { jobId: j.jobId ?? '', reason, message } };
}

// 対象の文（app.js:1109-1117）
function anchorFor(t: Topic, quote: Quote | null): string {
  const head = t.overview ? `全体像のカード「${t.title}」（本筋を読む前の地図として、メインの Claude が書いたもの）` : `トピック「${t.title}」`;
  const note = t.note ? `\n\n補足（本文の外。カードの要点の下に出している）：\n${t.note}` : '';
  if (!quote) return `${head}\n${t.body.length > ANCHOR_MAX_CHARS ? `${t.body.slice(0, ANCHOR_MAX_CHARS)}\n…` : t.body}${note}`;
  if (quote.code) return `${head}\n${quote.lines ? `${quote.lines}\n` : ''}~~~~\n${quote.text}\n~~~~`;
  return `${head}\n${quote.text}`;
}

// ---------- 初期化と移動 ----------

function validPrefs(prefs: ModelChoice, fork: ForkChoices): ModelChoice {
  return fork.models.includes(prefs.model) && fork.efforts.includes(prefs.effort) ? prefs : { model: fork.model, effort: fork.effort };
}

// 同じ本筋（hash が同じ）なら読み戻した議論を残す（app.js:604-625）
function init(st: State, hash: string, title: string, sources: TopicSource[], fork: ForkChoices, autoRun: boolean): State {
  let next: State;
  if (st.hash === hash && st.screens[st.rootId]) {
    next = { ...st, doc: { title }, autoRun, prefs: validPrefs(st.prefs, fork) };
  } else {
    let seq = 1;
    const list = sources.length ? sources : [{ title: '本筋', gist: '', gistAuto: true, body: '' }];
    const topics = list.map((src) => newTopic(`t${++seq}`, src));
    const root = newScreen('s1', { label: '本筋', topics, current: topics[0].id });
    next = { ...emptyState(), hash, doc: { title }, autoRun, prefs: { model: fork.model, effort: fork.effort }, screens: { s1: root }, rootId: 's1', currentId: 's1', seq };
  }
  const s = currentScreen(next);
  const t = s && s.status === 'ready' ? currentTopic(s) : undefined;
  return s && t && !t.seen ? editTopic(next, s.id, t.id, (x) => ({ ...x, seen: true })) : next;
}

function go(st: State, id: string): State {
  const s = currentScreen(st);
  if (!s || !s.topics.some((t) => t.id === id)) return st;
  let next = putScreen(st, { ...s, current: id });
  next = editTopic(next, s.id, id, (t) => (t.seen ? t : { ...t, seen: true }));
  // 用語のリンクで開いたカード以外へ移ったら、戻り先を忘れる
  if (st.back && (st.back.screen !== s.id || st.back.to !== id)) next = { ...next, back: null };
  return next;
}

// 結論を出さずに離れる画面のチャットは保留にする。移り先の祖先は離れたことにならない（app.js:1077-1095）
function goScreen(st: State, id: string, topicId?: string): State {
  const target = st.screens[id];
  if (!target) return st;
  const keep = new Set(pathOf(st, target).map((x) => x.id));
  let next = st;
  let s = currentScreen(st);
  while (s && !keep.has(s.id) && s.parent) {
    const c = next.chats[s.parent.chat];
    if (c && c.status === 'open') next = putChat(next, { ...c, status: 'pending' });
    s = next.screens[s.parent.screen];
  }
  const tc = chatOf(next, target);
  if (tc && target.status === 'ready' && (tc.status === 'pending' || tc.unread)) {
    next = putChat(next, { ...tc, status: tc.status === 'pending' ? 'open' : tc.status, unread: false });
  }
  next = { ...next, currentId: id };
  if (topicId && target.topics.some((t) => t.id === topicId)) next = putScreen(next, { ...target, current: topicId });
  const ns = next.screens[id];
  const t = ns.status === 'ready' ? currentTopic(ns) : undefined;
  return t && !t.seen ? editTopic(next, id, t.id, (x) => ({ ...x, seen: true })) : next;
}

// ---------- 聞く ----------

// 送っても今の画面に残り、続けて聞ける。答えの画面は loading で先に作る（app.js:1160-1174）
function ask(st: State, action: Chat['action'], quote: Quote | null, question: string): State {
  const s = currentScreen(st);
  if (!s || s.status !== 'ready' || !canAsk(st, s)) return st;
  const t = currentTopic(s);
  if (!t) return st;
  const parentChat = chatOf(st, s);
  const cid = `c${st.seq + 1}`;
  const sid = `s${st.seq + 2}`;
  const c: Chat = {
    id: cid,
    screen: s.id,
    topic: t.id,
    quote: quote ? quote.text : '',
    code: !!quote?.code,
    lines: quote?.lines ?? '',
    from: quote?.from ?? '',
    action,
    question,
    threadId: null,
    status: 'loading',
    verdict: null,
    conclusion: '',
    child: sid,
    model: st.prefs.model,
    effort: st.prefs.effort,
    unread: false,
    drafting: false,
    costUsd: null,
  };
  const child = newScreen(sid, { parent: { screen: s.id, chat: cid }, label: chatLabel(c), status: 'loading' });
  const next = putScreen(putChat({ ...st, seq: st.seq + 2, lastReturned: null }, c), child);
  return addAskJob(next, c, t, quote, parentChat?.threadId ?? null);
}

function addAskJob(st: State, c: Chat, t: Topic, quote: Quote | null, from: string | null): State {
  const prompt: Prompt = { kind: 'ask', action: c.action, anchor: anchorFor(t, quote), ...(c.question ? { question: c.question } : {}) };
  return addJob(st, { kind: 'ask', request: { api: 'threads', body: { from, prompt, ...choice(st) } }, screen: c.child, chat: c.id });
}

// 聞き直す。失敗したスレッドは捨て、同じ親から分岐し直す（3.4）
function retry(st: State, chatId: string): State {
  const c = st.chats[chatId];
  const child = c && st.screens[c.child];
  const parent = c && st.screens[c.screen];
  if (!c || !child || !parent || child.status !== 'error') return st;
  const t = parent.topics.find((x) => x.id === c.topic);
  if (!t) return st;
  const quote = c.quote ? { text: c.quote, code: c.code, lines: c.lines, from: c.from } : null;
  const nc: Chat = { ...c, status: 'loading', threadId: null, model: st.prefs.model, effort: st.prefs.effort };
  const next = putScreen(putChat(st, nc), { ...child, status: 'loading', error: '' });
  return addAskJob(next, nc, t, quote, chatOf(st, parent)?.threadId ?? null);
}

// ---------- 結論 ----------

// このトピックで結論を返したチャットの結論を束ねる。Claude を呼ばない（app.js:1428-1437）
function draftTopicConclusion(st: State): State {
  const s = currentScreen(st);
  const t = currentTopic(s);
  if (!s || !t) return st;
  const done = chatsIn(st, s.id, t.id).filter((c) => c.status === 'done' && (c.verdict || c.conclusion));
  if (!done.length) return st;
  const verdict = worstVerdict(done.map((c) => c.verdict ?? 'ok'));
  const conclusion = done.filter((c) => (c.verdict ?? 'ok') === verdict).map((c) => c.conclusion).filter(Boolean).join(' / ');
  return editTopic(st, s.id, t.id, (x) => ({ ...x, verdict, conclusion }));
}

// 画面の結論を、同じスレッドに続けて下書きさせる（app.js:1404-1426）
function draftScreenConclusion(st: State): State {
  const s = currentScreen(st);
  const c = chatOf(st, s);
  if (!s || !c || !c.threadId || c.drafting) return st;
  const notes = [
    ...s.topics.filter((t) => t.verdict).map((t) => `- カード「${t.title}」：${VERDICT_LABEL[t.verdict!]}${t.conclusion ? `：${t.conclusion}` : ''}`),
    ...chatsIn(st, s.id)
      .filter((x) => x.status === 'done' && x.verdict)
      .map((x) => `- 質問「${chatLabel(x, 40)}」：${VERDICT_LABEL[x.verdict!]}${x.conclusion ? `：${x.conclusion}` : ''}`),
  ];
  const anchor = `質問「${chatLabel(c, 60)}」への答えについての議論。${notes.length ? `この画面で出た結論：\n${notes.join('\n')}` : ''}`;
  const next = putChat(st, { ...c, drafting: true });
  return addJob(next, { kind: 'conclude', request: { api: 'turns', threadId: c.threadId, body: { prompt: { kind: 'conclude', anchor }, ...choice(st) } }, screen: s.id, chat: c.id });
}

// 画面の結論を返して1つ上の画面に戻る。「直してほしい」なら後ろのカードに前提の変化を出す（app.js:1236-1262）
function returnChat(st: State): State {
  const s = currentScreen(st);
  const c = chatOf(st, s);
  if (!s || !s.parent || !c) return st;
  if (!c.verdict && !c.conclusion.trim()) return st;
  const nc: Chat = { ...c, verdict: c.verdict ?? 'ok', status: 'done' };
  let next: State = { ...putChat(st, nc), lastReturned: c.id, currentId: s.parent.screen };
  const p = next.screens[s.parent.screen];
  if (!p) return next;
  if (p.topics.some((x) => x.id === c.topic)) next = putScreen(next, { ...p, current: c.topic });
  if (nc.verdict === 'fix') next = markPremise(next, p.id, nc);
  return next;
}

function markPremise(st: State, screenId: string, c: Chat): State {
  const s = st.screens[screenId];
  const idx = s.topics.findIndex((x) => x.id === c.topic);
  if (idx < 0 || idx === s.topics.length - 1) return st;
  const rw = canRework(st, s);
  const topics = s.topics.map((x, i) => {
    if (i > idx) return { ...x, stale: { chat: c.id, from: c.topic } };
    if (i === idx && rw) return { ...x, rework: { chat: c.id, armed: null, error: '' } };
    return x;
  });
  return putScreen(st, { ...s, topics });
}

function clearPremise(st: State, screenId: string, chatId: string): State {
  const s = st.screens[screenId];
  const topics = s.topics.map((x) => {
    let y = x;
    if (y.stale?.chat === chatId) y = without(y, 'stale');
    if (y.rework?.chat === chatId) y = without(y, 'rework');
    return y;
  });
  return putScreen(st, { ...s, topics });
}

// ---------- 作り直し ----------

// チャットとその下の画面を捨てる。捨てた先のジョブは orphan にし、送り済みなら cancel に積む
function discardChats(st: State, chatIds: string[]): State {
  const chats = { ...st.chats };
  const screens = { ...st.screens };
  const goneChats = new Set<string>();
  const goneScreens = new Set<string>();
  const walk = (ids: string[]) => {
    for (const id of ids) {
      const c = chats[id];
      if (!c) continue;
      goneChats.add(id);
      delete chats[id];
      if (screens[c.child]) {
        goneScreens.add(c.child);
        delete screens[c.child];
        walk(Object.values(chats).filter((x) => x.screen === c.child).map((x) => x.id));
      }
    }
  };
  walk(chatIds);
  if (!goneChats.size) return st;
  const jobs = { ...st.jobs };
  const cancels = st.cancels.slice();
  for (const j of Object.values(st.jobs)) {
    if (!(j.chat && goneChats.has(j.chat)) && !goneScreens.has(j.screen)) continue;
    if (j.phase === 'outbox') {
      delete jobs[j.id];
      continue;
    }
    jobs[j.id] = { ...j, orphan: true, request: null };
    if (j.jobId && !cancels.includes(j.jobId)) cancels.push(j.jobId);
  }
  return { ...st, chats, screens, jobs, cancels, lastReturned: st.lastReturned && goneChats.has(st.lastReturned) ? null : st.lastReturned };
}

// 答えの画面を作り直す。消える結論とチャットがあれば2回押しで確かめる（app.js:1439-1484）
function regenerate(st: State, instruction: string): State {
  const s = currentScreen(st);
  const c = chatOf(st, s);
  if (!s || !c || !c.threadId || s.status !== 'ready') return st;
  const lost: Lost = { verdicts: s.topics.filter((t) => t.verdict).length, chats: chatsIn(st, s.id).length };
  if ((lost.verdicts || lost.chats) && !s.regenArmed) return putScreen(st, { ...s, regenArmed: lost });
  let next = discardChats(st, chatsIn(st, s.id).map((x) => x.id));
  next = putScreen(next, { ...next.screens[s.id], regenArmed: null, status: 'loading' });
  const prompt: Prompt = { kind: 'regen', instruction: instruction.trim() || REGEN_DEFAULT };
  return addJob(next, { kind: 'regen', request: { api: 'turns', threadId: c.threadId, body: { prompt, ...choice(st) } }, screen: s.id, chat: c.id });
}

// 後ろのカードだけを新しい前提で書き直す（app.js:1269-1340）
function rework(st: State, screenId: string, topicId: string): State {
  const s = st.screens[screenId];
  const idx = s ? s.topics.findIndex((x) => x.id === topicId) : -1;
  if (!s || idx < 0 || s.reworking || !canRework(st, s)) return st;
  const t = s.topics[idx];
  const src = t.rework && st.chats[t.rework.chat];
  if (!t.rework || !src) return st;
  const later = s.topics.slice(idx + 1);
  const laterChats = later.flatMap((x) => chatsIn(st, s.id, x.id).map((c) => c.id));
  const lost: Lost = { verdicts: later.filter((x) => x.verdict).length, chats: laterChats.length };
  if ((lost.verdicts || lost.chats) && !t.rework.armed) return editTopic(st, s.id, t.id, (x) => ({ ...x, rework: { ...x.rework!, armed: lost } }));
  let next = discardChats(st, laterChats);
  next = editTopic(next, s.id, t.id, (x) => ({ ...x, rework: { ...x.rework!, armed: null, error: '' } }));
  next = putScreen(next, { ...next.screens[s.id], reworking: t.id });
  const isRoot = !s.parent;
  let budget = LATER_BODY_MAX_CHARS;
  const prompt: Prompt = {
    kind: 'rework',
    scope: isRoot ? 'root' : 'answer',
    title: t.title,
    index: idx + 1,
    total: s.topics.length,
    conclusion: src.conclusion || VERDICT_LABEL.fix,
    // 答えの画面は同じスレッドが本文を覚えているので題だけを送る（app.js:1312-1318）
    later: later.map((x) => {
      if (!isRoot) return { title: x.title, body: '' };
      const body = x.body.length > budget ? `${x.body.slice(0, Math.max(0, budget))}\n…` : x.body;
      budget = Math.max(0, budget - x.body.length);
      return { title: x.title, body };
    }),
  };
  const thread = isRoot ? s.reworkThread : chatOf(st, s)!.threadId!;
  const request: OutboundRequest = thread
    ? { api: 'turns', threadId: thread, body: { prompt, ...choice(st) } }
    : { api: 'threads', body: { from: null, prompt, ...choice(st) } };
  return addJob(next, { kind: 'rework', request, screen: s.id, chat: isRoot ? null : s.parent!.chat, topic: t.id });
}

// ---------- SQL ----------

// その画面を作ったチャットのスレッドで実行する。本筋の SQL は実行しない（app.js:1494-1505）
function runSql(st: State, screenId: string, topicId: string, sql: string, auto: boolean): State {
  const s = st.screens[screenId];
  const c = chatOf(st, s);
  const t = s?.topics.find((x) => x.id === topicId);
  if (!s || !c || !c.threadId || !t || t.running) return st;
  const next = editTopic(st, s.id, t.id, (x) => ({ ...x, running: true }));
  return addJob(next, { kind: 'sql', request: { api: 'sql', threadId: c.threadId, body: { sql, ...choice(st) } }, screen: s.id, chat: c.id, topic: t.id, sql: sql.trim(), auto });
}

// ---------- サーバーからの応答 ----------

function accepted(st: State, localId: string, jobId: string, threadId: string | null, at: number): State {
  const j = st.jobs[localId];
  if (!j || (j.phase !== 'outbox' && j.phase !== 'posting')) return st;
  const early = st.early[jobId];
  let next = putJob(st, { ...j, jobId, phase: early?.phase ?? 'queued', request: null });
  if (early) next = { ...next, early: without(next.early, jobId) };
  if (j.orphan) {
    if (!next.cancels.includes(jobId)) next = { ...next, cancels: [...next.cancels, jobId] };
  } else if (threadId) {
    const c = j.chat ? next.chats[j.chat] : undefined;
    if (j.kind === 'ask' && c) next = putChat(next, { ...c, threadId });
    const s = next.screens[j.screen];
    if (j.kind === 'rework' && s && !s.parent) next = putScreen(next, { ...s, reworkThread: threadId });
  }
  return early?.settled ? settle(next, next.jobs[localId], early.settled, at, true) : next;
}

function sse(st: State, a: Extract<Action, { type: 'sse' }>): State {
  const m = a.message;
  switch (m.event) {
    case 'hello':
      return hello(st, m.data.bootId, m.data.jobs, a.at);
    case 'delta':
      return st;
    case 'queued':
    case 'started': {
      const phase = m.event === 'queued' ? 'queued' : 'running';
      const j = findByJobId(st, m.data.jobId);
      if (j) return j.phase === phase || (phase === 'queued' && j.phase === 'running') ? st : putJob(st, { ...j, phase });
      if (!waitingPost(st)) return st;
      const e = st.early[m.data.jobId];
      return { ...st, early: { ...st.early, [m.data.jobId]: { phase, settled: e?.settled ?? null } } };
    }
    case 'done':
    case 'failed': {
      const ev: Settled = m.event === 'done' ? { event: 'done', data: m.data, answer: a.answer ?? null } : { event: 'failed', data: m.data };
      const j = findByJobId(st, m.data.jobId);
      if (j) return settle(st, j, ev, a.at, true);
      if (!waitingPost(st)) return st;
      const e = st.early[m.data.jobId];
      return { ...st, early: { ...st.early, [m.data.jobId]: { phase: e?.phase ?? null, settled: ev } } };
    }
  }
}

// hello の一覧に無いジョブは、サーバーが持っていないので失敗にする（4.2）
function hello(st: State, bootId: string, list: { jobId: string; status: string }[], at: number): State {
  const listed = new Map(list.map((x) => [x.jobId, x.status]));
  let next: State = st.bootId === bootId ? st : { ...st, bootId };
  for (const j of Object.values(st.jobs)) {
    if (!j.jobId) continue;
    const status = listed.get(j.jobId);
    if (status === undefined) next = settle(next, next.jobs[j.id], failedOf(j, 'spawn', NOT_ON_SERVER), at, false);
    else if (status === 'running' && j.phase !== 'running') next = putJob(next, { ...next.jobs[j.id], phase: 'running' });
  }
  return next;
}

// ジョブを終わらせ、宛先に結果を入れる
function settle(st: State, j: Job, ev: Settled, at: number, ack: boolean): State {
  let next: State = { ...st, jobs: without(st.jobs, j.id) };
  if (ack && j.jobId && !next.acks.includes(j.jobId)) next = { ...next, acks: [...next.acks, j.jobId] };
  // 失敗と中断でも、claude が使った分は数える（3.10）
  const costUsd = ev.data.costUsd ?? null;
  const totalCostUsd = ev.data.totalCostUsd ?? null;
  if (costUsd !== null) next = { ...next, costTotalUsd: (next.costTotalUsd ?? 0) + costUsd };
  if (totalCostUsd !== null) next = { ...next, serverTotalUsd: totalCostUsd };
  const c = j.chat && !j.orphan ? next.chats[j.chat] : undefined;
  if (c && costUsd !== null) next = putChat(next, { ...c, costUsd: (c.costUsd ?? 0) + costUsd });
  if (j.orphan) return next;
  if (ev.event === 'failed') return applyFailed(next, j, ev.data.message, at);
  return applyDone(next, j, ev.data.text, ev.answer ?? fallbackAnswer(ev.data.text), ev.data, at);
}

// 呼ぶ側が分けずに渡したときの最小の形
function fallbackAnswer(text: string): ParsedAnswer {
  const body = text.trim();
  return { lead: '', summary: '', impact: '', topics: body ? [{ title: '本筋', gist: '', gistAuto: true, body }] : [], short: body.length <= 300 };
}

function applyFailed(st: State, j: Job, message: string, at: number): State {
  const s = st.screens[j.screen];
  const c = j.chat ? st.chats[j.chat] : undefined;
  switch (j.kind) {
    case 'ask': {
      let next = c ? putChat(st, { ...c, status: 'error' }) : st;
      if (s) next = putScreen(next, { ...s, status: 'error', error: message });
      return next;
    }
    case 'conclude': {
      let next = c ? putChat(st, { ...c, drafting: false }) : st;
      if (s) next = putScreen(next, { ...s, error: message });
      return next;
    }
    case 'regen':
      return s ? putScreen(st, { ...s, status: 'error', error: message }) : st;
    case 'rework': {
      if (!s) return st;
      const next = putScreen(st, { ...s, reworking: null });
      return editTopic(next, s.id, j.topic ?? '', (t) => (t.rework ? { ...t, rework: { ...t.rework, error: message } } : t));
    }
    case 'sql':
      return editTopic(st, j.screen, j.topic ?? '', (t) => ({
        ...t,
        running: false,
        results: [...t.results, { sql: j.sql ?? '', text: null, error: message, at, auto: j.auto, model: null, effort: null }],
      }));
  }
}

function applyDone(st: State, j: Job, text: string, ans: ParsedAnswer, used: ModelChoice, at: number): State {
  const s = st.screens[j.screen];
  const c = j.chat ? st.chats[j.chat] : undefined;
  switch (j.kind) {
    case 'ask': {
      if (!s || !c) return st;
      let next = buildFromAnswer(st, s.id, text, ans);
      // その画面を見ていなければ、開くまで「答えが届きました」として待たせる
      const viewing = next.currentId === s.id;
      next = putChat(next, { ...next.chats[c.id], status: viewing ? 'open' : 'pending', unread: !viewing, model: used.model, effort: used.effort });
      if (next.autoRun) {
        for (const t of next.screens[s.id].topics) {
          const sql = firstSql(t.body);
          if (sql) next = runSql(next, s.id, t.id, sql, true);
        }
      }
      return next;
    }
    case 'conclude': {
      if (!c) return st;
      const line = text.split('\n').map((x) => x.trim()).find(Boolean) ?? '';
      const m = line.replace(/\*\*/g, '').match(/^「?(分かった|直してほしい|問いが残る)[：:]\s*(.+?)」?$/);
      if (m) {
        const verdict = (Object.keys(VERDICT_LABEL) as (keyof typeof VERDICT_LABEL)[]).find((k) => VERDICT_LABEL[k] === m[1])!;
        return putChat(st, { ...c, drafting: false, verdict, conclusion: m[2].trim() });
      }
      return putChat(st, { ...c, drafting: false, conclusion: line, verdict: c.verdict ?? 'ok' });
    }
    case 'regen':
      return s ? buildFromAnswer(st, s.id, text, ans) : st;
    case 'rework': {
      if (!s) return st;
      const next = putScreen(st, { ...s, reworking: null });
      const idx = s.topics.findIndex((x) => x.id === j.topic);
      if (idx < 0) return next;
      if (!ans.topics.length) {
        return editTopic(next, s.id, j.topic!, (t) => (t.rework ? { ...t, rework: { ...t.rework, error: '書き直した答えが空でした' } } : t));
      }
      let seq = next.seq;
      const rewritten = ans.lead || '前提を変えて書き直しました。';
      const fresh = ans.topics.map((p) => ({ ...newTopic(`t${++seq}`, p.title === '本筋' ? { ...p, title: '書き直した話' } : p), rewritten }));
      const head = s.topics.slice(0, idx + 1).map((t, i) => (i === idx ? without(t, 'rework') : t));
      return { ...putScreen(next, { ...next.screens[s.id], topics: [...head, ...fresh], version: s.version + 1 }), seq };
    }
    case 'sql':
      return editTopic(st, j.screen, j.topic ?? '', (t) => ({
        ...t,
        running: false,
        results: [...t.results, { sql: j.sql ?? '', text, error: null, at, auto: j.auto, model: used.model, effort: used.effort }],
      }));
  }
}

// 答えから画面を作る。短い答えは「分かったので戻る」で戻れるようにし、本筋への影響があれば「直してほしい」にしておく（app.js:1214-1234）
function buildFromAnswer(st: State, screenId: string, text: string, a: ParsedAnswer): State {
  const s = st.screens[screenId];
  const c = chatOf(st, s);
  const sources = a.topics.length ? a.topics : [{ title: '本筋', gist: '', gistAuto: true, body: EMPTY_ANSWER }];
  let seq = st.seq;
  const topics = sources.map((p) => newTopic(`t${++seq}`, p.title === '本筋' ? { ...p, title: c ? chatLabel(c, 30) : '答え' } : p));
  topics[0] = { ...topics[0], seen: true };
  const lead = a.lead || a.summary;
  const quick = a.short && topics.length === 1 && !a.impact;
  let next: State = {
    ...putScreen(st, { ...s, answer: text, lead, impact: a.impact, topics, current: topics[0].id, status: 'ready', error: '', version: s.version + 1, quick, regenArmed: null }),
    seq,
  };
  if (c) {
    let nc = c;
    if (quick && !nc.conclusion) nc = { ...nc, conclusion: lead };
    if (a.impact && !nc.verdict) nc = { ...nc, verdict: 'fix', conclusion: nc.conclusion || a.impact };
    if (nc !== c) next = putChat(next, nc);
  }
  return next;
}

// 読み戻したときに、送ったかどうか分からない要求を失敗にする（4.2。jobId のあるものは hello で決める）
export function failUnsent(st: State, at: number): State {
  let next = st;
  for (const j of Object.values(st.jobs)) {
    if (j.phase === 'outbox' || j.phase === 'posting') next = settle(next, next.jobs[j.id], failedOf(j, 'spawn', RELOADED), at, false);
  }
  return next;
}
