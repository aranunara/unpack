---
name: verify
description: unpack の変更が実際に動くことを、束ねたサーバーと画面を偽の claude で動かして確認する手順。作業を終える前と、PR を開く前に使う。
---

# 動作の確認

単体テストがすべて通っても、機能が壊れていることがある。
そのため、使う人と同じ入口（`dist/server.mjs` の HTTP と、ブラウザの画面）からアプリを動かして確認する。
claude は偽のもの（`dev/fake-claude.mts`）を使うので、費用はかからず、画面の無い環境（クラウドのセッション）でも動く。
本物の claude を呼ぶ確認（`npm run real`）は費用がかかるので、ここでは実行しない。

## 準備

1. 依存をインストールする（Node 22.18 以上）。
   - `npm ci`
2. e2e に使うブラウザを入れる。
   - `npx playwright install --with-deps chromium`
3. `dist` を作り直す。ソースを変えたら、作り直した `plugin/skills/unpack/dist` もコミットする。
   - `npm run build`

## 起動と確認

1. 束ねたサーバーを起動し、偽の claude に1問聞いて、SIGTERM で終わることを確かめる。
   - `node scripts/smoke.mjs`
   - 期待する出力は、次の3行がすべて出て、終了コードが 0 であること。
     - `✔ Node <版> で /api/init が返った`
     - `✔ 偽の claude に1問聞いて、答えが届いた`
     - `✔ SIGTERM で片付けて終わった`
2. 画面の一通りの操作を、playwright で確かめる。サーバーは偽の claude で起動される。
   - `npm run e2e`
   - 期待は、すべてのテストが pass し、終了コードが 0 であること。
3. 画面を変えたときは、変えた操作が `test/e2e/screen.test.ts` で確かめられているかを見る。
   - 無ければ、そのテストを足してから 2 をもう一度実行する。
4. 手で触って確かめたいときは、偽の claude でサーバーを起動し、表示された URL を curl かブラウザで開く。
   - `npm run dev -- --no-open`
   - `--fixture dev/fixtures/sample-figures.md` のように、本筋の見本を替えられる。

## 報告

- 実行したコマンドと、その出力の末尾（smoke の3行、e2e の pass と fail の件数）を、報告に貼る。

## 後始末

- `npm run dev` は Ctrl-C で止める。サーバーは一時フォルダを使い、終わるときに片付ける。
- smoke と e2e は、起動したサーバーを自分で止める。
