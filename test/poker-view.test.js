import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPokerView } from '../server/game/poker/view.js';
import { PokerTable } from '../server/game/poker/table.js';
import { fakeClock, h } from './helpers.js';
import { pokerSetup } from './poker-helpers.js';

const BOARD = '2C 7D 9H JC 3S';
const cardCount = (v) => (JSON.stringify(v).match(/"r":/g) ?? []).length;

const toFlop = (act) => { act(0, 'call'); act(1, 'call'); act(2, 'check'); };

test("a player sees their own hole cards and nobody else's", () => {
  const { table } = pokerSetup(3, { holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' } });
  const v = buildPokerView(table, 'p0');
  assert.deepEqual(v.me.cards, h('AS AH'));
  assert.deepEqual(v.seats[0].cards, h('AS AH'));
  assert.equal(v.seats[1].cards, null);
  assert.equal(v.seats[1].cardCount, 2);
  assert.equal(v.seats[2].cards, null);
  assert.equal(v.me.hand, null); // no board yet
  assert.equal(cardCount(v), 2 * 2); // own cards, in me and in seats[0] — and nothing else
});

test('a spectator sees no hole cards and only the dealt board', () => {
  const { table, act } = pokerSetup(3, { holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' }, board: BOARD });
  toFlop(act);
  const v = buildPokerView(table, null);
  assert.equal(v.board.length, 3);
  assert.equal(v.me.seat, null);
  assert.equal(v.me.cards, null);
  assert.ok(v.seats.filter(Boolean).every((s) => s.cards === null && s.hand === null && s.cardCount === 2));
  const json = JSON.stringify(v);
  assert.equal(cardCount(v), 3);
  assert.ok(!json.includes('_deck'));
  assert.ok(!json.includes('deck'));
  // an outsider logged in but not seated sees the same
  assert.equal(cardCount(buildPokerView(table, 'nobody')), 3);
});

test('hand names appear once the flop is out, for your own cards only', () => {
  const { table, act } = pokerSetup(3, { holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' }, board: BOARD });
  toFlop(act);
  const v = buildPokerView(table, 'p0');
  assert.equal(v.me.hand, 'Pair');
  assert.equal(v.seats[0].hand, 'Pair');
  assert.equal(v.seats[1].hand, null);
  assert.equal(v.street, 'flop');
});

test('showdown reveals the live hands with names; folded hands stay hidden', () => {
  const { table, act } = pokerSetup(3, { holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' }, board: BOARD });
  toFlop(act);
  act(1, 'check'); act(2, 'fold'); act(0, 'check');
  act(1, 'check'); act(0, 'check');
  act(1, 'check'); act(0, 'check');
  assert.equal(table.phase, 'result');
  const v = buildPokerView(table, null);
  assert.deepEqual(v.seats[0].cards, h('AS AH'));
  assert.deepEqual(v.seats[1].cards, h('KS KH'));
  assert.equal(v.seats[0].hand, 'Pair');
  assert.equal(v.seats[1].hand, 'Pair');
  assert.equal(v.seats[2].cards, null);
  assert.equal(v.seats[2].hand, null);
  assert.equal(v.seats[2].folded, true);
  assert.equal(v.lastResult.reason, 'showdown');
  assert.equal(v.board.length, 5);
  // the folded player still sees their own cards
  assert.deepEqual(buildPokerView(table, 'p2').me.cards, h('QS QH'));
  // a win by fold reveals nothing
  const f = pokerSetup(3, { holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' } });
  f.act(0, 'fold'); f.act(1, 'fold');
  const fv = buildPokerView(f.table, null);
  assert.equal(fv.phase, 'result');
  assert.ok(fv.seats.filter(Boolean).every((s) => s.cards === null));
  assert.equal(cardCount({ ...fv, lastResult: null }), 0);
});

test('lastResult is only sent in the result phase', () => {
  const { table, act } = pokerSetup(3);
  assert.equal(buildPokerView(table, 'p0').lastResult, null);
  act(0, 'fold'); act(1, 'fold');
  assert.notEqual(buildPokerView(table, 'p0').lastResult, null);
  table.clock.advance(6000);
  assert.equal(buildPokerView(table, 'p0').lastResult, null);
});

test('pots and blinds markers', () => {
  const { table } = pokerSetup(3);
  const v = buildPokerView(table, 'p0');
  assert.deepEqual(v.pots, [{ amount: 15, eligible: [0, 1, 2] }]);
  assert.equal(v.pot, 15);
  assert.deepEqual(v.seats.slice(0, 3).map((s) => [s.isButton, s.isSmallBlind, s.isBigBlind]), [
    [true, false, false], [false, true, false], [false, false, true],
  ]);
  assert.equal(v.seats[1].bet, 5);
  assert.equal(v.seats[2].bet, 10);
  assert.equal(v.currentBet, 10);
  assert.equal(v.turnSeat, 0);
  assert.equal(v.turnEndsIn, 30000);
  assert.deepEqual(v.settings, { smallBlind: 5, bigBlind: 10, turnSeconds: 30 });
  assert.equal(v.me.actions.call, 10);
  assert.equal(buildPokerView(table, 'p1').me.actions.fold, false);
});

test('pots split around an all-in', () => {
  const { table, act } = pokerSetup(3, { chips: [10000, 10000, 100] });
  act(0, 'call'); act(1, 'call');
  act(2, 'raise', 100);
  act(0, 'call'); act(1, 'call');
  const v = buildPokerView(table, null);
  assert.equal(v.seats[2].allIn, true);
  assert.equal(v.pot, 300);
  assert.deepEqual(v.pots, [{ amount: 300, eligible: [0, 1, 2] }]);
});

test('between hands only the last button shows; handNumber is null before this table deals', () => {
  const clock = fakeClock();
  const t = new PokerTable({ settings: { bigBlind: 10, turnSeconds: 30 }, clock, handNumber: 41 });
  t.sit('a', 'A', 1000, 0);
  let v = buildPokerView(t, 'a');
  assert.equal(v.handNumber, null);
  assert.equal(v.phase, 'waiting');
  assert.equal(v.street, null);
  assert.deepEqual(v.pots, []);
  assert.equal(v.turnSeat, null);
  assert.equal(v.seats[0].isButton, false);
  t.sit('b', 'B', 1000, 1);
  clock.advance(5000);
  assert.equal(buildPokerView(t, 'a').handNumber, 42);
  t.act(t.hand.turn === 0 ? 'a' : 'b', { type: 'fold', seq: t.hand.seq });
  clock.advance(6000);
  v = buildPokerView(t, 'a');
  assert.equal(v.phase, 'countdown');
  assert.equal(v.handNumber, 42);
  assert.equal(v.seats[0].isButton, true);
  assert.equal(v.seats[0].isSmallBlind, false);
  assert.equal(v.seats[0].inHand, false);
});

test('during a runout there is no turn and the board fills in', () => {
  const { table, act } = pokerSetup(3, { chips: [100, 100, 100], holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' }, board: BOARD });
  act(0, 'raise', 100); act(1, 'call'); act(2, 'call');
  const v = buildPokerView(table, null);
  assert.equal(v.phase, 'playing');
  assert.equal(v.turnSeat, null);
  assert.equal(v.turnEndsIn, null);
  assert.equal(cardCount(v), v.board.length);
});

test('lastResult.best (the winning five cards) is in the result phase only', () => {
  const { table, act } = pokerSetup(3, { holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' }, board: BOARD });
  toFlop(act);
  assert.equal(buildPokerView(table, 'p1').lastResult, null); // playing: no lastResult, so no best
  act(1, 'check'); act(2, 'check'); act(0, 'check');
  act(1, 'check'); act(2, 'check'); act(0, 'check');
  act(1, 'check'); act(2, 'check'); act(0, 'check');
  const v = buildPokerView(table, 'p1');
  assert.equal(v.phase, 'result');
  assert.deepEqual(Object.keys(v.lastResult.best), ['0']);
  assert.equal(v.lastResult.best[0].length, 5);
  assert.deepEqual(v.lastResult.best, table.lastResult.best);
});
