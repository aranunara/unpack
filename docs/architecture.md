# しくみ

構成の概要を書く。
API・Claude との接続・hook での拒否・画面の部品などの細部は `docs/rewrite/design.md` が正で、ここでは節の番号で指す。
実機の計測の結果は `docs/rewrite/stage0-results.md` にある。

## 全体の流れ

```mermaid
sequenceDiagram
    participant U as ユーザー
    participant M as メインのClaude（Claude Code）
    participant S as サーバー（dist/server.mjs、localhost）
    participant B as ブラウザ（画面）
    participant F as 分身のClaude（claude の常駐プロセス）

    U->>M: /unpack [依頼文 | ファイル | diff]
    M->>M: SKILL.md の手順で <DIR>/main.md を作る
    M->>S: node dist/server.mjs --dir --session --cwd（run_in_background）
    S->>B: ブラウザを開く
    M-->>U: URLを伝えてターンを終える
    U->>B: 文を選んで聞く
    B->>S: POST /api/threads
    S->>F: 本筋のセッションから分岐して最初のメッセージを送る
    F-->>S: stream-json で答えを返す
    S-->>B: SSE で、届いた文字から表示
    U->>B: 結論を Claude に送る
    B->>S: POST /api/return
    S->>S: return.md を書き、分岐セッションの記録を消して終了
    S-->>M: サーバーの終了が知らせになる
    M->>M: return.md を読んで本筋を直す（または押し返す）→ 片付け
```

## ファイル

| パス | 役割 |
| --- | --- |
| `plugin/skills/unpack/SKILL.md` | Claude Code のスキル本体。起動・図のモード（`-1`/`-2`）・結論が届いたあとの手順。`${CLAUDE_SKILL_DIR}` と `${CLAUDE_SESSION_ID}` を使う |
| `plugin/skills/unpack/pr-guide.md` | 依頼文が PR・ブランチのときの、説明文書の作り方 |
| `plugin/skills/unpack/dist/` | ビルドの成果物（コミットする）。サーバー `server.mjs`、画面 `web/`、同梱ライブラリのライセンス `THIRD_PARTY_LICENSES.txt` |
| `plugin/.claude-plugin/plugin.json` | プラグインの定義。公開のたびに `version` を上げる |
| `.claude-plugin/marketplace.json` | マーケットプレイスの定義。`source` は `./plugin` |
| `src/server/` | サーバー。依存なし、設定ファイルなし（設計書の 2.3） |
| `src/web/` | 画面。Preact と `@preact/signals`（設計書の 2.3、2.4、5） |
| `src/shared/` | サーバーと画面の取り決め。`api.ts` に API と SSE の型、`limits.ts` に選択肢と上限の定数 |
| `dev/` | 偽の claude `fake-claude.mts`、本筋の見本 `fixtures/`、PR の見本 `make-pr-demo.sh`、スキルのリンク `link-skill.sh`、README のデモの録画 `record-demo.mts`。デモの題材は作り話 |
| `test/` | `unit/`、`golden/`（今の実装の出力を写した正解）、`e2e/` |
| `scripts/` | `build.mjs`（esbuild の設定）、`dev.mjs` |
| `install.sh` | `plugin/skills/unpack` を `~/.claude/skills/unpack` にコピーする |

入れ方は、プラグインとコピー（`install.sh`）の2通りある（設計書の 2.2）。
プラグインでは `/unpack:unpack`、コピーでは `/unpack` で呼ぶ。
どちらも `dist` を同じ形で指せるよう、SKILL.md は `${CLAUDE_SKILL_DIR}/dist/server.mjs` と書く。

## 作業フォルダ `<DIR>`

`mktemp -d` で作る使い捨てのフォルダ。

| ファイル | 書く人 | 中身 |
| --- | --- | --- |
| `main.md` | メインのClaude | 本筋（Markdown） |
| `title.txt` | メインのClaude | 短い題名 |
| `overview.json` | メインのClaude | `-o` のとき置く「全体像」（`[{title, text}]`）。画面は本筋の先頭に「全体像」のカードとして出す。無ければ出さない |
| `url.txt` / `server.pid` / `server.log` | サーバー | 起動情報 |
| `sessions.txt` | サーバー | 作った分岐セッションの ID。異常終了したときの片付けで読む |
| `return.md` | サーバー | メインに返す文（「結論を Claude に送る」で作られる） |

