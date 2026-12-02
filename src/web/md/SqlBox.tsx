// SQL の箱。「直す」「承認して実行」「コピー」を付け、結果を箱の下に足す（app.js:1920-1981）。
// 本筋の SQL は実行しない（答えの画面の SQL だけを実行する）
import { useRef, useState } from 'preact/hooks';
import { app } from '../app.ts';
import { shapeAnswer } from '../doc/answer.ts';
import type { Screen, SqlResult, Topic } from '../store/index.ts';
import { chatOf } from '../store/index.ts';
import { renderInline } from './blocks.ts';
import { Markdown } from './Markdown.tsx';
import { sanitize } from './sanitize.ts';

const time = (at: number) => new Date(at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

export function SqlBox({ sql, screen, topic }: { sql: string; screen: Screen; topic: Topic }) {
  const { store } = app();
  const st = store.state.value;
  const code = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  const results = topic.results.filter((r) => r.sql === sql.trim());
  const ran = results.length > 0;
  const runnable = !!chatOf(st, screen)?.threadId;
  const label = ran
    ? '実行したSQL'
    : topic.running
      ? '実行しています…'
      : !runnable
        ? 'SQL（本筋の SQL はここでは実行しません）'
        : st.autoRun
          ? '提案されたSQL（まもなく実行します）'
          : '提案されたSQL（まだ実行していません）';
  const text = () => code.current?.textContent ?? sql;
  return (
    <div class="sql-wrap" data-owned>
      <div class={`sql-box${ran ? ' ran' : ''}`}>
        <div class="sql-head">
          <span>{label}</span>
          <span class="spacer" />
          {!ran && runnable && (
            <>
              <button
                type="button"
                class="btn-mini"
                onClick={() => {
                  setEditing(!editing);
                  if (!editing) setTimeout(() => code.current?.focus(), 0);
                }}
              >
                {editing ? '直し終わった' : '直す'}
              </button>
              <button type="button" class="btn-run" disabled={topic.running} onClick={() => store.dispatch({ type: 'runSql', screen: screen.id, topic: topic.id, sql: text() })}>
                承認して実行
              </button>
            </>
          )}
          <button type="button" class="btn-mini" onClick={() => navigator.clipboard?.writeText(text()).catch(() => {})}>
            コピー
          </button>
        </div>
        <pre>
          <code ref={code} class="language-sql" contentEditable={editing}>
            {sql}
          </code>
        </pre>
      </div>
      {results.map((r, i) => (
        <SqlResultView key={i} r={r} screen={screen} />
      ))}
    </div>
  );
}

function SqlResultView({ r, screen }: { r: SqlResult; screen: Screen }) {
  if (r.error !== null) {
    return (
      <div class="sql-result">
        <div class="msg error">{r.error}</div>
      </div>
    );
  }
  const a = shapeAnswer(r.text ?? '');
  return (
    <div class="sql-result">
      {a.lead && <p class="ans-lead" dangerouslySetInnerHTML={{ __html: sanitize(renderInline(a.lead)) }} />}
      <Markdown class="md" text={[a.main, a.more].filter(Boolean).join('\n\n')} screen={screen} topic={null} />
      <div class="source-line">出典：Claudeが取得した結果（{time(r.at)} に{r.auto ? '実行' : '承認して実行'}）。グラフの値は結果の表から描いています。</div>
      {r.effort && (
        <div class="ans-meta">
          {r.model || 'モデル指定なし'} · 思考量 {r.effort}
        </div>
      )}
    </div>
  );
}
