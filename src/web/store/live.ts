// 届く途中の答えの文字（docs/rewrite/design.md の 2.4、5.4）。議論の状態と分け、保存しない。
import type { SseMessage } from '../../shared/api.ts';

export type Live = Readonly<Record<string, string>>;

export function reduceLive(live: Live, m: SseMessage): Live {
  switch (m.event) {
    case 'delta':
      return { ...live, [m.data.jobId]: (live[m.data.jobId] ?? '') + m.data.text };
    case 'done':
    case 'failed': {
      if (!(m.data.jobId in live)) return live;
      const next = { ...live };
      delete next[m.data.jobId];
      return next;
    }
    case 'hello': {
      // サーバーが持っていないジョブの途中の文字は捨てる
      const keep = new Set(m.data.jobs.map((j) => j.jobId));
      const ids = Object.keys(live);
      if (ids.every((id) => keep.has(id))) return live;
      return Object.fromEntries(ids.filter((id) => keep.has(id)).map((id) => [id, live[id]]));
    }
    case 'queued':
    case 'started':
      return live;
  }
}
