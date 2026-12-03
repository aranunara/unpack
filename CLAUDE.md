# unpack（/unpack スキル）

Claude Code の出力・PR・コードを、トピックのカードに分けて**理解する**ためのスキルとローカルアプリ。
目的は「理解すること」。理解の過程で Claude のおかしいところに気づけるのは副産物で、レビュー自体が主目的ではない。

最初に読むもの

- `docs/architecture.md`：構成の概要（ディレクトリ、作業フォルダ、画面、見た目、開発の回し方）
- `docs/rewrite/design.md`：構成と振る舞いの正。API、Claude との接続、hook での拒否、画面の部品、各節の確度（確認・計測・推測）はここにある
- `docs/rewrite/stage0-results.md`：実機の計測の結果と、実際に通った起動の引数

## 構成

- `plugin/` … プラグインの根。インストールで写されるのはここだけ
  - `plugin/skills/unpack/` … スキル本体（`SKILL.md`、`pr-guide.md`、`dist/`）
  - `plugin/skills/unpack/dist/` … ビルドの成果物。**コミットする**。直接は編集しない
- `src/server/` … ローカルサーバー（TypeScript。`dist/server.mjs` 1ファイルに束ねる。実行時の依存なし）
- `src/web/` … 画面（Preact と `@preact/signals`）
- `src/shared/` … サーバーと画面の取り決め（型と定数）。両者はここだけを共有する
- `dev/` … 偽の claude、本筋の見本、開発用サーバー、スキルのリンク、PR の見本の作成
- `test/` … `unit/`（node:test）、`golden/`（今の実装の出力を写した正解）、`e2e/`（playwright）
- `scripts/` … `build.mjs`（esbuild の設定）、`dev.mjs`
- `.claude-plugin/marketplace.json` … マーケットプレイスの定義（`source` は `./plugin`）
- `install.sh` … `plugin/skills/unpack` を `~/.claude/skills/unpack` へコピーする（利用者向け）

## 開発のコマンド

```bash
npm ci                # 開発の依存を入れる（開発に使う Node は 22.18 以上）
npm run dev           # 偽の claude でサーバーを起動し、画面とサーバーを監視して束ね直す（費用ゼロ）
npm run dev -- --fixture dev/fixtures/sample-figures.md   # 本筋の見本を替える
npm run build         # plugin/skills/unpack/dist を作る。ソースを変えたら実行してコミットする
npm run typecheck     # 型の検査
npm test              # 単体テスト
npm run e2e           # 画面の自動操作（サーバーは偽の claude で起動する）
npm run check         # CI と同じ確かめ方をまとめて実行する
npm run link          # 開発中のスキルを ~/.claude/skills/unpack にリンクする
npm run pr-demo       # PR モードを試すサンプルリポジトリを /tmp に作る
npm run demo          # README のデモの GIF（docs/media/demo.gif）を偽の claude で撮り直す。ffmpeg が要る
```

本物の Claude を呼ぶ確認は費用がかかる。
画面の変更はまず `npm run dev` と e2e で確かめる。

## 守ること

- 設定を増やさない
  - クローンして `install.sh` を実行するか、プラグインで入れたら、あとはいつもどおり動くこと。
  - 設定ファイルは持たない。知りたいことがあるなら、分身がメインの文脈から引き継げないか先に考える。
  - 上限の値などは、設定にせずコードの定数に置く。
- 実行時の依存を持たない
  - 使う人の環境で要るのは Node 18 以上だけにする。サーバーは Node の標準モジュールだけを使う。
  - 開発の依存（esbuild・typescript・preact・`@preact/signals`・marked・DOMPurify・mermaid・elkjs・vega 系・playwright・`@types/node`）は `dist` に束ねる。
  - 依存を足すときは、実行時に要らないことと、`dist` を作り直してコミットしたことを確かめる。
- メインのセッションを汚さない
  - 分身への質問は必ず `--fork-session` で分岐する。続きの質問だけ同じ分岐セッションに積む。
- ログを残さない
  - 議論は `sessionStorage` に置く。作業フォルダは使い捨てにする。
  - 終了時と片付けで、分岐セッションの記録を削除する。
  - サーバーが持つ答えもメモリだけに置き、ファイルには書かない。
- 道具を決めない
  - このアプリが提供するのは読む画面と議論の場所だけにする。どうやってデータを取るかは、その人の Claude が決める。
  - 接続先・ツール名・パスワードをアプリが持たない。
- 確認の有無はメインに合わせる
  - 承認ボタンを挟むかどうかは、メインのセッションの `permissionMode` に従う。アプリが独自に厳しくしない。
- 承認前には実行させない
  - 聞くプロセスでは、編集・コマンド実行・MCP の道具を PreToolUse の hook で拒否する。
  - hook が動かない環境では、`--disallowedTools` の方式に切り替える。
  - 参照以外の SQL は、Claude を呼ぶ前にアプリが弾く。
  - この部分を変えるときは、`docs/rewrite/design.md` の 3.5 と `docs/rewrite/stage0-results.md` を先に読む。
- 指示は最初のメッセージに入れる
  - 再開した会話では `--append-system-prompt` が効かない。
  - 分身への答え方の指示は、本筋から分岐する最初のメッセージの本文に入れる。
- 数字は結果から描く
  - グラフは Claude が返した結果の表から描く。Vega-Lite の spec に値を書かせない。
- 本筋は元の文章のまま
  - 直前の回答を本筋にするときは、要約も言い換えもしない。コードや diff はシェルで直接書き出す（打ち直さない）。
  - 図モード `-1` も同じで、段落の間に図を挟むだけにする。本文に手を入れてよいのは `-2` のときだけ。
  - カード1枚で読めない所は、本文を変えずに補足（`<!-- note … -->`）で埋める。アプリは補足を本文と分けて出す。
  - 前のカードの議論で前提が変わったときは、ユーザーが押せば画面の後ろのカードを書き直す（`main.md` は変えない）。
- コード抜粋は実物から
  - 見出し行は「`~~~~言語 ファイルパス:開始行`」にする。記憶ではなく、ファイルを読んで写す。
- 指示文と判定語
  - 分身に送る指示文と判定語は `src/server/prompts.ts` が持つ。
  - 偽の claude（`dev/fake-claude.mts`）はそこから判定語を取るので、指示文を変えても判定語はずれない。
- サーバーと画面の取り決め
  - サーバーと画面の間の API は、`src/shared/api.ts` の型だけで決める。変えるときは型を先に変える。
- ファイルの削除
  - ファイルは削除コマンドではなく `trash` で消す。

## 書き方

- UI の文言・指示文・ドキュメントは日本語。短く、平易に。
- ドキュメントは1文ずつ改行する。「ラベル: 中身」の箇条を避け、ラベルを親の箇条、中身を子の箇条にする。
- ドキュメントの数字には出どころを添える。計測した数字は日付と版を付け、確かめていないことは「推測」と書く。
- SQL の書き方の流儀は決め打ちしない。分身はメインのセッションを引き継ぐので、その人の CLAUDE.md の流儀がそのまま効く。
- `dev/` のデモの題材は作り話にする（実在のデータ・社名・事業の固有名詞を入れない）。
