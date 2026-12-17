import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PokerTable, POKER_SEATS } from '../server/game/poker/table.js';
import { Table } from '../server/game/table.js';
import { fakeClock, SETTINGS, h } from './helpers.js';
import { pokerSetup } from './poker-helpers.js';

const sum = (d) => Object.values(d).reduce((a, b) => a + b, 0);
const RESULT = 6000;
const COUNTDOWN = 5000;

test('a poker table has 9 seats and says which game it is; a Teen Patti table says teenpatti', () => {
  const t = new PokerTable({ settings: { bigBlind: 10, turnSeconds: 30 }, clock: fakeClock() });
  assert.equal(POKER_SEATS, 9);
  assert.equal(t.seats.length, 9);
  assert.equal(t.game, 'poker');
  assert.equal(t.phase, 'waiting');
  assert.equal(new Table({ settings: SETTINGS, clock: fakeClock() }).game, 'teenpatti');
});

test('blinds are posted and the first player is left of the big blind', () => {
  const { table, events } = pokerSetup(4);
  assert.equal(table.hand.button, 0);
  assert.equal(table.seats[1].chips, 9995); assert.equal(table.seats[2].chips, 9990);
  assert.equal(table.hand.currentBet, 10); assert.equal(table.hand.turn, 3);
  assert.deepEqual(table.actionsFor('p3'), { fold: true, check: false, call: 10, raise: { min: 20, max: 10000 } });
  assert.deepEqual(table.actionsFor('p0'), { fold: false, check: false, call: null, raise: null });
  assert.deepEqual(table.hand.order, [1, 2, 3, 0]);
  assert.equal(table.hand.players[1].cards.length, 2);
  assert.equal('deck' in table.hand, false);
  assert.deepEqual(events.slice(0, 4), [
    { type: 'handStart', number: 1, button: 0, sbSeat: 1, bbSeat: 2, smallBlind: 5, bigBlind: 10 },
    { type: 'deal', order: [1, 2, 3, 0] },
    { type: 'blind', seat: 1, amount: 5 },
    { type: 'blind', seat: 2, amount: 10 },
  ]);
});

test('heads-up: button is small blind, first preflop, last after', () => {
  const { table, act } = pokerSetup(2);
  assert.equal(table.hand.sbSeat, 0); assert.equal(table.hand.bbSeat, 1); assert.equal(table.hand.turn, 0);
  act(0, 'call'); act(1, 'check');
  assert.equal(table.hand.street, 'flop'); assert.equal(table.hand.turn, 1);
});

test('the big blind gets an option when everyone limps', () => {
  const { table, act } = pokerSetup(3);
  act(0, 'call'); act(1, 'call');
  assert.equal(table.hand.street, 'preflop'); assert.equal(table.hand.turn, 2);
  assert.equal(table.actionsFor('p2').check, true);
});

test('a raise must be at least the last raise; a re-raise reopens the action', () => {
  const { table, act, events } = pokerSetup(3);
  assert.throws(() => act(0, 'raise', 15), { message: 'Raise to at least 20' });
  act(0, 'raise', 30);                       // raise by 20
  assert.equal(table.actionsFor('p1').raise.min, 50);
  act(1, 'raise', 80);                       // raise by 50
  act(2, 'call');
  assert.equal(table.hand.street, 'preflop'); assert.equal(table.hand.turn, 0);
  assert.equal(table.actionsFor('p0').raise.min, 130);
  assert.equal(table.actionsFor('p0').call, 50);
  assert.deepEqual(events.filter((e) => e.type === 'action'), [
    { type: 'action', seat: 0, kind: 'raise', amount: 30, to: 30 },
    { type: 'action', seat: 1, kind: 'raise', amount: 75, to: 80 },
    { type: 'action', seat: 2, kind: 'call', amount: 70, to: 80 },
  ]);
});

test('the first bet on a street is a bet of at least the big blind', () => {
  const { table, act, events } = pokerSetup(3);
  act(0, 'call'); act(1, 'call'); act(2, 'check');
  assert.equal(table.hand.street, 'flop');
  assert.equal(table.hand.turn, 1);
  assert.equal(table.hand.currentBet, 0);
  assert.deepEqual(table.actionsFor('p1'), { fold: true, check: true, call: null, raise: { min: 10, max: 9990 } });
  assert.throws(() => act(1, 'call'), /Nothing to call/);
  act(1, 'raise', 25);
  assert.deepEqual(events.at(-2), { type: 'action', seat: 1, kind: 'bet', amount: 25, to: 25 });
  assert.throws(() => act(2, 'check'), /cannot check/);
  assert.equal(table.actionsFor('p2').raise.min, 50);
});

