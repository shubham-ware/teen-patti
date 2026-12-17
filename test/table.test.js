import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Table } from '../server/game/table.js';
import { fakeClock, setup, sumDeltas, SETTINGS } from './helpers.js';

test('a hand needs two eligible players', () => {
  const clock = fakeClock();
  const t = new Table({ settings: SETTINGS, clock });
  t.sit('a', 'A', 1000, 0);
  clock.advance(10000);
  assert.equal(t.phase, 'waiting');
  t.sit('b', 'B', 5, 3); // can't afford boot → not eligible
  clock.advance(10000);
  assert.equal(t.phase, 'waiting');
  t.sit('c', 'C', 1000, 5);
  assert.equal(t.phase, 'countdown');
  clock.advance(5000);
  assert.equal(t.phase, 'playing');
  assert.equal(t.hand.pot, 20);
  assert.equal(t.seats[0].chips, 990);
  assert.equal(t.seats[3].chips, 5);
  assert.deepEqual(Object.keys(t.hand.players).map(Number).sort(), [0, 5]);
});

test('first action is left of dealer; blind chaal = stake, seen chaal = 2x stake', () => {
  const { table, act } = setup(3);
  assert.equal(table.hand.dealer, 0);
  assert.equal(table.hand.turn, 1);
  act(1, 'chaal');
  assert.equal(table.seats[1].chips, 10000 - 10 - 10);
  table.act('u2', { type: 'see' });
  act(2, 'chaal');
  assert.equal(table.seats[2].chips, 10000 - 10 - 20);
  assert.equal(table.hand.pot, 30 + 10 + 20);
  assert.equal(table.hand.turn, 0);
});

test('seeing cards does not use the turn', () => {
  const { table } = setup(3);
  table.act('u2', { type: 'see' });
  assert.equal(table.hand.turn, 1);
  assert.equal(table.hand.players[2].seen, true);
});

test('raise doubles the stake', () => {
  const { table, act } = setup(3);
  act(1, 'raise');
  assert.equal(table.hand.stake, 20);
  assert.equal(table.seats[1].chips, 10000 - 10 - 20);
  act(2, 'chaal');
  assert.equal(table.seats[2].chips, 10000 - 10 - 20);
});

test('raise is refused at the chaal limit', () => {
  const { table, act } = setup(3, { settings: { chaalLimitX: 2 } });
  act(1, 'raise');
  assert.equal(table.hand.stake, 20);
  assert.throws(() => act(2, 'raise'), /limit/i);
  assert.equal(table.actionsFor('u2').raise, null);
});

test('a second action with the same seq is rejected (two devices tap at once)', () => {
  const { table } = setup(3);
  const s = table.hand.seq;
  table.act('u1', { type: 'chaal', seq: s });
  assert.throws(() => table.act('u1', { type: 'chaal', seq: s }), /stale|turn/i);
  assert.equal(table.seats[1].chips, 10000 - 20);
});

test('acting out of turn is rejected', () => {
  const { act } = setup(3);
  assert.throws(() => act(2, 'chaal'), /turn/i);
});

test('last player remaining wins; deltas sum to zero', () => {
  const { table, act, ends } = setup(2);
  act(1, 'pack');
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].deltas, { u0: 10, u1: -10 });
  assert.equal(table.seats[0].chips, 10010);
  assert.equal(table.phase, 'result');
  assert.equal(table.lastResult.reason, 'fold');
});

test('show: better hand wins and both hands are public', () => {
  const { table, act, ends } = setup(2, { hands: { 0: 'AS AH AD', 1: 'KS QH 2D' } });
  act(1, 'chaal'); // blind 10
  act(0, 'show'); // show costs 2x stake = 20, blind or seen
  assert.deepEqual(ends[0].deltas, { u0: 20, u1: -20 });
  assert.equal(Object.keys(table.lastResult.reveals).length, 2);
  assert.equal(table.lastResult.handName, 'Trail');
});

test('show costs 2x the current stake, blind or seen', () => {
  const { table, act, ends } = setup(2, { hands: { 0: 'KS QH 2D', 1: 'AS AH AD' } });
  act(1, 'chaal'); // blind 10
  assert.equal(table.actionsFor('u0').show, 20); // blind: 2x stake, not the blind chaal of 10
  table.act('u0', { type: 'see' });
  assert.equal(table.actionsFor('u0').show, 20); // seen: still 2x stake
  act(0, 'show'); // loses: boot 10 + show 20
  assert.deepEqual(ends[0].deltas, { u0: -30, u1: 30 });
});

