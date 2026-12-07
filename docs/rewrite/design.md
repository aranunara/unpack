# unpack 書き直しの設計書

- 2026-12-02 に作成した。
- `rewrite` ブランチ（`aranunara/main` の `a647ebc` から切った）を対象にする。
- この文書は設計だけを書く。実装は「7. 移行の手順」の段ごとに、別の作業で行う。

## 0. 結論

- 分身の呼び出しは `--disallowedTools` をやめて PreToolUse の hook で拒否する。
  - 本筋から分岐する最初の質問でも、メインのキャッシュを読めるようになる。
  - 計測では、最初の質問は $1.94 から $0.2 前後に下がった（「0.2 計測の記録」）。
  - この数字は、メインのキャッシュが残っているときのものである。
    キャッシュは1時間の種類で書かれ、5分を過ぎても読めた（段0の計測、`docs/rewrite/stage0-results.md` の「メインのキャッシュの寿命」）。
    最後に読み書きしてから1時間を過ぎると切れ、最初の質問は今と同じくキャッシュの書き込みの費用がかかる（推測。1時間は書き込みの指定の値で、30分後以降は測っていない）。
  - 段0の小さなメインでは、最初の分岐がメインのメッセージの分を読めず、書き直した（同じ文書の「想定外だった挙動」）。
    思考量と入力の形をメインにそろえても変わらなかった。
  - 段8で、読めないのは「`-p` の1ターンで作ったメインのキャッシュ」であることが分かった（確認。`docs/rewrite/stage8-results.md` の「メインからの最初の分岐のキャッシュ」）。
    - そのメインから分岐した7本と探索用のリクエストは、system と tools の分（20,861）だけを読んだ。
    - メインを `--resume` で2ターン目まで進めると、そのあとの分岐はメインの分まで読んだ（37,928）。
    - 原因は、メインのキャッシュの区切りが会話の途中の `tool_addition` のブロックに置かれることだと考えている（推測。API 側の振る舞いなので手元では確かめられない）。
    - 対話のメインでは読める見込みだが、測っていない。
    - 対話のメインでの最初の分岐の費用は、対話のメインで1回測れば確かめられる（8.4）。
- 分身への指示は `--append-system-prompt` ではなく、本筋から分岐する最初のメッセージの本文に入れる。
  - 再開した会話では、`--append-system-prompt` が効いていないことが分かったためである。
  - 今の実装では、分身への答え方の指示が実機で効いていない可能性が高い。
- 分岐セッションの ID を正とし、claude のプロセスはその写しとして扱う。
  - プロセスは stream-json で常駐させ、続けて送るメッセージは同じプロセスに入れる。
  - プロセスはいつ止めてもよい。
    次に要るときは `--resume <その ID>` で起こし直す。
- 答えは SSE で文字ごとに流し、届く途中から画面に出す。
- 画面は Preact と @preact/signals、サーバーは TypeScript で書き、どちらも esbuild で `dist` に束ねてコミットする。
- 配布はプラグインとファイルのコピーの両方に対応する。
  - プラグインの本体はリポジトリの `plugin/` に置く。
- 実機で確かめていなかった前提は段0で測った（7.1 の表）。
  - 結果と、実際に通った起動の引数・stream-json の入出力の例は `docs/rewrite/stage0-results.md` にある。

### 0.1 この文書での確度の書き分け

- 「確認」は、ファイル・コマンドの出力・取得した文書で確かめたことを指す。
- 「計測」は、2026-12-02 の実機の計測（依頼文に記載、記録は 0.2）と、同じ日の段0の測定（`docs/rewrite/stage0-results.md`）を指す。
- 「推測」は、確かめていないことを指す。
- 「要測定」は、段0で実機で確かめるまで決められないことを指していた。
  段0の結果で、すべて書き換えた。

### 0.2 計測の記録と出典

- 実機の計測
  - 2026-12-02、claude 2.1.334、メインは約24万トークンのセッション、Opus 5.5。
  - スクリプトと結果は、作業のスクラッチパッドの `measure/measure.mjs`・`measure/poc2.mjs`・`measure/results.json` にある（一時領域のため、恒久には残らない）。
- 取得した文書（すべて 2026-12-02 取得、版の表示はページに無い）
  - https://code.claude.com/docs/en/hooks の非ブロッキングのエラーの説明、matcher の書き方の表、`#disable-or-remove-hooks`、`#pretooluse-decision-control`、`#block-the-action-when-a-hook-fails`（リンク先の名前だけを見た）。
    - 本文は約30万字あり、要約を通して 0〜20万字だけを読んだ。
      節の見出しの正確な名前は確かめていない。
      `onFailure` と exec 形式の定義の節は読めていないので、実装の段で原文を確かめる。
  - https://code.claude.com/docs/en/permissions 「Precedence among rules, hooks, and mods」。
  - https://code.claude.com/docs/en/headless 「Stop a run with SIGTERM」「Pipe data through Claude」「Stream responses」「Read session metadata」「Auto-approve tools」。
  - https://code.claude.com/docs/en/plugins-reference 「Standard layout」「Environment variables」「version」。
  - https://code.claude.com/docs/en/plugin-marketplaces 「Create a marketplace」「Write relative paths from the marketplace root」。
  - 次の2つは、依頼文が確認済みとしたもので、この作業では取得していない。
    - code.claude.com/docs/en/cli-reference「System prompt flags in resumed conversations」
    - plugins/components「Skills」（プラグインのスキルは `/<plugin>:<dir>` で呼ばれる、`${CLAUDE_SKILL_DIR}` はスキルのフォルダを指す）
- 段0の測定
  - 2026-12-02、claude 2.1.334、Opus 5.5。
    スクリプトはこのリポジトリの `measure/`、結果は `measure/results/`、まとめは `docs/rewrite/stage0-results.md` にある。
  - https://code.claude.com/docs/en/headless の「Stop a run with SIGTERM」「Read session metadata」「Pipe data through Claude」（2026-12-02 取得、版の表示はページに無い）。
    制御メッセージの形はこのページには無かった。
- `claude --help`（2.1.334、2026-12-02 実行）
  - `--input-format stream-json`、`--include-partial-messages`、`--settings`、`--session-id`、`--no-session-persistence`、`--permission-prompts`、`--max-budget-usd`、`--system-prompt-snapshot` があることを確認した。

## 1. 機能の一覧

現行の機能を、使う人から見た振る舞いで1行ずつ並べる。
付箋のホワイトボードの機能は画面にもコードにも残っていない（`app.js` に付箋・線・パン・ズームの処理は無い）。
残っているのは文書・CSS・開発用の道具の記述だけで、「1.5 捨てるもの」に分けた。

### 1.1 スキルとサーバーの約束

SKILL.md とサーバーのあいだの決まりも、振る舞いに含める。
書き直しの後もこの形を保つ（変える所は 1.4 に書く）。

| 振る舞い | 根拠 |
| --- | --- |
| `/unpack` で使い捨ての作業フォルダを作る | `skill/unpack/SKILL.md:17-23` |
| `-1`・`-2`・`-o` を先頭から取り除いて解釈する（順不同・併用可） | `skill/unpack/SKILL.md:24-34` |
| 対象は、直前の回答・`diff`・`diff <ブランチ>`・Markdown のファイル・コードのファイル・依頼文の6種類 | `skill/unpack/SKILL.md:36-57` |
| PR とブランチの依頼文では、説明文書を作り、1行目に差分の取得元 `<!-- source: … -->` を書く | `skill/unpack/pr-guide.md:26-33` |
| メインの Claude がトピックの印・補足・用語を本文に付ける | `skill/unpack/SKILL.md:59-96` |
| `-1` は本文を変えず図を挟み、`-2` は図に合わせて書き直す | `skill/unpack/SKILL.md:115-153` |
| `-o` は全体像を `<DIR>/stickies.json` に書く | `skill/unpack/SKILL.md:99`、`skill/unpack/SKILL.md:155-178` |
| サーバーを `run_in_background` で起動し、`url.txt` を読んで URL を伝え、ターンを終える | `skill/unpack/SKILL.md:100-113` |
| サーバーの終了が「結論が届いた」合図になる | `skill/unpack/SKILL.md:101-102`、`skill/unpack/SKILL.md:182` |
| `return.md` をユーザーのメッセージとして扱い、直す・答える・受け止める | `skill/unpack/SKILL.md:184-197` |
| 片付けで、サーバーを止めて作業フォルダを `trash` する | `skill/unpack/SKILL.md:198-204` |
| セッション ID が渡らないときは、プロジェクトで一番新しいセッションを使う | `skill/unpack/SKILL.md:209`、`skill/unpack/app/server.js:44`、`skill/unpack/app/server.js:107-119` |
| 起動時に `url.txt`・`server.pid` を書き、ブラウザを開く | `skill/unpack/app/server.js:455-473` |
| 答えを待つ時間の上限は `UNPACK_TIMEOUT_SEC`（既定300秒） | `skill/unpack/app/server.js:28`、`README.md:91` |
| 偽の claude に差し替える `UNPACK_CLAUDE_BIN` | `skill/unpack/app/server.js:19` |

### 1.2 サーバー

| 振る舞い | 根拠 |
| --- | --- |
| 起動ごとの合言葉を、URL の `?t=` とヘッダ `X-Unpack-Token` で照合する | `skill/unpack/app/server.js:21-23`、`skill/unpack/app/server.js:338-340` |
| `Host` が `127.0.0.1:<port>` か `localhost:<port>` 以外なら断る | `skill/unpack/app/server.js:334-335` |
| `Origin` が自分以外なら断る | `skill/unpack/app/server.js:336-337` |
| 質問のたびに、親のセッションを `--resume … --fork-session` で分岐する | `skill/unpack/app/server.js:214-245`、`skill/unpack/app/server.js:372-388` |
| 分身はメインのセッションの記録にある cwd で動かす | `skill/unpack/app/server.js:45-47`、`skill/unpack/app/server.js:86-105` |
| メインが `bypassPermissions` なら、SQL の実行だけ同じモードで動かし、承認を挟まない | `skill/unpack/app/server.js:48-50`、`skill/unpack/app/server.js:66-84`、`skill/unpack/app/server.js:224`、`skill/unpack/app/server.js:415` |
| 質問では Edit・Write・NotebookEdit・Bash を禁じる | `skill/unpack/app/server.js:41`、`skill/unpack/app/server.js:383` |
| SQL の実行では、編集だけを禁じ、道具の指定も許可の追加もしない | `skill/unpack/app/server.js:43`、`skill/unpack/app/server.js:390-420` |
| SQL は `select`・`with` で始まる1文だけを通し、Claude を呼ぶ前に弾く | `skill/unpack/app/server.js:176-212` |
| モデルと思考量は、サーバーの一覧にある値だけを claude に渡す。思考量の既定は `low` | `skill/unpack/app/server.js:33-37`、`skill/unpack/app/server.js:221-222` |
| ファイルごとの手元の差分を、git で取り、無ければ `gh pr diff` で取る | `skill/unpack/app/server.js:247-313` |
| 取得元の head が GitHub にあるかを調べる | `skill/unpack/app/server.js:273-290` |
| 手元のリポジトリの絶対パスを画面に渡す | `skill/unpack/app/server.js:264-272` |
| 結論を `return.md` に書き、作った分岐セッションの記録を消して終了する | `skill/unpack/app/server.js:121-131`、`skill/unpack/app/server.js:435-443` |

### 1.3 画面

