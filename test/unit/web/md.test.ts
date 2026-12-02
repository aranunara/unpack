import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toBlocks } from '../../../src/web/md/blocks.ts';
import {
  codeLines,
  codeRange,
  endsInOpenFence,
  findLineRefs,
  keepSentenceBreaks,
  parseCodeInfo,
  parseLinesLabel,
  streamingLead,
} from '../../../src/web/md/text.ts';

describe('keepSentenceBreaks', () => {
  it('文の終わりの改行を保ち、リストの前とコードの中は変えない', () => {
    const src = ['一文目。', '二文目', '続き。', '- 項目', '```', 'a。', 'b', '```'].join('\n');
    assert.equal(keepSentenceBreaks(src), ['一文目。  ', '二文目', '続き。', '- 項目', '```', 'a。', 'b', '```'].join('\n'));
  });
});

describe('コードの見出しと行番号', () => {
  it('見出し行からファイル名と開始行を読む', () => {
    assert.deepEqual(parseCodeInfo('python src/a.py:12'), { lang: 'python', file: 'src/a.py', start: 12 });
    assert.deepEqual(parseCodeInfo('js'), { lang: 'js', file: '', start: 0 });
  });

  it('diff は @@ から変更後の番号を振り、消した行は消す前の番号にする', () => {
    const lines = codeLines(['@@ -10,3 +20,3 @@', ' a', '-b', '+c', ' d'].join('\n'), 'diff', 0);
    assert.deepEqual(
      lines.map((l) => [l.kind, l.no]),
      [
        ['hunk', ''],
        ['', '20'],
        ['del', '11'],
        ['add', '21'],
        ['', '22'],
      ],
    );
    assert.deepEqual(codeRange(lines, 'diff', 0), { from: 20, to: 22 });
  });

  it('diff でないコードは開始行から数える', () => {
    assert.deepEqual(
      codeLines('x\ny\n', 'js', 5).map((l) => l.no),
      ['5', '6'],
    );
  });
});

describe('行の参照', () => {
  it('「2〜3行」「5行目」を拾う', () => {
    assert.deepEqual(
      findLineRefs('下の 2〜3行で計算し、5行目で返す。').map((r) => [r.text, r.from, r.to]),
      [
        ['2〜3行', 2, 3],
        ['5行目', 5, 5],
      ],
    );
  });

  it('選んだコードの「file 12〜15行目」を読む', () => {
    assert.deepEqual(parseLinesLabel('src/a.js 12〜15行目'), { file: 'src/a.js', from: 12, to: 15 });
    assert.deepEqual(parseLinesLabel('3行目'), { file: '', from: 3, to: 3 });
    assert.equal(parseLinesLabel('src/a.js'), null);
  });
});

describe('届く途中の答え', () => {
  it('閉じていないコードのブロックを見分ける', () => {
    assert.equal(endsInOpenFence('文\n```mermaid\nflowchart'), true);
    assert.equal(endsInOpenFence('文\n```mermaid\nflowchart\n```'), false);
  });

  it('1行目の結論は、行が届き終わってから出す', () => {
    assert.equal(streamingLead('結論：途中'), '');
    assert.equal(streamingLead('**結論**：分かった\n本文'), '分かった');
  });

  it('閉じていない最後のコードは open にして、図にしない', () => {
    const b = toBlocks('前\n\n```mermaid\nflowchart LR', true);
    assert.equal(b.length, 2);
    assert.equal(b[1].kind === 'code' && b[1].open, true);
  });
});

describe('toBlocks', () => {
  it('上の段のコードを部品に分け、残りを HTML にする', () => {
    const b = toBlocks(['==変えた==所です。', '', '~~~~js src/a.js:3', 'x', '~~~~', '', '後ろ。'].join('\n'));
    assert.deepEqual(
      b.map((x) => x.kind),
      ['html', 'code', 'html'],
    );
    assert.match((b[0] as { html: string }).html, /<mark class="chg">変えた<\/mark>/);
    assert.deepEqual(b[1], { kind: 'code', lang: 'js', file: 'src/a.js', start: 3, text: 'x', open: false });
  });

  it('リストの中のコードは HTML に残し、ファイル名と開始行を属性で渡す', () => {
    const b = toBlocks(['- 項目', '', '  ~~~~js src/a.js:3', '  x', '  ~~~~'].join('\n'));
    assert.equal(b.length, 1);
    assert.match((b[0] as { html: string }).html, /<pre data-file="src\/a.js" data-start="3"><code class="language-js">x\n<\/code><\/pre>/);
  });
});
