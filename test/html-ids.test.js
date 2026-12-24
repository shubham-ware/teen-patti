import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// getElementById returns the first match: a repeated id silently wires a script to the wrong element.
test('no page repeats an element id', () => {
  for (const f of readdirSync('public').filter((n) => n.endsWith('.html'))) {
    const ids = [...readFileSync(`public/${f}`, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    assert.deepEqual(dupes, [], `${f} repeats ${dupes.join(', ')}`);
  }
});