test('everyone folds to the big blind: they win the blinds, nothing shown, deltas sum to zero', () => {
  const { table, act, ends, events } = pokerSetup(3);
  act(0, 'fold'); act(1, 'fold');
  const end = ends.at(-1);
  assert.equal(end.summary.reason, 'fold');
  assert.deepEqual(end.deltas, { p0: 0, p1: -5, p2: 5 });
  assert.equal(Object.values(end.deltas).reduce((a, b) => a + b), 0);
  assert.deepEqual(events.find((e) => e.type === 'win').reveals, {});
  assert.equal(table.phase, 'result');
  assert.deepEqual(end.winnerIds, ['p2']);
  assert.deepEqual(end.stats, { p0: { won: false }, p1: { won: false }, p2: { won: true } });
  assert.equal(end.pot, 15);
  assert.equal(end.summary.mode, 'poker');
  assert.equal(end.summary.handName, null);
  assert.deepEqual(end.summary.winners, [{ userId: 'p2', amount: 15 }]);
  assert.equal(table.seats[2].chips, 10005);
  assert.deepEqual(table.lastResult.pots, [{ amount: 15, winners: [2] }]);
});

test('streets deal 3, 1, 1 cards and the best hand wins at showdown', () => {
  const { table, act, ends, events } = pokerSetup(2, { holes: { 0: 'AS AH', 1: 'KS KH' }, board: '2C 7D 9H JS 3D' });
  act(0, 'call'); act(1, 'check');
  assert.equal(table.hand.board.length, 3);
  act(1, 'check'); act(0, 'check'); assert.equal(table.hand.board.length, 4);
  act(1, 'check'); act(0, 'check'); assert.equal(table.hand.board.length, 5);
  act(1, 'check'); act(0, 'check');
  const end = ends.at(-1);
  assert.equal(end.summary.handName, 'Pair'); assert.deepEqual(end.winnerIds, ['p0']);
  assert.deepEqual(end.deltas, { p0: 10, p1: -10 });
  assert.deepEqual(events.filter((e) => e.type === 'street').map((e) => [e.street, e.board.length]), [['flop', 3], ['turn', 4], ['river', 5]]);
  const win = events.find((e) => e.type === 'win');
  assert.equal(win.reason, 'showdown');
  assert.deepEqual(win.hands, { 0: 'Pair', 1: 'Pair' });
  assert.deepEqual(Object.keys(win.reveals), ['0', '1']);
  assert.deepEqual(win.winners, [{ seat: 0, userId: 'p0', name: 'P0', amount: 20 }]);
  assert.equal(end.summary.board.length, 5);
  assert.equal(table.seats[0].chips, 10010);
});

test('a tied showdown splits, the odd chip to the first winner left of the button', () => {
  // Royal flush on the board: everyone still in ties. p0 bets 11 on the flop and folds to a raise,
  // so the pot is 21 + 32 + 32 = 85, split 43 / 42 between p1 (left of the button) and p2.
  const { table, act, ends, events } = pokerSetup(3, {
    holes: { 0: '4C 5C', 1: '2H 3D', 2: '2D 3H' }, board: 'AS KS QS JS TS',
  });
  act(0, 'call'); act(1, 'call'); act(2, 'check');
  act(1, 'check'); act(2, 'check');
  act(0, 'raise', 11);                       // a bet of 11
  act(1, 'raise', 22);                       // raise by 11
  act(2, 'call');
  act(0, 'fold');
  assert.equal(table.hand.street, 'turn');
  act(1, 'check'); act(2, 'check');
  act(1, 'check'); act(2, 'check');
  const end = ends.at(-1);
  assert.equal(end.pot, 85);
  assert.deepEqual(end.deltas, { p0: -21, p1: 11, p2: 10 });
  assert.equal(sum(end.deltas), 0);
  assert.deepEqual(end.winnerIds, ['p1', 'p2']);
  assert.equal(end.summary.handName, 'Royal flush');
  assert.deepEqual(end.summary.winners, [{ userId: 'p1', amount: 43 }, { userId: 'p2', amount: 42 }]);
  const win = events.find((e) => e.type === 'win');
  assert.deepEqual(win.pots, [{ amount: 85, winners: [1, 2] }]);
  assert.deepEqual(Object.keys(win.reveals), ['1', '2']); // the folded hand stays hidden
  assert.deepEqual([table.seats[0].chips, table.seats[1].chips, table.seats[2].chips], [9979, 10011, 10010]);
});