| 振る舞い | 根拠 |
| --- | --- |
| 本筋を、印・見出し・太字だけの行・差分のファイル・段落の順で、トピックのカードに分ける | `skill/unpack/app/public/app.js:144-408` |
| 大きすぎるトピックは、もう一段分けて親の題でまとめる | `skill/unpack/app/public/app.js:269-330` |
| 補足を本文から外し、要点の下に「補足（本文の外）」の枠で出す | `skill/unpack/app/public/app.js:453-468`、`skill/unpack/app/public/app.js:849-852` |
| 取り残された親の見出しを節の名前にし、「決めたいこと　1 / 5」と出す | `skill/unpack/app/public/app.js:169-194`、`skill/unpack/app/public/app.js:198-214` |
| ほかのカードで説明した用語をリンクにし、行き先の番号を右肩に出す | `skill/unpack/app/public/app.js:1764-1855` |
| 用語のリンクを押すと、行き先の番号・題・要点を出し、開いた先から元のカードへ戻れる | `skill/unpack/app/public/app.js:836-844`、`skill/unpack/app/public/app.js:1857-1879` |
| `-o` の全体像を、本筋の先頭に「全体像」のカードとして出す。分身は呼ばない | `skill/unpack/app/public/app.js:540-547` |
| 全体像のカードで聞くと、本筋の一部ではないと分かる形で渡す | `skill/unpack/app/public/app.js:1109-1117` |
| 左の一覧に状態（未読・読んだ・議論中・考え中・答えが届いた・結論の3種）を出し、結論が出たら要点の代わりに結論を出す | `skill/unpack/app/public/app.js:554-561`、`skill/unpack/app/public/app.js:752-787` |
| パンくずで、いまの深さを見せ、押すとその画面へ戻る | `skill/unpack/app/public/app.js:719-750` |
| 文を選ぶとメニューを出す（質問する・要するに？・詳しく・図で・用語・データで確かめる・レビュー） | `skill/unpack/app/public/app.js:14-28`、`skill/unpack/app/public/app.js:2030-2070` |
| トピック全体に聞くボタン（要するに？・詳しく・図で・レビュー） | `skill/unpack/app/public/app.js:25`、`skill/unpack/app/public/app.js:668-674` |
| 質問欄に引用を添え、⌘/Ctrl+Enter で送る | `skill/unpack/app/public/app.js:1135-1155`、`skill/unpack/app/public/app.js:2075-2082` |
| 送っても今の画面に残り、続けて何問でも聞ける（並列） | `skill/unpack/app/public/app.js:1157-1174` |
| 届いた答えは、開くまで「答えが届きました（開く）」と出す | `skill/unpack/app/public/app.js:1187-1193`、`skill/unpack/app/public/app.js:961-975` |
| 考え中の数を出す（上のバーは 1.4 で無くした。チャット欄の上か、閉じているときは右下の丸いボタンに出す） | `skill/unpack/app/public/app.js:1102-1107` |
| 答えの画面では本文をトピックに分けて中央に出す（「結論：」の1行の扱いは 1.4） | `skill/unpack/app/public/app.js:995-1017`、`skill/unpack/app/public/app.js:1212-1234` |
| 結論を出さずに離れた答えは保留になる（何を結論とみなすかは 1.4） | `skill/unpack/app/public/app.js:1075-1096`、`skill/unpack/app/public/app.js:1236-1250` |
| 答えの画面から結論を返して元の画面の聞いたトピックへ戻り、戻った先に「結論を返しました」と出す（戻る操作の形は 1.4） | `skill/unpack/app/public/app.js:1237-1250`、`skill/unpack/app/public/app.js:909-915` |
| 失敗した答えは「もう一度聞く」で聞き直せる | `skill/unpack/app/public/app.js:816-822`、`skill/unpack/app/public/app.js:1198-1210` |
| 結論は3種（分かった・直してほしい・問いが残る）と1行の文 | `skill/unpack/app/public/app.js:31-35`、`skill/unpack/app/public/app.js:629-646` |
| カードの結論を、チャットの結論から下書きする（Claude を呼ばない） | `skill/unpack/app/public/app.js:1428-1437` |
| 答えの画面を、指示を付けて作り直す。消える結論があれば2回押しで確かめる | `skill/unpack/app/public/app.js:1439-1484` |
| チャットの結論が「直してほしい」になると、後ろのカードに「前提が変わった可能性」を出す | `skill/unpack/app/public/app.js:1252-1268` |
| 後ろのカードだけを新しい前提で書き直す。本筋でも `main.md` は変えない | `skill/unpack/app/public/app.js:1269-1340`、`skill/unpack/app/public/app.js:1342-1394` |
| 聞いた文に蛍光ペンを引き、チャットの結論が出たら文の後ろに印を付ける | `skill/unpack/app/public/app.js:1510-1588` |
| コードに行番号を付け、diff は追加・削除に色を付けて変更後の行番号を振る | `skill/unpack/app/public/app.js:1593-1636` |
| コードを選ぶと、ファイル名と行番号を質問に添える | `skill/unpack/app/public/app.js:1908-1918`、`skill/unpack/app/public/app.js:2040-2041` |
| 本文の「56〜62行」を、抜粋の該当行へのリンクにする | `skill/unpack/app/public/app.js:1713-1757` |
| コードの見出しから、手元の差分・GitHub・VS Code・vim のコマンドへ移れる | `skill/unpack/app/public/app.js:1641-1711`、`skill/unpack/app/public/app.js:1881-1906` |
| push 前のコミットは GitHub のリンクを押せなくする | `skill/unpack/app/public/app.js:1660-1661`、`skill/unpack/app/public/app.js:1679-1683` |
| 差分をファイルごとに分けたカードに、ファイルを開くボタンを付ける | `skill/unpack/app/public/app.js:834-835` |
| SQL は箱で出し、「直す」「承認して実行」「コピー」を付ける | `skill/unpack/app/public/app.js:1920-1952` |
| 本筋の SQL は実行しない（答えの画面の SQL だけを実行する） | `skill/unpack/app/public/app.js:1925`、`skill/unpack/app/public/app.js:1929` |
| メインが `bypassPermissions` なら、答えの中の SQL をそのまま実行する | `skill/unpack/app/public/app.js:1194-1195` |
| SQL の結果を表にし、グラフは結果の表から描く。出典と実行の時刻を添える | `skill/unpack/app/public/app.js:1954-1981`、`skill/unpack/app/public/app.js:1985-1997` |
| グラフの点を押すと、その値について質問できる | `skill/unpack/app/public/app.js:1999-2006` |
| mermaid の図を描き、描けなければ元の記述を出す | `skill/unpack/app/public/app.js:2014-2025` |
| 文の終わりの改行を画面でも保ち、`==…==` を変更点の強調にする | `skill/unpack/app/public/app.js:89-117` |
| コードの見出し行「`~~~~言語 ファイル:行`」を、ファイル名と実際の行番号にする | `skill/unpack/app/public/app.js:73-88` |
| 答える Claude のモデルと思考量を選べる。選んだ値はタブの中だけで覚える | `skill/unpack/app/public/app.js:691-704`、`skill/unpack/app/public/index.html:106-109` |
| チャット欄を開閉でき、開閉はブラウザの localStorage に覚える | `skill/unpack/app/public/app.js:1122-1133` |
| キー操作（j・k・/・Esc・⌘/Ctrl+Enter） | `skill/unpack/app/public/app.js:2116-2126` |
| 結論を送るボタンを出す（進捗と送る件数の表示は 2026-12-03 にやめた。1.4 の「送る操作の位置」） | `skill/unpack/app/public/app.js:977-985` |
| 結論を種類ごとにまとめて見せ、ひとことを添え、送る文をプレビューして送る | `skill/unpack/app/public/app.js:2133-2210` |
| 「何も返さず閉じる」は2回押しで確かめる | `skill/unpack/app/public/app.js:2212-2221` |
| 送ったら完了の表示を出し、タブを閉じようとする | `skill/unpack/app/public/app.js:2223-2239` |
| 議論は sessionStorage に保存し、同じ本筋なら読み込み直しで戻す。生成中だった答えは失敗として残す | `skill/unpack/app/public/app.js:565-592`、`skill/unpack/app/public/app.js:608-618` |

### 1.4 書き直しで変える振る舞い

| 変える所 | 今 | 書き直しの後 | 理由 |
| --- | --- | --- | --- |
| 分身への指示 | `--append-system-prompt` で渡す（`skill/unpack/app/server.js:218`） | 本筋から分岐する最初のメッセージの本文に入れる（3.6） | 計測で、再開した会話では効いていなかった |
| 道具の禁止 | `--disallowedTools`（`skill/unpack/app/server.js:220`） | PreToolUse の hook で拒否する（3.5） | 計測で、`--disallowedTools` では本筋から分岐する最初の質問のキャッシュが外れた（$1.94） |
| 2問目以降の呼び出し | 毎回 claude を起動する | 同じ分岐セッションへの続きは、常駐プロセスに送る（3.3） | 計測で、起動が約3秒かかっていた |
| 答えの表示 | 答えが全部届いてから出す | 届く途中から出す（5.4） | 待ち時間の体感を減らす |
| 読み込み直し | 生成中の答えは失敗になる（`skill/unpack/app/public/app.js:568-582`） | サーバーが届いた分を持ち、つなぎ直したら続きを受け取る（4.2） | 読み込み直しで費用を無駄にしない |
| 中断 | 無い | 生成中の答えを止められる（3.9） | 間違えて送った質問の費用と時間を止める |
| 費用 | サーバーは受け取るが、画面に出さない（`skill/unpack/app/server.js:239`） | 答えごとと合計の目安を出す（3.10） | 費用がかかる道具なので、使う人が見て判断できるようにする |
| 実行系の道具の禁止 | Bash だけ | Bash・PowerShell・Monitor を禁じる（3.5） | どれもコマンドを実行できる。Monitor・PowerShell は今の一覧から漏れている（推測：今の版で使える道具の名前は、実装時に tools-reference で確かめる） |
| SQL の検査 | 書き込みの語の一覧に `into` などが無い（`skill/unpack/app/server.js:208`） | `into`・`merge`・`lock`・`set`・`refresh` なども弾く | PostgreSQL の `select … into` は表を作る |
| 全体像のファイル名 | `stickies.json`、API の名前も `stickies` | `overview.json`、API は `overview` | 付箋の名残の名前を消す |
| 片付け | `kill` でサーバーを止める（`skill/unpack/SKILL.md:201`） | サーバーの片付けのコマンドを呼ぶ（3.11） | `kill` で止めると、分岐セッションの記録を消す処理を通らない |
| 図とグラフのライブラリ | 最初に全部読む（`skill/unpack/app/public/index.html:9-14`、計6.2MB） | 図やグラフがあるときだけ読む（5.3） | 決まっていること |
| 入れ方 | `install.sh` でコピーするだけ | プラグインとコピーの両方（2.2） | 決まっていること |
| 答えの画面の結論 | 右の欄の上で画面の結論（3種と1行）を付け、「結論を返して戻る」「分かったので戻る」で返す（`skill/unpack/app/public/app.js:1229-1250`、`skill/unpack/app/public/app.js:1395-1402`） | 欄を置かない。チャットの結論は答えの画面のトピックの結論から導く（一番重い種類と、その種類の結論を「 / 」でつなぐ）。戻るのはパンくずか「解決して戻る」で行う | 本筋でない枝葉に、まとめの欄は要らない。返事はトピックごとに付ければよい（2026-12-02 の依頼） |
| 画面の結論の下書き | 議論から Claude に下書きさせる（`skill/unpack/app/public/app.js:1404-1426`） | 無くす。分身への指示文の `conclude` も無くす | 画面の結論が無くなったため |
| 保留と前提の変化 | 結論を返さずに離れたら保留にする。「直してほしい」を返したときに後ろのカードへ知らせを出す | 答えの画面のトピックに結論が1つも無いまま離れたら保留にする。チャットの結論が「直してほしい」になったときに知らせを出し、外れたら消す | チャットの結論を答えの画面のトピックの結論から導くようになったため |
| 本筋への影響 | 結論の種類を「直してほしい」にしておく（`skill/unpack/app/public/app.js:1232-1233`） | 最初のカードの上に出すだけにし、結論は付けない | チャットの結論をトピックから導くようになったので、影響を結論として付けておくと、人が見る前に後ろのカードの知らせと送る文に載るため |
| 元の質問と「結論：」の1行 | 分身に1行目を「結論：」で書かせ（`skill/unpack/app/server.js:140-141`）、元の質問と一緒に右の欄に出す（`skill/unpack/app/public/app.js:1212-1234`） | 画面に出さず、分身への指示からも外す。古い形で「結論：」の行が届いたら、消さずに最初のカードの本文の先頭に戻す | 元の質問はパンくずで分かる。書かせる分のトークンを減らす（2026-12-02 の依頼） |
| 戻る操作 | 「結論を返して戻る」と、短い答えだけの「分かったので戻る」を右の欄に出す。結論の1行で Enter を押しても返す（`skill/unpack/app/public/app.js:1237-1250`、`skill/unpack/app/public/app.js:1395-1402`、`skill/unpack/app/public/app.js:2097-2108`） | 「解決して戻る」を、上のバーのパンくずの右と、最後のカードの「次」の位置に出す。押すと、結論の無いトピックのうち、結論を返したチャットがあるものには「チャットの結論から下書き」と同じ形で結論を付け、無いものは「分かった」にする（1行は空のまま）。付けた結論は残して戻る。生成中・失敗の画面では出さない。キーは割り当てない（5.5） | 枝葉から戻る動線を残す（2026-12-02 の依頼）。1行を空にするのは、題で埋めると送る文のトピックの行に題が二重に出るため |
| 送る操作の位置 | 上のバーの右端に「結論を Claude に送る（件数）」を置き、進捗「結論 d / n」と費用の合計を並べる（`skill/unpack/app/public/index.html:28`、`skill/unpack/app/public/app.js:977-985`） | 左の一覧の最後と、本筋の最後のカードの「次」の位置に置く。一覧の最後の操作は、すべてのトピックに結論が付くか最後のカードに来るまで枠だけにし、そのあと Claude の色で塗る。答えの画面の一覧の最後の「解決して戻る」も、同じ条件で強さを変える。一覧が長いときは、一覧の端に留めて見えるようにする。進捗の文字は出さない。費用の合計は送る前の確認の画面に出す | 読む流れは左上から右下へ進み、議論は下へ進む。最後の操作だけが右上にあると流れに逆らう（2026-12-03 の依頼）。進捗は一覧の状態の印で分かる |
| 送る操作の色 | 濃い色（`--ink`）のボタン | 白い文字に、Claude のオレンジ（`#d97757`）を同じ色相で暗くした `#bf502b` を敷く（白で 4.78:1）。「直してほしい」の色は朱 `#c0452b` から紅 `#b42f45` に移す | 白い文字で小さい文字の基準 4.5:1 を超えるため（2026-12-03 の依頼）。`#d97757` のままでは純白でも 3.12:1 で届かない。暗くしたオレンジは朱と色差 ΔE 6 で見分けにくいので、朱を紅に移して ΔE 27 にした。選ばなかった案は、`#d97757` に白（基準に届かない）と、`#d97757` に濃い文字（5.48:1。白にしたいという依頼に合わない）。数値は WCAG 2.x のコントラスト比と CIE76 の色差で計算した |
| 上のバー | 題・パンくず・答えの画面の「解決して戻る」・考え中・チャット欄の開閉を並べる（`skill/unpack/app/public/index.html:17-29`） | 置かない。題とパンくずは左の一覧の上に、考え中はチャット欄の上に移す。チャット欄の開閉は、欄の右上の閉じるボタンと、閉じている間だけ右下に浮かせる丸いボタンにする。答えの画面の「解決して戻る」は、左の一覧の最後と最後のカードの「次」の位置に残す | 画面を読む流れの外にある帯をなくし、読む面を広げる（2026-12-03 の依頼）。右下は読む流れの終わりなので、チャットを開く入口を置いても流れに逆らわない。選ばなかった案は、上のバーを細くして残す案。中身の行き先がそれぞれ別にあるので、帯を残す理由がない |
| 作り直し | 右の欄に出す（`skill/unpack/app/public/app.js:1439-1484`） | 答えの画面の各カードの末尾に小さなリンクで出す | 右の欄を無くしたため。左の一覧は幅980px以下で横並びになるので置かない |
| 送る文のチャットの行 | チャットごとに1行（「質問」→ 種類：結論） | 答えの画面のカードが2枚以上あり、結論があれば、チャットの行には種類だけを書き、結論のあるトピックごとの行を下に足す | トピックごとの返事を、まとめずにメインへ届けるため |
| 送らないチャットの知らせ | 送る前の確認の画面に、状態が保留のチャットの数だけを、答えの画面から聞いたチャットも合わせて出す。届いたまま開いていない答えも保留として数える（`skill/unpack/app/public/app.js:1191-1192`、`skill/unpack/app/public/app.js:2195-2198`） | 本筋のカードで聞いて、まだ結論の無いチャットの数を出し、チャットの一覧と同じ呼び方（答えを作成中・失敗・答えが届きました・保留など）で内訳を添える。答えの画面から聞いたチャットは数えない | 作成中と失敗のチャットも送る文に入らないのに、数えていなかった。届いたまま開いていない答えは保留として数えていたが、チャットの一覧の呼び方と違った（2026-12-07）。答えの画面から聞いたチャットの結論は、答えの画面のトピックの結論を通してしか送る文に入らず、本筋の一覧でも探せないため数えない。そのため、答えの画面のトピックに結論が付いた後は、その画面で作成中のチャットがあっても知らせない |

