// 分身に送る文の組み立て（docs/rewrite/design.md の 3.6、3.7、7.4）。
// 文は skill/unpack/app/server.js の SYSTEM_APPEND・ACTION_PROMPTS・SQL の文と、app.js の作り直しの文から移した。
// 偽の claude（dev/fake-claude.mts）は MARKS の語で答えを選ぶ。文を変えたら MARKS も合わせる
import type { AskAction, Prompt, ReworkPrompt } from '../shared/api.ts';
import { ANCHOR_MAX_CHARS, LATER_BODY_MAX_CHARS, SQL_RESULT_MAX_ROWS } from '../shared/limits.ts';

export const INSTRUCTIONS_OPEN = '<unpack-instructions>';
export const INSTRUCTIONS_CLOSE = '</unpack-instructions>';
export const TARGET_LABEL = '【対象】';
// 画面（src/web/store/reduce.ts の anchorFor）が本文のあとに足す補足の見出し。同じ文字列を使うこと
export const NOTE_LABEL = '\n\n補足（本文の外。カードの要点の下に出している）：\n';

// 偽の claude の判定語。それぞれ、対応する文に必ず入る
export const MARKS = {
  sql: '実行を承認しました',
  conclude: '結論として1行',
  diagram: '図で説明',
  data: 'データで確かめたい',
  review: 'レビューしてください',
  gist: '要するに',
  term: '用語',
  rework: 'その後ろの話',
  regen: '作り直してください',
  detail: 'もう一段詳しく',
} as const;

export const INSTRUCTIONS = [
  'あなたは今「unpack」の説明役です。ユーザーは、この会話でClaudeが出した内容（本筋）を理解しようとしています。',
  '目的は説明して理解を助けることです。ファイルの編集はしないでください。',
  'コマンドの実行は、ユーザーが承認したSQLを実行するときだけ行ってください。それ以外では実行しないでください。',
  'ユーザーは本筋をトピックごとのカードに分けて、1枚ずつ読んでいます。あなたの答えは、そのまま新しい画面になり、見出し（##）ごとにカードに分けて1枚ずつ見せます。',
  '読む人の負担を最小にするため、日本語で、次の形で答えてください。',
  '1行目は「結論：」で始め、問いへの答えを1文で書く。この1行は画面の横に出る。',
  '短い答えなら、結論のあとに要点を3つまでの短い箇条書きで書くだけでよい。',
  '長くなるときは、話ごとに「## 見出し」で区切る。1つの見出しの下は3〜8行にとどめ、1文1行で書く。見出しは、その話の中身が分かる短い名前にする。',
  '1つの答えでは、聞かれた1つの話だけをする。',
  '「何を読んだか」「これから調べます」のような作業の説明は書かず、答えから書き始めてください。',
  '図があると分かりやすい場合は ```mermaid のコードブロックで図を添えてください（flowchart か sequenceDiagram を推奨。ラベルは日本語可、記号は避ける）。',
  'データを見ないと確かめられない場合は、SQLを実行せずに ```sql のコードブロックで提案だけしてください。ユーザーが承認してから実行します。',
  '説明にコードが必要なときは、必要な部分だけ（15行以内）を載せてください。必ずReadツールなどで実際のファイルを読んでから、そのままの内容を写すこと（記憶で書かない）。',
  'コードを載せるときの見出し行は「~~~~言語名 ファイルパス:開始行番号」にしてください（例：~~~~python src/accuracy.py:12）。差分なら「~~~~diff ファイルパス」。',
  '本筋の記述に誤りや見直すべき点を見つけたら、最後に一文で「本筋への影響：…」と書いてください。',
].join('\n');

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n…` : s);

// 7.4：本文だけを上限で切り、補足はそのまま足す。1行目（トピックの題）は切らない。切ったものをもう一度通しても変わらない
export function clampAnchor(anchor: string): string {
  const at = anchor.indexOf(NOTE_LABEL);
  const main = at < 0 ? anchor : anchor.slice(0, at);
  const note = at < 0 ? '' : anchor.slice(at);
  const nl = main.indexOf('\n');
  const head = nl < 0 ? '' : main.slice(0, nl + 1);
  const body = nl < 0 ? main : main.slice(nl + 1);
  return `${head}${clip(body, ANCHOR_MAX_CHARS)}${note}`;
}

const target = (anchor: string) => `\n\n${TARGET_LABEL}\n${clampAnchor(anchor)}`;

const ASK: Record<AskAction, (anchor: string, q?: string) => string> = {
  question: (anchor, q) => `本筋のこの部分について質問です。${target(anchor)}\n\n【質問】\n${q || 'これはどういう意味ですか？'}`,
  gist: (anchor) => `この部分は${MARKS.gist}何を言っているのかを、前提知識のない人にも分かるように答えてください。要点は2つまで。${target(anchor)}`,
  detail: (anchor) =>
    `本筋のこの部分を、${MARKS.detail}、具体例を使って説明してください。コードなら、何をしているかを1行ずつではなく処理のまとまりごとに説明してください。${target(anchor)}`,
  term: (anchor) =>
    `この${MARKS.term}（または表現・関数名）を、この会話の文脈での意味に絞って説明してください。一般的な定義と、ここでの使われ方の両方を短く。${target(anchor)}`,
  diagram: (anchor) =>
    `この部分を${MARKS.diagram}してください。必ず \`\`\`mermaid の図を1つ含め、図の読み方を2〜3文で添えてください。コードなら処理の流れかデータの流れを図にしてください。${target(anchor)}`,
  data: (anchor) =>
    `この部分を${MARKS.data}です。確かめるためのSQLを \`\`\`sql で1つ提案し、何を見れば確かめられるかを2〜3文で説明してください。まだ実行はしないでください。${target(anchor)}`,
  review: (anchor) =>
    [
      `この部分を${MARKS.review}。必要ならリポジトリのファイルを読んで前後の文脈も確認してください（編集はしないこと）。`,
      '観点：不具合、境界値（0・空・欠損・重複・型）、前提の誤り、読みやすさ。',
      '重要な順に最大3点。各点は「**重大度（高/中/低）** 何が起きるか（具体的な入力例つき）→ 直し方」を2〜3文で。直し方にコードが要るときは短いコードブロックで。',
      '問題がなければ「問題なし」と、その理由を一文で書いてください。',
      '直すべき点があれば、最後に一文で「本筋への影響：…」と書いてください。',
    ].join('\n') + target(anchor),
};

