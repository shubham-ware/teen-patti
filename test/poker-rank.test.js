import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank7, compareRanks } from '../server/game/poker/hand-rank.js';
import { h } from './helpers.js';

const r = (s) => rank7(h(s));
test('names each category', () => {
  assert.equal(r('AS KS QS JS TS 2D 3C').name, 'Royal flush');
  assert.equal(r('9S KS QS JS TS 2D 3C').name, 'Straight flush');
  assert.equal(r('9S 9H 9D 9C TS 2D 3C').name, 'Four of a kind');
  assert.equal(r('9S 9H 9D TC TS 2D 3C').name, 'Full house');
  assert.equal(r('2S 7S 9S JS KS 2D 3C').name, 'Flush');
  assert.equal(r('5S 6H 7D 8C 9S 2D KC').name, 'Straight');
  assert.equal(r('9S 9H 9D 4C TS 2D 3C').name, 'Three of a kind');
  assert.equal(r('9S 9H 4D 4C TS 2D 3C').name, 'Two pair');
  assert.equal(r('9S 9H 4D 6C TS 2D 3C').name, 'Pair');
  assert.equal(r('9S QH 4D 6C TS 2D 3C').name, 'High card');
});
test('the wheel is a five-high straight', () => {
  assert.equal(r('AS 2H 3D 4C 5S 9D KC').name, 'Straight');
  assert.equal(compareRanks(r('AS 2H 3D 4C 5S 9D KC'), r('2S 3H 4D 5C 6S 9D KC')), -1);
  assert.equal(compareRanks(r('AS 2S 3S 4S 5S 9D KC'), r('2H 3H 4H 5H 6H 9D KC')), -1); // steel wheel < 6-high SF
});
test('best five of seven', () => {
  assert.deepEqual(r('9S 9H 9D TC TS TD 3C').key, [10, 9]);           // two trips: tens full of nines
  assert.equal(compareRanks(r('AS 3S 5S 7S 9S JS 2D'), r('KS 3S 5S 7S 9S JS 2D')), 1); // six suited: best five
  assert.equal(r('AS 3S 5S 7S 9S JS 2D').best.length, 5);
});
test('kickers decide, a shared board ties', () => {
  assert.equal(compareRanks(r('AS AH KD 7C 5S 3D 2C'), r('AS AH QD 7C 5S 3D 2C')), 1);
  assert.equal(compareRanks(r('9S 9H 4D 4C AS 2D 3C'), r('9S 9H 4D 4C KS 2D 3C')), 1); // two pair kicker
  assert.equal(compareRanks(r('AS KS QD JC TS 2D 3C'), r('AH KH QD JC TS 4D 5C')), 0);  // board straight
  assert.equal(compareRanks(r('9S 9H 9D 9C 2S 3D 4C'), r('9S 9H 9D 9C 2H 3H 4H')), 0); // quads, same kicker
});