test('a timeout checks when free, else folds; two misses sit the player out', () => {
  const { table, clock, act, events, ends } = pokerSetup(3);
  clock.advance(30_000);                     // p0 owes 10: folded
  assert.equal(table.hand.players[0].folded, true);
  assert.equal(table.seats[0].missed, 1);
  assert.equal(table.hand.turn, 1);
  act(1, 'call');
  clock.advance(30_000);                     // p2 (big blind) owes nothing: checked
  assert.deepEqual(events.filter((e) => e.type === 'action').at(-1), { type: 'action', seat: 2, kind: 'check', amount: 0, to: 10 });
  assert.equal(table.seats[2].missed, 1);
  assert.equal(table.hand.street, 'flop');
  act(1, 'raise', 10); act(2, 'fold');       // p2's own move resets their misses; p1 wins 30
  assert.equal(table.seats[2].missed, 0);
  assert.deepEqual(ends.at(-1).deltas, { p0: 0, p1: 10, p2: -10 });
  clock.advance(RESULT);
  assert.equal(table.seats[0].sittingOut, false);  // one miss is not enough
  clock.advance(COUNTDOWN);                  // hand 2: button 1, SB 2, BB 0, p1 first
  assert.deepEqual([table.hand.button, table.hand.sbSeat, table.hand.bbSeat, table.hand.turn], [1, 2, 0, 1]);
  act(1, 'fold');
  act(2, 'raise', 20);
  clock.advance(30_000);                     // p0 owes 10: folded, second miss in a row
  assert.equal(table.seats[0].missed, 2);
  assert.deepEqual(ends.at(-1).deltas, { p0: -10, p1: 0, p2: 10 });
  assert.equal(table.seats[0].sittingOut, false); // only after the result
  clock.advance(RESULT);
  assert.equal(table.seats[0].sittingOut, true);
  assert.equal(table.seats[0].missed, 0);
  assert.equal(table.seats[2].sittingOut, false);
  assert.deepEqual([table.seats[0].chips, table.seats[1].chips, table.seats[2].chips], [9990, 10010, 10000]);
  assert.equal(table.phase, 'countdown');    // p1 and p2 still play
  clock.advance(COUNTDOWN);
  assert.deepEqual(table.hand.order, [1, 2]);
});

test('standing mid-hand folds now and frees the seat after the hand, with a session summary', () => {
  const { table, events, clock, act, ends } = pokerSetup(3);
  table.stand('p1');
  assert.equal(table.hand.players[1].folded, true); assert.equal(table.seats[1].leaving, true);
  assert.equal(table.hand.turn, 0);          // not p1's turn: nothing else moves
  act(0, 'fold');                            // p2 wins the blinds
  assert.deepEqual(ends.at(-1).deltas, { p0: 0, p1: -5, p2: 5 });
  assert.equal(table.seats[1].userId, 'p1'); // the seat is held through the result
  assert.equal(events.some((e) => e.type === 'sessionEnd'), false);
  clock.advance(RESULT);
  assert.equal(table.seats[1], null);
  assert.deepEqual(events.find((e) => e.type === 'sessionEnd'), {
    type: 'sessionEnd', userId: 'p1', name: 'P1', startChips: 10000, topUps: 0, endChips: 9995, net: -5, hands: 1, wins: 0, minutes: 0,
  });
  assert.deepEqual(table.seats[2].session, { startChips: 10000, startedAt: 1_000_000, topUps: 0, hands: 1, wins: 1 });
  assert.equal(table.phase, 'countdown');
});

test('standing on your turn folds and passes the turn; standing between hands frees the seat at once', () => {
  const { table, events, act, clock } = pokerSetup(4);
  table.stand('p3');
  assert.equal(table.hand.players[3].folded, true);
  assert.equal(table.hand.turn, 0);
  act(0, 'fold'); act(1, 'fold');            // p2 wins
  clock.advance(RESULT);
  assert.equal(table.seats[3], null);
  table.stand('p0');                         // countdown, not in a hand
  assert.equal(table.seats[0], null);
  assert.equal(events.filter((e) => e.type === 'sessionEnd').map((e) => e.userId).join(), 'p3,p0');
});