function conclude(anchor: string): string {
  return (
    [
      'ここまでのこのトピックでの議論を、メインの作業セッションに返す結論として1行にまとめてください。',
      '出力は次のどれかで始まる1行だけにすること：「分かった：」「直してほしい：」「問いが残る：」。',
      '本筋の誤りや直すべき点が出ていれば「直してほしい」、疑問が解けていなければ「問いが残る」、それ以外は「分かった」。',
      `${MARKS.conclude}、根拠を含めて80字以内。前置きは書かない。`,
    ].join('\n') + target(anchor)
  );
}

function regen(instruction: string): string {
  return `直前の答えを、次の指示に従って${MARKS.regen}。形はこれまでと同じにすること（1行目に結論、長いときは見出しで話ごとに区切る）。\n指示：${instruction}`;
}

// 7.4：index は1始まり、conclusion は「結論：」なしで届く。
// 答えの画面では later[].body を使わない。そのスレッドが答えを覚えているため（今の app.js も題だけを送っている）
function rework(p: ReworkPrompt): string {
  const conclusion = `結論：${p.conclusion}`;
  const format = '1行目に「結論：」で、書き直して何が変わったかを一文で書き、そのあとは話ごとに見出しで区切ってください。';
  if (p.scope === 'root') {
    const current = p.later.map((x) => `## ${x.title}\n${x.body}`).join('\n\n');
    return [
      `本筋（ユーザーが理解しようとしている文書）の「${p.title}」（${p.index} / ${p.total} 枚目）の話について、ユーザーとの議論で次の結論が出ました。`,
      conclusion,
      `この結論を新しい前提にして、${MARKS.rework}（${p.index + 1} 枚目以降）だけを、画面に出すために書き直してください。`,
      '元の文書のファイルは書き換えないでください。',
      `${p.index} 枚目までの話は繰り返さないでください。`,
      format,
      '',
      '書き直す後ろの話の、今の本文は次のとおりです。',
      clip(current, LATER_BODY_MAX_CHARS),
    ].join('\n');
  }
  return [
    `直前の答えの「${p.title}」（${p.index} / ${p.total} 枚目）の話について、ユーザーとの議論で次の結論が出ました。`,
    conclusion,
    `この結論を新しい前提にして、${MARKS.rework}（${p.index + 1} 枚目以降：${p.later.map((x) => `「${x.title}」`).join('、')}）だけを書き直してください。`,
    `${p.index} 枚目までの話は繰り返さないでください。`,
    format,
  ].join('\n');
}

export function promptText(p: Prompt): string {
  switch (p.kind) {
    case 'ask':
      return ASK[p.action](p.anchor, p.question);
    case 'conclude':
      return conclude(p.anchor);
    case 'regen':
      return regen(p.instruction);
    case 'rework':
      return rework(p);
  }
}

// 3.6：本筋から分岐する最初のメッセージだけ、本文の先頭に指示を入れる
export function composeTurn(p: Prompt, withInstructions: boolean): string {
  const body = promptText(p);
  return withInstructions ? `${INSTRUCTIONS_OPEN}\n${INSTRUCTIONS}\n${INSTRUCTIONS_CLOSE}\n\n${body}` : body;
}

// 3.7：道具も接続先も指定しない。sql は sql.ts の検査を通したもの
export function sqlText(sql: string): string {
  return [
    `ユーザーが次のSQLの${MARKS.sql}。この環境でいつもデータを取っているやり方で、読み取りとして1回だけ実行してください。`,
    'SQLは書き換えずにそのまま実行してください。',
    '実行できたら、結果を必ず次の形式で返してください：',
    `1. \`\`\`json のブロックに {"columns": [...], "rows": [[...], ...]}（最大${SQL_RESULT_MAX_ROWS}行。値は結果のまま）`,
    '2. グラフが理解に役立つなら ```vega-lite のブロックに Vega-Lite の spec。dataは {"name": "result"} とし、値は書かないこと（アプリが結果を差し込みます）。フィールド名はcolumnsと同じにすること。',
    '3. 結果から読み取れることを2〜3文で。',
    '実行できなかった場合は、理由だけを短く書いてください（接続の用意が要るなら、それも一言で）。',
    '',
    '```sql',
    sql,
    '```',
  ].join('\n');
}