答えの画面の結論を導く形には、次の制限がある（2026-12-02 に、このままにすると決めた）。

- 答えの画面からさらに聞いた画面の結論は、1つ上の答えの画面のカードに結論が付くまで、本筋のチャットに届かない。
  - 「解決して戻る」で戻れば、各画面で結論の無いカードにチャットの結論が付くので、本筋まで届く。
  - パンくずで戻ったときは付かない。1つ上の答えの画面のカードで「チャットの結論から下書き」を押せば付けられる。
- 同じカードの2つのチャットが「直してほしい」になったとき、前提の変化の知らせは後から付けた側の分だけを持つ。
  - 後から付けた側を外すと、もう一方が「直してほしい」のままでも知らせは消える。付け直せば戻る。

### 1.5 捨てるもの

| 対象 | 根拠 | 理由 |
| --- | --- | --- |
| `POST /api/draft` | `skill/unpack/app/server.js:422-433` | 画面から呼ばれていない（`app.js` の API 呼び出しは `/api/init`・`/api/ask`・`/api/runsql`・`/api/diff`・`/api/return` だけ）。下書きは `/api/ask` の `conclude` で作っている |
| 偽の claude の「一人称で下書き」の応答 | `dev/mock-claude.js:32-33` | `/api/draft` のためだけの応答 |
| 答えの「詳しく：」での分割 | `skill/unpack/app/public/app.js:993-1016` | 今の指示文（`skill/unpack/app/server.js:134-150`）は「詳しく：」を求めていない。偽の claude だけが出す |
| 使われていない CSS | `style.css` の `.tc-meta .origin`（127行）、`.tc-exams`（203行）、`.ex-head`・`.ex-item`（204-207行）、`.flash`（213-214行）、`.dig-note`（285-286行）、`.msg.user .bubble`（297行）、`.msg.assistant`（303行）、`details.ans-more`（309-317行）、`.msg.thinking`（323-324行） | `app.js` と `index.html` に使う所が無い（2026-12-02 に grep で確認） |
| 付箋の画面の説明 | `docs/architecture.md:18-22`、`docs/architecture.md:59-68`、`docs/architecture.md:86-99`、`docs/architecture.md:104-131`、`CLAUDE.md:3`、`CLAUDE.md:33-34` | 画面に付箋・線・テープ・パン・ズームは無い。文書は書き直しの段で作り直す |
| 付箋の画面向けの検査 | `dev/e2e.js`、`dev/test-figures.js`、`dev/test-overview.js`、`dev/fixtures/sample-stickies.json`、`dev/run-mock.sh:3`、`dev/run-mock.sh:13` | 今のカードの画面では動かない（依頼文）。新しい検査に置き換える（6.3） |
| 同梱ライブラリの置き場 `vendor/` | `skill/unpack/app/public/vendor/` | 束ねたものに置き換える（2.1。未決の点 8.1 による） |

## 2. 新しい構成

### 2.1 ディレクトリ

```text
.claude-plugin/
  marketplace.json          マーケットプレイスの定義（リポジトリの直下がマーケットプレイスの根）
plugin/                     プラグインの根。インストールで写されるのはここだけ
  .claude-plugin/
    plugin.json
  skills/
    unpack/
      SKILL.md
      pr-guide.md
      dist/                 ビルドの成果物。コミットする
        server.mjs          サーバー（依存なし、1ファイル）
        web/
          index.html
          app-<hash>.js     最初に読むもの（Preact・signals・marked・DOMPurify・画面）
          mermaid-<hash>.js など   図とグラフのときだけ読むもの
          style-<hash>.css
          favicon.svg
        THIRD_PARTY_LICENSES.txt
src/
  shared/                   サーバーと画面の取り決め（型と定数）
  server/                   サーバー
  web/                      画面
dev/
  fake-claude.mts           偽の claude（stream-json を話す）
  fixtures/                 本筋の見本（作り話）
test/
  unit/                     node:test の単体
  golden/                   今の実装の出力を写した正解（7.3）
  e2e/                      playwright（fixtures/ に e2e だけの見本）
scripts/
  build.mjs                 esbuild の設定
  dev.mjs                   npm run dev の本体
  check.mjs                 npm run check の本体
  smoke.mjs                 dist/server.mjs の起動の確認（CI の Node 18 のジョブ）
.github/workflows/ci.yaml   CI（6.4）
install.sh                  plugin/skills/unpack を ~/.claude/skills/unpack（CLAUDE_CONFIG_DIR があればその下）へ写す
package.json / tsconfig*.json
```

- プラグインの根を `plugin/` に分ける。
  - インストールでは、プラグインのフォルダがキャッシュに写される（plugin-marketplaces「Test an edit to a plugin」、確認）。
  - リポジトリの直下を根にすると、`src/`・`dev/`・`test/`・`docs/media/demo.gif`（1.4MB）まで写される。
  - `marketplace.json` の `source` は `"./plugin"` にする（plugin-marketplaces「Write relative paths from the marketplace root」、確認）。
- `dist` をスキルのフォルダの中に置く。
  - SKILL.md からは `${CLAUDE_SKILL_DIR}/dist/server.mjs` で指せる。
  - プラグインでもコピーでも、同じ書き方で動く（依頼文が確認済みとした cli-reference と plugins/components）。
- `plugin.json` に `version` を書き、公開のたびに上げる。
  - `version` を書くと、利用者は変えるまでその版に留まる（plugins-reference「version」、確認）。
  - 第三者のマーケットプレイスは既定で自動更新されない（依頼文）。
  - どの版を使っているかを、利用者と作る人の両方が言えるようにする。

### 2.2 入れ方

| 入れ方 | コマンド | 呼び方 |
| --- | --- | --- |
| プラグイン | `/plugin marketplace add aranunara/unpack`、`/plugin install unpack@unpack` | `/unpack:unpack` |
| コピー | `git clone … && bash install.sh` | `/unpack` |
| 開発 | `npm run link`（`plugin/skills/unpack` を `~/.claude/skills/unpack` にリンク） | `/unpack` |

- プラグインで入れると `/unpack:unpack` になる（依頼文が確認済みとした plugins/components「Skills」）。
  - `/unpack` で呼びたい人はコピーで入れる。
  - README の「インストール」に、両方を並べて書く。
- `claude plugin validate .`（claude 2.1.334、2026-12-02）は、README に1行で入れるコマンド `/plugin install unpack --marketplace aranunara/unpack`（2.1.275 以上）を書くよう勧めた（確認）。
- `install.sh` は Node 18 以上の確認を残す（`install.sh:10-18`）。
  - `CLAUDE_CONFIG_DIR` があれば、その下の `skills/unpack` に入れる。
    `npm run link` も同じ。
  - コピー先を消すときは `trash` を使う（このリポジトリの決まり）。
    `trash` が無い環境のため、無ければ退避の名前を付けて `mv` する。
    退避先は `skills/` の外（`<設定のフォルダ>/unpack.bak.<日時>`）にする。
    `skills/` の下に置くと、別のスキルとして読み込まれる（推測）。
- `npm run link` は、既存がリンクなら張り替え、リンクでないフォルダなら止めて知らせる。
  退避のコピーは作らない。

### 2.3 モジュールの分け方

サーバー（`src/server/`）

| モジュール | 受け持つこと |
| --- | --- |
| `main.ts` | 引数の解釈、起動、終了の合図（SIGTERM・SIGINT）での片付け |
| `http.ts` | 経路の振り分け、本文の読み取り（上限5MB）、静的ファイル |
| `guard.ts` | 合言葉・Host・Origin の検査と、返すヘッダ |
| `sessions.ts` | メインのセッションの探索、cwd と権限モードの読み取り、分岐セッションの記録の削除 |
| `claude/proc.ts` | claude の1プロセス。stream-json の読み書き、1ターンの開始と終わり、中断 |
| `claude/threads.ts` | スレッド（分岐セッション）とプロセスの対応、待ち行列、本数の上限、寿命 |
| `claude/settings.ts` | プロセスに渡す `--settings`（拒否の hook）と、hook が使えないときの切り替え |
| `prompts.ts` | 分身に送る文をすべて組み立てる |
| `sql.ts` | SQL の検査 |
| `jobs.ts` | 1回の問い合わせ（ジョブ）の状態と、SSE の配信・つなぎ直しの再送 |
| `git.ts` | 手元の差分・head の有無・リポジトリの根 |

画面（`src/web/`）

| モジュール | 受け持つこと |
| --- | --- |
| `doc/split.ts` | 本筋をトピックに分ける（今の `app.js:141-495` を移す） |
| `doc/terms.ts` | 用語の索引（今の `app.js:1764-1807` を移す） |
| `doc/answer.ts` | 答えを結論の1行・本文・影響に分ける（今の `app.js:995-1017` を移す） |
| `doc/compose.ts` | 送る文を組み立てる（今の `app.js:2133-2167` を移す） |
| `doc/source.ts` | 取得元と GitHub の URL（今の `app.js:1641-1668` を移す） |
| `store/` | 状態・状態を変える関数・保存（2.4） |
| `api.ts` | fetch と EventSource。型は `src/shared/api.ts` から取る |
| `md/` | Markdown の描画と、コード・SQL・図・グラフ・表の部品（5.2） |
| `components/` | 画面の部品（5.1） |

取り決め（`src/shared/`）

- `api.ts` に、API の要求と応答、SSE のイベントの型を置く。
- `limits.ts` に、モデルと思考量の選択肢、文字数の上限などの定数を置く。
- サーバーと画面は、ここだけを共有する。

### 2.4 状態の持ち方

- 議論の状態は1つの signal に変更しない（イミュータブルな）オブジェクトで持つ。
  - `state = signal<State>`
  - `State = { hash, doc, screens: Record<id, Screen>, chats: Record<id, Chat>, currentId, back, prefs, seq }`
  - `Screen` と `Chat` の形は今の `newScreen`・`newTopic`・`newChat`（`skill/unpack/app/public/app.js:503-529`）を引き継ぐ。
    `Chat.sessionId` は `Chat.threadId` に変える（3.4）。
- 状態を変える関数は `store/reduce.ts` に純粋な関数で書く。
  - 形は `(State, Action) => State`。
  - DOM にもサーバーにも触れないので、node:test で確かめられる。
- 部品は `computed` で必要な所だけを読む。
  - 変えていない所は同じ参照のままなので、関係の無い部品は描き直されない。
- 届く途中の答えの文字は `live = signal<Record<jobId, string>>` に分ける。
  - 1秒に何十回も変わるので、議論の状態と混ぜない。
  - 保存もしない。
