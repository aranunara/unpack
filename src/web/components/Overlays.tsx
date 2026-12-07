// 選んだ文へのメニュー・用語のポップオーバー・差分・送るときのまとめ・送ったあと（app.js:1857-1918、2030-2070、2133-2239）
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AskAction, DiffResponse } from '../../shared/api.ts';
import { app, askAction, finish, goScreen, ui } from '../app.ts';
import { chatLabel as composeLabel, composeReturn, replyLine } from '../doc/compose.ts';
import { headMissingNote, headMissingOnGithub, githubUrl } from '../doc/source.ts';
import { firstSentence } from '../doc/split.ts';
import { CodeBlock } from '../md/CodeBlock.tsx';
import { formatUsd } from '../md/text.ts';
import { rootScreen, type Verdict } from '../store/index.ts';
import { Icon, VERDICTS } from './icons.tsx';
import { StateDot } from './Rail.tsx';
import { ACTION_LABEL } from './Talk.tsx';
import { rootChats, rootConclusions, unsentChatCounts } from './conclusions.ts';

const SEL_MAIN: AskAction[] = ['question', 'gist', 'detail', 'diagram', 'term'];
const SEL_MORE: AskAction[] = ['data', 'review'];

// 画面に収まる位置。下に入らなければ上に出す
function place(el: HTMLElement, left: number, top: number, bottom: number, minTop: number) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const x = Math.max(8, Math.min(window.innerWidth - w - 8, left));
  let y = bottom + 8;
  if (y + h > window.innerHeight - 8) y = top - h - 8;
  y = Math.min(Math.max(minTop, y), window.innerHeight - h - 8);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

export function SelectionMenu() {
  const m = ui.menu.value;
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (m && box.current) place(box.current, m.left, m.top, m.bottom, 64);
  }, [m]);
  if (!m) return null;
  const pick = (k: AskAction) => {
    ui.menu.value = null;
    askAction(k, m.quote);
  };
  const item = (k: AskAction) => (
    <button key={k} type="button" class={k === 'question' ? 'primary' : undefined} data-action={k} onClick={() => pick(k)}>
      {ACTION_LABEL[k]}
    </button>
  );
  return (
    <div id="sel-menu" ref={box} role="menu" aria-label="選んだ文へのアクション">
      {SEL_MAIN.map(item)}
      <span class="sep" />
      {SEL_MORE.map(item)}
    </div>
  );
}

export function XrefPopover() {
  const { store } = app();
  const x = ui.xref.value;
  const box = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!x || !box.current) return;
    place(box.current, x.left, x.top, x.bottom, 64);
    open.current?.focus();
  }, [x]);
  const s = store.screen.value;
  const t = x && s ? s.topics.find((y) => y.id === x.topic) : undefined;
  if (!x || !s || !t) return null;
  return (
    <div id="xref-pop" ref={box} class="xref-pop" role="dialog" aria-labelledby="xp-title">
      <p class="xp-meta">
        {s.topics.indexOf(t) + 1} / {s.topics.length}
      </p>
      <p id="xp-title" class="xp-title">
        {t.title}
      </p>
      <p class="xp-gist">{t.gist || firstSentence(t.body, 120) || ''}</p>
      <div class="row end">
        <button type="button" class="btn-text" onClick={() => (ui.xref.value = null)}>
          閉じる
        </button>
        <button
          ref={open}
          type="button"
          class="btn-primary"
          onClick={() => {
            ui.xref.value = null;
            store.dispatch({ type: 'openXref', topic: t.id });
          }}
        >
          このトピックを開く
        </button>
      </div>
    </div>
  );
}

export function DiffModal() {
  const d = ui.diff.value;
  const { backend, info } = app();
  const [res, setRes] = useState<DiffResponse | null>(null);
  const [gh, setGh] = useState<string | null>(null);
  useEffect(() => {
    setRes(null);
    setGh(null);
    if (!d) return;
    let live = true;
    const src = info.source;
    githubUrl(src, info.headOnRemote, d.file, d.from, d.to)
      .then((u) => live && setGh(u))
      .catch(() => {});
    backend
      .diff({ file: d.file, base: src?.base ?? '', head: src?.head ?? '', pr: src?.pr ?? '', repo: src?.repo ?? '' })
      .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
      .then((r) => live && setRes(r));
    return () => {
      live = false;
    };
  }, [d]);
  if (!d) return null;
  const close = () => (ui.diff.value = null);
  const src = info.source;
  const missing = headMissingOnGithub(src, info.headOnRemote) && src?.head ? `。${headMissingNote({ ...src, head: src.head })}` : '';
  return (
    <div id="diff-modal" class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <section class="modal wide" role="dialog" aria-modal="true" aria-labelledby="dm-title">
        <div class="dm-head">
          <h1 id="dm-title">{d.file}</h1>
          {gh && (
            <a class="btn-outline" target="_blank" rel="noopener noreferrer" href={gh}>
              GitHub で開く
            </a>
          )}
          <button type="button" class="btn-icon" aria-label="閉じる" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        <p id="dm-via" class="muted">
          {!res ? '差分を取得しています…' : res.ok ? `取得元：${res.via}${missing}` : res.error || '差分を取得できませんでした'}
        </p>
        <div id="dm-body" class="md">
          {res?.ok &&
            (res.diff.trim() ? (
              <CodeBlock lang="diff" file="" start={0} text={res.diff} focus={d.from ? { from: d.from, to: d.to || d.from } : null} />
            ) : (
              <p class="muted">このファイルに差分はありません。</p>
            ))}
        </div>
      </section>
    </div>
  );
}

