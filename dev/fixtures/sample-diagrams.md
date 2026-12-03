<!-- 図の見本（docs/rewrite/design.md の 5.3）。デモ用の作り話です。1〜4枚目は自前の描画、5枚目（記法の幅）とシーケンス図は mermaid の描画になる。 -->

# 答えの画面が届くまで

## 長い日本語のラベル

増加分の430万円を、説明できるものとできないものに分けると、こうなります。

```mermaid
flowchart LR
  A[9月の売上 2410万円] --> B[10月の売上 2840万円]
  B --> C[前月からの増加 430万円]
  C --> D[イベント2日間の上乗せ 約107万円 平常日の平均との差]
  C --> E[残り 約323万円 今のデータでは説明できていない]
  E --> F[他店舗も同じ週に伸びている 季節要因の可能性]
  E --> G[新商品の投入 10月1日から]
```

## 分岐の多い流れ

質問を送ってから答えが画面に出るまでの分岐です。

```mermaid
flowchart TD
  Q[ユーザーが質問を送る] --> P{分岐セッションは生きているか}
  P -->|はい| R[既存のプロセスに書き込む]
  P -->|いいえ| S{予備のプロセスはあるか}
  S -->|はい| T[予備を割り当てる]
  S -->|いいえ| U[新しく起動する]
  T --> R
  U --> V{起動に成功したか}
  V -->|はい| R
  V -->|いいえ| W[エラーを画面に出す]
  R --> X{hook が道具を拒否したか}
  X -->|はい| Y[拒否を記録して続ける]
  X -->|いいえ| Z[答えを SSE で流す]
  Y --> Z
  Z --> AA{結論の行が届いたか}
  AA -->|はい| AB[右の欄に結論を出す]
  AA -->|いいえ| AC[本文だけを出す]
  AB --> AD[done でトピックに分ける]
  AC --> AD
```

## シーケンス

画面、サーバー、claude のやり取りです。

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant S as ローカルのサーバー
  participant C as claude プロセス
  B->>S: POST /api/ask 質問と引用
  S->>C: stream-json で質問を書き込む
  C-->>S: assistant の文字の断片
  S-->>B: SSE で断片を流す
  C->>S: hook で道具の使用を問い合わせる
  S-->>C: SQL 以外は拒否する
  C-->>S: result 費用と終了
  S-->>B: done 費用の合計
  B->>B: 見出しごとにカードへ分ける
```

## 入れ子のグループ

サーバーと画面の部品の関係です。

```mermaid
flowchart LR
  subgraph server[ローカルのサーバー]
    direction TB
    api[API の入口] --> pool[claude のプロセスの管理]
    api --> store[記録の保存]
    pool --> hook[hook の判定]
  end
  subgraph web[画面 Preact]
    direction TB
    subgraph reader[本文の欄]
      card[カード] --> md[Markdown の描画]
      md --> fig[図とグラフ]
    end
    subgraph talk[チャットの欄]
      ask[質問の入力] --> list[チャットの一覧]
    end
  end
  ask -->|POST| api
  pool -->|SSE| list
  store --> card
```

## 記法の幅

形・辺・ラベル・装飾の書き方を混ぜた図です。

```mermaid
flowchart TD
  start_node([開始 ユーザーの操作]) --> db_read[(記録を読む)]
  db_read -.->|任意| cache_hit((キャッシュ))
  db_read --- note_a["引用符 &quot;A&quot; と & を含む<br/>2行目のラベル"]
  cache_hit <--> sync_job{{同期の処理}}
  sync_job ==> done_node>完了]
  classDef warn fill:#f8e6e0,stroke:#c0452b
  class sync_job warn
  style done_node stroke-width:3px
```
