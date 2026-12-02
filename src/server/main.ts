// 段1の仮の入口。中身は段3b（docs/rewrite/design.md の 7.2）で入れる。
import { API } from '../shared/api.ts';

process.stderr.write(`unpack のサーバーはまだありません（${API.init} は段3bで作る）。\n`);
process.exitCode = 1;
