// 右：答えの画面の元の質問と結論、トピック全体に聞くボタン、チャットの一覧、質問欄（app.js:858-975、1122-1155）
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AskAction } from '../../shared/api.ts';
import { app, askAction, openChat, sendQuestion, setTalk, ui } from '../app.ts';
import { renderInline } from '../md/blocks.ts';
import { sanitize } from '../md/sanitize.ts';
import { formatUsd, streamingLead } from '../md/text.ts';
import { canAsk, chatLabel, chatOf, chatsIn, jobsOfChat, type Chat, type Screen, type State, type Target } from '../store/index.ts';
import { setConclusionText, useLiveText, VerdictButtons } from './Card.tsx';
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

function Context({ st, s, c }: { st: State; s: Screen; c: Chat }) {
  const { store } = app();
  const ready = s.status === 'ready';
  const target: Target = { kind: 'chat', chat: c.id };
  const live = useLiveText(s.status === 'loading' ? s.id : undefined);
  const lead = s.status === 'loading' ? streamingLead(live) : s.lead;
  const [instr, setInstr] = useState('');
  const armed = s.regenArmed;
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => store.dispatch({ type: 'disarmRegen', screen: s.id }), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  const canReturn = ready && !!(c.verdict || c.conclusion.trim());
  const regen = () => {
    const willRun = !(s.topics.some((t) => t.verdict) || chatsIn(st, s.id).length) || !!armed;
    store.dispatch({ type: 'regenerate', instruction: instr });
    if (willRun) setInstr('');
  };
  return (
    <section id="ctx" class="ctx" aria-labelledby="ctx-title">
      <p id="ctx-title" class="ctx-label">
        この画面の元の質問
      </p>
      {c.quote && <div class={`ex-quote${c.code ? ' code' : ''}`}>{(c.lines ? `${c.lines}\n` : '') + c.quote}</div>}
      <p class="ctx-question">{chatLabel(c, 80)}</p>
      {lead && <p class="ans-lead" dangerouslySetInnerHTML={{ __html: sanitize(renderInline(`結論：${lead}`)) }} />}
      {s.impact && <div class="impact-line">本筋への影響：{s.impact}</div>}
      <div class="vd-head">
        <h3>この画面の結論</h3>
        <button type="button" class="btn-text" disabled={!ready || !c.threadId || c.drafting} onClick={() => store.dispatch({ type: 'draftScreenConclusion' })}>
          {c.drafting ? '下書き中…' : '議論から下書き'}
        </button>
      </div>
      <VerdictButtons value={c.verdict} target={target} label="この画面の結論の種類" />
      <input
        id="ctx-text"
        type="text"
        aria-label="この画面の結論"
        placeholder={c.drafting ? '下書きを作っています…' : '1行で（例：○○は△△だと分かった）'}
        value={c.conclusion}
        onInput={(e) => setConclusionText(target, e.currentTarget.value, c.verdict)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            if (canReturn) store.dispatch({ type: 'returnChat' });
          }
        }}
      />
      <div class="vd-actions">
        {ready && s.quick && (
          <button type="button" class="btn-outline" onClick={() => store.dispatch({ type: 'quickReturn' })}>
            分かったので戻る
          </button>
        )}
        <button
          type="button"
          class="btn-primary"
          disabled={!canReturn}
          title={canReturn ? '結論を返して、この画面を畳み、1つ上の画面に戻る' : '結論の種類か1行の結論を入れると返せます'}
          onClick={() => store.dispatch({ type: 'returnChat' })}
        >
          結論を返して戻る
        </button>
      </div>
      {ready && c.threadId && (
        <details class="ctx-regen">
          <summary>この画面の答えを作り直す</summary>
          <div class="regen-row">
            <input
              id="regen-text"
              type="text"
              aria-label="作り直しの指示"
              placeholder="指示（例：もっと短く、例を足して）"
              value={instr}
              onInput={(e) => setInstr(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                  e.preventDefault();
                  regen();
                }
              }}
            />
            <button type="button" class="btn-outline" onClick={regen}>
              {armed ? 'もう一度押すと作り直す' : '作り直す'}
            </button>
          </div>
          <p class="regen-note" aria-live="polite">
            {armed ? `この画面で出した結論 ${armed.verdicts} 件と、この画面のチャット ${armed.chats} 件（保留を含む）が消えます。もう一度押すと作り直します。` : ''}
          </p>
        </details>
      )}
    </section>
  );
}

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

export function Talk() {
  const { store } = app();
  const st = store.state.value;
  const s = store.screen.value;
  if (!s) return <aside id="talk" />;
  const ready = s.status === 'ready';
  const t = ready ? store.topic.value : undefined;
  const c = chatOf(st, s);
  const enabled = ready && canAsk(st, s);
  const back = st.lastReturned ? st.chats[st.lastReturned] : undefined;
  const list = t ? chatsIn(st, s.id, t.id) : [];
  return (
    <aside id="talk" aria-label="チャット">
      {c && <Context st={st} s={s} c={c} />}
      <div class="talk-head">
        <h2 id="talk-title">このトピックで聞く</h2>
        <button type="button" class="btn-icon" aria-label="チャットを閉じる" title="チャットを閉じる" onClick={() => setTalk(false)}>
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
        {t && back && back.screen === s.id && (
          <div class="returned-note">
            <strong>結論を返しました</strong>「{chatLabel(back, 30)}」→ {VERDICTS[back.verdict || 'ok'].label}。次の文を選ぶか、「次」（j）で次の話に進めます。
          </div>
        )}
        {t && !list.length && (
          <div class="thread-empty">
            <strong>まだ聞いていません</strong>
            本文の文を選ぶか、上のボタンで聞くと、ここに並びます。答えが届いたら、押すと答えの画面に移ります。結論を出すと、この画面に戻ります。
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
