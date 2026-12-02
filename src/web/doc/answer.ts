// 答えを結論の1行・本文・影響に分ける。skill/unpack/app/public/app.js:995-1017 の移植
import { fenceMap } from './split.ts';

export interface ShapedAnswer {
  lead: string;
  main: string;
  more: string;
  impact: string;
}

export function shapeAnswer(text: unknown): ShapedAnswer {
  let s = String(text || '').replace(/\r\n?/g, '\n').trim();
  let impact = '';
  s = s.replace(/^\s*(?:\*\*)?本筋への影響(?:\*\*)?[：:]\s*(.+)$/m, (_, x: string) => {
    impact = x.replace(/\*\*/g, '').trim();
    return '';
  }).trim();
  let lead = '';
  const first = s.split('\n')[0] || '';
  const lm = first.match(/^\s*(?:\*\*)?結論(?:\*\*)?\s*[：:]\s*(.+?)\s*$/);
  if (lm) {
    lead = lm[1].replace(/\*\*/g, '').trim();
    s = s.slice(first.length).trim();
  }
  const lines = s.split('\n');
  const fence = fenceMap(lines);
  let k = -1;
  let tail = '';
  for (let i = 0; i < lines.length; i++) {
    if (fence[i]) continue;
    const mm = lines[i].match(/^\s*(?:\*\*)?詳しく(?:\*\*)?\s*[：:]\s*(.*)$/);
    if (mm) {
      k = i;
      tail = mm[1];
      break;
    }
  }
  let main = s;
  let more = '';
  if (k >= 0) {
    main = lines.slice(0, k).join('\n').trim();
    more = [tail, ...lines.slice(k + 1)].join('\n').trim();
  }
  return { lead, main, more, impact };
}
