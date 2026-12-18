# レビューの指示

このリポジトリでの失敗とは、使う人が承認する前に、分身が編集・コマンド・MCP の道具・参照以外の SQL を実行してしまうことである。
次のものも同じ重さで扱う。
- メインのセッションに、分身への質問や答えが混ざる（`--fork-session` で分岐していない）。
- 分岐セッションの記録や答えが、終了後もファイルに残る。
- 使う人の環境で、Node 18 以外の実行時の依存が要るようになる。

これらに当たるものは、常に Important とする。

- 動作についての主張には、根拠としてファイルと行を示す。
- バグがあるパターンの一部なら、そう書いて、すべての箇所が直るようにする。
- `src/server/claude/settings.ts`・`proc.ts`・`threads.ts` の拒否の hook と起動の引数が変わったときは、`docs/rewrite/design.md` の 3.5 と `docs/rewrite/stage0-results.md` の、実際に通った引数と食い違わないかを確認する。
- `src/server/sql.ts` が変わったときは、参照以外の SQL を Claude を呼ぶ前に弾けているかを確認する。
- `src/server/prompts.ts` の指示文が変わったときは、判定語を `dev/fake-claude.mts` が同じ定数から取っているかを確認する。
- `src/shared/api.ts` を変えずに、サーバーと画面の間の取り決めを変えていないかを確認する。
- `plugin/skills/unpack/dist/`、`package-lock.json`、`test/real/results/` と `measure/results/` の計測の結果、CI がすでに確認していること（型、単体、dist がソースと合っているか、e2e、Node 18 での起動）は見ない。
- スタイルと命名は Nit とし、多くても5件までにする。
