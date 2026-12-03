// 線のアイコン（24 の格子に描き、16px で表示する）。図形は app.js:38-46 と同じ
import type { Verdict } from '../store/index.ts';

const PATHS = {
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  pen: ['M4 20h4.5L19 9.5a2.12 2.12 0 0 0-3-3L5.5 17 4 20z', 'M14.5 8l3 3'],
  question: ['M8.25 8.5a3.75 3.75 0 1 1 5.6 3.26c-1.1.62-1.85 1.4-1.85 2.64v.6', 'M12 19v.25'],
  arrowLeft: ['M19 12H5', 'M11 6l-6 6 6 6'],
  arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  chat: ['M5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 3.5V16h-1A1.5 1.5 0 0 1 4 14.5v-8A1.5 1.5 0 0 1 5.5 5z'],
  send: ['M4.5 12L20 4.5 14.5 20l-2.75-6.25L4.5 12z', 'M11.75 13.75L20 4.5'],
} as const;

export type IconName = keyof typeof PATHS;

export const VERDICTS: Record<Verdict, { label: string; icon: IconName }> = {
  ok: { label: '分かった', icon: 'check' },
  fix: { label: '直してほしい', icon: 'pen' },
  ask: { label: '問いが残る', icon: 'question' },
};

export function Icon({ name, size = 16, stroke = 2 }: { name: IconName; size?: number; stroke?: number }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

// 部品の外（本文の DOM）に足すアイコン
export function iconEl(name: IconName, size = 16, stroke = 2): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const attrs: [string, string][] = [
    ['viewBox', '0 0 24 24'],
    ['width', String(size)],
    ['height', String(size)],
    ['fill', 'none'],
    ['stroke', 'currentColor'],
    ['stroke-width', String(stroke)],
    ['stroke-linecap', 'round'],
    ['stroke-linejoin', 'round'],
    ['aria-hidden', 'true'],
    ['class', 'icon'],
  ];
  for (const [k, v] of attrs) svg.setAttribute(k, v);
  for (const d of PATHS[name]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