test('show needs chips for 2x the stake', () => {
  const { table, act } = setup(2);
  act(1, 'chaal'); // blind 10
  table.seats[0].chips = 15; // enough for a blind chaal, not a show
  assert.equal(table.actionsFor('u0').show, null);
  assert.throws(() => act(0, 'show'), /chips/i);
});

test('show tie: the player who asked loses', () => {
  const { act, ends } = setup(2, { hands: { 0: 'AS KH 9D', 1: 'AH KD 9C' } });
  act(1, 'show');
  assert.deepEqual(ends[0].winnerIds, ['u0']);
});

test('show only when exactly two players remain', () => {
  const { table, act } = setup(3);
  assert.throws(() => act(1, 'show'), /two/i);
  assert.equal(table.actionsFor('u1').show, null);
});

function sideshowSetup(hands) {
  const s = setup(3, { hands });
  s.table.act('u1', { type: 'see' });
  s.act(1, 'chaal'); // seen: 20
  s.table.act('u2', { type: 'see' });
  return s;
}

test('side-show accepted: loser packs, only the two get each other\'s cards', () => {
  const { table, act } = sideshowSetup({ 1: 'AS AH AD', 2: 'KS QH 2D' });
  act(2, 'sideshow');
  assert.equal(table.seats[2].chips, 10000 - 10 - 20);
  assert.deepEqual(table.hand.sideshow && [table.hand.sideshow.from, table.hand.sideshow.to], [2, 1]);
  assert.throws(() => table.act('u0', { type: 'sideshowReply', accept: true }), /side-show/i);
  table.act('u1', { type: 'sideshowReply', accept: true });
  assert.equal(table.hand.players[2].packed, true);
  assert.equal(table.hand.players[1].packed, false);
  assert.ok(table.hand.privateReveals.u1[2]);
  assert.ok(table.hand.privateReveals.u2[1]);
  assert.equal(table.hand.privateReveals.u0, undefined);
  assert.equal(table.hand.turn, 0);
});

test('side-show tie: requester packs', () => {
  const { table, act } = sideshowSetup({ 1: 'AS KH 9D', 2: 'AH KD 9C' });
  act(2, 'sideshow');
  table.act('u1', { type: 'sideshowReply', accept: true });
  assert.equal(table.hand.players[2].packed, true);
});

test('side-show denied or timed out: turn passes, chips stay in pot', () => {
  const { table, act, clock } = sideshowSetup({});
  act(2, 'sideshow');
  table.act('u1', { type: 'sideshowReply', accept: false });
  assert.equal(table.hand.players[2].packed, false);
  assert.equal(table.hand.turn, 0);

  const s2 = sideshowSetup({});
  s2.act(2, 'sideshow');
  s2.clock.advance(15000);
  assert.equal(s2.table.hand.sideshow, null);
  assert.equal(s2.table.hand.turn, 0);
  assert.equal(s2.table.hand.players[0].packed, false);
  void clock;
});

test('side-show needs the requester and previous player seen, and 3+ players', () => {
  const { table, act } = setup(3);
  table.act('u1', { type: 'see' });
  assert.throws(() => act(1, 'sideshow'), /seen/i); // previous player (seat 0) is blind
  const two = setup(2);
  two.table.act('u1', { type: 'see' });
  two.table.act('u0', { type: 'see' });
  assert.throws(() => two.act(1, 'sideshow'), /3/);
});

test('pot limit forces showdown; tie splits with remainder to first winner clockwise from dealer', () => {
  const { act, ends, table } = setup(3, {
    settings: { boot: 1, potLimitX: 5 },
    hands: { 0: 'AS KH 9D', 1: '2S 3H 5D', 2: 'AH KD 9C' },
  });
  act(1, 'chaal');
  act(2, 'chaal'); // pot 5 -> showdown
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].deltas, { u0: 1, u1: -2, u2: 1 });
  assert.equal(table.lastResult.reason, 'potlimit');
  assert.deepEqual(table.lastResult.winners.map((w) => [w.seat, w.amount]), [[2, 3], [0, 2]]);
});

test('turn timeout packs; two missed hands in a row → sitting out', () => {
  const { table, clock } = setup(3);
  clock.advance(30000); // seat 1 times out
  assert.equal(table.hand.players[1].packed, true);
  assert.equal(table.hand.turn, 2);
  // finish hand: 2 packs, 0 wins
  table.act('u2', { type: 'pack', seq: table.hand.seq });
  assert.equal(table.phase, 'result');
  clock.advance(6000 + 5000); // next hand, dealer seat 1, first to act seat 2
  assert.equal(table.phase, 'playing');
  assert.equal(table.hand.dealer, 1);
  assert.equal(table.hand.turn, 2);
  table.act('u2', { type: 'chaal', seq: table.hand.seq });
  table.act('u0', { type: 'chaal', seq: table.hand.seq });
  clock.advance(30000); // seat 1 times out again
  assert.equal(table.hand.players[1].packed, true);
  table.act('u2', { type: 'pack', seq: table.hand.seq });
  clock.advance(6000);
  assert.equal(table.seats[1].sittingOut, true);
});

