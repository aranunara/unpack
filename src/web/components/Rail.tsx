// 左：いまの画面のトピックの一覧。状態の印と、結論が出たら要点の代わりに結論を出す（app.js:752-787）
import { useEffect, useRef } from 'preact/hooks';
import { app, goTopic } from '../app.ts';
import { topicState, type TopicState } from '../store/index.ts';
import { Icon, VERDICTS } from './icons.tsx';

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
  let lastGroup: string | null = null;
  return (
    <nav id="rail" aria-label="トピック">
      <p class="rail-label">{s.parent ? '答えのトピック' : 'トピック'}</p>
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
      <p class="rail-hint">
        <kbd>j</kbd>
        <kbd>k</kbd> で移動　<kbd>/</kbd> で質問
      </p>
    </nav>
  );
}
