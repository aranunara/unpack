# 段0 実機での測定のスクリプト

本物の claude を呼ぶので、費用がかかる。
結果のまとめは `docs/rewrite/stage0-results.md` にある。

## 実行の順

```bash
node measure/mains.mjs mainLife main   # 分岐元のメインを2つ作る（state.json に ID と合言葉を書く）
node measure/life.mjs                  # バックグラウンドで。mainLife を作ってから約6分後に分岐する
node measure/deny.mjs
node measure/live.mjs                  # 終わったら、live-p1 と live-p2 の ID を state.json の thread と thread2 に書く
node measure/settings.mjs
node measure/exec.mjs
node measure/interrupt.mjs
node measure/prewarm.mjs
node measure/life2.mjs                 # life.mjs の分岐から約6分後
node measure/effort.mjs                # 思考量をそろえたメインからの分岐（state.json に mainLow を書く）
node measure/effort2.mjs               # 同じメインを、問いを -p の引数に渡す形で分岐する
```

- cwd は、`lib.mjs` がリポジトリの最上位に固定する。
- 生の出力は `MEASURE_RAW_DIR`（既定は OS の一時フォルダの `unpack-stage0-raw`）に書く。
- 起動の前に `ledger.jsonl` の `cost_usd` を足し、$12 を超えていたら止める（`lib.mjs` の `checkBudget`）。
- 終わったら、作ったセッションの記録を `~/.claude/projects/<cwd のスラッグ>/` から `trash` で消す。