- 画面だけの状態（選んだ文、引用、開いているモーダル、用語のポップオーバー、チャット欄の開閉）は、それぞれ小さな signal にする。
- 保存
  - `effect` で `state` の変化を拾い、300ミリ秒まとめてから sessionStorage に書く。
  - 鍵は `unpack:v3`（チャットの結論を導く形に変えたときに v2 から上げた）、照合は今と同じく本筋と全体像のハッシュと分け方の版（`skill/unpack/app/public/app.js:608-611`）。
  - チャット欄の開閉だけは今と同じく localStorage に置く。

## 3. Claude との接続

### 3.1 原則

- 分岐セッションの ID を正とし、claude のプロセスはその写しとして扱う。
  - 1つのセッションに、同時に2つのプロセスを付けない。
  - プロセスはいつ止めてもよい。
    次に要るときは `--resume <セッション ID>`（分岐なし）で起こし直す。
  - 起動したあとで変えられないもの（hook の設定、権限モード、モデル、思考量）を変えるときは、止めて起こし直す。
- サーバーの中では分岐セッション1つをスレッドと呼ぶ。
  - 画面にはスレッドの ID だけを渡し、claude のセッション ID は渡さない。
  - 画面から任意のセッションを再開させないためである。

### 3.2 プロセスの種類

聞くプロセス（質問・下書き・作り直し・後ろの書き直し）

```text
claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
  --resume <親のセッション ID、またはこのスレッドのセッション ID> [--fork-session] [--session-id <サーバーが作った UUID>]
  --settings <聞くときの設定>
  --effort <思考量> [--model <モデル>]
```

- `--permission-mode` は渡さない。
  - 今も質問では渡していない（`skill/unpack/app/server.js:377-386`）。
  - メインが `bypassPermissions` でも、承認前に動ける範囲を広げないためである（3.8）。
  - `-p` は、何も指定しないと Manual モードで始まり、承認の要る呼び出しは拒否される（headless「Auto-approve tools」、v2.1.302 以降、確認）。
- 聞くときの設定は実行と編集の道具を拒否する hook を持つ（3.5）。
- `--session-id` は `--fork-session` のときだけ付ける（3.11）。
- 実際に通った引数と、stream-json の入出力の例は `docs/rewrite/stage0-results.md` にある。

実行するプロセス（承認した SQL）

```text
claude -p <SQL を実行させる文> --output-format stream-json --verbose --include-partial-messages
  --resume <このスレッドのセッション ID>
  --settings <実行するときの設定>
  --effort <思考量> [--model <モデル>] [--permission-mode bypassPermissions]
```

- 1ターンだけ動かして終わる。
- 起動の前に、このスレッドの聞くプロセスを止める。
  - 同じセッションに2つのプロセスを付けないためである。
- 実行が終わったプロセスは、次の質問に使わない。
  - 次にこのスレッドで聞くときは、聞くプロセスを `--resume` で起こし直す。
- 実行するときの設定は編集の道具だけを拒否する hook を持つ。

### 3.3 寿命と本数

| 場面 | すること |
| --- | --- |
| 本筋のカードで聞く | 予備のプロセスがあれば、そこへ最初のメッセージを送る。無ければ、本筋のセッションから分岐する新しいプロセスを起動して送る |
| 答えの画面で聞く | 予備のプロセスがあれば、そこへ最初のメッセージを送る。無ければ、その画面のスレッドのセッションから分岐する新しいプロセスを起動して送る。そのスレッドがターンの途中なら、終わるのを待ってから送る（3.4） |
| 同じスレッドへの続き（答えの作り直し、後ろの書き直しの2回目以降） | 生きているプロセスがあれば、そこへ送る。無ければ `--resume`（分岐なし）で起こし直して送る |
| モデルか思考量を変えたあとの続き | 今のプロセスを止め、新しい設定で `--resume` で起こし直す |
| SQL の承認 | 3.2 の実行するプロセスを使う |
| 何もしないまま5分たった | 標準入力を閉じてプロセスを止める（約1秒で終わる。段0の計測） |
| プロセスが6本を超えそう | 何もしていないプロセスのうち、一番長く使っていないものを止める |
| 答えを作っているプロセスが4本ある | 次の問い合わせは待ち行列に入れ、画面に「順番待ち」と出す |
| 結論を送った、またはサーバーが止められた | すべて止め、記録を消す（3.11） |

- 5分はメモリを返すための値である。
  - キャッシュは1時間の種類で書かれる（段0の計測）。
    5分で止めて起こし直しても、1時間のうちならキャッシュは読めるので、費用は増えない（推測。起こし直したプロセスでスレッドのキャッシュを読めることは、実行するプロセスで計測した）。
  - 起こし直しで遅くなるのは、起動の約1.3秒だけである（予熱の有無の差、段0の計測）。
- 6本と4本は、最初の値である。
  - claude の1プロセスの RSS は起動直後で約 250〜280MB、4ターン後で約 340MB だった（段0の計測。小さなセッションでの値）。
    6本で約 1.5〜2GB になる。
  - 値はコードの定数に置き、設定にはしない（`CLAUDE.md:30`「設定を増やさない」）。
  - 大きなセッションでのメモリと本数は、段8で見直す（8.4）。
- 1つのスレッドのターンは1つずつ順に送る。
  - 1つのプロセスは同時に1ターンしか扱えないためである。
- プロセスを止めるときは、止まり終えるのを待たずに次へ進む。
  - 止まり終えるまで約1秒かかり、その分だけ答えが遅れていたためである（`docs/rewrite/wait-results.md`）。
  - 同じセッションで起こし直すとき（続き、モデルの変更、SQL の実行）は、止まり終えてから起動する。
    同じセッションに2つのプロセスを付けないためである（3.2）。
  - 止めている途中のプロセスは本数に数えないので、約1秒のあいだ6本を超えることがある。
  - サーバーを止めるときは、止めている途中のプロセスも待つ。
- 見ている画面の親から分岐した予備のプロセス（予熱）を、1本だけ持つ。
  - 見ている画面はサーバーに届かない（4.1 の API に無い）。
    そこで、最後に新しいスレッドを頼んだときの分岐元とモデル・思考量で予備を持つ（段3c の `claude/threads.ts`）。
    起動したときは、本筋と既定のモデル・思考量で持つ。
  - 予備はメッセージを送るまで費用がかからなかった（段0の計測）。
    待つあいだに `result` は出ず、記録のファイルも作られず、最初のターンの実費は1リクエスト分だけだった。
  - 送ってから最初の文字までは、予熱ありで 977ミリ秒、予熱なしで 2,292ミリ秒だった（段0の計測、各1回）。
  - 予備は 3.3 の本数に数える。
  - 見ている画面が変わったら、前の予備は標準入力を閉じて止め、新しい親から起動し直す。
    起動し直すのは新しいスレッドを頼んだときで、そのターンの終わりを待たない。
    そのスレッドはこの予備を使い、次の予備もすぐ起きる。
    1本目が答えている途中に同じ画面で2本目を聞いても、2本目が予備を使える（`docs/rewrite/wait-results.md`）。
  - 親のスレッドにターンが足されたときも、予備を止めて起動し直す。
    止めるのはターンを始めるときで、起動し直すのはターンが終わってからである。
    予備が親の記録を読むのが起動のときか最初のメッセージのときかは測っていない。
    起動のときに読むなら、作り直さないと足されたターンが予備に入らない（推測）。
  - 予備の記録のファイルは最初のメッセージを送るまで作られない。
    片付け（3.11）は、ファイルが無い ID を飛ばす。

### 3.4 分岐の木との対応

| 画面の操作 | 今（`skill/unpack/app/public/app.js`） | 書き直しの後 |
| --- | --- | --- |
| 本筋のカードで聞く | 本筋から分岐（1173行） | 本筋から分岐した新しいスレッド |
| 答えの画面で聞く | その画面のチャットのセッションから分岐（1173行） | その画面のスレッドから分岐した新しいスレッド |
| 聞き直す | 同じく分岐（1209行） | 同じく分岐。失敗したスレッドは捨てる |
| 答えの作り直し | その画面のセッションに続ける（1471行） | 同じスレッドに続ける |
| 答えの画面で後ろの書き直し | その画面のセッションに続ける（1319-1324行） | 同じスレッドに続ける |
| 本筋で後ろの書き直し | 1回目は本筋から分岐、2回目からそのセッションに続ける（1319-1324行） | 1回目は本筋から分岐した新しいスレッド、2回目からそのスレッドに続ける |
| SQL の実行 | その画面のセッションに続ける（1499行） | 同じスレッドに続ける（実行するプロセス） |

- 木の形は今と同じにする。
  - 答えの画面での質問を、親のスレッドに続けて積む案も考えた。
    速く安くなるが、同じ画面で並べて聞いた質問どうしが互いの文脈を持ってしまう。
    並列に聞く機能とも合わないので、採らない。
- 生きているプロセスのセッションから、別のプロセスで分岐できた（段0の計測）。
  - 親が待機中なら、親の会話をすべて引き継ぎ、親のキャッシュもほぼ読めた。
  - 親がターンの途中でも分岐はできたが、分岐からは親の書き途中の答えが「No response requested.」の1行に見えた。
  - そこで、分岐の前に、親のスレッドがターンの途中でないことを待つ。
    親を止める必要は無い。
    分岐のあとも、親のターンは最後まで終わり、次のターンも正しく答えた。

### 3.5 hook での拒否

聞くときの設定

```json
{"hooks":{"PreToolUse":[{"matcher":"^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$",
  "hooks":[{"type":"command","command":"printf '%s' '<deny の JSON>'","onFailure":"block"}]}]}}
```

- `mcp__.*` は 8.2 の決定で足した。

- deny の JSON は `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"unpack の分身は、承認前に編集もコマンドの実行もできません"}}`。
- `^` と `$` を含む matcher は正規表現として扱われる（hooks の matcher の書き方の表、確認）。
- 実行するときの設定は matcher を `^(Edit|Write|NotebookEdit)$` にする。
- 計測では、この形で Bash が止まり、メインのキャッシュも読めた（$0.23、2リクエスト分）。
- 段0では `mcp__.*` を足した形で、Bash・Edit・Write・Monitor が自前の hook で止まった（計測）。
  - 道具の結果は `PreToolUse:<道具> hook error: <理由>` になり、`tool_result_meta[].refused_by` が `"hook"` になる。
  - キャッシュの読み方は設定を渡さない分岐と同じだった。
  - PowerShell は macOS の道具の一覧に無く、測れなかった。
  - MCP の道具は、外部に実害が出るおそれがあるので呼ばせていない。

hook が動かないときに開いたままにしない仕組み

- hook の失敗は既定では道具をそのまま通す（hooks の非ブロッキングのエラーの説明、確認）。
- `-p` では、検証に通らない設定ファイルは知らせなしに無視される（`claude --help` の `-p` の説明、確認）。
  - `--settings` に渡した JSON も同じ扱いだった（段0の計測）。
    `onFailure` の値を1つ誤らせると、同じ JSON の正しい hook も含めて設定全体が無視され、終了コードも標準エラーも変わらなかった。
  - そのため、`onFailure` を知らない古い claude や設定の書き誤りで、hook が知らせなしに外れる。
- 対策は4つ重ねる。
  - 起動時に `claude --version` を読み、2.1.295 より古ければ `--disallowedTools` の方式に戻す（3.12 の「戻し先」）。
    - `onFailure` がその版からのため（hooks、要約経由で読んだ）。
  - 設定の JSON は `claude/settings.ts` の1か所で作り、単体テストで形を固定する。
    この形の JSON が読み込まれ、hook が実際に動くことは、段0で確かめた（`--include-hook-events` の `hook_response`）。
  - 失敗の余地を減らす。
    - hook の中身はファイルも外のコマンドも読まずに `printf` するだけにする。
  - `onFailure: "block"` を付ける。
    - 失敗したら止める指定である（hooks、v2.1.295 以降。要約経由で読んだので、実装時に原文で確かめる）。
    - 段0では、hook が `exit 1` で終わったときも、コマンドが無いときも、道具は止まった（計測）。
  - hook が読み込まれない設定を、起動時に見つけて切り替える。
    - `disableAllHooks: true` が、ユーザー・プロジェクト・ローカル・管理の設定ファイルのどれかで有効なとき。
    - `allowManagedHooksOnly` が管理の設定にあるとき（hooks `#disable-or-remove-hooks`、確認）。
    - 見つけたら、`--disallowedTools` の方式に戻す（3.12 の「戻し先」）。
      費用は今と同じになるが、拒否は確実に効く。
- 起動ごとに、設定が読み込まれたことを確かめる（8.5 の決定）。
  - `--settings` に、起動ごとの印を出すだけの SessionStart の hook を足し、`--include-hook-events` で印が届いてから最初のメッセージを送る。
  - 段0では、メッセージを送る前に印が届き、設定を誤らせたときは届かなかった（計測）。
  - 実行するプロセスは文を引数で渡すので、印を待ってから送れない。
    印より先に `system/init` か答えが届いたら、そのプロセスを止め、`--disallowedTools Edit Write NotebookEdit` でやり直す。
    `-p <文>` の起動でも印が `system/init` より先に届くかは測っていない（推測）。
