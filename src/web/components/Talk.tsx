// 右：トピック全体に聞くボタン、チャットの一覧、質問欄（app.js:858-975、1122-1155）。
// 答えの画面の本筋への影響は最初のカードの上に、作り直しは各カードの末尾に出す（Card.tsx の Card と Regen）
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AskAction } from '../../shared/api.ts';
import { app, askAction, openChat, sendQuestion, setTalk, ui } from '../app.ts';
import { formatUsd } from '../md/text.ts';
import { canAsk, chatLabel, chatsIn, jobsOfChat, type Chat, type State } from '../store/index.ts';
import { Icon, VERDICTS } from './icons.tsx';
import { StateDot } from './Rail.tsx';

export const ACTION_LABEL: Record<AskAction, string> = {
  question: '質問する',
  gist: '要するに？',
  detail: '詳しく',
  diagram: '図で',
  term: '用語',
  data: 'データで確かめる',
  review: 'レビュー',
};
const QUICK: AskAction[] = ['gist', 'detail', 'diagram', 'review'];
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function ChatItem({ st, c }: { st: State; c: Chat }) {
  const { store } = app();
  const ds = c.status === 'loading' ? 'busy' : c.unread ? 'arrived' : c.status === 'done' && c.verdict ? c.verdict : c.status === 'error' ? 'error' : 'seen';
  const status = c.unread ? '答えが届きました（開く）' : ({ loading: '答えを作成中', open: '検討中', pending: '保留', error: '失敗' } as Record<string, string>)[c.status] || '';
  const job = c.status === 'loading' ? jobsOfChat(st, c.id).find((j) => j.kind === 'ask') : undefined;
  return (
    <div class="chat-row">
      <button type="button" class={`chat-item${c.unread ? ' unread' : ''}`} onClick={() => openChat(c.id)}>
        <StateDot st={ds} />
        <span class="ex-text">
          <span class="ex-label">{chatLabel(c, 40)}</span>
          {c.status === 'done' ? (
            <span class={`ex-conclusion v-${c.verdict || 'ok'}`}>{c.conclusion || VERDICTS[c.verdict || 'ok'].label}</span>
          ) : (
            <span class="ex-status">{status}</span>
          )}
          {c.costUsd !== null && <span class="ex-cost">費用の目安 {formatUsd(c.costUsd)}</span>}
        </span>
      </button>
      {job && (
        <button type="button" class="btn-text chat-stop" title="この答えの生成を止める" onClick={() => store.dispatch({ type: 'cancel', job: job.id, at: Date.now() })}>
          止める
        </button>
      )}
    </div>
  );
}

