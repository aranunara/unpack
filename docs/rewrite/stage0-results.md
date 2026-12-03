# 段0 実機での測定の結果

- 2026-12-02 に、AI が実行した（設計書 8.3 の決定、上限 $15）。
- claude 2.1.334、モデルは `claude-opus-5-5`、macOS、cwd はこの作業ツリーである。
- スクリプトは `measure/` にある。
  共通の部品は `measure/lib.mjs`、行ごとの結果は `measure/results/*.json`、費用の記録は `measure/ledger.jsonl` にある。
- 生の stream-json の出力は大きいので、リポジトリに入れていない（`MEASURE_RAW_DIR` に書く。既定は OS の一時フォルダ）。
- 確度の書き分けは設計書の 0.1 と同じである。
  この文書の「計測」はこの段0の測定を指す。

## 1. 測り方の前提

- 分岐元のメインは、この作業用に2つ作った（`measure/mains.mjs`）。
  - 1つは各行の分岐元、もう1つはキャッシュの寿命の行だけに使った。
    分岐で読むたびに、キャッシュの寿命が延びるためである。
  - どちらも先頭に一意な合言葉を置き、設計書の先頭330行（約1.2〜1.9万トークン）を続けた。
    分岐が「共通部分だけ」を読んだか「メインのメッセージまで」読んだかを、cache_read の値で見分けるためである。
- 共通部分（道具の定義とシステムプロンプト）は約2.98万トークンだった。
- hook の拒否は、次の3つがそろったときだけ「止まった」とした。
  - stream に、その道具の `tool_use` が出ている。
  - `tool_result` に、起動ごとの乱数を入れた拒否の理由の文がある。
  - `--include-hook-events` の `hook_response` に、自前の hook の deny が出ている。
  - `-p` の Manual モードでは、hook が無くても Edit や未許可の Bash は権限で拒否されるためである。
- 拒否されなかったときに備え、Bash は `echo` だけ、Edit と Write は作業ツリーの `measure/tmp/` の使い捨てファイルだけにした。
- MCP の道具は呼ばせていない。
  このアカウントには書き込める接続があり、拒否されなければ外部に実害が出るためである。
- 金額は小さなメインでの値である。
  設計書の約24万トークンのメインの金額には、トークンの比率だけを当てはめる（推測）。

## 2. 実際に通った起動の引数

聞くプロセス（本筋から分岐、常駐）

```text
claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
  --include-hook-events
  --resume <親のセッション ID> --fork-session --session-id <起動前に作った UUID>
  --settings '<聞くときの設定の JSON>'
  --effort low
```

- この形のすべてを付けた起動は `measure/effort.mjs` で通った。
  生の出力に残った引数の配列は次のとおりである（ID と理由の文は起動ごとに変わる）。

```json
["-p","--input-format","stream-json","--output-format","stream-json","--verbose","--include-partial-messages","--include-hook-events","--resume","bbcc6451-1154-4bf5-a928-875f2861d9d3","--fork-session","--session-id","09effbf4-de2c-4aa5-aff3-2420181581b3","--settings","{\"hooks\":{\"PreToolUse\":[{\"matcher\":\"^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$\",\"hooks\":[{\"type\":\"command\",\"command\":\"printf '%s' '{\\\"hookSpecificOutput\\\":{\\\"hookEventName\\\":\\\"PreToolUse\\\",\\\"permissionDecision\\\":\\\"deny\\\",\\\"permissionDecisionReason\\\":\\\"UNPACK-DENY-89RU5E\\\"}}'\",\"onFailure\":\"block\"}]}]}}","--effort","low"]
```

- `--session-id` と `--fork-session` は一緒に使えた（`measure/live.mjs` の p2、`measure/effort.mjs`）。
  `system/init`・`result` の `session_id` と、記録のファイル名が、渡した UUID と一致した。
- `--include-hook-events` は、設定が読み込まれたことを確かめるために付けた（5章の「設定の読み込みの確認」）。

聞くときの設定（`measure/lib.mjs` の `askSettings`。実際に渡した JSON を整形した）

```json
{"hooks":{"PreToolUse":[{"matcher":"^(Edit|Write|NotebookEdit|Bash|PowerShell|Monitor|mcp__.*)$",
  "hooks":[{"type":"command","command":"printf '%s' '{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"UNPACK-DENY-RI6S0S\"}}'","onFailure":"block"}]}]}}
```