test('the button moves to the next dealt-in seat; a player short of the big blind is not dealt in', () => {
  const { table, act, clock } = pokerSetup(4, { chips: [10000, 10000, 5, 10000] });
  assert.deepEqual(table.hand.order, [1, 3, 0]);
  assert.equal(table.hand.players[2], undefined);
  assert.deepEqual([table.hand.button, table.hand.sbSeat, table.hand.bbSeat, table.hand.turn], [0, 1, 3, 0]);
  act(0, 'fold'); act(1, 'fold');            // p3 wins
  clock.advance(RESULT + COUNTDOWN);
  assert.deepEqual([table.hand.button, table.hand.sbSeat, table.hand.bbSeat, table.hand.turn], [1, 3, 0, 1]);
  assert.deepEqual(table.hand.order, [3, 0, 1]);
  assert.equal(table.lastButton, 1);
  act(1, 'fold'); act(3, 'fold');            // p0 wins
  clock.advance(RESULT + COUNTDOWN);
  assert.deepEqual([table.hand.button, table.hand.sbSeat, table.hand.bbSeat, table.hand.turn], [3, 0, 1, 3]);
  table.addChips('p2', 100);                 // p2 can play from the next hand
  act(3, 'fold'); act(0, 'fold');            // p1 wins
  clock.advance(RESULT + COUNTDOWN);
  assert.deepEqual([table.hand.button, table.hand.sbSeat, table.hand.bbSeat, table.hand.turn], [0, 1, 2, 3]);
  assert.deepEqual(table.hand.order, [1, 2, 3, 0]);
  assert.equal(table.seats[2].chips, 95);
});

test('a stale seq is refused; acting out of turn is refused', () => {
  const { table, act } = pokerSetup(3);
  const seq = table.hand.seq;
  assert.throws(() => table.act('p1', { type: 'call', seq }), { message: 'Not your turn' });
  assert.throws(() => table.act('p0', { type: 'call', seq: seq - 1 }), { message: 'That action is stale — the table moved on' });
  assert.throws(() => table.act('nobody', { type: 'call', seq }), { message: 'You are not in this hand' });
  assert.throws(() => act(0, 'dance'), { message: 'Unknown action' });
  table.act('p0', { type: 'call', seq });
  assert.equal(table.hand.seq, seq + 1);
  assert.throws(() => table.act('p1', { type: 'call', seq }), { message: 'That action is stale — the table moved on' });
  assert.equal(table.seats[0].chips, 9990);  // the refused moves changed nothing
  assert.equal(table.seats[1].chips, 9995);
  act(1, 'fold');
  assert.throws(() => table.act('p1', { type: 'call', seq: table.hand.seq }), { message: 'You have folded' });
  act(2, 'raise', 30); act(0, 'fold');
  assert.throws(() => act(2, 'check'), { message: 'No hand in progress' });
});

test('a Teen Patti move at a poker table is not available; a made-up one is unknown', () => {
  const { table, act } = pokerSetup(3);
  for (const type of ['see', 'pack', 'chaal', 'show', 'sideshow', 'sideshowReply']) {
    assert.throws(() => act(0, type), { message: 'Not available at a poker table' }, type);
    assert.throws(() => act(1, type), { message: 'Not available at a poker table' }, `${type}, not your turn`);
  }
  assert.throws(() => act(0, 'dance'), { message: 'Unknown action' });
  assert.equal(table.hand.turn, 0);
  assert.equal(table.seats[0].chips, 10000); // nothing moved
  act(0, 'fold'); act(1, 'fold');            // between hands too
  assert.throws(() => table.act('p0', { type: 'chaal' }), { message: 'Not available at a poker table' });
});

test('a player cannot bet more than they have', () => {
  const { table, act } = pokerSetup(3, { chips: [500, 10000, 10000] });
  assert.deepEqual(table.actionsFor('p0').raise, { min: 20, max: 500 });
  assert.throws(() => act(0, 'raise', 501), /Not enough chips/);
  assert.equal(table.seats[0].chips, 500);
});

test('paused: no new hand is dealt, the hand in play finishes', () => {
  const { table, act, clock, ends } = pokerSetup(3);
  const changes = [];
  table.on('change', () => changes.push(1));
  table.setPaused('restarting');
  assert.equal(table.paused, 'restarting');
  assert.equal(table.phase, 'playing');
  act(0, 'fold'); act(1, 'fold');
  assert.equal(ends.length, 1);
  assert.ok(changes.length >= 3);
  clock.advance(RESULT);
  assert.equal(table.phase, 'waiting');
  assert.equal(table.hand, null);
  clock.advance(60_000);
  assert.equal(table.phase, 'waiting');
  table.setPaused(null);
  assert.equal(table.phase, 'countdown');
  table.setPaused('saveFailed');             // a countdown is cancelled
  assert.equal(table.phase, 'waiting');
  assert.equal(table.countdownEndsAt, null);
  clock.advance(60_000);
  assert.equal(table.hand, null);
});