- 設定ファイルの置き場（2026-12-02 取得、版の表示はページに無い）
  - ユーザーは `CLAUDE_CONFIG_DIR`（無ければ `~/.claude`）の `settings.json`、プロジェクトは `.claude/settings.json` と `.claude/settings.local.json` である（settings「Settings files and who they affect」）。
  - 管理の設定は macOS が `/Library/Application Support/ClaudeCode/`、Linux が `/etc/claude-code/` の `managed-settings.json` と `managed-settings.d/*.json` である（managed-settings「Deploy a managed settings file」「Where each mechanism stores the policy」）。
  - `disableAllHooks` は優先度の高い設定の値を採る（hooks「Disable or remove hooks」）。
  - `.claude/settings.local.json` は、git の中では根に置かれることがある（settings「Where Claude Code keeps the local file in a git repository」）。
    段3c は `spawnCwd` の下だけを見る。
    見落としは起動ごとの印で見つける。
- `--settings` で `disableAllHooks: false` を渡して上書きする案は採らない。
  - 使う人が止めた自分の hook まで、分身の中で動き出すためである。
- 残存リスク
  - サーバーから配られる管理の設定は、ファイルとして読めないので見つけられない（推測）。
  - ただし `-p` の Manual モードでは、使う人が許可していないコマンドは承認を求められて拒否される。
    すり抜けるのは、使う人が許可の一覧に入れたコマンドだけである。
  - 管理の設定もチームのログインも無い環境では、入れた mod が hook で止めた呼び出しを承認できる（permissions「Precedence among rules, hooks, and mods」、確認）。
    README の「注意」に書く。
  - 信頼していないフォルダでは、プロジェクトの許可の設定が読まれない。
    そのため、承認した SQL も sqlite3 が止まる。
    信頼済みのフォルダでは実行できる（段8の項目7。信頼なしの1回目で止まり、`--trust` の4回目で成功した。`docs/rewrite/stage8-results.md` の「SQL の承認と実行」）。

### 3.6 指示をメッセージに入れる形

- 再開した会話では、`--append-system-prompt` が効かない。
  - 計測で、合言葉のテストに NONE と答えた。
  - cli-reference「System prompt flags in resumed conversations」にも、最初に記録したシステムプロンプトを使うとある（依頼文が確認済みとした）。
  - `--system-prompt-snapshot off` なら効くが、キャッシュが外れて $1.73 かかった。
- そこで、本筋から分岐する最初のメッセージの本文の先頭に、指示を入れる。

```text
<unpack-instructions>
（今の SYSTEM_APPEND の中身。skill/unpack/app/server.js:134-150）
</unpack-instructions>

（今の ACTION_PROMPTS で作る質問の文。skill/unpack/app/server.js:152-173）
```

- 答えの画面のスレッドから分岐するときと、同じスレッドに続けるときは入れない。
  - 指示はもう会話の中にあるためである。
  - 起こし直した（`--resume`）プロセスでも同じである。
- 指示の文は、今の「コマンドの実行は、ユーザーが承認した SQL を実行するときだけ」を残す（`docs/architecture.md:80` に、「実行しない」と書くと承認後も実行されなかったとある）。
- 文の組み立ては、すべてサーバーの `prompts.ts` で行う。
  - 今は作り直しと後ろの書き直しと下書きの文を、画面が組み立てている（`skill/unpack/app/public/app.js:1298-1318`、`skill/unpack/app/public/app.js:1414`、`skill/unpack/app/public/app.js:1471`）。
  - 画面は種類と材料（題・番号・結論・後ろの本文）だけを送る。
  - 偽の claude の判定語も `prompts.ts` の定数から取り、指示文と判定語がずれないようにする（`CLAUDE.md:40` の決まりを道具で守る）。

### 3.7 SQL の実行

1. 画面が `POST /api/threads/:id/sql` に SQL を送る。
2. サーバーが `sql.ts` で検査する。
   通らなければ、claude を呼ばずに断る（今と同じ。`skill/unpack/app/server.js:390-393`）。
3. そのスレッドの聞くプロセスがあれば止める。
   ターンの途中なら、終わるまで待つ。
4. 実行するプロセスを起動する（3.2）。
   送る文は今と同じ（`skill/unpack/app/server.js:395-407`）。
   道具も接続先も指定しない。
5. 結果はほかの答えと同じく SSE で流す。
6. 終わったら、実行するプロセスは捨てる。

- 承認の前後で許す道具を変えるために、プロセスを分ける。
  - 1つのプロセスの中で hook の設定や権限モードは変えられない（3.1）。
  - ファイルの中身で hook の答えを切り替える案も考えた。
    hook がファイルを読むぶん失敗の余地が増え、`bypassPermissions` も途中で付けられないので、採らない。
- 承認の前後で設定が違っても、スレッドのキャッシュを読めた（段0の計測）。
  - hook の設定が違い、`--permission-mode bypassPermissions` を付けた実行するプロセスの最初のリクエストは、スレッドの直前のターンが書いた分（48,946 トークン）をすべて読んだ。

### 3.8 メインが bypassPermissions のとき

- 判定は今と同じく、メインのセッションの記録の `permissionMode` で行う（`skill/unpack/app/server.js:66-84`）。
- 聞くプロセスには付けない（3.2）。
- 実行するプロセスにだけ `--permission-mode bypassPermissions` を付ける。
- 答えの中の SQL を、承認を挟まずに実行するのは今と同じ（`skill/unpack/app/public/app.js:1194-1195`）。
- 実行するプロセスでも、編集の道具を hook で拒否する。
  - `bypassPermissions` でも、JSON の deny の hook で Edit は止まった（段0の計測）。
    - permissions の文書には、exit code 2 で止める hook は許可の規則より前に止めるとある（「Precedence among rules, hooks, and mods」、確認）。
      JSON の deny については書いていないが、実機では効いた。
  - 同じプロセスで、hook の対象外の Bash は承認なしに実行された（`echo` で確かめた）。
  - `--disallowedTools` に戻す必要は無い。

### 3.9 タイムアウトと中断

- 1ターンの上限は `UNPACK_TIMEOUT_SEC`（既定300秒）のまま。
- 中断とタイムアウトは同じ手順で止める。
  1. 標準入力に制御メッセージ `{"type":"control_request","request_id":"<ID>","request":{"subtype":"interrupt"}}` を書く。
     - 段0では、約2ミリ秒で `control_response` の `success` が届き、続けて `result`（`subtype` は `error_during_execution`、`terminal_reason` は `aborted_streaming`）が届いた。
       プロセスは残り、次のメッセージにも正しく答えた（計測）。
     - 形は文書で確かめられなかった（headless のページに形の記載が無い）。
       版が変わって効かなくなっても、2に進むので止められる。
     - 実行するプロセスは標準入力から読まないので、1を飛ばして2から始める。
  2. 3秒たっても `result` が届かなければ SIGINT を送る。
     - SIGINT はそのターンを終わらせ、SIGTERM は終わらせずに止める（headless「Stop a run with SIGTERM」、確認）。
     - 段0では、SIGINT で `result` が約20ミリ秒後に届き、その約1秒後にプロセスが終わった（計測）。
       SIGINT ではプロセスは残らない。
  3. さらに3秒で SIGTERM、さらに3秒で SIGKILL を送る。
  4. ジョブを「中断」か「時間切れ」にして、画面に知らせる。
  5. 1で止まったプロセスはそのまま次の質問に使う。
     2以降で止めたプロセスは捨て、次に要るときは `--resume` で起こし直す。
     - SIGINT で止めたセッションは `--resume` で起こし直せ、書き途中の答えも途中まで記録に残っていた（計測）。

### 3.10 費用の表示

- `result` の `total_cost_usd` はその会話の累計である（headless「Pipe data through Claude」と「Stream responses」、確認）。
  - 計測でも、1プロセスの1問目が 0.1765、2問目が 0.2619 だった。
- 答えごとの費用は `result` の `model_usage_since_last_result` の各モデルの `costUSD` を足して出す。
  - 直前の `result` からの分だけが入っている（段0の計測）。
  - 累計の差は使わない。
    新しいプロセスの最初の累計に、親の累計が入るときと入らないときがあるためである（段0の計測）。
    - 親のプロセスが終わった後の分岐と、分岐なしの `--resume` では、前の累計が入った。
    - 親のプロセスが生きているあいだの分岐では、入らなかった。
- 画面には2か所に出す。
  - チャットの一覧の各行に、その答えの費用。
  - 送る前の確認の画面に、このアプリで使った合計。
    いつも見えている所には出さない（2026-12-03 の依頼。いつも見ている必要はないため）。
- どちらにも「目安」と添える。
  - 文書でも、クライアント側の見積もりで請求額とずれることがあるとされている（headless「Pipe data through Claude」、確認）。
- `--max-budget-usd` で上限を付ける案は採らない。
  - 値を決める設定が要り、「設定を増やさない」（`CLAUDE.md:30`）に反するためである。

### 3.11 分岐セッションの記録の削除

- 分岐のセッション ID は、起動前にサーバーが UUID を作り、`--resume <親> --fork-session --session-id <UUID>` で渡す。
  - 段0では、`system/init`・`result` の `session_id` と記録のファイル名が、渡した UUID と一致した（計測）。
  - 起動する前に ID が決まるので、中断や時間切れで `result` が来なくても、起動に失敗しても、消す対象に入れられる。
  - `system/init` にも `session_id` は入るが、stream-json の入力ではメッセージを送った後に届く（計測）。
    ターンごとに届き、1つのプロセスの中では同じ ID だった。
  - 分岐なしの `--resume` で起こし直すときは、ID は変わらない。
- 取った ID はメモリと `<DIR>/sessions.txt` の両方に書く。
  - `sessions.txt` は、サーバーが異常終了したときに片付けで読む。
  - 置き場は使い捨ての作業フォルダなので、片付けで一緒に消える。
- 消すのは、今と同じく `~/.claude/projects/<cwd のスラッグ>/<ID>.jsonl` とフォルダ `<ID>/`（`skill/unpack/app/server.js:124-131`）。
  - 記録のファイルは最初のメッセージを送るまで作られない（段0の計測）。
    予備のプロセスなど、送らずに止めた ID のファイルは無いので飛ばす。
  - メインの ID と、UUID の形でない ID は消さない（今と同じ）。
- 消す時期
  - 結論を送ったとき（今と同じ）。
  - サーバーが SIGTERM か SIGINT を受けたとき（新しく足す）。
  - SKILL.md の片付けで `node "${CLAUDE_SKILL_DIR}/dist/server.mjs" --cleanup "<DIR>"` を呼んだとき（新しく足す）。
    - 動いているサーバーがあれば、`server.pid` に SIGTERM を送って片付けを任せる。
    - 動いていなければ、`sessions.txt` を読んで自分で消す。
- 消す前に、すべてのプロセスを止め終える。
  - 動いているプロセスが、消したあとに記録を書き戻さないようにするためである。
- `--no-session-persistence` は使わない。
  - 記録が無いと、そのセッションから分岐も再開もできないためである（`claude --help`）。

### 3.12 退けた案と戻し先

| 案 | 採らない理由 |
| --- | --- |
| メインの会話を読まない分身 | 計測で高かった（依頼文）。決まっていること |
| Agent SDK を使う | 実行時の依存になる。決まっていること |
| ファイルで hook の答えを切り替え、1つのプロセスで承認の前後を扱う | 3.7 |
| `--system-prompt-snapshot off` で指示を渡す | キャッシュが外れる（$1.73） |

- 戻し先
  - hook が使えない環境（3.5）では、聞くプロセスを1回ずつ起動する今の方式に戻す。
    - `--disallowedTools Edit Write NotebookEdit Bash PowerShell Monitor` を付ける。
    - 指示は本文に入れる（3.6）ので、効かない問題は戻らない。
  - プロセスの扱いは `claude/proc.ts` の1つの型にまとめ、常駐と1回ずつの2つの実装を持つ。
    同じ単体テストを両方に通す。
  - `--disallowedTools` は MCP の道具を名前で指せないので、戻し先では MCP の道具は止まらない（8.2 の決定が効かない）。
    README の「注意」に書く（段7）。

## 4. サーバーと画面の間

### 4.1 API

| API | 要求 | 応答 |
| --- | --- | --- |
| `GET /api/init` | なし | 本筋・題・プロジェクト名・セッションの有無・`autoRun`・`overview`・リポジトリの根・`headOnRemote`・モデルと思考量の選択肢 |
| `GET /api/events?t=<合言葉>` | `Last-Event-ID` | SSE（4.2） |
| `POST /api/threads` | `{ from: スレッド ID か null（本筋）, prompt, model, effort }` | `{ threadId, jobId }` |
| `POST /api/threads/:id/turns` | `{ prompt, model, effort }` | `{ jobId }` |
| `POST /api/threads/:id/sql` | `{ sql, model, effort }` | `{ jobId }`、または検査で断った理由 |
| `POST /api/jobs/:id/cancel` | なし | `{ ok }` |
| `POST /api/jobs/:id/ack` | なし | `{ ok }`。画面が受け取ったので、サーバーのメモリから消してよい |
| `GET /api/diff` | `file`・`base`・`head`・`pr`・`repo` | 今と同じ（`skill/unpack/app/server.js:294-313`） |
| `POST /api/return` | `{ text }` | `{ ok }`。そのあと片付けて終了する |

