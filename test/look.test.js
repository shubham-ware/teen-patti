import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatName } from '../public/js/look.js';

test('seatName: badge before, VIP star after, (you) last; plain without a look', () => {
  assert.equal(seatName({ name: 'Ana' }, false), 'Ana');
  assert.equal(seatName({ name: 'Ana', look: { badge: '👑', vip: true } }, true), '👑 Ana ★ (you)');
  assert.equal(seatName({ name: 'Ben', look: { badge: null, vip: false } }, false), 'Ben');
});
