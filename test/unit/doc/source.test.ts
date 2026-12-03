import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubUrl, parseSource } from '../../../src/web/doc/source.ts';
import { golden } from './golden.ts';

const sources = golden('source.json');
for (const [name, c] of Object.entries<any>(sources)) {
  test(`parseSource・githubUrl: ${name}`, async () => {
    const src = parseSource(c.input);
    assert.deepEqual(src, c.source);
    for (const onRemote of [null, true, false]) {
      assert.deepEqual(
        {
          file: await githubUrl(src, onRemote, 'src/cart.js', 12, 20),
          single: await githubUrl(src, onRemote, 'src/a b/日本語.js', 5, 5),
          noRange: await githubUrl(src, onRemote, 'src/cart.js', 0, 0),
          noFile: await githubUrl(src, onRemote, '', 1, 1),
        },
        c.urls[`headOnRemote=${onRemote}`],
      );
    }
  });
}
