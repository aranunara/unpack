# しくみ

## 全体の流れ

```mermaid
sequenceDiagram
    participant U as ユーザー
    participant M as メインのClaude（Claude Code）
    participant S as server.js（localhost）
    participant B as ブラウザ（app.js）
    participant F as 分身のClaude（claude -p）

    U->>M: /understand [依頼文 | ファイル | diff]
    M->>M: SKILL.md の手順で <DIR>/main.md を作る
    M->>S: nohup node server.js --dir --session --cwd &
    S->>B: ブラウザを開く
    M-->>U: URLを伝えてターンを終える
    U->>B: 文を選んで付箋を作る
    B->>S: POST /api/ask
    S->>F: claude -p --resume <親> --fork-session
    F-->>S: 回答（JSON）
    S-->>B: 回答を付箋に表示
    U->>B: 理解を終える → 返す文を送る
    B->>S: POST /api/return
    S->>S: return.md を書き、分岐セッションを削除して終了
    U->>M: 「終わった」
    M->>M: return.md を読んで本筋を直す（または押し返す）→ <DIR> を削除
```

## ファイル

| パス | 役割 |
| --- | --- |
| `skill/understand/SKILL.md` | Claude Code のスキル本体。起動・図のモード（`-1`/`-2`）・「終わった」後の手順。`${CLAUDE_SKILL_DIR}` と `${CLAUDE_SESSION_ID}` を使う |
| `skill/understand/pr-guide.md` | 依頼文がPR・ブランチのときの、説明文書の作り方 |
| `skill/understand/app/server.js` | ローカルサーバー。依存パッケージなし（Node 18+ 標準のみ）。設定ファイルを持たない |
| `skill/understand/app/public/` | 画面（素の JS。ビルドなし）。`favicon.svg` は方眼の上の虫めがね（紙・方眼・付箋の黄とインクの紺で、アプリと同じ色）。見た目は方眼ノート風 |
| `skill/understand/app/public/vendor/` | marked 12.0.2 / DOMPurify 3.4.17 / mermaid 12.3.0 / vega 6.4.0 / vega-lite 6.5.0 / vega-embed 7.3.0（オフラインで動くよう同梱。ライセンス同梱） |
| `dev/` | 開発用（モック、e2e、SQL実行のテスト、サンプルPR作成、スキルのリンク）。デモの題材は作り話です |

## 作業フォルダ `<DIR>`

`mktemp -d` で作る使い捨てのフォルダ。

| ファイル | 書く人 | 中身 |
| --- | --- | --- |
| `main.md` | メインのClaude | 本筋（Markdown） |
| `title.txt` | メインのClaude | 短い題名 |
| `stickies.json` | メインのClaude | `-o` のとき置く「全体像」（`[{title, text}]`）。画面は本筋の先頭に「全体像」のカードとして出す。無ければ出さない |
| `url.txt` / `server.pid` / `server.log` | server.js | 起動情報 |
| `return.md` | server.js | メインに返す文（「理解を終える」で作られる） |

## サーバーのAPI（`server.js`）

| API | 内容 |
| --- | --- |
| （全API共通） | 起動ごとに作る合言葉を照合する。`Host` と `Origin` も見て、別のページ・別のプロセスからの操作を断る（`denyReason()`）。合言葉はURLの `?t=` でブラウザに渡し、画面は `X-Understand-Token` ヘッダで返す |
| `GET /api/init` | `main.md`・題名・プロジェクト名・セッションの有無・`stickies.json`（最大5件。`text` が文字列のものだけ） |
| `POST /api/ask` | 付箋の質問。初回は `{action, anchor, question, sessionId(親), continueSession:false}` で親から**分岐**。続きは `{followUp, sessionId(この付箋), continueSession:true}` で同じセッションに積む |
| `POST /api/runsql` | SQLの実行。参照だけのSQLか検査し、「いつものやり方で実行して」と頼む。**どの道具を使うかは指定しない**（`--allowedTools` を渡さないので、その人が普段 Claude Code に与えている許可がそのまま使われる）。メインが `bypassPermissions` ならそれも分身に渡す。` ```json {columns, rows}` と ` ```vega-lite`（data は書かせない）を返させる |
| `POST /api/draft` | 返す文の下書き。分岐せず、メモだけを渡して軽いモデル（既定 sonnet）で作る |
| `POST /api/return` | `return.md` を書き、このサーバーが作った分岐セッションの `.jsonl` を削除して終了 |