## サーバー

- 全 API で、起動ごとに作る合言葉と `Host`・`Origin` を検査する（`guard.ts`）。合言葉は URL の `?t=` でブラウザに渡し、画面はヘッダ `X-Unpack-Token` で返す。SSE だけは `?t=` で受ける
- API は問い合わせ（`/api/threads`、`/api/threads/:id/turns`、`/api/threads/:id/sql`）がすぐ `jobId` を返し、答えを `GET /api/events`（SSE）で流す形になっている。ほかに `/api/init`・`/api/diff`・`/api/jobs/:id/cancel`・`/api/jobs/:id/ack`・`/api/return` がある。要求と応答の型は `src/shared/api.ts`、一覧は設計書の 4.1
- SSE は受け取り済み（`ack`）になるまでサーバーがイベントをメモリに持ち、つなぎ直したときに続きを送り直す（設計書の 4.2）

## Claude との接続

詳細は設計書の 3章。

- 分岐セッションの ID を正とし、claude のプロセスはその写しとして扱う。プロセスはいつ止めてもよく、次に要るときに `--resume <ID>` で起こし直す
- 聞くプロセスは stream-json で常駐させ、同じスレッド（分岐セッション）への続きの質問を同じプロセスに送る。何もしないまま5分たったら止める。本数は最大6本、答えを作るのは4本まで。見ている画面の親から分岐した予備のプロセスを1本持つ
- 分岐の木では、本筋のカードで聞くと本筋から分岐し、答えの画面で聞くとその画面のスレッドから分岐する。続きの質問は同じスレッドに積む
- 答え方の指示は、本筋から分岐する最初のメッセージの本文に入れる（`--append-system-prompt` は再開した会話で効かない）。文の組み立てはすべて `prompts.ts` が持つ
- 承認前の拒否は PreToolUse の hook で行う
  - 聞くプロセスは編集・コマンド実行・MCP の道具を拒否する
  - 承認した SQL は別の実行用プロセス（`-p`）で動かす。拒否するのは編集だけで、メインが `bypassPermissions` ならこのプロセスだけ同じモードにする
  - claude が古い、または hook が無効にされているときは、`--disallowedTools` の方式に切り替える（この方式では MCP の道具は止まらない）。起動ごとに、設定が読み込まれたことを SessionStart の印で確かめる
- SQL は `sql.ts` で検査し、`select`・`with` で始まる1文だけを通す。通らなければ Claude を呼ばずに断る
- 中断とタイムアウトは同じ手順で止める（制御メッセージ、SIGINT、SIGTERM、SIGKILL の順）
- 費用は `result` の `model_usage_since_last_result` から答えごとに出し、画面に目安として表示する
- 閉じるとき（結論を送ったとき、サーバーが止められたとき、SKILL.md の片付けの `--cleanup`）に、`sessions.txt` とメモリにある ID の `~/.claude/projects/<cwd のスラッグ>/<ID>.jsonl` を削除する。メインのセッションは消さない

## 画面（`src/web/`）

### 状態

- 議論の状態は1つの signal に、変更しないオブジェクトとして持つ。形は `src/web/store/types.ts`
- 状態を変えるのは `store/reduce.ts` の純粋な関数だけで、DOM にもサーバーにも触れない
- 届く途中の答えの文字は議論の状態と別の signal（`store/live.ts`）に持ち、保存しない
- `sessionStorage`（鍵 `unpack:v3`）に保存し、同じ本筋なら読み込み直しで戻す。照合は本筋・全体像・分け方のバージョン（`SPLIT_VERSION`）のハッシュで行う。チャット欄の開閉だけは `localStorage` に置く
- 保存するのは議論の状態と、受け取り済みにしていないジョブの ID。読み込み直したときは、そのジョブの続きをサーバーから受け取り直す

### 文書の処理（`doc/`）

DOM に触れない関数で、`test/golden/` の正解と同じ結果になることを単体テストで確かめている。

- `split.ts`：本筋をトピックに分ける
- `terms.ts`：用語の索引
- `answer.ts`：答えを結論の1行・本文・影響に分ける
- `compose.ts`：結論を Claude に送る文を組み立てる
- `source.ts`：差分の取得元と GitHub の URL

### 部品（`components/`）と描画（`md/`）

