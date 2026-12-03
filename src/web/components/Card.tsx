// 中央：いま読む1枚（app.js:789-856）。生成中・失敗の画面では、その状態と届く途中の答えを出す（5.4）。
// 答えの画面では、最初のカードの上に本筋への影響を、各カードの末尾に作り直しの小さなリンクを、最後のカードの「次」の位置に「解決して戻る」を出す
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { app, closePopups, goScreen, goTopic, resolveAndReturn, ui } from '../app.ts';
import { termIndex } from '../doc/terms.ts';
import { Markdown, type TermLinks } from '../md/Markdown.tsx';
import { chatLabel, chatOf, chatsIn, short, type Chat, type Screen, type State, type Target, type Topic, type Verdict } from '../store/index.ts';
import { CodeActions } from './CodeActions.tsx';
import { Icon, VERDICTS } from './icons.tsx';

// 生成中の画面のジョブの、届いた文字。100ミリ秒ごとに読む（5.4）
export function useLiveText(screenId: string | undefined): string {
  const { store } = app();
  const [text, setText] = useState('');
  useEffect(() => {
    if (!screenId) return;
    const read = () => {
      const st = store.state.peek();
      const j = Object.values(st.jobs).find((x) => x.screen === screenId && !x.orphan && (x.kind === 'ask' || x.kind === 'regen'));
      const t = j?.jobId ? (store.live.peek()[j.jobId] ?? '') : '';
      setText((old) => (old === t ? old : t));
    };
    read();
    const timer = setInterval(read, 100);
    return () => clearInterval(timer);
  }, [screenId]);
  return text;
}

export function jobOfScreen(st: State, screenId: string) {
  return Object.values(st.jobs).find((x) => x.screen === screenId && !x.orphan && (x.kind === 'ask' || x.kind === 'regen'));
}

export function VerdictButtons({ value, target, label }: { value: Verdict | null; target: Target; label: string }) {
  const { store } = app();
  return (
    <div class="vd-types" role="radiogroup" aria-label={label}>
      {(Object.keys(VERDICTS) as Verdict[]).map((k) => (
        <button key={k} type="button" role="radio" class={`vd-type v-${k}`} aria-checked={value === k} onClick={() => store.dispatch({ type: 'setVerdict', target, verdict: k })}>
          <Icon name={VERDICTS[k].icon} />
          {VERDICTS[k].label}
        </button>
      ))}
    </div>
  );
}

// 1行の結論。書き始めたのに種類が無ければ「分かった」にしておく（app.js:1486-1494）
export function setConclusionText(target: Target, text: string, verdict: Verdict | null) {
  const { store } = app();
  store.dispatch({ type: 'setConclusion', target, text });
  if (text.trim() && !verdict) store.dispatch({ type: 'setVerdict', target, verdict: 'ok' });
}

// この画面の答えの作り直し。各カードの末尾に小さなリンクで置く（app.js:1439-1484）
function Regen({ st, s }: { st: State; s: Screen }) {
  const { store } = app();
  const [instr, setInstr] = useState('');
  const armed = s.regenArmed;
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => store.dispatch({ type: 'disarmRegen', screen: s.id }), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  const regen = () => {
    const willRun = !(s.topics.some((t) => t.verdict) || chatsIn(st, s.id).length) || !!armed;
    store.dispatch({ type: 'regenerate', instruction: instr });
    if (willRun) setInstr('');
  };
  return (
    <details id="regen" class="regen">
      <summary>この答えを作り直す</summary>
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
  );
}