- `prompt` は、文ではなく種類と材料で送る。
  - `{ kind: 'ask', action, anchor, question }`
  - `{ kind: 'regen', instruction }`
  - `{ kind: 'rework', scope: 'root' | 'answer', title, index, total, conclusion, later: [{ title, body }] }`
  - 文字数の上限（対象4000字、後ろの本文8000字など。今は `skill/unpack/app/public/app.js:1114`、`skill/unpack/app/public/app.js:1311`）は、サーバーでも切る。
- 型は `src/shared/api.ts` に置き、サーバーと画面の両方が読む。
- 問い合わせの API はすぐに `jobId` を返し、答えは SSE で届ける。
  - 1つの答えを1つの HTTP の応答で流す形も考えた。
    読み込み直しで受け取り直せないので、採らない。

### 4.2 SSE

| イベント | 中身 |
| --- | --- |
| `hello` | 接続したときに1回。サーバーの起動 ID と、受け取り済み（`ack`）になっていないジョブの一覧（終わったものを含む） |
| `queued` | ジョブが待ち行列に入った |
| `started` | claude にメッセージを送った |
| `delta` | 届いた文字の断片。50ミリ秒ごとにまとめる |
| `done` | 答えの全文、この答えの費用、合計の費用、使ったモデルと思考量 |
| `failed` | 理由（起動できない・claude のエラー・時間切れ・中断・SQL の検査）と、その文。claude が使った分があるときは、この失敗したターンの費用と合計の費用（任意。`FailedEvent` の `costUsd` と `totalCostUsd`。claude を呼ばずに終わったときは無い） |

- 各イベントに通し番号の `id:` を付ける。
- サーバーは受け取り済み（`ack`）になるまで、ジョブのイベントをメモリに持つ。
  - つなぎ直したときは、`Last-Event-ID` より後ろを送り直す。
  - 持つのはメモリだけで、ファイルには書かない（`CLAUDE.md:33`「ログは残さない」）。
  - 30分たっても受け取られないジョブは捨てる。
- 画面は読み込み直しても sessionStorage に残ったジョブの ID で受け取り直す。
  - `hello` の一覧に無いジョブだけを、今と同じく失敗として扱う。
- `stream-json` の読み取り
  - `type == "stream_event"` かつ `event.delta.type == "text_delta"` の `event.delta.text` を、`delta` として流す（計測）。
  - `type == "result"` で1ターンが終わる。
    `is_error` が真なら `failed` にする。
  - `result` のあとにも別のターンを始めるメッセージが来ることがある（headless「Stream responses」、確認）。
    1ターンの終わりは送ったメッセージに対する最初の `result` で決める。

### 4.3 守り

- 合言葉・Host・Origin の検査は今の `denyReason`（`skill/unpack/app/server.js:333-342`）をそのまま移す。
  - EventSource はヘッダを付けられないので、SSE だけ `?t=` で受ける。
    今も `?t=` を受け付けている（`skill/unpack/app/server.js:338`）。
  - 長さを先に比べてから、定数時間で比べる（今と同じ）。
- 返すヘッダを足す。
  - `Referrer-Policy: no-referrer`
    - URL に合言葉が入るので、外へのリンクで漏らさない。
      今はリンクごとに `rel="noreferrer"` を付けている（`skill/unpack/app/public/app.js:1687`）。
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: no-store`（今と同じ）
- Content-Security-Policy は、段4で入れるかを決める。
  - vega は式を評価するために `unsafe-eval` が要るかもしれない（推測）。
- 静的ファイルは `dist/web` の外を返さない（今の `skill/unpack/app/server.js:446-449` と同じ検査）。

## 5. 画面

### 5.1 部品

```text
App
├─ Rail            一覧の上の題（本筋）かパンくず（答えの画面）、トピックの一覧（節の名前、状態の印、結論）と、一覧の最後に置く画面を終える操作（本筋は「結論を Claude に送る」、答えの画面は「解決して戻る」）
├─ Reader
│  └─ Card         番号・節・ファイルのボタン・戻るボタン・題・要点・補足・前提の知らせ・本文・カードの結論・前後（最後のカードの「次」の位置に、本筋は「結論を Claude に送る」、答えの画面は「解決して戻る」）
│     ├─ Regen     答えの画面の各カードの末尾。作り直しの小さなリンク（本筋への影響は最初のカードの上に出す）
│     ├─ Flags     前提の変化と、後ろの書き直し
│     ├─ Markdown  本文（5.2）
│     │  └─ Diagram  ```mermaid の図（5.3）。GraphView か MermaidView で描き、どちらも FigFrame に入れる
│     └─ Verdict   結論の種類と1行
├─ TalkFab         チャット欄を閉じている間だけ右下に浮かせる開くボタン。考え中の数を添える
├─ Talk
│  ├─ QuickAsk     トピック全体に聞くボタン
│  ├─ ChatList     チャットの一覧（状態・結論・費用・中断）と、解決して戻った先の「結論を返しました」
│  └─ Composer     引用・質問欄・モデルと思考量
├─ SelectionMenu
├─ XrefPopover
├─ DiffModal
├─ SubmitModal
└─ Done
```

- 部品は `computed` で状態の必要な所だけを読む（2.4）。
- 状態を変えるのは `store/` の関数だけにする。
- 文言は今のものを引き継ぐ。

### 5.2 Markdown の描画

- marked の字句解析で、本文をブロックに分ける。
  - コードのブロックは Preact の部品にする。
    - `mermaid` は `Diagram`、`vega-lite` は `Chart`、`sql` は `SqlBox`、`json` の `{columns, rows}` は `ResultTable`、それ以外は `CodeBlock`。
  - それ以外の続きのブロックはまとめて HTML にし、DOMPurify を通して入れる。
    - この部分は、Preact が中を描き直さない領域として扱う。
    - 用語のリンク・行参照のリンク・蛍光ペンは、今と同じく描いたあとに DOM を書き換える（今の `linkTerms`・`linkLineRefs`・`highlightText`）。
- コードの行番号と色は、`CodeBlock` が行ごとの要素として描く。
  - コードを引用した質問の蛍光ペンは、行番号の範囲を props で受けて描く。
    Preact が描いた要素を外から書き換えないためである。
- 行参照のリンクはカードごとにコードのブロックの行番号を集めて引く。
  - 押すと、行の範囲を signal に入れ、`CodeBlock` が色を付けて表示位置を動かす。
- marked は束ねるときに今の版（12.0.2、`docs/architecture.md:38`）から上げる。
  - 13 以降はレンダラーの関数の引数がトークンになる（推測）。
    `~~~~言語 ファイル:行` の見出しの処理（`skill/unpack/app/public/app.js:75-88`）は、上げた版に合わせて書き直す。
  - 文の終わりの改行（`keepSentenceBreaks`）と `==…==` は、そのまま移す。

### 5.3 図とグラフ

読み込み

- 図とグラフのライブラリは、8.1 のとおり開発の依存として束ね、最初に描くときに `import()` で読む。
  - 図（`Diagram`）は `import('mermaid')` で読む。
    自前の描画で使う elkjs も最初に要るときに読む。
  - `Chart` は `import('vega-embed')` で読む。
    SQL の結果を `data.values` に差し込む処理は、今と同じ（`skill/unpack/app/public/app.js:1985-1997`）。
- esbuild の `splitting` で、別のファイルに分ける。
  - elkjs は mermaid の依存にもあり、`dist` では mermaid と同じ1つのファイルを使う。
    2026-12-02 の `npm run build` で確かめた。
- 読み込み中は「図を読み込んでいます」と出す。
- ファイルはすべて `dist/web` から読み、CDN は使わない。

図の描き方の振り分け

