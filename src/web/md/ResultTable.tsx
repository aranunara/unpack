// SQL の結果の表（app.js:1954-1981）
import { SQL_RESULT_MAX_ROWS } from '../../shared/limits.ts';
import type { ResultData } from './text.ts';

export function ResultTable({ data }: { data: ResultData }) {
  return (
    <details class="result" open data-owned>
      <summary>結果の表（{data.rows.length}行）</summary>
      <div class="result-table md">
        <table>
          <thead>
            <tr>
              {data.columns.map((c, i) => (
                <th key={i}>{String(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.slice(0, SQL_RESULT_MAX_ROWS).map((r, i) => (
              <tr key={i}>
                {(Array.isArray(r) ? r : []).map((v, k) => (
                  <td key={k}>{v == null ? '' : String(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