### セッションの木

- 本筋から作った付箋：メインのセッションから分岐
- 付箋の続きの質問：その付箋のセッションに追加
- 子付箋：親の付箋のセッションから分岐（親の寄り道の文脈を引き継ぐ）
- 終了時、`createdSessions` に記録した ID の `~/.claude/projects/<cwdのスラッグ>/<id>.jsonl` を削除する（残す手段は用意しない）

### Claude 呼び出しの安全策

- 分身は `--effort low` で動かす（`FORK_EFFORT`）。モデルはメインのまま。深く考えるのはメインの仕事で、寄り道は軽く回す。レビュー付箋の切れ味は落ちるので、戻したくなったらここを変える。
- 質問時は `askDisallowedTools`（Edit / Write / NotebookEdit / Bash）を禁止。編集と、承認前のSQL実行を防ぐ。
- SQL実行時は `Edit` / `Write` / `NotebookEdit` だけ禁止し、許可は足さない。何で実行するかはその人の環境に委ねる。
- SQLは `readOnlyError()` で検査し、`select`／`with` で始まる1文だけを通す。書き込みや複数文は、Claudeを呼ぶ前に弾く。
- **アプリは接続先も道具も知らない。** 分身はメインの文脈を引き継いでいるので、この環境でのデータの取り方はすでに知っている。アプリが指定すると、その知識を上書きして邪魔になる。
- 承認を挟むかどうかは、メインのセッションの `permissionMode` に合わせる（`permissionModeOf()`）。`bypassPermissions` なら画面は聞き返さず、提案されたSQLをそのまま実行する。アプリが独自に厳しくしない。
- ただし `--disallowedTools` は `--permission-mode bypassPermissions` より強い（実機で確認済み）。承認前にファイル編集とコマンド実行をさせない約束は、このモードでも守られる。
- `SYSTEM_APPEND` では「コマンドの実行は、ユーザーが承認したSQLのときだけ」と書いている。ここを「実行しないでください」と書くと、承認後も分身が従ってしまい実行されない（実機で踏んだ）。
- `-p` モードでは、許可が必要なツールはそもそも拒否される。
- 分身への指示は `SYSTEM_APPEND`（`--append-system-prompt`）。答え方・図・SQL書式・コード抜粋の書式・「本筋への影響：」の書き方を決めている。
- 各アクションの指示文は `ACTION_PROMPTS`（question / detail / term / diagram / data / review）。

## 見た目（方眼ノート風）

- 背景はクリーム色の紙に方眼（24px の細い線＋120px の太い線）。本筋のカードは左に赤い margin rule を引く。
- 読む文章の書体は `--serif` **1行で全体が切り替わる**（本筋・付箋のタイトルと回答・メモ）。UI の文字は `--font`。
  現在は トッパン文久ゴシック。試した候補は ヒラギノ丸ゴ ProN / Klee / 游教科書体 / 筑紫A・B丸ゴシック。
  **どれも macOS 同梱のものだけを使う**（フォントを同梱するとリポジトリが重く、ライセンスも面倒なため）。
- 付箋の地色は淡く、蛍光ペン（`mark.anc`）は紙の上で見える濃さ。**別の変数に分けてある**（`--yellow` と `--yellow-mark` など）。
  付箋の色をそのままマーカーに使うと、淡くした途端に本筋の線が見えなくなる。
- 付箋の上辺にはマスキングテープ（`.st-tape`）。線（`#wires`）は破線。
- 要素の左の辺に色の線を引かない。AI が作った画面に見えるため、区切りは地の色と角丸の枠で示す。
- **影響ありで変わるのはチップの色だけ**。地色・テープ・線は種類の色のまま、チップの文字も種類の名前のまま。
  以前は地色もテープも線も朱色にしていたが、それだと何の付箋だったか分からなくなる。種類と状態は別の軸として見せる。
- 線は出どころと付箋の中心を比べ、**近いほうの辺どうしをつなぐ**。付箋を左に動かせば本筋の左辺から出る。
  固定にすると、左に置いたとき線が本筋をまたいで反対側まで走る。
