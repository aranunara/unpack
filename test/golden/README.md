# 正解（golden）

今の実装 `skill/unpack/app/public/app.js` の、DOM に触れない関数の出力を写した正解である。
書き直した TypeScript（`src/web/doc/` など）の出力が、これと一致することを確かめる（`docs/rewrite/design.md` の 7.3）。
`app.js` を消したあとも、このフォルダは残す。

## 作り直し方

```bash
node test/golden/generate.mjs
```

- `generate.mjs` は `app.js` の関数を、node の `vm` で読み込む。`app.js` は書き換えない。
- 関数の範囲は、開始の行と終了の行の先頭の文で決める。見つからなければ止まる。
- 入力は `dev/fixtures/` の見本と、`generate.mjs` の中の例である。
- 同じ入力なら同じ結果になる。2回実行して `git status` に差分が出ない。

## 正解の JSON

| ファイル | 中身 | 形 |
| --- | --- | --- |
| `split.json` | トピックの分割（補足・節の名前を含む）。関数は `splitTopics` | 見本の名前（`main` `topics` `terms` `notes` `diff` `report` `figures`）→ `{ title, topics: [{ title, gist, gistAuto, body, terms, note, heading?, group?, part?, parts?, wide }] }` |
| `overview.json` | `-o` の全体像のカード。関数は `overviewTopics` | `sample-stickies.json` を通した、トピックの配列 |
| `terms.json` | 用語の索引と、トピックが持つ見出しの名前。関数は `termIndex`・`headingNames` | 見本の名前 → `{ index: [{ term, topic（何枚目か）, quoted }], headings: [名前の配列（トピックごと）] }` |
| `answers.json` | 答えの分割。関数は `shapeAnswer` | 例の名前 → `{ input, shaped: { lead, main, more, impact } }` |
| `compose.json` | メインへ送る文。関数は `composeReturn`（ひとことは引数で渡す形に包む） | 例の名前 → `{ note, text }` |
| `source.json` | 取得元と GitHub の URL。関数は `parseSource`・`githubUrl` | 例の名前 → `{ input, source, urls: { "headOnRemote=null / true / false": { file, single, noRange, noFile } } }` |

- `terms.json` の `index` は、`termIndex` が返す Map を、登録順の配列にしたものである。
- `compose.json` の結論は、`generate.mjs` の中で、トピックとチャットに決まった内容を付けて作る。

## 写していないもの

- DOM に触れる関数（`linkTerms`・`enhance`・`renderAll` など）は写していない。