function Composer({ enabled, ready }: { enabled: boolean; ready: boolean }) {
  const { store, info } = app();
  const st = store.state.value;
  const ta = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const quote = ui.quote.value;
  const focusN = ui.focusAsk.value;
  useEffect(() => {
    if (focusN) ta.current?.focus();
  }, [focusN]);
  const grow = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };
  const send = () => {
    if (!enabled) return;
    if (sendQuestion(text)) {
      setText('');
      setTimeout(grow, 0);
    }
  };
  return (
    <div class="composer">
      {quote && (
        <div id="quote-chip" class="quote-chip">
          <span id="quote-text">{(quote.lines ? `${quote.lines}　` : '') + quote.text}</span>
          <button type="button" class="btn-icon" aria-label="引用をやめる" onClick={() => (ui.quote.value = null)}>
            <Icon name="x" />
          </button>
        </div>
      )}
      <div class="composer-row">
        <textarea
          id="ask-input"
          ref={ta}
          rows={1}
          aria-label="質問を入力"
          disabled={!enabled}
          placeholder={!ready ? '答えが届くと聞けます' : enabled ? '聞いた質問は下に並びます。続けて聞けます' : 'この画面の元の質問のセッションが無いため、聞けません'}
          value={text}
          onInput={(e) => {
            setText(e.currentTarget.value);
            grow();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button id="btn-ask" type="button" class="btn-send" aria-label="聞く" aria-keyshortcuts={isMac ? 'Meta+Enter' : 'Control+Enter'} disabled={!enabled} onClick={send}>
          聞く<kbd>{isMac ? '⌘↵' : 'Ctrl↵'}</kbd>
        </button>
      </div>
      <div class="fork-prefs" title="答える Claude の設定。思考量を上げるほど答えの質は上がるが、時間と費用が増える。変えた設定は次の質問から効く">
        <label>
          モデル{' '}
          <select id="sel-model" aria-label="答える Claude のモデル" value={st.prefs.model} onChange={(e) => store.dispatch({ type: 'setPrefs', model: e.currentTarget.value as never })}>
            {info.fork.models.map((m) => (
              <option key={m} value={m}>
                {m || '指定しない'}
              </option>
            ))}
          </select>
        </label>
        <label>
          思考量{' '}
          <select id="sel-effort" aria-label="答える Claude の思考量" value={st.prefs.effort} onChange={(e) => store.dispatch({ type: 'setPrefs', effort: e.currentTarget.value as never })}>
            {info.fork.efforts.map((v) => (
              <option key={v} value={v}>
                {v === info.fork.effort ? `${v}（既定）` : v}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

// 閉じたら、代わりに出る右下のボタンへ移る（押したボタンが消えて行き場を失わないように）
function closeTalk() {
  setTalk(false);
  requestAnimationFrame(() => document.getElementById('btn-talk')?.focus());
}

// 考え中の答えの数。チャット欄を開いていれば欄の上に、閉じていれば右下の丸いボタンに出す
function pendingText(n: number) {
  return n > 1 ? `Claude が考えています（${n}）` : 'Claude が考えています';
}

function Pending({ n }: { n: number }) {
  return n > 0 ? <span class="pending">{pendingText(n)}</span> : null;
}

// チャット欄を閉じている間だけ、右下に浮かせる開くボタン。読む流れ（左上から右下）の終わりに置く
export function TalkFab() {
  const { store } = app();
  const n = store.pending.value;
  if (ui.talkOpen.value) return null;
  const label = n > 0 ? `チャットを開く（${pendingText(n)}）` : 'チャットを開く';
  return (
    <button id="btn-talk" type="button" class={`talk-fab${n > 0 ? ' busy' : ''}`} aria-controls="talk" aria-expanded="false" aria-label={label} title={label} onClick={() => setTalk(true)}>
      <Icon name="chat" size={22} />
      {n > 0 && (
        <span class="talk-fab-count" aria-hidden="true">
          {n}
        </span>
      )}
    </button>
  );
}

export function Talk() {
  const { store } = app();
  const st = store.state.value;
  const s = store.screen.value;
  if (!s) return <aside id="talk" />;
  const ready = s.status === 'ready';
  const t = ready ? store.topic.value : undefined;
  const enabled = ready && canAsk(st, s);
  const list = t ? chatsIn(st, s.id, t.id) : [];
  // 解決して戻ったチャットの知らせ。チャットがまだ結論を持ち、戻った先のトピックを見ている間だけ出す
  const r = ui.returned.value ? st.chats[ui.returned.value] : undefined;
  const back = r && t && r.status === 'done' && r.screen === s.id && r.topic === t.id ? r : undefined;
  return (
    <aside id="talk" aria-label="チャット">
      <div class="talk-head">
        <h2 id="talk-title">このトピックで聞く</h2>
        <Pending n={store.pending.value} />
        <button type="button" class="btn-icon" aria-label="チャットを閉じる" title="チャットを閉じる" onClick={closeTalk}>
          <Icon name="x" />
        </button>
      </div>
      <div id="quick" class="quick" role="toolbar" aria-label="このトピック全体について聞く">
        {QUICK.map((k) => (
          <button key={k} type="button" class="chip" disabled={!enabled} onClick={() => askAction(k, null)}>
            {ACTION_LABEL[k]}
          </button>
        ))}
      </div>
      <div id="thread" class="thread" aria-live="polite" onScroll={() => (ui.menu.value = null)}>
        {t && !list.length && (
          <div class="thread-empty">
            <strong>まだ聞いていません</strong>
            本文の文を選ぶか、上のボタンで聞くと、ここに並びます。答えが届いたら、押すと答えの画面に移ります。答えの画面のカードに付けた結論が、ここに出ます。
          </div>
        )}
        {back && (
          <div class="returned-note">
            <strong>結論を返しました</strong>「{chatLabel(back, 30)}」→ {VERDICTS[back.verdict || 'ok'].label}。次の文を選ぶか、「次」（j）で次の話に進めます。
          </div>
        )}
        {list.map((x) => (
          <ChatItem key={x.id} st={st} c={x} />
        ))}
      </div>
      <Composer enabled={enabled} ready={ready} />
    </aside>
  );
}