- 付箋の見出しは2段。1段目に種別とボタン、2段目にタイトルを全幅で置く（`order` で入れ替え）。
  1段に詰めるとボタンに幅を取られ、タイトルが細い列に折り返して四角い塊になる。

## 画面（`app.js`）

### 状態

```js
S = { stickies: {id: Sticky}, order: [id], pan: {x, y}, zoom, seq, focus, seeded }
Sticky = {
  id, type,            // question | detail | term | diagram | data | review | memo | overview
  parent,              // 'main' | 親の付箋ID | null（メモ付箋）
  title, anchorText, anchorY, code, lines,   // 選んだ文と位置、コードなら行番号
  x, y, w, h, folded, impact,   // w/h はつまみで変えたとき。h があれば本文を固定高＋スクロールにする
  sessionId,           // この付箋の分岐セッション
  messages: [{role: 'user'|'assistant'|'error', text, kind?: 'result', at?, sql?, ranSql?: []}],
  memo, busy
}
```

- `sessionStorage` に保存（タブを閉じたら消える＝ログは残さない方針）。
- `-o` の全体像は、カードの画面では本筋の先頭に「全体像」のカードとして置く（`overviewTopics`）。**分身は呼ばない**（本筋を書いたメインのClaudeが `stickies.json` に書いたものをそのまま出す）。
  作るのは本筋の画面を作るときだけで、読み込み直したときは保存した状態を戻す。`stickies.json` の中身も保存の照合（`hash`）に入れる。
  全体像のカードで聞くと、本筋の一部ではないと分かる見出し（「全体像のカード」）を付けて、カードの中身を渡す（`anchorFor`）。

### 描画のきまり

- 本筋・付箋の回答は `marked` → `DOMPurify` で描画し、コードブロックを言語で振り分ける。
  - `mermaid` → 図、`sql` → 承認ボタン付きの箱、`json` の `{columns, rows}` → 結果の表、`vega-lite` → 直前の結果を `data.values` に差し込んでグラフ（点をクリックすると子付箋）
- コードブロックの見出し行「`~~~~python path/to/file.py:12`」は、`marked` の renderer で `data-file` / `data-start` にして、**ファイル名と実際の行番号**を表示する。`diff` は追加・削除行に色を付け、`@@` 見出しがあれば変更後の行番号を振る。
- 本筋のコードは常に行番号付き。選択すると「`file.py 12〜19行目`」を質問に添える。
- 付箋の出どころの文には `mark.anc` を付け、そこから付箋へ線（SVG の曲線）を引く。描き直すたびに `rehighlight` で付け直す。
- `focusSticky` は対象とその祖先を開くだけ。以前は他を全部たたんでいたが、付箋を動かしただけで畳まれて驚くのでやめた。まとめてたたむのは「すべてたたむ」。

### カードの画面

本筋を `<!-- topic: 題 | 要点 | 用語: … -->` の印でトピックのカードに分け、1枚ずつ見せる（印の書き方は `SKILL.md` の手順4）。
カードは前後のカードを見ずに読まれるので、1枚で読めるようにする仕組みを持つ。

- 補足
  - `<!-- note … -->`（`<!-- 補足 … -->` でもよい）に書いた説明を本文から外し、要点の下に「補足（本文の外）」の破線の枠で出す（`takeNotes`）。
  - 本文は元の文章のまま変えないので、カード1枚で読めない所（ほかのカードの記号、位置での参照、選択肢の中身と影響）はここで埋める。
  - 文書に無い説明には「（本文に無い）」を付けさせる。トピック全体について聞くときは、補足も答える Claude に渡す（`anchorFor`）。
- 節の名前
  - 子の見出しに印を置くと、親の見出し（`## 決めたいこと`）が前のカードの末尾に残る。これを本文から外して節の名前にし、一覧とカードの上に「決めたいこと　1 / 5」と出す（`takeTrailingHeadings`）。
  - 節は同じ深さか浅い見出しで始まるカードの手前まで続く。
- 用語のリンク（`termIndex`）
  - 見出しの名前は「」で囲まれているときだけリンクにする（下の「試行で確かめること」など）。囲まれていなくても当てると、「経緯」のような短い見出しがどこでもリンクになる。
  - 題の頭の英字は題のカードを除いたほかのカードの3枚以上、かつ半数を超える所に出てくるなら拾わない。文書全体の主題（「jet で新しく作る検査」の jet）で、1枚のカードが説明している語ではないため。
    3枚以上としたのは、答えから作る画面が2〜4枚と少なく、半数だけで決めると「readscope の現状」型のリンクが消えるため。
  - リンクの語の右肩に、行き先のカードの番号を出す。「下の」「末尾の」がどのカードを指すかが分かる。番号は選べなくして、文を選んで聞くときの引用に混ぜない。