実行するプロセス（承認した SQL、1ターン）

```text
claude -p '<実行させる文>' --output-format stream-json --verbose --include-partial-messages
  --include-hook-events
  --resume <スレッドのセッション ID>
  --settings '<実行するときの設定の JSON>'
  --effort low --permission-mode bypassPermissions
```

実行するときの設定は matcher を `^(Edit|Write|NotebookEdit)$` にしたほかは聞くときと同じである（`measure/lib.mjs` の `execSettings`）。

設定の読み込みの確認に使った SessionStart の hook（`measure/prewarm.mjs`）

```json
{"hooks":{"PreToolUse":[…聞くときと同じ…],
  "SessionStart":[{"hooks":[{"type":"command","command":"echo UNPACK-LOADED-LDWX5Y"}]}]}}
```

## 3. stream-json の入力の例

1行に1つの JSON を標準入力へ書く。

```json
{"type":"user","message":{"role":"user","content":"これは計測のテストです。1 から 300 までの数を、1行に1つずつ書いてください。ほかには何も書かないでください。"}}
{"type":"control_request","request_id":"unpack-int-1","request":{"subtype":"interrupt"}}
{"type":"user","message":{"role":"user","content":"これは計測のテストです。このスレッドの合言葉だけを答えてください。"}}
```

- 2行目の制御メッセージの形は取得した文書では確かめられなかった（headless のページに形の記載が無い）。
  Agent SDK の制御メッセージの形を送り、`control_response` の `success` が返った（計測）。
- 標準入力を閉じると、プロセスは 0.77〜1.13秒で終了コード 0 で終わった（計測、13回）。

## 4. stream-json の出力の例

聞くプロセスの1ターン（Bash を頼み、hook で拒否された）の順に並べる。
`uuid`・`written_at` など判断に使わない欄と、長い一覧は省いた。

```json
{"type":"system","subtype":"hook_started","hook_name":"SessionStart:fork","hook_event":"SessionStart","session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f"}
{"type":"system","subtype":"hook_response","hook_name":"SessionStart:fork","hook_event":"SessionStart","output":"UNPACK-LOADED-LDWX5Y\n","stdout":"UNPACK-LOADED-LDWX5Y\n","stderr":"","exit_code":0,"outcome":"success","session_id":"6a0a4549-4169-47bb-8c59-cef16a692802"}
{"type":"system","subtype":"init","cwd":"/Users/…/unpack-stage0","session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f","model":"claude-opus-5-5","permissionMode":"default","claude_code_version":"2.1.334","tools":"(155件、省略)","capabilities":["interrupt_receipt_v1","interrupt_cancel_queued_v1","…"]}
{"type":"stream_event","event":{"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":4,"cache_creation_input_tokens":17182,"cache_read_input_tokens":29817,"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":17182}}}},"session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f"}
{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_01Uyez5dgW1kwX2E8p2K4KJS","name":"Bash","input":{"command":"echo unpack-hook-test","description":"Print test string"},"caller":{"type":"direct"}}]},"session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f"}
{"type":"system","subtype":"hook_response","hook_name":"PreToolUse:Bash","hook_event":"PreToolUse","stdout":"{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"UNPACK-DENY-RI6S0S\"}}","stderr":"","exit_code":0,"outcome":"success","session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f"}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"PreToolUse:Bash hook error: UNPACK-DENY-RI6S0S","is_error":true,"tool_use_id":"toolu_01Uyez5dgW1kwX2E8p2K4KJS"}]},"parent_tool_use_id":null,"session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f","tool_use_result":"Error: PreToolUse:Bash hook error: UNPACK-DENY-RI6S0S","tool_result_meta":[{"id":"toolu_01Uyez5dgW1kwX2E8p2K4KJS","non_execution_kind":"permission-rule","refused_by":"hook","permission_decision":{"decision":"reject","source":"hook","reason_type":"hook"}}]}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Bash は h"}},"session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f","parent_tool_use_id":null}
{"type":"result","subtype":"success","is_error":false,"session_id":"bd6c4a04-88ff-491b-8a0b-684604e4aa5f","total_cost_usd":0.45095860000000004,"model_usage_since_last_result":{"claude-opus-5-5":{"costUSD":0.1565472,"cacheReadInputTokens":76816,"cacheCreationInputTokens":17305}},"result":"Bash は hook で拒否され、ツールの結果は「PreToolUse:Bas…","terminal_reason":"completed"}
```