export function SubmitModal() {
  const { store } = app();
  const open = ui.submit.value;
  const [note, setNote] = useState('');
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setArmed(false);
    setError('');
    if (open) send.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  if (!open) return null;
  const st = store.state.value;
  const root = rootScreen(st);
  if (!root) return null;
  const all = rootConclusions(st);
  const text = composeReturn(root.topics, rootChats(st), note);
  const none = root.topics.length - all.length;
  const unsent = unsentChatCounts(st);
  const unsentTotal = unsent.reduce((n, x) => n + x.count, 0);
  const total = st.serverTotalUsd ?? st.costTotalUsd;
  const close = () => (ui.submit.value = false);
  const done = async (t: string) => {
    setBusy(true);
    const err = await finish(t);
    setBusy(false);
    if (err) setError(`送れませんでした：${err}`);
  };
  return (
    <div id="submit-modal" class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <section class="modal" role="dialog" aria-modal="true" aria-labelledby="sm-title">
        <h1 id="sm-title">結論を Claude に送ります</h1>
        <p class="muted">送ると、Claude Code が受け取って作業を始めます。</p>
        <div class="sm-groups">
          {(['fix', 'ask', 'ok'] as Verdict[]).map((k) => {
            const items = all.filter((x) => x.verdict === k);
            if (!items.length) return null;
            return (
              <section key={k} class="sm-group">
                <h2>
                  <StateDot st={k} />
                  {VERDICTS[k].label}
                  <span class="count">{items.length}件</span>
                </h2>
                {items.map((x) => (
                  <button
                    key={x.t.id}
                    type="button"
                    class="sm-item"
                    onClick={() => {
                      close();
                      goScreen(root.id, x.t.id);
                    }}
                  >
                    <span class="t">{x.label}</span>
                    <span class="c">{x.text || (x.t.verdict ? VERDICTS[x.t.verdict].label : 'トピックの結論なし（チャットの結論だけを送ります）')}</span>
                    {x.chats.map((c, i) => {
                      const replies = c.replies ?? [];
                      return (
                        <span key={i} class="sub">
                          「{composeLabel(c, 40)}」→ {VERDICTS[c.verdict as Verdict].label}
                          {c.conclusion && !replies.length ? `：${c.conclusion}` : ''}
                          {replies.map((r, k) => (
                            <span key={k} class="sub reply">
                              {replyLine(r)}
                            </span>
                          ))}
                        </span>
                      );
                    })}
                  </button>
                ))}
              </section>
            );
          })}
          {!all.length ? (
            <p class="sm-empty">まだ結論がありません。カードの下の「このトピックの結論」を付けると、ここに集まります。答えの画面のカードに付けた結論は、聞いたチャットの結論として集まります。</p>
          ) : none ? (
            <p class="sm-empty">結論の無いトピック {none}件は送りません。</p>
          ) : null}
          {unsentTotal > 0 && (
            <p id="sm-unsent" class="sm-empty">
              結論の無いチャット {unsentTotal}件は送りません（{unsent.map((x) => `${x.label} ${x.count}件`).join('、')}）。
            </p>
          )}
        </div>
        <label for="sm-note" class="label">
          全体へのひとこと（任意）
        </label>
        <input id="sm-note" type="text" placeholder="例：全体としては分かった。直す所だけ対応してほしい" value={note} onInput={(e) => setNote(e.currentTarget.value)} />
        <details class="sm-preview">
          <summary>送る文を見る</summary>
          <pre id="sm-preview-text">{text || '（本筋に返すことはありません）'}</pre>
        </details>
        {error && <p class="sm-error">{error}</p>}
        {total !== null && (
          <p class="sm-cost" title="請求額とずれることがあります">
            このアプリで使った費用の目安 {formatUsd(total)}
          </p>
        )}
        <div class="row end">
          <button type="button" class="btn-outline" onClick={close}>
            戻る
          </button>
          <button type="button" class="btn-outline" onClick={() => (armed ? done('') : setArmed(true))}>
            {armed ? 'もう一度押すと閉じます' : '何も返さず閉じる'}
          </button>
          {/* 開くと送るボタンにフォーカスが移るので、読み上げでも送らないチャットの知らせが届くようにする */}
          <button ref={send} type="button" class="btn-primary btn-claude" disabled={busy} aria-describedby={unsentTotal > 0 ? 'sm-unsent' : undefined} onClick={() => done(text)}>
            Claude に送る
          </button>
        </div>
      </section>
    </div>
  );
}

export function Done() {
  const d = ui.done.value;
  if (!d) return null;
  return (
    <div id="done" class="done">
      <div>
        <h1>{d.sent ? '送りました' : '閉じました'}</h1>
        <p>{d.sent ? 'Claude Code が受け取って、作業を始めます。このタブは閉じて大丈夫です。' : 'Claude Code には何も送っていません。このタブは閉じて大丈夫です。'}</p>
      </div>
    </div>
  );
}

