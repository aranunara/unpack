// ```mermaid の図（docs/rewrite/design.md の 5.3）。描き方を2つから選ぶ（graph.ts の choose）。
// - 自前の描画（GraphView）：flowchart のうち、自前で描ける記法だけで書かれた図
// - mermaid の描画（MermaidView）：それ以外のすべて。記法を受け取れなかったとき・配置に失敗したときも、ここに切り替える
import { useEffect, useState } from 'preact/hooks';
import { askAction } from '../../app.ts';
import { choose, type Choice } from './graph.ts';
import { GraphView } from './GraphView.tsx';
import { captureLayout } from './mermaid.ts';
import { MermaidView } from './MermaidView.tsx';

// 押したノードを、選んだ文と同じく質問欄の引用にする
const pick = (label: string) => askAction('question', { text: `図の「${label}」`, code: false, lines: '', from: 'figure' });

export function Diagram({ code }: { code: string }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  useEffect(() => {
    let live = true;
    setChoice(null);
    choose(code, captureLayout).then((c) => live && setChoice(c));
    return () => {
      live = false;
    };
  }, [code]);
  if (!choice) {
    return (
      <div class="diagram-box" data-owned data-fig="loading">
        <p class="figure-wait">図を読み込んでいます</p>
      </div>
    );
  }
  if (choice.kind === 'graph') return <GraphView graph={choice.graph} onPick={pick} onFail={(reason) => setChoice({ kind: 'mermaid', reason })} />;
  return <MermaidView code={code} onPick={pick} reason={choice.reason} />;
}
