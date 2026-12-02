import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');

export const golden = <T = Record<string, any>>(name: string): T => JSON.parse(readFileSync(join(root, 'test', 'golden', name), 'utf8'));
export const fixture = (name: string): string => readFileSync(join(root, 'dev', 'fixtures', name), 'utf8');
export const FIXTURES = ['main', 'topics', 'terms', 'notes', 'diff', 'report', 'figures'] as const;
// 正解は JSON なので、undefined の項目を落とした形にそろえる
export const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));
