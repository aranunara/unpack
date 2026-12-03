// 左：いまの画面のトピックの一覧。状態の印と、結論が出たら要点の代わりに結論を出す（app.js:752-787）。
// 一覧の上には、本筋では題を、答えの画面ではパンくずを置く（上のバーは置かない）。
// 一覧の最後には、その画面を終える操作（本筋は「結論を Claude に送る」、答えの画面は「解決して戻る」）を置く
import { Fragment } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { app, goScreen, goTopic, resolveAndReturn, ui } from '../app.ts';
import { chatLabel, pathOf, short, topicState, type State, type TopicState } from '../store/index.ts';
import { resolveTitle } from './Card.tsx';
import { rootConclusions } from './conclusions.ts';
import { Icon, VERDICTS } from './icons.tsx';

// 答えの画面のパンくず。本筋 › 聞いたトピック › 質問
function Crumbs({ st }: { st: State }) {
  const s = st.screens[st.currentId];
  if (!s) return null;
  const path = pathOf(st, s);
  return (
    <nav class="crumbs rail-crumbs" aria-label="パンくず">
      {path.map((x, k) => {
        const last = k === path.length - 1;
        if (!x.parent) {
          return (
            <button key={x.id} type="button" onClick={() => goScreen(x.id)}>
              本筋
            </button>
          );
        }
        const parent = st.screens[x.parent.screen];
        const c = st.chats[x.parent.chat];
        if (!c) return null;
        const t = parent?.topics.find((y) => y.id === c.topic);
        return (
          <Fragment key={x.id}>
            <span class="sep">›</span>
            {t && parent && (
              <>
                <button type="button" class="crumb-topic" onClick={() => goScreen(parent.id, t.id)}>
                  {short(t.title, 16)}
                </button>
                <span class="sep">›</span>
              </>
            )}
            {last ? (
              <span class="here">{short(chatLabel(c), 22)}</span>
            ) : (
              <button type="button" onClick={() => goScreen(x.id)}>
                {short(chatLabel(c), 18)}
              </button>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

const STATE_LABEL: Record<TopicState, string> = {
  new: '未読',
  seen: '読んだ',
  talk: '議論中',
  busy: '考え中',
  arrived: '答えが届いた',
  ok: '分かった',
  fix: '直してほしい',
  ask: '問いが残る',
};

export function StateDot({ st, no }: { st: TopicState | 'error'; no?: number }) {
  const v = st === 'ok' || st === 'fix' || st === 'ask' ? VERDICTS[st] : null;
  return (
    <span class="state" data-state={st === 'error' ? 'new' : st} aria-hidden="true">
      {v ? <Icon name={v.icon} size={12} stroke={2.5} /> : st === 'busy' || no === undefined ? null : String(no)}
    </span>
  );
}

export function Rail() {
  const { store } = app();
  const st = store.state.value;
  const s = store.screen.value;
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [s?.id, s?.current]);
  if (!s) return null;
  // 画面を終える操作は、読み終えるまで控えめにし、すべてのトピックに結論が付くか最後のカードに来たら目立たせる。
  // 一覧が長いときも見えるよう、一覧の端に留める（style.css の .rail-end）
  const last = s.topics[s.topics.length - 1];
  const onLast = s.topics.length > 0 && (s.current || s.topics[0]?.id) === last?.id;
  const ready = onLast || (s.parent ? s.topics.every((t) => t.verdict) : rootConclusions(st).length >= s.topics.length);
  let lastGroup: string | null = null;
  return (
    <nav id="rail" aria-label="トピック">
      {s.parent ? <Crumbs st={st} /> : <p class="rail-title">{app().info.title}</p>}
      <ol id="topic-list">
        {s.status !== 'ready' ? (
          <li class="rail-wait">{s.status === 'loading' ? '答えを作成中…' : '答えを受け取れませんでした'}</li>
        ) : (
          s.topics.flatMap((t, i) => {
            const items = [];
            if (t.group && t.group !== lastGroup) items.push(<li key={`g${t.id}`} class="group-label">{t.group}</li>);
            lastGroup = t.group || null;
            const ts = topicState(st, s, t);
            const isCur = t.id === s.current || (!s.current && i === 0);
            items.push(
              <li key={t.id}>
                <button
                  ref={isCur ? current : undefined}
                  type="button"
                  class={`topic-item${isCur ? ' current' : ''}${t.group ? ' in-group' : ''}`}
                  aria-label={`${i + 1}. ${t.title}（${STATE_LABEL[ts]}）`}
                  aria-current={isCur ? 'step' : undefined}
                  onClick={() => goTopic(t.id)}
                >
                  <StateDot st={ts} no={i + 1} />
                  <span class="ti-text">
                    <span class="ti-title">{t.title}</span>
                    {t.verdict && t.conclusion ? (
                      <span class={`ti-conclusion v-${t.verdict}`}>{t.conclusion}</span>
                    ) : t.gist ? (
                      <span class="ti-gist">{t.gist}</span>
                    ) : null}
                  </span>
                </button>
              </li>,
            );
            return items;
          })
        )}
      </ol>
      {s.status === 'ready' && (
        <div class="rail-end">
          {s.parent ? (
            <button id="btn-resolve-rail" type="button" class={`rail-step resolve${ready ? ' ready' : ''}`} title={resolveTitle(s)} onClick={resolveAndReturn}>
              <span class="rail-step-icon" aria-hidden="true">
                <Icon name="check" size={12} stroke={2.5} />
              </span>
              <span class="ti-title">解決して戻る</span>
            </button>
          ) : (
            <button id="btn-submit" type="button" class={`rail-step send${ready ? ' ready' : ''}`} onClick={() => (ui.submit.value = true)}>
              <span class="rail-step-icon" aria-hidden="true">
                <Icon name="send" size={12} stroke={2} />
              </span>
              <span class="ti-title">結論を Claude に送る</span>
            </button>
          )}
        </div>
      )}
      <p class="rail-hint">
        <kbd>j</kbd>
        <kbd>k</kbd> で移動　<kbd>/</kbd> で質問
      </p>
    </nav>
  );
}