- 並列の質問
  - 送っても今の画面に残り、質問はチャットの一覧に「答えを作成中」として並ぶ。続けて何問でも聞ける。
  - 届いたら、開くまで「答えが届きました（開く）」と出し、一覧のトピックの印を塗りつぶしの円にする（`c.unread`）。
  - 以前は送った直後に答えの画面へ移っていたが、続けて聞くと前の質問が画面から見えなくなるのでやめた。
- 前提の変化
  - 「直してほしい」の結論を返すと、質問したカードより後ろのカードに「前提が変わった可能性」を出す（`markPremise`）。
  - 質問したカードに「後ろを作り直す」を出す。押すと結論を新しい前提として渡し、後ろのカードだけを書き直させて差し替える（`reworkAfter`）。
  - 答えの画面はその答えを作ったセッションに頼む。本筋はメインのセッションから分岐して頼み、後ろのカードの今の本文も渡す。本筋の2回目からは1回目に分岐したセッションに続けて頼む。
  - 質問したカードまでと、その結論とチャットは残す。差し替えで消える結論やチャットがあれば、2回押しで確かめる。
  - 画面全体の作り直しでは、前提を変えた結論まで消えてしまうので、後ろだけを差し替える形にした。
  - 本筋でも書き直すのは画面のカードだけで、元の `main.md` は変えない。結論はこれまでどおり「直してほしい」としてメインの Claude に送り、書き直したカードの結論にはその旨の印を付ける。
  - 以前は本筋を書き換えずに知らせだけを出していたが、前のカードの議論で論旨が変わると、後ろの論旨も変わるので、本筋も書き直せるようにした。

## 同梱ライブラリの更新

オフラインで動かすために `vendor/` へ固定版を置いている。そのぶん脆弱性の修正が自動では入らないので、ときどき確かめる。

```bash
mkdir /tmp/va && cd /tmp/va
npm init -y && npm i dompurify marked mermaid vega vega-lite vega-embed
npm audit                      # 0 件になる組み合わせを探す
```

見つかったら配布ファイルとライセンスを写して、`npm run mock` と `npm run test:e2e` で図とグラフが描けることを確かめる。

| ライブラリ | 写すファイル |
| --- | --- |
| dompurify | `dist/purify.min.js` |
| marked | `marked.min.js` |
| mermaid | `dist/mermaid.min.js` |
| vega / vega-lite / vega-embed | `build/<名前>.min.js` |

vega-lite のメジャーを上げたら、`app.js` の `$schema` の既定値（`.../vega-lite/v6.json`）も合わせること。

## 開発の回し方

| やりたいこと | コマンド |
| --- | --- |
| 費用をかけずにUIを触る | `npm run mock`（偽の claude で起動。`NO_OPEN=1` でブラウザを開かない） |
| 一通りの操作を自動で確認 | 別の端末で `npm run mock` を動かしたまま `npm i && npm run test:e2e` |
| 本筋の図とグラフを確認 | `npm run mock -- 4502 dev/fixtures/sample-figures.md` を動かしたまま `npm run test:figures` |
| 全体像の付箋を確認 | `npm run mock -- 4503 dev/fixtures/sample-main.md dev/fixtures/sample-stickies.json` を動かしたまま `npm run test:overview` |
| SQL実行まわりを確認 | `npm run test:sql`（Claudeもデータベースも使わない。道具を指定していないこと、承認前は実行させないこと、参照以外のSQLを弾くことを見る） |
| 本物の Claude Code で試す | `npm run link` で `~/.claude/skills/understand` にリンクし、Claude Code を開き直す |
| PRモードを試す | `npm run pr-demo` でサンプルリポジトリを作り、そこで `/understand このPRを理解したい` |

偽の claude（`dev/mock-claude.js`）は、指示文に含まれる言葉（「図で説明」「データで確かめたい」「実行を承認しました」など）で決まった応答を返す。指示文を変えたら、ここも合わせる。