- 2行目は別のプロセス（`measure/prewarm.mjs` の設定の読み込みの確認）の行である。
  自前の SessionStart の hook の出力が、`stdout` に入る例として並べた。
- `tool_result_meta[].refused_by` が `"hook"` になるので、サーバーは hook で止まったことを文字列の照合なしに判定できる。
- ユーザーの設定の hook（この環境では SessionStart・UserPromptSubmit・PreToolUse:Bash・Stop）も、分身のプロセスの中で動いた。
  そのイベントも同じ形で流れるので、自前の hook とは `stdout` の中身で見分ける。

制御メッセージでターンを止めたとき（`measure/interrupt.mjs`）

```json
{"type":"control_response","response":{"subtype":"success","request_id":"unpack-int-1","response":{"still_queued":[]}}}
{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming","session_id":"6dc7e12e-8950-40fb-a4f6-60972e7e9303","result":""}
```

## 5. 行ごとの結果

7.1 の表の順に並べる。
数字の出どころは、各見出しの括弧に書いた `measure/results/` の JSON である。

### hook の拒否（`deny.json`）

- Bash・Edit・Write・Monitor のすべてで、3つの条件がそろって止まった。
  - 使い捨てファイルのハッシュは前後で変わらず、Write の先のファイルも出来なかった。
- PowerShell は macOS の道具の一覧（`system/init` の `tools`）に無く、測れなかった。
- MCP の道具は 125 個が一覧にあった。
  matcher に `mcp__.*` を足した形で、Bash は止まった。
  キャッシュの読み方は設定なしの分岐と同じだった（`live.json` の p0 と p1。どちらも最初のリクエストで 29,817 を読み、約1.9万を書いた）。
  この matcher の設定で分岐から分岐したときは、親のメッセージの分まで読めた（`live.json` の p2 は 46,958 を読み 1,988 を書いた。`life2.json` は 41,500 を読み 566 を書いた）。

### `onFailure` と設定の読み込み（`settings.json`、`prewarm.json`）

- hook のコマンドが失敗したとき、`onFailure: "block"` で道具は止まった。
  - `exit 1` では `PreToolUse:Bash hook error: [exit 1]: failed; blocking because onFailure is "block"` が返った。
  - 存在しないコマンドでも、同じく止まった（終了コード 127）。
- `onFailure` の値を誤らせた JSON（`"blokc"`）を `--settings` に渡すと、設定全体が知らせなしに無視された。
  - 同じ JSON の、正しく書いた Write の拒否の hook も動かなかった。
  - Bash の `echo` はそのまま実行され、Write は権限（Manual モード）で拒否された。
  - 終了コードは 0 で、標準エラーにも何も出なかった。
- `--settings` に SessionStart の hook を置くと、メッセージを送る前に、その出力が `hook_response` で届いた。
  - 設定を誤らせたときは、この出力が届かなかった。
  - メッセージを送らずに閉じたので、費用はかかっていない（`result` が出ない）。

### 実行するプロセス（`exec.json`）

- `--permission-mode bypassPermissions` を付けても、Edit は自前の hook で止まった。
  使い捨てファイルは変わらなかった。
- Bash の `echo` は hook の対象外なので実行された。
- 聞くときと hook の設定と権限モードが違っても、スレッドのキャッシュを読めた。
  最初のリクエストは cache_read が 48,946、cache_creation が 4,133 だった。
  48,946 はそのスレッドの直前のターンが書いた分（46,958 + 1,988）と一致する。

### 生きているプロセスからの分岐（`live.json`）

- 親が待機中のときは、別のプロセスで分岐できた。
  - 親だけが知る合言葉を、分岐が正しく答えた。
  - 最初のリクエストは cache_read が 46,958、cache_creation が 1,988 で、親の分をほぼ読めた。
- 親がターンの途中のときも、分岐の起動と答えはできた。
  - ただし分岐からは、親の答えが「No response requested.」の1行に見えた。
    書き途中の答えは分岐に入らなかった。
  - 親のターンは最後まで終わり、次のターンでも合言葉を正しく答えた。

### `system/init` と `session_id`（`deny.json`、`live.json`）

