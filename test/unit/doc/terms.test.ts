import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTopic, overviewTopics, splitTopics } from '../../../src/web/doc/split.ts';
import { headingNames, termIndex } from '../../../src/web/doc/terms.ts';
import { FIXTURES, fixture, golden } from './golden.ts';

const terms = golden('terms.json');
const stickies = JSON.parse(fixture('sample-stickies.json'));

// 正解を作ったときと同じ手順で、本筋の画面のトピックを作る（全体像のカードを先頭に置くのは main だけ）
function rootTopics(name: string) {
  const given = name === 'main' ? overviewTopics(stickies) : [];
  const all = given.concat(splitTopics(fixture(`sample-${name}.md`)).topics);
  return all.map((p, i) => ({ ...makeTopic(p.title, p.gist, p.body), ...p, id: `t${i + 1}` }));
}

for (const name of FIXTURES) {
  test(`termIndex・headingNames: ${name}`, () => {
    const topics = rootTopics(name);
    const index = [...termIndex({ topics })].map(([term, v]) => ({ term, topic: topics.findIndex((t) => t.id === v.id), quoted: v.quoted }));
    assert.deepEqual(index, terms[name].index);
    assert.deepEqual(topics.map((t) => headingNames(t)), terms[name].headings);
  });
}
