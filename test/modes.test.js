import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, modeById, bestWithWilds } from '../server/game/modes.js';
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

const AK = { joker: null };
test('ak47: one wild makes the best hand from distinct cards', () => {
  const m = modeById('ak47');
  assert.equal(m.describe(h('4S QH QD'), AK).name, 'Trail (wild)');
  assert.equal(m.describe(h('7S QS JS'), AK).name, 'Pure Sequence (wild)'); // K-Q-J or Q-J-T suited
  assert.equal(m.describe(h('2S 3S 9D'), AK).name, 'High Card'); // no wilds
});
test('ak47: two wilds → trail of the natural card; three → trail of aces', () => {
  assert.deepEqual(bestWithWilds(h('AS KH 9D'), (c) => [14, 13, 4, 7].includes(c.r)).key, [9]);
  assert.deepEqual(bestWithWilds(h('AS KH 4D'), (c) => [14, 13, 4, 7].includes(c.r)).key, [14]);
});
test('joker: a wild never copies a card already in the hand', () => {
  const isWild = (c) => c.r === 5;
  const best = bestWithWilds(h('AS 9S 5D'), isWild);
  assert.deepEqual([best.cat, best.key], [2, [14, 13, 9]]); // Color A-K-9 (K♠), not "A♠ A♠ 9♠"
});
test('joker mode uses the face-up card for wild ranks', () => {
  const m = modeById('joker');
  const ctx = { joker: { r: 9, s: 'H' } };
  assert.deepEqual(m.wildRanks(ctx), [9]);
  assert.equal(m.compare(h('9S 2D 2C'), h('KS KD 3C'), ctx), 1); // trail of 2s beats pair of kings
});
test('a wild-made hand ties the same natural hand', () => {
  const m = modeById('ak47');
  assert.equal(m.compare(h('4S QH QD'), h('QS QC QD'), AK), 0);
});

test('a wild card may stand for itself', () => {
  const ak = (c) => [14, 13, 4, 7].includes(c.r);
  assert.deepEqual(bestWithWilds(h('5D 4D 3D'), (c) => c.r === 5).key, [5]);
  const m = modeById('ak47');
  assert.deepEqual(bestWithWilds(h('AS 3S 2S'), ak).key, [15]); // natural A-2-3 pure sequence
  assert.equal(m.compare(h('KH QH JH'), h('QH JH TH'), AK), 1);
  assert.equal(modeById('joker').compare(h('5D 4D 3D'), h('4S 3S 2S'), { joker: { r: 5, s: 'H' } }), 1);
});