- 部品は `App`・`Rail`・`Card`・`Talk`・`Overlays`・`CodeActions`。上のバーは置かない。`computed` で状態の必要な所だけを読む
- 本文は marked でブロックに分ける
  - コードのブロックは言語で部品に振り分ける。`mermaid` は図、`vega-lite` はグラフ、`sql` は承認ボタン付きの箱、`json` の `{columns, rows}` は結果の表、それ以外は行番号付きのコード
  - ほかの続きのブロックは HTML にして DOMPurify を通して入れる。用語のリンク・行参照のリンク・蛍光ペンは描いたあとに DOM を書き換える
- 図とグラフのライブラリ（mermaid、elkjs、vega-embed）は、最初に描くときに `import()` で読む。esbuild が別のファイルに分け、CDN は使わない
- 図（`md/figure/`）は描ける記法だけで書かれた flowchart を elkjs で並べて自前で描き、ほかは mermaid で描く。どちらも同じ枠（拡大・縮小・全画面）に入れ、ノードを押すと聞ける。振り分けの決まりは設計書の 5.3
- コードの見出し行「`~~~~python path/to/file.py:12`」を、ファイル名と実際の行番号にして表示する。`diff` は追加・削除行に色を付け、`@@` 見出しがあれば変更後の行番号を振る

### カードの画面

本筋を `<!-- topic: 題 | 要点 | 用語: … -->` の印でトピックのカードに分け、1枚ずつ見せる（印の書き方は `SKILL.md` の手順）。
カードは前後のカードを見ずに読まれるので、1枚で読めるようにする仕組みを持つ。

- 補足
  - `<!-- note … -->`（`<!-- 補足 … -->` でもよい）に書いた説明を本文から外し、要点の下に「補足（本文の外）」の破線の枠で出す
  - 本文は元の文章のまま変えないので、カード1枚で読めない所はここで埋める
  - 文書に無い説明には「（本文に無い）」を付けさせる
- 節の名前
  - 子の見出しに印を置くと、親の見出しが前のカードの末尾に残る。これを本文から外して節の名前にし、一覧とカードの上に「決めたいこと　1 / 5」と出す
- 用語のリンク
  - 見出しの名前は「」で囲まれているときだけリンクにする。囲まれていなくても当てると、短い見出しがどこでもリンクになる
  - 題の頭の英字は題のカードを除いたほかのカードの3枚以上、かつ半数を超える所に出てくるなら拾わない。文書全体の主題の語で、1枚のカードが説明している語ではないため
  - リンクの語の右肩に、行き先のカードの番号を出す。番号は選べなくして、文を選んで聞くときの引用に混ぜない
- 並列の質問
  - 送っても今の画面に残り、質問はチャットの一覧に「答えを作成中」として並ぶ。続けて何問でも聞ける
  - 届いたら、開くまで「答えが届きました（開く）」と出し、一覧のトピックの印を塗りつぶしの円にする
- 答えの画面の結論
  - 答えの画面には画面全体の結論の欄を置かない。各カードの「このトピックの結論」が元の質問への返事になる
  - 聞いたチャットの結論は答えの画面のカードの結論から導く（設計書の 1.4）。結論が1つも無いまま離れたチャットは保留になる
  - 本筋への影響は最初のカードの上に、作り直しは各カードの末尾の小さなリンクに出す。元の質問はパンくずで分かるので出さない
  - 「解決して戻る」で、結論の無いトピックにチャットの結論を付け（結論を返したチャットが無ければ「分かった」）、元の画面へ戻る。左の一覧の最後と、最後のカードの「次」の位置に出す
- 結論を送る操作
  - 左の一覧の最後と、本筋の最後のカードの「次」の位置に出す
  - 一覧の最後の操作は、すべてのトピックに結論が付くか最後のカードに来るまで枠だけにし、そのあと Claude の色で塗る（答えの画面の「解決して戻る」も同じ条件）
  - 一覧が長いときは、一覧の端に留めて見えるようにする
  - 費用の合計は送る前の確認の画面に出す