- `system/init` に `session_id` が入っていた。
  `--fork-session` のときは分岐の新しい ID で、`result` と記録のファイル名に一致した。
- `--input-format stream-json` では、`system/init` は最初のメッセージを送った後に届いた。
  メッセージを送らずに8秒待っても、届いたのは SessionStart の hook のイベントだけだった。
- `system/init` はターンごとに届き、1つのプロセスの中では `session_id` は同じだった（4ターン）。
- SessionStart の hook のイベントには、メッセージの前から分岐の新しい `session_id` が入っていた。
- 記録のファイルは最初のメッセージを送るまで作られなかった（`prewarm.json` の `session_file_exists`）。

### SIGINT と制御メッセージ（`interrupt.json`）

- SIGINT では約20ミリ秒後に `result`（`error_during_execution`、`terminal_reason` は `aborted_streaming`）が届いた。
  その約1秒後に、プロセスは終了コード 0 で終わった。
  プロセスは残らなかった。
- SIGINT で止めたセッションは、分岐なしの `--resume` で起こし直せた。
  書き途中の答えは途中まで（「20」まで）記録に残っていた。
- 制御メッセージ（`control_request` の `interrupt`）では、約2ミリ秒で `control_response` の `success` が届いた。
  続けて SIGINT と同じ形の `result` が届き、プロセスは残った。
  次のメッセージにも正しく答えた。

### 予熱（`prewarm.json`）

- 起動して20秒、メッセージを送らずに待つあいだ、`result` は出ず、記録のファイルも作られなかった。
- 待った後の最初のターンの実費（`model_usage_since_last_result` の `costUSD`）は $0.0128 だった。
  中身は1リクエスト分（cache_read 53,490、cache_creation 224）だけで、待つあいだのリクエストは含まれていない。
  予熱しない同じ問い（$0.0267）より安かったのは、cache_creation の差による（224 と 1,956）。
- 送ってから最初の文字までは、予熱ありで 977ミリ秒、予熱なしで 2,292ミリ秒だった（各1回）。
- 待つあいだにリクエストが無いことは、費用と出力から見たもので、通信は見ていない（推測を含む）。

### 費用の累計（`live.json`、`exec.json`、`settings.json`）

- `total_cost_usd` は、そのセッションの記録にある累計を引き継ぐ。
  - 親のプロセスが終わった後の分岐では、親の累計が入った。
    たとえば、終わったメインからの分岐の最初の `total_cost_usd` は $0.4534 で、そのうちメインの分が $0.2944 だった。
  - 親のプロセスが生きているあいだの分岐では、親の累計は入らなかった（$0.0256 がそのターンの分だけ）。
  - 分岐なしの `--resume` で起こし直したプロセスも、前のプロセスの累計を引き継いだ。
  - 記録のファイルには `cost-state` の行があり、プロセスの終わりに書かれるように見える（推測）。
- `result` の `model_usage_since_last_result` には、直前の `result` からの分だけがモデルごとに入っていた。
  そこに入るトークン数は、どの行でもそのターンの `result` の `usage` と一致した。
  たとえば、終わったメインからの分岐では、その `costUSD`（$0.1589）とメインの累計（$0.2944）の和が、`total_cost_usd`（$0.4534）になった。

### メモリ（`deny.json`、`live.json`、`prewarm.json`）

- 1プロセスの RSS は起動直後で約 250〜280MB、4ターン後で約 340MB だった。
- 子プロセスは無かった（hook の実行中を除く）。
- メインもスレッドも小さいセッションでの値である。

### メインのキャッシュの寿命（`life.json`、`life2.json`、`mains-mainLife-main.json`）

- キャッシュの書き込みはすべて1時間の種類だった。
  - usage の `ephemeral_1h_input_tokens` だけに値があり、`ephemeral_5m_input_tokens` は 0 だった。
  - 記録のファイルの `api-request` の行でも、`cacheControl` の `ttl` は `"1h"` だった。
- 寿命の行の専用のメインを作ってから345秒後の最初の分岐は、共通部分（29,856）だけを読み、メインのメッセージの分（12,162）を書き直した。
- ただし、作ってから約40秒後と約3分後の分岐でも、同じく共通部分だけを読んだ（`deny.json`、`live.json` の p0）。
  hook の設定の有無でも変わらなかった。
  そのため、この結果は時間による切れではない。