function Waiting({ s, c }: { s: Screen; c: Chat | null }) {
  const { store } = app();
  const st = store.state.value;
  const live = useLiveText(s.status === 'loading' ? s.id : undefined);
  const job = jobOfScreen(st, s.id);
  return (
    <>
      <p class="tc-meta">
        <span class="idx">{s.status === 'loading' ? '答えを作成中' : '答えを受け取れませんでした'}</span>
      </p>
      <h1 id="tc-title" class="tc-title">
        {c ? chatLabel(c, 60) : ''}
      </h1>
      <div id="tc-body" class="tc-wait">
        {c?.quote && <div class={`ex-quote${c.code ? ' code' : ''}`}>{(c.lines ? `${c.lines}\n` : '') + c.quote}</div>}
        {s.status === 'loading' ? (
          <>
            <div class="wait-note">
              <span class="spinner" />
              <span class="wn-text">
                {live
                  ? 'Claude が答えを書いています。届いたら、この画面を答えのトピックで作り直します。'
                  : `Claude が答えを作成しています（${c?.model || 'モデル指定なし'} · 思考量 ${c?.effort ?? ''}）。届いたら、この画面を答えのトピックで作り直します。`}
              </span>
              {job && (
                <button type="button" class="btn-text" onClick={() => store.dispatch({ type: 'cancel', job: job.id, at: Date.now() })}>
                  止める
                </button>
              )}
            </div>
            {live && <Markdown class="md streaming" text={live} screen={s} topic={null} streaming />}
          </>
        ) : (
          <>
            <div class="msg error">{s.error || '失敗しました'}</div>
            {c && (
              <button type="button" class="btn-outline" onClick={() => store.dispatch({ type: 'retry', chat: c.id })}>
                もう一度聞く
              </button>
            )}
          </>
        )}
        {s.parent && (
          <button type="button" class="btn-text" onClick={() => goScreen(s.parent!.screen)}>
            保留して元の画面へ戻る
          </button>
        )}
      </div>
    </>
  );
}

// 前提の変化の知らせと、後ろの書き直し（app.js:1342-1394）
function Flags({ st, s, t }: { st: State; s: Screen; t: Topic }) {
  const { store } = app();
  const idx = s.topics.indexOf(t);
  const n = s.topics.length;
  const conclusionOf = (id: string) => {
    const c = st.chats[id];
    return c ? c.conclusion || VERDICTS.fix.label : '';
  };
  const armed = t.rework?.armed ?? null;
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => store.dispatch({ type: 'disarmRework', screen: s.id, topic: t.id }), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  const from = t.stale ? s.topics.find((x) => x.id === t.stale!.from) : undefined;
  const items = [];
  if (s.reworking === t.id) {
    items.push(
      <div key="busy" class="tc-flag">
        <span class="spinner" />
        この結論を前提にして、{idx + 2} / {n} 以降を書き直しています。
      </div>,
    );
  } else if (t.rework) {
    items.push(
      <div key="rework" class="tc-flag">
        <p class="tf-head">この結論で、後ろの {n - idx - 1} 枚の前提が変わります。</p>
        <p class="tf-body">結論：{conclusionOf(t.rework.chat)}</p>
        {!s.parent && <p class="tf-hint">元の文書は変えず、画面のカードだけを書き直します。結論は「直してほしい」として、メインの Claude にも送ります。</p>}
        {armed && <p class="tf-warn">後ろのカードの結論 {armed.verdicts} 件と、チャット {armed.chats} 件（保留を含む）が消えます。</p>}
        {t.rework.error && <p class="tf-warn">{t.rework.error}</p>}
        <div class="tf-actions">
          <button type="button" class="btn-primary" disabled={!!s.reworking} onClick={() => store.dispatch({ type: 'rework', screen: s.id, topic: t.id })}>
            {armed ? 'もう一度押すと作り直す' : `${idx + 2} / ${n} 以降を作り直す`}
          </button>
          <button type="button" class="btn-text" onClick={() => store.dispatch({ type: 'keepPremise', screen: s.id, topic: t.id })}>
            そのまま
          </button>
        </div>
      </div>,
    );
  }
  if (t.stale && s.reworking !== t.stale.from) {
    items.push(
      <div key="stale" class="tc-flag">
        <p class="tf-head">{from ? `${s.topics.indexOf(from) + 1} / ${n}「${short(from.title, 20)}」` : '前のカード'}の議論で、前提が変わった可能性があります。</p>
        <p class="tf-body">結論：{conclusionOf(t.stale.chat)}</p>
        {from?.rework && <p class="tf-hint">そのカードで、後ろを作り直せます。</p>}
        <div class="tf-actions">
          <button type="button" class="btn-text" onClick={() => store.dispatch({ type: 'dismissStale', screen: s.id, topic: t.id })}>
            閉じる
          </button>
        </div>
      </div>,
    );
  }
  if (t.rewritten) {
    items.push(
      <div key="done" class="tc-flag done">
        <p class="tf-head">前提を変えて書き直したカードです。</p>
        <p class="tf-body">{t.rewritten}</p>
        {!s.parent && <p class="tf-hint">元の文書とは違う、書き直した文です。</p>}
      </div>,
    );
  }
  return (
    <div id="tc-flags" class="tc-flags" aria-live="polite">
      {items}
    </div>
  );
}