- ```` ```mermaid ```` の図は次の2つのどちらかで描く（`src/web/md/figure/graph.ts` の `choose`）。
  - 自前の描画（`GraphView`）
    - 対象は flowchart のうち、次の記法だけで書かれた図である。
      - ノードの形は四角・角丸・ひし形
      - 辺は矢印の実線と点線。ラベルを付けてよい
      - subgraph。入れ子と、中の `direction` を含む
      - ラベルの中のタグは `<br>` だけ
    - mermaid が解析したノードと辺を、elkjs で並べ、Preact で描く。
  - mermaid の描画（`MermaidView`）
    - 上に当てはまらない図はすべて、mermaid の SVG で描く。
    - 例は、シーケンス図など flowchart 以外の図、上に無い形・矢印・線、`style`・`classDef`・`class`・`linkStyle`、先頭の設定（frontmatter と `%%{init}%%`）である。
- 自前で描けない記法が1つでもあれば、図の全体を mermaid で描く。
  - 記法の一部を落として自前で描くことはしない。
    落とすと、図の意味が変わりうるためである。
  - 自前で描かなかった理由は図の箱の `data-fig-reason` に出す。
- mermaid の解析結果は、`registerLayoutLoaders` で登録したレイアウトが受け取る LayoutData から取る（`src/web/md/figure/mermaid.ts`）。
  - `registerLayoutLoaders` は公開の API だが、解析結果を取り出すのは想定された使い方ではない。
  - そのため、知らない項目・想定外の形・例外は、すべて mermaid の描画に切り替える。
    単体テストで確かめる（6.3）。
  - 写し方を確かめた mermaid の版は 12.4.1 である（`graph.ts` の `CHECKED_MERMAID`）。
    - 入っている mermaid の版が違うと、単体テストが落ちる。
    - 版を上げるときは、記録した LayoutData（`test/unit/web/fixtures/layoutdata-12.4.1.json`）を取り直し、写し方を確かめ直す。
  - 自前の配置に失敗したときも、mermaid の描画に切り替える。

どちらで描いても同じ振る舞い

- 同じ枠（`src/web/md/figure/Frame.tsx` の `FigFrame`）に入れる。
  - 枠では、拡大・縮小（ボタンと、Ctrl か ⌘ を押しながらのホイール）、ドラッグでの移動、全画面（Esc で閉じる）、「全体」と「幅」の切り替えができる。
  - カードの中では、文字が 15px の8割（12px）を下回るほどには縮めない。
    収まらない分は枠の中で動かして読む。
  - 右下のつまみをドラッグすると、図の高さと幅を広げられる。
    - 幅を広げるときは、図だけをカードの外にはみ出させず、カードごと広げる。
      カードが読む欄いっぱいになったら止まる。
    - ダブルクリックで元の大きさに戻る。
    - 全画面のときはつまみを出さない。
- 横に溢れる flowchart は縦に並べ直す。
  - 枠に「幅に合わせて縦に並べています」と出す。
  - mermaid の描画では、先頭行の `LR`・`RL` を `TD` に替えて描き直し、幅が狭くなったときだけ採る。
- ノードを押すと、「図の「ラベル」」を引用にして、質問欄に入れる。
  - 引用の種類は `figure` とする（`src/web/store/types.ts` の `QuoteFrom`）。
    本文の文ではないので、本文の蛍光ペンの対象にしない。
  - 図の中の文字を選んで聞いたときも、引用の種類は `figure` になる。
  - 文字を選んだあとのクリックは聞く操作にしない。
  - シーケンス図では登場人物と矢印の文を押せる。
- ノードにポインターを乗せると、つながる辺とノードを強調し、ほかを薄くする。
- 自前の描画では入れ子のグループをたためる。
  - たたむと、中への辺はグループにつなぎ直す。
- mermaid の見た目は `theme: 'base'` の変数で画面の紙とインクの色に合わせる。
  - 文字は 15px にする。
  - `useMaxWidth` は切り、大きさは枠が決める。
- 図の見本は `dev/fixtures/sample-diagrams.md` にある。
  - 自前の描画で描く図と、mermaid の描画で描く図の両方を含む。

安全

- mermaid の `securityLevel` は `'strict'` のままにする。
- 自前の描画のラベルは、DOMPurify で `<br>` 以外を落としてから、文字のノードとして入れる（`src/web/md/sanitize.ts` の `labelText`）。
  - HTML としては解釈しない。

採った案と選ばなかった案（2026-12-02 に人間が決めた）

- 採った案は、mermaid の描画を直したうえで、描ける flowchart だけを自前の描画に回す案である。
  - 読みやすさを上げられる図は自前で描き、ほかの記法も mermaid で描けるまま残せる。
- 選ばなかった案
  - mermaid の描画を直すだけ
    - 入れ子のグループをたためず、並べ方も mermaid に任せるしかない。
  - 自前の描画に全面移行
    - mermaid の図の種類は多く、`dist` には図の種類ごとのファイルが30を超える。
      自前で描き切れない。
    - 描けない記法を落とすと、図の意味が変わる。
  - React Flow（`@xyflow/react`）で描く
    - 試作の計測では、読み込む量が今より約265KB増えた。
    - Preact で動かすには `preact/compat` の別名の設定が要る。
    - 既定で帰属表示が出る（https://reactflow.dev/learn/troubleshooting/remove-attribution の「Can I remove the attribution?」、2026-12-02 に取得）。
    - ノードを動かして編集する機能は読むための図には要らない。
  - three.js で描く
    - 試作の計測では、読み込む量が今より約564KB増えた。
    - 奥行きを付けても、flowchart で読み取れることは増えない。
    - 3D の中の文字は選べなかった。
      CSS3DRenderer が要素に `userSelect = 'none'` を付けるためである（three 0.187.0 の `CSS3DRenderer.js:50`）。

答えの指示（2026-12-02 に AI が決めた）

- 答えの指示（`src/server/prompts.ts`）と `SKILL.md` には、自前で描ける記法を勧める文を足さない。
  - mermaid の描画でも、同じ枠と操作で読めるためである。
  - 足すと、データベースを表す円柱の形のように、意味のある記法を Claude が避けるおそれがある。

### 5.4 届く途中の答えの表示

- 答えの画面を見ているときは、届いた文字をそのまま1枚のカードに出す。
  - 100ミリ秒ごとに描き直す。
  - 図・グラフ・SQL の箱は閉じたコードのブロックだけを描く。
- `done` が届いたら、今と同じくトピックに分けて画面を作り直す（`skill/unpack/app/public/app.js:1214-1234`）。
- 見ていないときは、一覧に「答えを作成中」と出すだけにする（今と同じ）。
- 生成中のチャットの行に「止める」を出す（3.9）。

### 5.5 キー操作

| キー | すること |
| --- | --- |
| `j` / `k` | 次・前のカード |
| `/` | 質問欄へ |
| ⌘/Ctrl + Enter | 質問を送る |
| Enter | 結論の1行を確定する |
| Esc | メニュー・ポップオーバー・モーダルを閉じる |

- 今と同じ（`skill/unpack/app/public/app.js:2078-2126`）。
- 入力欄の中と、IME の変換中は反応しない（今と同じ）。
- 「解決して戻る」にはキーを割り当てない。
  - 1回で複数のトピックの結論を変えるので、ボタンだけで行う。
  - ⌘/Ctrl + Enter は質問を送るキーで、入力欄の外で別の意味を持たせると取り違える。

### 5.6 保存

- 2.4 のとおり。
- 保存するのは議論の状態と、受け取り済みにしていないジョブの ID だけ。
  - 届く途中の文字は保存しない。
    受け取り直すときは、サーバーが最初から送り直す。

## 6. 開発の DX

### 6.1 コマンド

| コマンド | すること |
| --- | --- |
| `npm ci` | 開発の依存を入れる |
| `npm run dev` | 画面とサーバーを監視して束ね直し、偽の claude でサーバーを起動する。束ね直したら画面を読み込み直す |
| `npm run dev -- --fixture dev/fixtures/sample-figures.md` | 本筋の見本を替えて起動する |
| `npm run build` | `plugin/skills/unpack/dist` を作る |
| `npm run typecheck` | `tsc --noEmit`（サーバー・画面・e2e で設定を分ける） |
| `npm test` | node:test の単体 |
| `npm run e2e` | playwright（サーバーは偽の claude で自動で起動する） |
| `npm run check` | typecheck・単体・build・dist の差分なし・`claude plugin validate .`・`claude plugin validate plugin` をまとめて実行する。claude が無いときと `-- --no-validate` のときは、validate を飛ばして知らせる |
| `npm run link` | 開発中のスキルを `~/.claude/skills/unpack` にリンクする |
| `npm run pr-demo` | PR の見本のリポジトリを作る（今の `dev/make-pr-demo.sh` を残す） |

- 開発に使う Node は 22.18 以上にする。
  - `.ts` の単体を、型を外す機能でそのまま `node --test` に渡すためである（推測：22.18 で既定で有効になった。実装の段1で確かめる）。
  - TypeScript の設定に `erasableSyntaxOnly` を付け、型を外すだけで動く書き方に限る。
- 使う人の実行に要るのは Node 18 以上だけ（決まっていること）。
  - esbuild の `target` を `node18` と、Node 18 と同じ頃のブラウザにする。

### 6.2 偽の claude

- `dev/fake-claude.mts` を作り直し、stream-json を話す。
  - 環境変数は、ファイルの先頭のコメントにある。
  - `--input-format stream-json` なら標準入力を1行ずつ読み、1ターンごとに答える。
  - `-p <文>` なら1ターンだけ答えて終わる。
  - `system/init`（`session_id` 入り）、文字を数回に分けた `stream_event`、`result`（累計の費用）の順に出す。
- 答えは `src/server/prompts.ts` の判定語から選ぶ。
  - 今の応答（`dev/mock-claude.js:10-80`）を引き継ぐ。
- 確かめたいことのために、次を持つ。
  - 受け取った引数と標準入力を、環境変数で指定したファイルに書く（今の `dev/test-sql.js:20-39` と同じ考え方）。
  - `--settings` の hook を読み、道具の名前を渡して実行し、止まったかを記録する。
    本物の claude を呼ばずに、拒否の配線を確かめられる。
  - 待ち時間、途中での失敗、SIGINT での中断を、環境変数で起こせる。

### 6.3 テスト

| 種類 | 対象 | 道具 |
| --- | --- | --- |
| 単体 | トピックの分割・用語・答えの分割・送る文の組み立て・取得元 | node:test。7.3 の正解と比べる |
| 単体 | 状態を変える関数 | node:test |
| 単体 | 図の描き方の振り分け（解析結果の写し方、描けない記法の理由、例外と想定外の形での切り替え、mermaid の版） | node:test。記録した LayoutData（`test/unit/web/fixtures/layoutdata-12.4.1.json`）と比べる |
| 単体 | SQL の検査、指示文の組み立て、hook の設定 | node:test。今の `dev/test-sql.js` の確かめ方を移す |
| 単体 | プロセス・スレッド・待ち行列・本数の上限・中断・記録の削除 | node:test と偽の claude |
| 結合 | HTTP・合言葉・Host・Origin・SSE のつなぎ直し | node:test でサーバーを起動する。Host は生の HTTP で送る（今の `dev/test-sql.js` と同じ） |
| e2e | 画面の操作の一通り | playwright。サーバーは偽の claude で、テストごとに起動する |
| 起動の確認 | Node 18 で `dist/server.mjs` が動くこと | `scripts/smoke.mjs`。CI の Node 18 のジョブで動かす |

e2e で通す操作

- 開く、j・k で移る、用語のリンクを押して戻る。
- 文を選んで聞く、続けて3問聞く、届いた知らせから開く、届く途中の文字が出る。
- 答えの画面のカードに付けた結論が本筋のチャットと送る文に届くこと、結論を外すと前提の知らせが消えて保留に戻ること、聞き直し、中断。
- 「解決して戻る」で、結論の無いトピックが「分かった」になり、付けた「直してほしい」が残って元の画面へ戻ること。
- 「直してほしい」から後ろの書き直し、答えの作り直しの2回押し。
- SQL の承認と実行、表とグラフ、グラフの点からの質問。
- 手元の差分を開く、全体像のカード、補足の枠、節の名前。
- 読み込み直しで、生成中の答えを受け取り直す。
- 送る、何も返さず閉じる、`return.md` が書かれる、分岐セッションの記録が消える。
- 図の描き方の振り分け、枠の操作（拡大・幅・全画面と Esc）、ノードを押して聞く、隣接の強調、グループをたたむ（見本は `dev/fixtures/sample-diagrams.md`）。
- 答えの図は届く途中では閉じるまで描かず、届いたら描いてノードを押して聞ける。

### 6.4 CI

- GitHub Actions を置く。
  - 公開しているリポジトリで、作る人が何人になっても同じ確かめ方を通すためである。
- ジョブ（`.github/workflows/ci.yaml`）
  - Node 22 で `npm ci`、`npm run check -- --no-validate`、`npm run e2e`（Chromium だけ）。
  - Node 18 で、`dist/server.mjs` を偽の claude で起動し、`/api/init` が返ることと、1問聞いて答えが届くことを確かめる（`scripts/smoke.mjs`）。
    - 偽の claude は `.mts` で、Node 18 は型を外せないので、偽の claude だけを Node 22 で動かす。
    - Node 18 のジョブは `npm ci` をしない。`devEngines` が Node 22.18 以上を求めるうえ、使う人もコミットした `dist` だけを動かすためである。
- `dist` がソースと合っているかは、`npm run check` が `npm run build` の前後で `dist` の中身を比べて見る。
  - CI はチェックアウトしたままの作業ツリーで動くので、コミットした `dist` がソースと合っているかを見ることになる。
  - 手元では、ソースを変えてまだコミットしていなくても、束ね直した `dist` が合っていれば通る。
- `claude plugin validate` を CI で動かすには、claude の CLI を入れる必要がある。
  - ログインなしで動くかを確かめていないので、手元の `npm run check` だけで行う（推測）。

## 7. 移行の手順

### 7.1 段0：実機での測定（2026-12-02 に AI が実行した）

本物の claude を使うので、費用がかかる。
8.3 の決定で、AI が上限 $15 で行った。
詳しい数字と、実際に通った起動の引数・stream-json の入出力の例は `docs/rewrite/stage0-results.md` にある。

| 確かめること | 決まらないと変わる所 | 結果が「否」のときの戻し先 | 結果 | 採る形 |
| --- | --- | --- | --- | --- |
| 聞くプロセスの hook の拒否で、ファイルの編集とコマンドが止まる（Bash 以外に Edit・PowerShell・Monitor も） | 3.5 | 道具の一覧を直す | Bash・Edit・Write・Monitor は自前の hook で止まった。PowerShell は macOS の道具の一覧に無く、未測定（道具なし） | 3.5 の matcher のまま |
| `onFailure` を含む `--settings` の JSON が読み込まれ、hook が実際に動く（`--include-hook-events` で見る） | 3.5 | 読み込まれない形なら、`onFailure` を外すか `--disallowedTools` の方式に戻す | 読み込まれ、動いた。hook が失敗しても止まった。値を1つ誤らせると、設定全体が知らせなしに無視された | 3.5 の形のまま。起動ごとの読み込みの確認は未決（8.5） |
| 聞くプロセスの matcher に `mcp__.*` を足しても、キャッシュが読めて Bash が止まる（8.2） | 3.5 | matcher を戻す | Bash は止まり、キャッシュの読み方は設定なしの分岐と同じだった。この設定の分岐から分岐したときは、親のメッセージの分まで読めた。MCP の道具そのものは呼ばせていない | `mcp__.*` を足した matcher |
| 実行するプロセスで `--permission-mode bypassPermissions` を付けても、hook の拒否が効く | 3.8 | 実行するプロセスだけ `--disallowedTools` | 効いた。Edit は止まり、Bash は実行された | 3.8 の hook の形のまま |
| 実行するプロセス（hook の設定と権限モードが違う）が、そのスレッドのキャッシュを読める | 3.7 | 戻し先は要らない。費用の見込みだけが変わる | 読めた（直前のターンが書いた 48,946 トークンをすべて） | 見込みは変えない |
| 生きているプロセスのセッションから、別のプロセスで分岐できる | 3.4 | 親のターンが終わるのを待つ、親を止めてから分岐する | 親が待機中ならできた。ターンの途中でもできたが、親の書き途中の答えは分岐に入らなかった | 親のターンが終わるのを待ってから分岐する |
| `system/init` に `session_id` が入り、stream-json の1プロセスでターンごとに同じ | 3.3、3.11 | 最初に届いたイベントの ID を使う。ターンごとに違えば取り直す | 入り、ターンごとに同じだった。ただし最初のメッセージを送った後に届く | ID は `--session-id` で起動前に決める（3.11） |
| SIGINT でターンだけが終わり、プロセスが残るか。制御メッセージで止められるか | 3.9 | 止めたプロセスは捨てる（今の設計のまま） | SIGINT ではターンが終わり、プロセスも約1秒で終わった。制御メッセージではターンだけが終わり、プロセスは残った | 中断は制御メッセージで行い、効かなければ SIGINT から先へ進む |
| メッセージを送る前の予備のプロセスに、費用がかからない | 3.3 | 予熱をしない | かからなかった。最初の文字までが 2,292ミリ秒から 977ミリ秒に縮んだ | 予備を1本持つ |
| 分岐した直後の `total_cost_usd` に、親の費用が入るか | 3.10 | 差の取り方を変える | 親のプロセスが終わった後は入り、生きているあいだは入らなかった | `model_usage_since_last_result` の `costUSD` で出す |
| 1プロセスのメモリ | 3.3 の本数 | 本数を減らす | RSS は約 250〜340MB（小さなセッション） | 本数は最初の値のまま。段8で見直す（8.4） |
| メインのキャッシュが何分残るか（起動から5分後・30分後の最初の質問の費用） | 0 の費用の見込み、3.3 の5分 | 見込みを書き直す。README の「注意」に書く | 書き込みは1時間の種類だった。5分後（345秒・360秒）は読めた。30分後は未測定（時間） | 0 の見込みを書き直した。3.3 の5分はメモリのための値にした |
| `--session-id` と `--fork-session` を一緒に使えるか | 3.11 | 使えれば起動前に ID が決まり、片付けが確実になる。使えなくても今の設計で足りる | 使えた | 起動前に ID を決める |

- 測り方は計測のスクリプト（`measure/`）にある。
- 費用は、各プロセスの最後の `total_cost_usd` の合計で $7.18、実費で $2.65 だった（`docs/rewrite/stage0-results.md` の「費用」）。
- 想定していなかった結果が1つある。
  - `-p` で作った小さなメインからの最初の分岐は、メインのメッセージの分のキャッシュを読めなかった。
    時間にも、hook の設定にも、思考量と入力の形にもよらなかった。
  - 段8で、原因は `-p` の1ターンで作ったメインのキャッシュが読めないことだと絞れた（確認。原因の説明は推測。0 と `docs/rewrite/stage8-results.md` の「メインからの最初の分岐のキャッシュ」）。
  - 0.2 の計測の対話のメインでは読めていたので、対話のメインで1回測れば閉じられる（8.4）。
- 終わりの条件
  - 表のすべての行に、結果と採る形が書いてある。
  - 結果をこの文書の該当の節に反映してある。

### 7.2 段の一覧

| 段 | 中身 | 並行 | 終わりの条件 |
| --- | --- | --- | --- |
| 1 土台 | `package.json`・`tsconfig`・`scripts/build.mjs`・`src/shared/api.ts`・`src/shared/limits.ts`・ディレクトリ | しない | `npm run typecheck` と空の `npm test` が通る。`npm run build` が空の `dist` を作る。`src/shared/api.ts` に 4.1 と 4.2 の型がすべてある |
| 2 正解を写す | 7.3 | しない | `test/golden/` に正解があり、今の `app.js` から作り直すと同じものになる |
| 3a 文書の処理 | `src/web/doc/` を移す | する | 正解と一致する単体が通る |
| 3b サーバーの土台 | `http`・`guard`・`sessions`・`git`・`sql`・`jobs`・SSE | する | 今の `dev/test-sql.js` の確かめ方を移した単体と結合が通る |
| 3c Claude との接続 | `claude/`・`prompts.ts`・偽の claude | する | 偽の claude で、分岐・続き・起こし直し・SQL・中断・時間切れ・本数の上限・記録の削除の単体が通る |
| 3d 状態 | `src/web/store/` | する | 状態を変える関数の単体が通る |
| 4 画面 | `src/web/components/`・`md/`・`api.ts`・`style.css` | 3a と 3d のあと | `npm run dev` で一通り操作できる |
| 5 結合と e2e | 画面とサーバーをつなぐ | しない | 6.3 の e2e がすべて通る |
| 6 配布 | `plugin/`・`marketplace.json`・SKILL.md の書き換え・`install.sh`・`npm run link` | 5 と並行できる | `claude plugin validate .` と `claude plugin validate plugin` が通る。コピーとプラグインの両方で `/unpack` が起動する（偽の claude） |
| 7 文書 | `README.md`・`CLAUDE.md`・`docs/architecture.md` を書き直す | 6 と並行できる | 付箋の記述が無い。3.5 の残存リスクを README に書いた |
| 8 実機の受け入れ | 人間が本物の claude で一通り使う | しない | 1.3 の表の各行を実機で確かめ、費用が見込みに収まった |
| 9 古いものを消す | `skill/unpack/app/`・`dev/` の古い道具を `trash` する | しない | `npm run check` と e2e が通る。CI が通る |

- 段0は段3c の前に終える。
  - 段0の結果で、3.3〜3.11 の作り方が変わるためである。
  - 段0の結果を待つあいだに、段1・段2・段3a・段3b・段3d は進めてよい。
- 並行に渡すときの取り決め
  - サーバーと画面のあいだは `src/shared/api.ts` の型だけで決める。
    変えるときは、型の変更だけを先に入れ、両方の担当に知らせる。
  - 偽の claude の判定語は `src/server/prompts.ts` が持つ。
    3c の担当だけが変える。
  - 3a と 3d は DOM に触れない。
    4 の担当は 3a と 3d の関数を呼ぶだけにする。
- サブエージェントに渡す単位
  - 3a・3b・3c・3d は互いのファイルに触れないので、同時に渡せる。
  - 4 は部品が多いが、1人で通して作る。
    見た目と操作の一貫性を保つためである。

### 7.3 今の実装から正解を写す

- 今の分け方と用語の処理は、細かく調整されている（`docs/architecture.md:133-162`）。
  - 書き直さずに TypeScript へ移し、結果が変わらないことを確かめる。
- 写し方
  - `skill/unpack/app/public/app.js` の DOM に触れない関数（141-495行、995-1017行、1764-1808行、2133-2167行の組み立ての部分）と、それが使う定数と小さな関数（14-61行、121行、530-563行）を、node の `vm` で読み込む。
  - `dev/fixtures/` の見本（`sample-main.md`・`sample-topics.md`・`sample-terms.md`・`sample-notes.md`・`sample-diff.md`・`sample-report.md`・`sample-figures.md`）を通した結果を、`test/golden/*.json` に書く。
  - `composeReturn` は `#sm-note` を読むので、ひとことを引数で渡す形に包んでから写す。
- 段9で `app.js` を消したあとも、正解のファイルは残す。

### 7.4 段3から段4へ渡す取り決め（2026-12-02）

段3a・3b・3d の報告で、取り決めに無かった所を次のとおり決めた。

- 費用
  - `totalCostUsd` は、このアプリで使った合計である（3.10）。
  - 答えごとの費用は、`result` の `model_usage_since_last_result` から出す（段0の結果。`docs/rewrite/stage0-results.md`）。
- 要求と SSE の対応
  - POST の応答で返る `jobId` で結ぶ。
  - 応答より先に届いたイベントは、画面が一時的に持つ（段3d の実装のまま）。
- 後ろの作り直し（`ReworkPrompt`）
  - `index` は1始まりで送る。
  - `conclusion` には「結論：」を付けない。
  - 答えの画面の `later[].body` は空で送る。
    サーバーは本文を補わず、題だけを並べて頼む（段3c の実装）。
    そのスレッドが答えを覚えているためで、今の `skill/unpack/app/public/app.js:1312-1317` と同じである。
  - 文の組み立ては段3c の `prompts.ts` が、この形に合わせる。
- 質問の対象の文字数
  - 本文だけを4000字で切ってから補足を足す（今の画面の振る舞い）。
  - サーバーは `prompts.ts` の `clampAnchor` で、補足の見出しの文字列（`NOTE_LABEL`）の前だけを切る。
    1行目（トピックの題）も切らない。
    画面の `anchorFor`（`src/web/store/reduce.ts`）と見出しの文字列がずれると、補足も本文として切る。
- 保存の照合
  - 分け方の版は `src/web/doc/split.ts` が `SPLIT_VERSION` として持つ。
  - 照合の hash は、本筋・全体像・`SPLIT_VERSION` から作る。

## 8. 未決の点

人間に決めてもらう必要があるものだけを書く。

2026-12-02 に、8.1〜8.3 は次のとおり決めた。

- 8.1 は推奨どおり、開発の依存に足して esbuild で束ねる。
  - 図の自前の描画（5.3）のため、elkjs も同じ方針で開発の依存に足した（2026-12-02）。
    mermaid の依存と同じ版で、`dist` では mermaid と1つのファイルを共有する。
  - 「開発の依存は4つに限る」は、依頼の文に AI が書いた説明で、人間が決めたことではなかった。
  - `@types/node` も開発の依存に足す。
- 8.2 は推奨どおり、聞くプロセスで MCP の道具をすべて拒否する。
  - 人間が変えたいときは、`claude/settings.ts` の matcher の1か所で戻す。
- 8.3 は、人間が実機の計測に実費を使ってよいとしたので、AI が上限 $15 で行う。
- 8.5 は推奨どおり、起動ごとに SessionStart の印で設定の読み込みを確かめる（AI が決めた）。
  - 費用はかからず、予備のプロセスで待ち時間を隠せる。
  - 2026-12-02 に行った（7.1）。

8.5 は段0の結果で足した。
まだ決まっていない。

### 8.1 図・Markdown のライブラリの入れ方

- 決まっていることとの食い違い
  - 開発の依存は「esbuild・typescript・preact・@preact/signals と、テスト用のもの」に限ると決まっている。
  - marked・DOMPurify・mermaid・vega・vega-lite・vega-embed は、この一覧に無い。
  - サーバーの型検査に要る `@types/node` も無い。
  - リポジトリの決まり（`CLAUDE.md:31`「依存を増やさない」）は、ライブラリを `vendor/` に置くとしている。
    どちらを選んでも、この行は段7で書き直す（画面をビルドすることは決まっているため）。
- 選択肢
  - 開発の依存に足し、esbuild で束ねる。
    - 版の管理と `npm audit` が npm でできる。
    - 図とグラフを `import()` で分けて読める。
    - 実行時の依存は増えない（`dist` に入るだけ）。
  - 今の `vendor/` のファイルを使い続ける。
    - 開発の依存は増えない。
    - 版の更新は今と同じく手で写す（`docs/architecture.md:163-183`）。
    - 図とグラフは `<script>` を後から足して読む。
- 推奨は開発の依存に足して束ねる。
  - 実行時の依存が増えないという決まりの目的は保てる。
  - 脆弱性の確認が手作業から `npm audit` に変わり、作る人の工数が減る。
- 決まらないと止まる作業
  - 段1の `package.json`、段4の図とグラフ。

### 8.2 承認前に MCP の道具を止めるか

- 今は、MCP の道具は名前が分からないので止めていない（`README.md:110`）。
- hook の matcher は正規表現で `mcp__.*` を指せるので、止められるようになった（hooks の matcher の書き方の表、確認）。
- 選択肢
  - 聞くプロセスで、MCP の道具をすべて拒否する。
    - 「承認前には実行させない」（`CLAUDE.md:36`）が、MCP でデータを取る人にも効く。
    - 分身が MCP で資料を読んで答えることもできなくなる。
  - 今のまま止めない。
    - 答えに MCP の資料を使える。
    - README の注意はそのまま残る。
- 推奨はすべて拒否する。
  - 約束が道具の種類で変わらない形にするためである。
  - 資料を読ませたいときは、メインの会話で先に読ませておけば、分身はその文脈を引き継ぐ。
- 決まらないと止まる作業
  - 段3c の hook の設定、段7の README の注意。

### 8.3 段0の実機の測定の実行

- 本物の claude を呼ぶので、費用がかかる（見込み $5〜$10、推測）。
- 選択肢
  - 人間が `measure/poc2.mjs` を広げたスクリプトを実行する。
  - AI に、上限の金額を決めて実行を任せる。
- 推奨は AI に上限 $15 で任せる。
  - 確かめる項目は 7.1 の表で決まっていて、判断が要らない。
- 決まらないと止まる作業
  - 段3c の作り方（3.3〜3.11 の「要測定」の所）。

### 8.4 後で決めること

決める時期が先なので、今は決めなくてよい。

- メインが `auto` モードのとき、実行するプロセスも `auto` にするか。
  - 今は `bypassPermissions` だけを引き継いでいる（`skill/unpack/app/server.js:48-50`）。
  - 段8の実機の受け入れで、`auto` の人がいれば決める。
- Content-Security-Policy を付けるか（4.3）。
  - 段4で、vega が `unsafe-eval` を要るかが分かったら決める。
- プロセスの本数の上限（3.3 の6本と4本）。
  - 段0の RSS は小さなセッションでの値なので、段8で大きなセッションのメモリを見てから決める。
- 対話のメインからの最初の分岐で、メインのメッセージの分のキャッシュを読めるか（7.1）。
  - 段8で、読めないのは `-p` の1ターンで作ったメインだと分かった（0、7.1）。
  - 対話のメインで1回測れば閉じられる。
    人間が対話のセッションで /unpack を1問使い、記録の最初のリクエストの cache_read を見る。
  - 読めなければ、0 の費用の見込みを書き直す。

### 8.5 設定の読み込みを起動ごとに確かめるか

- 段0で、`--settings` の JSON に誤りが1つあると、設定全体が知らせなしに無視されることが分かった（3.5）。
  - そのとき、聞くプロセスでは Bash がそのまま動く。
  - 3.5 の対策は設定の形を単体テストで固定することと、hook を止める設定を見つけることだけである。
    サーバーから配られる管理の設定と、claude の版の変わり目で検証の規則が変わることには効かない。
- 選択肢
  - 起動ごとに確かめる。
    - `--settings` に、起動ごとの印を `echo` するだけの SessionStart の hook を足し、`--include-hook-events` を付ける。
    - 印の `hook_response` が届いてから、最初のメッセージを送る。
      数秒待っても届かなければ、そのプロセスを止め、`--disallowedTools` の方式（3.12 の「戻し先」）で起動し直す。
    - 段0では、印はメッセージの前に届き、設定を誤らせると届かなかった。
      確かめるだけなら、費用はかからなかった。
    - 予備のプロセス（3.3）は待つあいだにこれを済ませられる。
    - hook のイベントが stream に増えるので、サーバーの読み取りで捨てる。
  - 確かめない。
    - 今の 3.5 の対策のままにする。
    - 起動が速いまま、作るものも増えない。
- 推奨は起動ごとに確かめる。
  - 「承認前には実行させない」（`CLAUDE.md:36`）が、設定の誤りや版の変わり目で、知らせなしに外れるのを防げる。
  - 予備のプロセスがあれば、待ち時間は使う人に見えない。
- 決まらないと止まる作業
  - 段3c の `claude/settings.ts` と `claude/proc.ts`。
