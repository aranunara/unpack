import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overviewTopics, splitTopics } from '../../../src/web/doc/split.ts';
import { FIXTURES, fixture, golden, json } from './golden.ts';

const split = golden('split.json');
for (const name of FIXTURES) {
  test(`splitTopics: ${name}`, () => {
    assert.deepEqual(json(splitTopics(fixture(`sample-${name}.md`))), split[name]);
  });
}

test('overviewTopics', () => {
  const stickies = JSON.parse(fixture('sample-stickies.json'));
  assert.deepEqual(json(overviewTopics(stickies)), golden('overview.json'));
});
