import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

const turnSeat = (table) => table.hand.turn;
const find = (events, type) => events.find((e) => e.type === type);

test('a muflis hand: the lower hand wins the show', () => {
  const { table, act, events } = setup(2, { modeId: 'muflis', hands: { 0: 'AS AH AD', 1: '5S 3H 2D' } });
  act(turnSeat(table), 'show');
  const win = find(events, 'win');
  assert.deepEqual(win.winners.map((w) => w.seat), [1]);
});

test('changing modeId mid-hand affects only the next hand', () => {
  const { table, clock, act, events } = setup(2, { hands: { 0: 'AS AH AD', 1: '5S 3H 2D' } });
  table.modeId = 'muflis';
  act(turnSeat(table), 'show');
  assert.deepEqual(find(events, 'win').winners.map((w) => w.seat), [0]);
  clock.advance(60000);
  const starts = events.filter((e) => e.type === 'handStart');
  assert.equal(starts[0].mode.id, 'classic');
  assert.equal(starts[1].mode.id, 'muflis');
});

test('joker: face-up card comes from the deck after the deal, not from any hand, and is public', () => {
  const { table, act, events } = setup(2, { modeId: 'joker', hands: { 0: '2S 9D 9C', 1: 'KS KD 3C' }, extra: [{ r: 2, s: 'H' }] });
  assert.deepEqual(table.hand.joker, { r: 2, s: 'H' });
  for (const p of Object.values(table.hand.players)) assert.ok(!p.cards.some((c) => c.r === 2 && c.s === 'H'));
  act(turnSeat(table), 'show');
  const win = find(events, 'win');
  assert.deepEqual(win.winners.map((w) => w.seat), [0]);
  assert.equal(win.handName, 'Trail (wild)');
  assert.ok('handCat' in win && 'handBig' in win);
  assert.equal(table.lastResult.handName, 'Trail (wild)');
  assert.equal(table.lastResult.handCat, win.handCat);
});

test('non-joker modes have no joker card', () => {
  const { table } = setup(2);
  assert.equal(table.hand.joker, null);
});

test('handEnd summary and handStart carry the mode', () => {
  const { table, act, events, ends } = setup(2);
  act(turnSeat(table), 'show');
  assert.equal(ends[0].summary.mode, 'classic');
  assert.deepEqual(find(events, 'handStart').mode, { id: 'classic', name: 'Classic' });
});

test('a vote passed mid-hand: the show uses the old mode, the next hand the new one', () => {
  const { table, clock, act, events } = setup(2, { hands: { 0: 'AS AH AD', 1: '5S 3H 2D' } });
  table.proposeMode('u0', 'muflis');
  table.voteMode('u1', true);
  assert.equal(table.modeId, 'muflis');
  act(turnSeat(table), 'show');
  assert.deepEqual(find(events, 'win').winners.map((w) => w.seat), [0]);
  clock.advance(60000);
  const starts = events.filter((e) => e.type === 'handStart');
  assert.equal(starts[0].mode.id, 'classic');
  assert.equal(starts[1].mode.id, 'muflis');
});