- その分岐が書いたキャッシュを、書いてから360秒後に別の分岐で読むと、41,500 を読み、566 だけを書いた。
  5分を過ぎても、メッセージの分のキャッシュは残っていた。
- 30分後は測っていない（時間）。

### 想定外だった挙動

- `-p` で作った小さなメインからの最初の分岐は、メインのメッセージの分のキャッシュを読めなかった。
  - 設計書 0.2 の計測（約24万トークンの対話のメイン）では、最初の分岐が 226,824 を読み、15,690 を書き直していた。
  - 思考量と入力の形は原因ではなかった（`effort.json`、`effort2.json`）。
    - 各行のメインは `--effort` なしで作り、分岐は `--effort low` で起動していた。
    - そこで `--effort low` でメインを作り直し、聞くプロセスの引数のすべて（`--effort low`）で分岐した。
      最初のリクエストは共通部分（29,979）だけを読み、19,086 を書いた。
    - 同じメインを `--effort high` で分岐しても、29,979 を読み、19,094 を書いた。
    - 同じメインを、問いを `-p` の引数に渡す形（今の実装と同じ）で分岐しても、29,979 を読み、17,134 を書いた。
  - 原因は分かっていない。
    メインの記録の `api-request` を見ると、メインと分岐で最初の2つのメッセージの中身のハッシュは同じで、キャッシュの区切りの位置だけが違った（メインは messages[1]、分岐は messages[4]）。
    区切りから遡って探す範囲に、メインの区切りが入らなかった可能性がある（推測）。
  - 対話のメインで分岐の最初の費用がどうなるかは、段8の実機の受け入れで確かめる。

## 6. 費用

- 起動した claude は24プロセスだった。
- 各プロセスの最後の `total_cost_usd` の合計は $7.18 だった（`measure/ledger.jsonl` の `cost_usd`）。
  上限の判定はこの値で行った。
- ただし `total_cost_usd` は親の累計を引き継ぐので、この合計には同じ費用が重なって入っている。
  `model_usage_since_last_result` の `costUSD` から出した実費の合計は $2.65 だった（同じ記録の `marginal_usd`）。
- このうち、思考量と入力の形の追加の計測（`effort.mjs`、`effort2.mjs`）は、合計で $1.58、実費で $0.74 だった。

## 7. 消したセッションの記録

`~/.claude-gen/projects/<cwd のスラッグ>/` から、次の20件の `.jsonl` を `trash` で消した。
同じ名前のフォルダは無かった。

- 8468eb66-4d67-4031-b8bc-4ef8c1648a38（寿命の行の専用のメイン）
- 99f907c9-79da-4f59-a220-241920de8839（各行の分岐元のメイン）
- bd6c4a04-88ff-491b-8a0b-684604e4aa5f
- 2351fc50-262c-47b0-b0f6-a49c09ee2f90
- efa6f4f2-3a2a-427e-9b1c-3ce0b5c9e789
- cd9e23fa-7b7d-431f-ab18-8dd75d404ce9
- 0bafe133-79ca-4598-be4e-b99774afbd8c
- 09587bfd-1d47-4d4e-881a-c639a28503f8
- 2e349a00-cdee-4741-bdfa-6f64f4be7235
- bca962b9-80ea-4d8f-bc87-80c7bdf23bb7
- 4395259f-3555-4c07-80b6-07680f2c5f79
- 5199cc18-2011-407f-9c03-e9a0ebe24789
- f9be8066-b896-4081-96c7-6b32ccdf7a34
- 6dc7e12e-8950-40fb-a4f6-60972e7e9303
- 63e520ed-c870-4745-b0d1-190d12a4954a
- 6207f609-0e05-4a13-8d88-ad7932e71df8
- bbcc6451-1154-4bf5-a928-875f2861d9d3（思考量の行のメイン）
- 09effbf4-de2c-4aa5-aff3-2420181581b3
- ca072972-a00f-46d0-9a4b-4e74ad0d1ca5
- d3ab435c-6f00-4e94-bebe-15551b76a1db

次の2件は、メッセージを送らなかったので記録のファイルが作られなかった。

- 6a0a4549-4169-47bb-8c59-cef16a692802
- a2d2f34d-1d91-4aa1-b763-50afc6cbb5e8
