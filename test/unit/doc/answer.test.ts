import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shapeAnswer } from '../../../src/web/doc/answer.ts';
import { golden } from './golden.ts';

const answers = golden('answers.json');
for (const [name, c] of Object.entries<any>(answers)) {
  test(`shapeAnswer: ${name}`, () => {
    assert.deepEqual(shapeAnswer(c.input), c.shaped);
  });
}