- 前提の変化
  - チャットの結論が「直してほしい」になると、質問したカードより後ろのカードに「前提が変わった可能性」を出す。外れたら消す
  - 質問したカードに「後ろを作り直す」を出す。押すと結論を新しい前提として渡し、後ろのカードだけを書き直させて差し替える
  - 質問したカードまでと、その結論とチャットは残す。差し替えで消える結論やチャットがあれば、2回押しで確かめる
  - 本筋でも書き直すのは画面のカードだけで、元の `main.md` は変えない。結論はこれまでどおり「直してほしい」としてメインの Claude に送る
- 全体像のカード
  - `-o` の全体像は本筋の先頭に「全体像」のカードとして置く。分身は呼ばず、`overview.json` の中身をそのまま出す
  - 全体像のカードで聞くと、本筋の一部ではないと分かる見出しを付けて、カードの中身を渡す

## 見た目（校正の机）

方向は「生成りの紙に黒のインクで書く」。
値は `src/web/style.css` の `:root` にある。

- 画面は3列で、左がトピックの一覧（幅272px）、中央が読むカード、右がチャット欄（幅440px）。上のバーは置かない
  - チャット欄は閉じられ、閉じると中央のカードが広がる。閉じている間は、右下に開く丸いボタンを浮かせる
  - 幅1280px 以下では左と右の列を狭め、980px 以下では一覧を上の横並びに、チャットを下に回す
- 色は紙とインクの濃淡を中心に、暖色寄りの中立の階段を1本だけ使う
  - 色を付けるのは、結論の3種（分かった・直してほしい・問いが残る）と、聞いている文の蛍光ペンと、結論を送る操作の Claude のオレンジだけ
  - 結論の色は一覧の状態の印と結論の1行にだけ使う。状態の印は色だけに頼らず、形と記号でも分ける
- 読む文章の書体は `--serif` 1行で全体が切り替わる。UI の文字は `--font`
  - 現在の `--serif` は トッパン文久ゴシック。**macOS 同梱の書体だけを使う**（書体を同梱するとリポジトリが重く、ライセンスも面倒なため）
- 余白は 4px の格子。文字の太さは 400 と 500（強調だけ 600）
- 蛍光ペン（`mark.q`）は聞いた文の下に引く。聞いている最中は濃く、チャットの結論が出たあとは細くする
- 要素の左の辺に色の線を引かない。AI が作った画面に見えるため、区切りは地の色と角丸の枠で示す
- 方眼は `favicon.svg`（方眼の紙の上の虫めがね）にだけ残っている。画面の背景には無い

## 同梱ライブラリの更新

ライブラリは開発の依存として `package.json` に置き、esbuild で `dist` に束ねる。
使う人の環境では実行時に何も入れない。

```bash
npm audit               # 脆弱性を確かめる
npm update <名前>        # 版を上げる
npm run build           # dist を作り直す
npm run check           # 図とグラフが描ける（e2e を含む）ことまで確かめる
```

vega-lite のメジャーを上げたら、グラフの `$schema` の既定値（`src/web/md/Chart.tsx` の `vega-lite/v6.json`）も合わせる。
`dist` を作り直したら、一緒にコミットする。

## 開発の回し方

| やりたいこと | コマンド |
| --- | --- |
| 費用をかけずに画面を触る | `npm run dev`（偽の claude で起動。束ね直したら画面を読み込み直す） |
| 本筋の見本を替える | `npm run dev -- --fixture dev/fixtures/sample-figures.md` |
| 型を確かめる | `npm run typecheck` |
| 単体テスト | `npm test`（`.ts` をそのまま `node --test` に渡す。Node 22.18 以上） |
| 画面の一通りの操作を自動で確認 | `npm run e2e`（playwright。サーバーは偽の claude で起動する） |
| CI と同じ確かめ方をまとめて実行 | `npm run check` |
| `dist` を作る | `npm run build` |
| 本物の Claude Code で試す | `npm run link` で `~/.claude/skills/unpack` にリンクし、Claude Code を開き直す |
| PR モードを試す | `npm run pr-demo` でサンプルリポジトリを作り、そこで `/unpack このPRを理解したい` |
| README のデモの GIF を撮り直す | `npm run demo`（偽の claude で操作を録画し、ffmpeg で `docs/media/demo.gif` にする） |

偽の claude（`dev/fake-claude.mts`）は stream-json を話し、`--settings` の hook を実際に実行して道具が止まったかを記録する。
答えは `src/server/prompts.ts` の判定語で選ぶので、指示文を変えたら `prompts.ts` の定数を直せばよい。