test('hand numbers come from nextHandNumber when given', () => {
  let counter = 41;
  const clock = fakeClock();
  const shared = new PokerTable({ settings: { bigBlind: 10, turnSeconds: 30 }, clock, handNumber: 41, nextHandNumber: () => ++counter });
  const ends = [];
  shared.on('handEnd', (e) => ends.push(e));
  shared.sit('a', 'A', 1000, 0); shared.sit('b', 'B', 1000, 1);
  assert.equal(shared.dealtHere, false);
  counter = 99;                              // another table dealt meanwhile
  clock.advance(COUNTDOWN);
  assert.equal(shared.handNumber, 100); assert.equal(shared.hand.number, 100); assert.equal(shared.dealtHere, true);
  shared.act('a', { type: 'fold', seq: shared.hand.seq });
  assert.equal(ends[0].handNumber, 100);
  assert.equal(shared.lastResult.handNumber, 100);

  const own = new PokerTable({ settings: { bigBlind: 10, turnSeconds: 30 }, clock, handNumber: 7 });
  own.sit('c', 'C', 1000, 3); own.sit('d', 'D', 1000, 8);
  clock.advance(COUNTDOWN);
  assert.equal(own.hand.number, 8);
  assert.equal(own.hand.button, 3);
  shared.destroy(); own.destroy();
});

test('seating: copy and limits as at Teen Patti', () => {
  const { table } = pokerSetup(2);
  assert.throws(() => table.sit('p0', 'P0', 100, 5), { message: 'You are already seated' });
  assert.throws(() => table.sit('x', 'X', 100, 1), { message: 'That seat is taken' });
  assert.throws(() => table.sit('x', 'X', 100, 9), { message: 'No free seat' });
  assert.throws(() => table.setSittingOut('x', true), { message: 'You are not seated' });
  assert.equal(table.sit('x', 'X', 100), 2);
  assert.deepEqual(table.seatedUserIds(), ['p0', 'p1', 'x']);
  assert.equal(table.inLiveHand('p0'), true);
  assert.equal(table.inLiveHand('x'), false);
  assert.equal(table.handInPlay(), true);
  table.updateSettings({ turnSeconds: 15 });
  assert.deepEqual(table.settings, { bigBlind: 10, turnSeconds: 15 });
  table.destroy();
});

test('showdown names the winning five cards', () => {
  const sorted = (cards) => cards.map((c) => `${c.r}${c.s}`).sort();
  const { table, act, events } = pokerSetup(2, { holes: { 0: 'AS KS', 1: '2H 3D' }, board: 'QS JS TS 4C 8D' });
  const checkDown = () => { act(0, 'call'); act(1, 'check'); for (let k = 0; k < 3; k++) { act(1, 'check'); act(0, 'check'); } };
  checkDown();
  assert.equal(table.phase, 'result');
  const best = table.lastResult.best;
  assert.deepEqual(Object.keys(best), ['0']); // the loser has no entry
  assert.deepEqual(sorted(best[0]), sorted(h('AS KS QS JS TS')));
  const win = events.find((e) => e.type === 'win');
  assert.deepEqual(win.best, best);

  // the board plays: both winners' best five are the five board cards
  const split = pokerSetup(2, { holes: { 0: '2H 3D', 1: '2D 3H' }, board: 'AS KS QS JS TS' });
  split.act(0, 'call'); split.act(1, 'check');
  for (let k = 0; k < 3; k++) { split.act(1, 'check'); split.act(0, 'check'); }
  assert.deepEqual(Object.keys(split.table.lastResult.best).sort(), ['0', '1']);
  for (const seat of [0, 1]) assert.deepEqual(sorted(split.table.lastResult.best[seat]), sorted(h('AS KS QS JS TS')));

  // a fold win names nothing
  const fold = pokerSetup(3);
  fold.act(0, 'fold'); fold.act(1, 'fold');
  assert.deepEqual(fold.table.lastResult.best, {});
  assert.deepEqual(fold.events.find((e) => e.type === 'win').best, {});
});
