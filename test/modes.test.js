import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, modeById } from '../server/game/modes.js';
import { h } from './helpers.js';

test('modeById falls back to classic', () => {
  assert.equal(modeById('nope').id, 'classic');
  assert.deepEqual(MODES.map((m) => m.id).slice(0, 2), ['classic', 'muflis']);
});
test('classic ranks as today', () => {
  const m = modeById('classic');
  assert.equal(m.compare(h('AS AH AD'), h('KS QS JS'), { joker: null }), 1);
  assert.deepEqual(m.describe(h('AS KS QS'), { joker: null }), { name: 'Pure Sequence', cat: 4, big: true });
});
test('muflis: the Classic order exactly reversed', () => {
  const m = modeById('muflis');
  const ctx = { joker: null };
  assert.equal(m.compare(h('5S 3H 2D'), h('AS AH AD'), ctx), 1);
  assert.equal(m.compare(h('5S 3H 2D'), h('6S 3H 2D'), ctx), 1);
  assert.equal(m.compare(h('AS 2H 3D'), h('AS KH QD'), ctx), 1); // A-2-3 is below A-K-Q in Classic
  assert.equal(m.compare(h('5S 3H 2D'), h('5C 3D 2H'), ctx), 0);
  assert.equal(m.describe(h('5S 3H 2D'), ctx).big, true);
});
