// 上のバー。題・パンくず・答えの画面の「解決して戻る」・考え中・チャット欄の開閉。
// 送る操作は読む流れの終わり（左の一覧の最後と、最後のカードの「次」の位置）に置き、上のバーには置かない
import { Fragment } from 'preact';
import { app, goScreen, resolveAndReturn, setTalk, ui } from '../app.ts';
import { collectConclusions } from '../doc/compose.ts';
import { chatLabel, chatsIn, pathOf, repliesOf, rootScreen, short, type State } from '../store/index.ts';
import { resolveTitle } from './Card.tsx';
import { Icon } from './icons.tsx';

function Crumbs({ st }: { st: State }) {
  const s = st.screens[st.currentId];
  if (!s) return null;
  const path = pathOf(st, s);
  if (path.length === 1) return <>{app().info.title}</>;
  return (
    <nav class="crumbs top" aria-label="パンくず">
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

// 本筋の画面のチャットに、答えの画面のトピックごとの結論を添える
export function rootChats(st: State) {
  const root = rootScreen(st);
  return root ? chatsIn(st, root.id).map((c) => ({ ...c, replies: repliesOf(st, c) })) : [];
}

// 本筋の画面のトピックとチャットから、送る結論を集める（doc/compose.ts と同じ数え方）
export function rootConclusions(st: State) {
  const root = rootScreen(st);
  if (!root) return [];
  return collectConclusions(root.topics, rootChats(st));
}

export function TopBar() {
  const { store } = app();
  const st = store.state.value;
  const pending = store.pending.value;
  const open = ui.talkOpen.value;
  const s = st.screens[st.currentId];
  return (
    <header id="topbar">
      <div class="brand-wrap">
        <span class="brand">unpack</span>
        <span id="doc-title" class="doc-title">
          <Crumbs st={st} />
        </span>
        {s?.parent && s.status === 'ready' && (
          <button id="btn-resolve" type="button" class="btn-resolve" title={resolveTitle(s)} onClick={resolveAndReturn}>
            解決して戻る
          </button>
        )}
      </div>
      {pending > 0 && <span class="pending">{pending > 1 ? `Claude が考えています（${pending}）` : 'Claude が考えています'}</span>}
      <button id="btn-talk" type="button" class="btn-toggle" aria-controls="talk" aria-pressed={open} title={open ? 'チャットを閉じる' : 'チャットを開く'} onClick={() => setTalk(!open)}>
        <Icon name="panelRight" />
        チャット
      </button>
    </header>
  );
}
