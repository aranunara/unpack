// 段1の仮の入口。中身は段4（docs/rewrite/design.md の 7.2）で入れる。
import { render } from 'preact';

function App() {
  return <p>unpack の画面はまだありません。</p>;
}

const root = document.getElementById('app');
if (root) render(<App />, root);
