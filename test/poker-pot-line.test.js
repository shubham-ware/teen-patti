import { test } from 'node:test';
import assert from 'node:assert/strict';
import { potLine } from '../public/js/poker-pot-line.js';

test('no all-in: one pot, no breakdown line', () => {
  assert.equal(potLine([{ amount: 300, eligible: [0, 1, 2] }]), '');
  assert.equal(potLine([]), '');
});

test('a short all-in makes a main pot and a side pot', () => {
  assert.equal(potLine([{ amount: 7950, eligible: [0, 3, 6] }, { amount: 6700, eligible: [0, 6] }]), 'Pot 7,950 · Side 6,700');
  assert.equal(potLine([{ amount: 600, eligible: [0, 1, 2] }, { amount: 400, eligible: [0, 1] }, { amount: 100, eligible: [0, 2] }]), 'Pot 600 · Side 400 · Side 100');
});

test('an uncalled excess going back to one player is not a side pot', () => {
  // A shoved 500, B called all-in for 200: the 300 only A can win is A's own chips coming back.
  assert.equal(potLine([{ amount: 400, eligible: [0, 1] }, { amount: 300, eligible: [0] }]), '');
  assert.equal(potLine([{ amount: 900, eligible: [0, 1, 2] }, { amount: 400, eligible: [0, 1] }, { amount: 50, eligible: [1] }]), 'Pot 900 · Side 400');
});