function CardVerdict({ st, s, t }: { st: State; s: Screen; t: Topic }) {
  const { store } = app();
  const target: Target = { kind: 'topic', screen: s.id, topic: t.id };
  const done = chatsIn(st, s.id, t.id).filter((c) => c.status === 'done' && c.verdict);
  const from = chatOf(st, s);
  return (
    <section id="card-verdict" class="card-verdict" aria-labelledby="cv-title">
      <div class="vd-head">
        <h3 id="cv-title">このトピックの結論</h3>
        <button
          type="button"
          class="btn-text"
          disabled={!done.length}
          title={done.length ? 'このトピックのチャットの結論をまとめます' : 'このトピックで聞いた答えの画面で、カードに結論を付けると使えます'}
          onClick={() => store.dispatch({ type: 'draftTopicConclusion' })}
        >
          チャットの結論から下書き
        </button>
      </div>
      {from && <p class="cv-hint">ここで付けた結論が、元の画面の「{chatLabel(from, 30)}」への返事になります。</p>}
      <VerdictButtons value={t.verdict} target={target} label="このトピックの結論の種類" />
      <input
        id="cv-text"
        type="text"
        aria-label="このトピックの結論"
        placeholder="1行で（例：○○は△△だと分かった）"
        value={t.conclusion}
        onInput={(e) => setConclusionText(target, e.currentTarget.value, t.verdict)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </section>
  );
}

// 答えの画面の最後のカードの「次」の位置。結論の無いトピックにチャットの結論か「分かった」を付けて、元の画面の聞いたトピックへ戻る
function ResolveButton({ st, s }: { st: State; s: Screen }) {
  const c = chatOf(st, s);
  const parent = s.parent ? st.screens[s.parent.screen] : undefined;
  const t = c && parent?.topics.find((x) => x.id === c.topic);
  return (
    <button id="btn-resolve-end" type="button" class="btn-nav next resolve" title={resolveTitle(s)} onClick={resolveAndReturn}>
      <small>
        解決して戻る<Icon name="check" size={12} />
      </small>
      <span>{t ? `「${short(t.title, 26)}」へ` : '元の画面へ'}</span>
    </button>
  );
}

export function resolveTitle(s: Screen): string {
  const n = s.topics.filter((t) => !t.verdict).length;
  return n ? `結論を付けていない ${n} 枚に、チャットの結論か「分かった」を付けて、元の画面へ戻ります` : '付けた結論のまま、元の画面へ戻ります';
}

// 本筋の最後のカードの「次」の位置。読み終えた流れの先で、結論を確かめて送る
function SendButton() {
  return (
    <button id="btn-submit-end" type="button" class="btn-nav next send" onClick={() => (ui.submit.value = true)}>
      <small>
        結論を Claude に送る<Icon name="send" size={12} />
      </small>
      <span>送る前に、集めた結論を確かめる</span>
    </button>
  );
}

function NavButton({ t, dir }: { t: Topic | undefined; dir: 'prev' | 'next' }) {
  return (
    <button type="button" class={`btn-nav${dir === 'next' ? ' next' : ''}`} disabled={!t} onClick={() => t && goTopic(t.id)}>
      {t && (
        <>
          <small>
            {dir === 'prev' ? (
              <>
                <Icon name="arrowLeft" size={12} />前
              </>
            ) : (
              <>
                次<Icon name="arrowRight" size={12} />
              </>
            )}
          </small>
          <span>{short(t.title, 30)}</span>
        </>
      )}
    </button>
  );
}

export function Card() {
  const { store } = app();
  const st = store.state.value;
  const s = store.screen.value;
  const t = s && s.status === 'ready' ? store.topic.value : undefined;
  const reader = useRef<HTMLElement>(null);
  const key = s ? `${s.id}:${s.status}:${s.version}:${t?.id ?? ''}` : '';
  useEffect(() => {
    if (reader.current) reader.current.scrollTop = 0;
    closePopups();
  }, [key]);
  const topics = s?.topics;
  const terms = useMemo<TermLinks | null>(() => {
    if (!s || !t || !topics) return null;
    return {
      map: termIndex({ topics }),
      selfId: t.id,
      target: (id) => {
        const x = topics.find((y) => y.id === id);
        return x ? { id, no: topics.indexOf(x) + 1, total: topics.length, title: x.title } : null;
      },
      onClick: (btn, id) => {
        const r = btn.getBoundingClientRect();
        ui.menu.value = null;
        ui.xref.value = { left: r.left, top: r.top, bottom: r.bottom, topic: id };
      },
    };
  }, [topics, t?.id]);
  if (!s) return <main id="reader" />;
  if (!t) {
    return (
      <main id="reader" ref={reader}>
        <article id="topic-card" class="topic-card">
          <Waiting s={s} c={chatOf(st, s)} />
        </article>
      </main>
    );
  }
  const idx = s.topics.indexOf(t);
  const from = chatOf(st, s);
  const back = st.back && st.back.screen === s.id && st.back.to === t.id ? s.topics.find((x) => x.id === st.back!.from) : undefined;
  return (
    <main id="reader" ref={reader} onScroll={closePopups}>
      <article key={key} id="topic-card" class={`topic-card enter${t.wide ? ' wide' : ''}`} aria-labelledby="tc-title">
        <p id="tc-meta" class="tc-meta">
          <span class="idx">
            {idx + 1} / {s.topics.length}
          </span>
          {t.group && (
            <span class="group">
              {t.group}　{t.part} / {t.parts}
            </span>
          )}
          {t.file && <CodeActions file={t.file} diff={false} />}
          {back && (
            <button type="button" class="back-chip" onClick={() => goTopic(back.id)}>
              <Icon name="arrowLeft" size={12} />
              {s.topics.indexOf(back) + 1} / {s.topics.length}「{short(back.title, 14)}」に戻る
            </button>
          )}
        </p>
        {idx === 0 && s.impact && <div class="impact-line">本筋への影響：{s.impact}</div>}
        <h1 id="tc-title" class="tc-title">
          {t.title}
        </h1>
        {t.gist && !t.gistAuto && <p id="tc-gist" class="tc-gist">{t.gist}</p>}
        {t.note && <Markdown id="tc-note" class="tc-note md" text={t.note} screen={s} topic={null} terms={terms} />}
        <Flags st={st} s={s} t={t} />
        <Markdown id="tc-body" class="md selectable" source="topic" text={t.body} screen={s} topic={t} terms={terms} chats={chatsIn(st, s.id, t.id)} />
        <CardVerdict st={st} s={s} t={t} />
        <nav class="tc-nav" aria-label="前後のトピック">
          <NavButton t={s.topics[idx - 1]} dir="prev" />
          {idx < s.topics.length - 1 ? <NavButton t={s.topics[idx + 1]} dir="next" /> : s.parent ? <ResolveButton st={st} s={s} /> : <SendButton />}
        </nav>
        {from?.threadId && <Regen st={st} s={s} />}
      </article>
    </main>
  );
}
