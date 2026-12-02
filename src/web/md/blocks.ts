// 本文を marked の字句解析でブロックに分ける（docs/rewrite/design.md の 5.2）。DOM には触れない。
// 上の段のコードのブロックは部品にし、それ以外はまとめて HTML にする（無害化は描く側の DOMPurify）。
import { Marked, type Token, type Tokens, type TokensList } from 'marked';
import { endsInOpenFence, keepSentenceBreaks, parseCodeInfo } from './text.ts';

const escHtml = (s: string): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const marked = new Marked({ gfm: true, breaks: false });
marked.use({
  renderer: {
    // リストの中などに残ったコードのブロック。見出し行のファイル名と開始行を、行番号を振る処理に渡す
    code({ text, lang }: Tokens.Code) {
      const info = parseCodeInfo(lang || '');
      if (!info.file) return false;
      return `<pre data-file="${escHtml(info.file)}" data-start="${info.start || ''}"><code class="language-${escHtml(info.lang)}">${escHtml(text.replace(/\n$/, ''))}\n</code></pre>\n`;
    },
  },
  // 変更点の強調「==…==」
  extensions: [
    {
      name: 'chg',
      level: 'inline',
      start(src: string) {
        const i = src.indexOf('==');
        return i < 0 ? undefined : i;
      },
      tokenizer(src: string) {
        const m = /^==(?=\S)([^\n]*?\S)==/.exec(src);
        if (m) return { type: 'chg', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        return undefined;
      },
      renderer(token) {
        return `<mark class="chg">${this.parser.parseInline(token.tokens ?? [])}</mark>`;
      },
    },
  ],
});

export type Block =
  | { kind: 'html'; html: string }
  | { kind: 'code'; lang: string; file: string; start: number; text: string; open: boolean };

// streaming は届く途中の答え。閉じていない最後のコードのブロックは open にする（図・グラフ・SQL の箱にしない）
export function toBlocks(text: string, streaming = false): Block[] {
  const src = keepSentenceBreaks(text || '');
  const tokens: TokensList = marked.lexer(src);
  const out: Block[] = [];
  let run: Token[] = [];
  const flush = () => {
    if (!run.length) return;
    const list = Object.assign(run, { links: tokens.links });
    const html = marked.parser(list) as string;
    if (html.trim()) out.push({ kind: 'html', html });
    run = [];
  };
  for (const t of tokens) {
    if (t.type === 'code') {
      flush();
      const info = parseCodeInfo((t as Tokens.Code).lang || '');
      out.push({ kind: 'code', ...info, text: (t as Tokens.Code).text, open: false });
    } else {
      run.push(t);
    }
  }
  flush();
  if (streaming && endsInOpenFence(src)) {
    const last = out[out.length - 1];
    if (last && last.kind === 'code') last.open = true;
  }
  return out;
}

export function renderHtml(text: string): string {
  return marked.parse(keepSentenceBreaks(text || '')) as string;
}

export function renderInline(text: string): string {
  return marked.parseInline(text || '') as string;
}