test('standing up on your turn packs and passes the turn; seat frees after the hand', () => {
  const { table, ends, clock } = setup(3);
  table.stand('u1');
  assert.equal(table.hand.players[1].packed, true);
  assert.equal(table.hand.turn, 2);
  table.act('u2', { type: 'pack', seq: table.hand.seq });
  assert.equal(sumDeltas(ends[0].deltas), 0);
  clock.advance(6000);
  assert.equal(table.seats[1], null);
});

test('admin chips added mid-hand raise the balance, not the pot; deltas still sum to zero', () => {
  const { table, act, ends } = setup(2);
  table.addChips('u1', 500);
  assert.equal(table.seats[1].chips, 10000 - 10 + 500);
  assert.equal(table.hand.pot, 20);
  act(1, 'pack');
  assert.deepEqual(ends[0].deltas, { u0: 10, u1: -10 });
  assert.equal(table.seats[1].chips, 10490);
});

test('a tip-style negative addChips is not a top-up', () => {
  const { table } = setup(2);
  table.addChips('u1', -50, { topUp: false });
  assert.equal(table.seats[1].chips, 10000 - 10 - 50);
  assert.equal(table.seats[1].session.topUps, 0);
  table.addChips('u1', 500);
  assert.equal(table.seats[1].session.topUps, 500);
});

test('a player who cannot afford the chaal can only pack', () => {
  const { table, act } = setup(3, { chips: [1000, 15, 1000] });
  assert.equal(table.actionsFor('u1').chaal, null);
  assert.equal(table.actionsFor('u1').pack, true);
  assert.throws(() => act(1, 'chaal'), /chips/i);
});

test('voluntary action resets missed-timeout count', () => {
  const { table, clock } = setup(3);
  clock.advance(30000);
  assert.equal(table.seats[1].missed, 1);
  table.act('u2', { type: 'chaal', seq: table.hand.seq });
  table.act('u0', { type: 'pack', seq: table.hand.seq });
  clock.advance(6000 + 5000);
  table.act('u1', { type: 'see' });
  assert.equal(table.seats[1].missed, 1); // seeing is not a turn action
  table.act('u2', { type: 'chaal', seq: table.hand.seq });
  table.act('u0', { type: 'chaal', seq: table.hand.seq });
  table.act('u1', { type: 'chaal', seq: table.hand.seq });
  assert.equal(table.seats[1].missed, 0);
});

test('side-show target leaving mid-request does not stall the hand', () => {
  const { table, act, clock } = sideshowSetup({});
  act(2, 'sideshow');
  table.stand('u1');
  assert.equal(table.hand.sideshow, null);
  assert.equal(table.hand.players[1].packed, true);
  assert.equal(table.hand.turn, 0);
  clock.advance(30000); // seat 0 times out → seat 2 wins, hand must not hang
  assert.equal(table.phase, 'result');
});

test('seeing cards on your own turn does not cancel the turn timer (walk-away still packs)', () => {
  const { table, clock } = setup(3);
  table.act('u1', { type: 'see' });
  clock.advance(30000);
  assert.equal(table.hand.players[1].packed, true);
  assert.equal(table.seats[1].missed, 1);
  assert.equal(table.hand.turn, 2);
});

test('a side-show bet that reaches the pot limit ends the hand in a showdown', () => {
  const { table, act, ends } = setup(3, { settings: { potLimitX: 7 }, hands: { 0: 'AS AH AD' } });
  table.act('u1', { type: 'see' });
  act(1, 'chaal'); // pot 50
  table.act('u2', { type: 'see' });
  act(2, 'sideshow'); // pot 70 = limit
  assert.equal(table.phase, 'result');
  assert.equal(table.lastResult.reason, 'potlimit');
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].winnerIds, ['u0']);
});

test('players leaving during a pending side-show settle the hand exactly once', () => {
  const { table, act, ends, clock } = setup(3);
  table.act('u1', { type: 'see' });
  act(1, 'chaal');
  table.act('u2', { type: 'see' });
  act(2, 'sideshow');
  table.stand('u0');
  table.stand('u1');
  clock.advance(60000);
  assert.equal(ends.length, 1);
  assert.equal(sumDeltas(ends[0].deltas), 0);
  const total = table.seats.filter(Boolean).reduce((a, s) => a + s.chips, 0);
  assert.equal(total, 10000 - 10 - 20 + 70); // only u2 remains: paid boot + side-show, won the 70 pot
});
