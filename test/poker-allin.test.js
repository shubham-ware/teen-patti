import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PokerTable } from '../server/game/poker/table.js';
import { createDeck } from '../server/game/deck.js';
import { fakeClock } from './helpers.js';
import { pokerSetup } from './poker-helpers.js';

const sum = (d) => Object.values(d).reduce((a, b) => a + b, 0);
const RESULT = 6000;
const RUNOUT = 1000;
const BOARD = '2C 7D 9H JS 3D';
const chipsOf = (table) => table.seats.map((s) => s?.chips ?? null);

test('an all-in call for less makes a side pot the short stack cannot win', () => {
  // Button 0, SB p1 (5), BB p2 (10), p0 first. Aces (p1) beat kings (p2) beat queens (p0).
  const { table, act, ends, events } = pokerSetup(3, {
    chips: [10000, 300, 10000], holes: { 0: 'QS QH', 1: 'AS AH', 2: 'KS KH' }, board: BOARD,
  });
  act(0, 'raise', 1000);
  assert.deepEqual(table.actionsFor('p1'), { fold: true, check: false, call: 295, raise: null });
  act(1, 'call');
  assert.deepEqual(events.at(-2), { type: 'action', seat: 1, kind: 'allin', amount: 295, to: 300 });
  assert.equal(table.hand.players[1].allIn, true);
  act(2, 'call');
  assert.equal(table.hand.street, 'flop');
  assert.equal(table.hand.turn, 2);          // p1 is all-in: p2 is the first to act
  for (let k = 0; k < 3; k++) { act(2, 'check'); act(0, 'check'); }
  const end = ends.at(-1);
  const win = events.find((e) => e.type === 'win');
  assert.deepEqual(win.pots, [{ amount: 900, winners: [1] }, { amount: 1400, winners: [2] }]);
  assert.deepEqual(end.deltas, { p0: -1000, p1: 600, p2: 400 });
  assert.equal(sum(end.deltas), 0);
  assert.equal(end.pot, 2300);
  assert.deepEqual(end.winnerIds, ['p1', 'p2']);
  assert.deepEqual(chipsOf(table).slice(0, 3), [9000, 900, 10400]);
});

test('short all-in does not reopen the betting', () => {
  // p0 raises to 100 (by 90); p1 calls; p2 (BB, 150) goes all-in to 150: by 50 < 90, a short raise.
  const { table, act, events } = pokerSetup(3, { chips: [10000, 10000, 150] });
  act(0, 'raise', 100);
  act(1, 'call');
  assert.deepEqual(table.actionsFor('p2').raise, { min: 150, max: 150 });
  act(2, 'raise', 150);
  assert.deepEqual(events.at(-2), { type: 'action', seat: 2, kind: 'allin', amount: 140, to: 150 });
  assert.equal(table.hand.currentBet, 150);
  assert.equal(table.hand.minRaise, 90);     // a short raise does not set the minimum
  assert.equal(table.hand.turn, 0);
  assert.deepEqual(table.actionsFor('p0'), { fold: true, check: false, call: 50, raise: null });
  assert.throws(() => act(0, 'raise', 400), { message: 'You can only call or fold' });
  assert.throws(() => act(0, 'raise', 10000), { message: 'You can only call or fold' });
  assert.equal(table.seats[0].chips, 9900);  // the refused raise changed nothing
  assert.equal(table.hand.turn, 0);
  act(0, 'call');
  assert.deepEqual(table.actionsFor('p1'), { fold: true, check: false, call: 50, raise: null });
  act(1, 'call');
  assert.equal(table.hand.street, 'flop');
  assert.equal(table.hand.turn, 1);
  assert.deepEqual(table.actionsFor('p1').raise, { min: 10, max: 9850 }); // a new street: betting is open again
  assert.deepEqual(chipsOf(table).slice(0, 3), [9850, 9850, 0]);
});

test('a player yet to act since the last full raise may still raise after a short all-in', () => {
  // 4 seats: button 0, SB 1, BB 2, p3 first. p3 raises to 100 (by 90); p0 (150) is all-in short to 150.
  const { table, act } = pokerSetup(4, { chips: [150, 10000, 10000, 10000] });
  act(3, 'raise', 100);
  act(0, 'raise', 150);
  assert.equal(table.hand.minRaise, 90);
  assert.deepEqual(table.actionsFor('p1'), { fold: true, check: false, call: 145, raise: { min: 240, max: 10000 } });
  act(1, 'call');
  assert.deepEqual(table.actionsFor('p2'), { fold: true, check: false, call: 140, raise: { min: 240, max: 10000 } });
  act(2, 'call');
  assert.deepEqual(table.actionsFor('p3'), { fold: true, check: false, call: 50, raise: null });
  act(3, 'call');
  assert.equal(table.hand.street, 'flop');
  assert.deepEqual(chipsOf(table).slice(0, 4), [0, 9850, 9850, 9850]);
});

test('a full all-in raise reopens the betting', () => {
  // p0 raises to 100; p1 calls; p2 goes all-in to 300: by 200 >= 90, a full raise.
  const { table, act, ends, events, clock } = pokerSetup(3, {
    chips: [10000, 10000, 300], holes: { 0: 'AS AH', 1: 'QS QH', 2: 'KS KH' }, board: BOARD,
  });
  act(0, 'raise', 100);
  act(1, 'call');
  act(2, 'raise', 300);
  assert.equal(table.hand.minRaise, 200);
  assert.deepEqual(table.actionsFor('p0'), { fold: true, check: false, call: 200, raise: { min: 500, max: 10000 } });
  act(0, 'raise', 600);
  assert.deepEqual(table.actionsFor('p1'), { fold: true, check: false, call: 500, raise: { min: 900, max: 10000 } });
  act(1, 'fold');
  assert.equal(table.hand.turn, null);       // p0 is the only one left who can bet: the board runs out
  clock.advance(3 * RUNOUT);
  const end = ends.at(-1);
  const win = events.find((e) => e.type === 'win');
  // p0's last 300 nobody could call comes back as its own pot.
  assert.deepEqual(win.pots, [{ amount: 700, winners: [0] }, { amount: 300, winners: [0] }]);
  // The pot won is the contested 700: the 300 handed back is not counted as won.
  assert.equal(end.pot, 700);
  assert.equal(win.pot, 700);
  assert.equal(table.lastResult.pot, 700);
  assert.deepEqual(win.winners, [{ seat: 0, userId: 'p0', name: 'P0', amount: 700 }]);
  assert.deepEqual(end.summary.winners, [{ userId: 'p0', amount: 700 }]);
  assert.deepEqual(end.deltas, { p0: 400, p1: -100, p2: -300 });
  assert.equal(sum(end.deltas), 0);
  assert.deepEqual(end.winnerIds, ['p0']);
  assert.deepEqual(chipsOf(table).slice(0, 3), [10400, 9900, 0]);
});

test('everyone all-in preflop: the board runs out one street a second, then showdown', () => {
  const { table, act, ends, events, clock } = pokerSetup(2, {
    chips: [500, 500], holes: { 0: 'AS AH', 1: 'KS KH' }, board: BOARD,
  });
  act(0, 'raise', 500);
  act(1, 'call');
  const mark = events.length;
  const h = table.hand;
  assert.equal(table.phase, 'playing');
  assert.equal(h.turn, null);
  assert.equal(h.turnEndsAt, null);
  assert.equal(h.board.length, 0);
  assert.deepEqual(table.actionsFor('p0'), { fold: false, check: false, call: null, raise: null });
  assert.throws(() => act(0, 'check'), { message: 'Not your turn' });
  clock.advance(RUNOUT - 1);
  assert.equal(h.board.length, 0);
  clock.advance(1);
  assert.equal(h.board.length, 3);
  assert.equal(h.turn, null);
  clock.advance(RUNOUT);
  assert.equal(h.board.length, 4);
  assert.equal(table.phase, 'playing');
  clock.advance(RUNOUT - 1);
  assert.equal(h.board.length, 4);
  clock.advance(1);
  assert.equal(h.board.length, 5);
  assert.equal(table.phase, 'result');
  const after = events.slice(mark);
  assert.deepEqual(after.filter((e) => e.type === 'street').map((e) => [e.street, e.board.length]), [['flop', 3], ['turn', 4], ['river', 5]]);
  assert.equal(after.some((e) => e.type === 'turn'), false);
  assert.equal(after.at(-1).type, 'win');
  assert.deepEqual(ends.at(-1).deltas, { p0: 500, p1: -500 });
  assert.deepEqual(chipsOf(table).slice(0, 2), [1000, 0]);
});

test('the runout pause comes from timing.runout, and destroy() stops it', () => {
  const clock = fakeClock();
  const table = new PokerTable({ settings: { bigBlind: 10, turnSeconds: 30 }, clock, timing: { runout: 250 } });
  table.sit('a', 'A', 100, 0); table.sit('b', 'B', 100, 1);
  clock.advance(5000);
  table.act('a', { type: 'raise', amount: 100, seq: table.hand.seq });
  table.act('b', { type: 'call', seq: table.hand.seq });
  clock.advance(250);
  assert.equal(table.hand.board.length, 3);
  table.destroy();
  clock.advance(60_000);
  assert.equal(table.hand.board.length, 3);  // no street dealt after destroy
  assert.equal(table.phase, 'playing');
});

test('an all-in player who stands is still paid at showdown', () => {
  const { table, act, ends, events, clock } = pokerSetup(3, {
    chips: [10000, 300, 10000], holes: { 0: 'QS QH', 1: 'AS AH', 2: 'KS KH' }, board: BOARD,
  });
  act(0, 'raise', 1000);
  act(1, 'call');                            // all-in for 300
  table.stand('p1');
  assert.equal(table.seats[1].leaving, true);
  assert.equal(table.hand.players[1].folded, false);
  assert.equal(table.inLiveHand('p1'), true);
  assert.equal(table.hand.turn, 2);          // nothing else moves
  act(2, 'call');
  for (let k = 0; k < 3; k++) { act(2, 'check'); act(0, 'check'); }
  const end = ends.at(-1);
  assert.equal(end.deltas.p1, 600);
  assert.deepEqual(end.deltas, { p0: -1000, p1: 600, p2: 400 });
  assert.equal(end.stats.p1.won, true);
  assert.deepEqual(Object.keys(events.find((e) => e.type === 'win').reveals), ['0', '1', '2']);
  assert.equal(table.seats[1].userId, 'p1'); // held through the result
  assert.equal(table.seats[1].chips, 900);
  clock.advance(RESULT);
  assert.equal(table.seats[1], null);
  assert.deepEqual(events.find((e) => e.type === 'sessionEnd'), {
    type: 'sessionEnd', userId: 'p1', name: 'P1', startChips: 300, topUps: 0, endChips: 900, net: 600, hands: 1, wins: 1, minutes: 0,
  });
});

test('an all-in player who stands during the runout stays in it and is paid', () => {
  const { table, act, ends, events, clock } = pokerSetup(2, {
    chips: [500, 800], holes: { 0: 'AS AH', 1: 'KS KH' }, board: BOARD,
  });
  act(0, 'raise', 500);
  act(1, 'call');                            // p1 covers: p0 all-in, p1 the only one who can bet
  clock.advance(RUNOUT);
  assert.equal(table.hand.board.length, 3);
  table.stand('p0');
  assert.equal(table.hand.players[0].folded, false);
  clock.advance(2 * RUNOUT);
  assert.equal(table.phase, 'result');
  assert.deepEqual(ends.at(-1).deltas, { p0: 500, p1: -500 });
  clock.advance(RESULT);
  assert.equal(table.seats[0], null);
  const se = events.find((e) => e.type === 'sessionEnd');
  assert.equal(se.endChips, 1000);
  assert.equal(se.net, 500);
  assert.equal(table.seats[1].chips, 300);
});

// A board where aces beat 2-7 and kings beat 2-7 with no straight or flush for anyone.
const DRY = 'KC 8D 9H 4S 3D';

test('repro 1: the covering player who stands during the runout stays in; the short stack wins at most what it matched', () => {
  // Heads-up: p0 (button, AA) raises to 5,000; p1 (100, 2-7) calls all-in; p0 stands during the runout.
  const { table, act, ends, events, clock } = pokerSetup(2, {
    chips: [10000, 100], holes: { 0: 'AS AH', 1: '2H 7S' }, board: DRY,
  });
  act(0, 'raise', 5000);
  act(1, 'call');
  assert.equal(table.hand.runout, true);
  clock.advance(RUNOUT);
  table.stand('p0');
  assert.equal(table.hand.players[0].folded, false); // no decision left: stays in as leaving
  assert.equal(table.seats[0].leaving, true);
  assert.equal(table.inLiveHand('p0'), true);
  assert.equal(table.phase, 'playing');
  clock.advance(2 * RUNOUT);
  const end = ends.at(-1);
  assert.equal(end.summary.reason, 'showdown');
  assert.deepEqual(end.deltas, { p0: 100, p1: -100 });
  assert.deepEqual(events.find((e) => e.type === 'win').pots, [{ amount: 200, winners: [0] }, { amount: 4900, winners: [0] }]);
  assert.equal(end.pot, 200);
  assert.deepEqual(end.winnerIds, ['p0']);
  clock.advance(RESULT);
  assert.equal(table.seats[0], null);
  const se = events.find((e) => e.type === 'sessionEnd');
  assert.equal(se.endChips, 10100);
  assert.equal(se.wins, 1);
});

test('repro 2: three-way, the covering player stands during the runout and is paid; nobody takes chips they did not match', () => {
  const { table, act, ends, clock } = pokerSetup(3, {
    chips: [10000, 100, 200], holes: { 0: 'AS AH', 1: 'QS QH', 2: '2H 7S' }, board: DRY,
  });
  act(0, 'raise', 5000);
  act(1, 'call');                            // all-in 100
  act(2, 'call');                            // all-in 200
  assert.equal(table.hand.runout, true);
  clock.advance(RUNOUT);
  table.stand('p0');
  assert.equal(table.hand.players[0].folded, false);
  clock.advance(2 * RUNOUT);
  const end = ends.at(-1);
  assert.deepEqual(end.deltas, { p0: 300, p1: -100, p2: -200 });
  assert.deepEqual(table.lastResult.pots, [{ amount: 300, winners: [0] }, { amount: 200, winners: [0] }, { amount: 4800, winners: [0] }]);
  assert.equal(end.pot, 500);
});

test('a raise folded by standing: chips above every all-in go back to the folder, not to a short stack', () => {
  // p0 raises to 5,000 and stands before the short stacks act; p1 (KK, 100) and p2 (2-7, 200) call all-in.
  const { table, act, ends, events, clock } = pokerSetup(3, {
    chips: [10000, 100, 200], holes: { 0: 'AS AH', 1: 'KS KH', 2: '2H 7S' }, board: DRY,
  });
  act(0, 'raise', 5000);
  table.stand('p0');                         // not all-in and betting still open: folded now
  assert.equal(table.hand.players[0].folded, true);
  act(1, 'call');
  act(2, 'call');
  clock.advance(3 * RUNOUT);
  const end = ends.at(-1);
  const win = events.find((e) => e.type === 'win');
  assert.equal(sum(end.deltas), 0);
  assert.deepEqual(end.deltas, { p0: -200, p1: 200, p2: 0 });
  assert.deepEqual(win.pots, [{ amount: 300, winners: [1] }, { amount: 200, winners: [2] }, { amount: 4800, winners: [0] }]);
  assert.deepEqual(end.winnerIds, ['p1']);  // p2's pot and p0's refund are single-eligible: not wins
  assert.deepEqual(end.stats, { p0: { won: false }, p1: { won: true }, p2: { won: false } });
  assert.equal(end.pot, 300);
  assert.deepEqual(chipsOf(table).slice(0, 3), [9800, 300, 200]); // p0's seat is held through the result
  clock.advance(RESULT);
  assert.equal(events.find((e) => e.type === 'sessionEnd').endChips, 9800);
});

test('a fold win pays the winner at most what each other player matched', () => {
  // p0 raises to 5,000 and stands; p1 calls all-in for 100; p2 folds: p1 takes 100 + 100 + p2's blind.
  const { table, act, ends, events } = pokerSetup(3, { chips: [10000, 100, 10000] });
  act(0, 'raise', 5000);
  table.stand('p0');
  act(1, 'call');
  act(2, 'fold');
  const end = ends.at(-1);
  const win = events.find((e) => e.type === 'win');
  assert.equal(end.summary.reason, 'fold');
  assert.deepEqual(end.deltas, { p0: -100, p1: 110, p2: -10 });
  assert.deepEqual(win.pots, [{ amount: 210, winners: [1] }, { amount: 4900, winners: [0] }]);
  assert.deepEqual(win.winners, [{ seat: 1, userId: 'p1', name: 'P1', amount: 210 }]);
  assert.deepEqual(end.winnerIds, ['p1']);
  assert.equal(end.stats.p0.won, false);
  assert.equal(end.pot, 210);
  assert.equal(table.seats[1].chips, 210);
  // Heads-up: the raiser stands before the big blind acts; the big blind wins only the blinds' worth.
  const hu = pokerSetup(2, { chips: [10000, 10000] });
  hu.act(0, 'raise', 5000);
  hu.table.stand('p0');
  assert.deepEqual(hu.ends.at(-1).deltas, { p0: -10, p1: 10 });
  assert.equal(hu.ends.at(-1).pot, 20);
});

test('one player left with chips does not get a turn against an all-in', () => {
  // p0 folds, p1 (SB) calls, p2 (BB, 200) shoves; p1 owes 190, so p1 still gets that turn.
  const { table, act, ends, events, clock } = pokerSetup(3, {
    chips: [10000, 10000, 200], holes: { 0: '4C 5C', 1: 'KS KH', 2: 'AS AH' }, board: BOARD,
  });
  act(0, 'fold');
  act(1, 'call');
  act(2, 'raise', 200);
  assert.equal(table.hand.turn, 1);
  assert.equal(table.actionsFor('p1').call, 190);
  act(1, 'call');
  const mark = events.length;
  assert.equal(table.hand.turn, null);
  assert.equal(table.hand.turnEndsAt, null);
  clock.advance(RUNOUT);
  assert.equal(table.hand.street, 'flop');
  assert.equal(table.hand.turn, null);      // not p1's turn on the flop
  assert.deepEqual(table.actionsFor('p1'), { fold: false, check: false, call: null, raise: null });
  clock.advance(2 * RUNOUT);
  assert.equal(table.phase, 'result');
  assert.equal(events.slice(mark).some((e) => e.type === 'turn' || e.type === 'action'), false);
  assert.equal(table.seats[1].missed, 0);    // no turn timer ran out on anyone
  assert.deepEqual(ends.at(-1).deltas, { p0: 0, p1: -200, p2: 200 });
  assert.deepEqual(chipsOf(table).slice(0, 3), [10000, 9800, 400]);
});

test('a big blind that uses the last chip is all-in', () => {
  const { table, act, ends, clock } = pokerSetup(2, {
    chips: [10000, 10], holes: { 0: 'KS KH', 1: 'AS AH' }, board: BOARD,
  });
  assert.equal(table.hand.players[1].allIn, true);
  assert.equal(table.seats[1].chips, 0);
  assert.equal(table.hand.turn, 0);
  assert.equal(table.actionsFor('p0').call, 5);
  act(0, 'call');
  assert.equal(table.hand.turn, null);
  clock.advance(3 * RUNOUT);
  assert.deepEqual(ends.at(-1).deltas, { p0: -10, p1: 10 });
  assert.deepEqual(chipsOf(table).slice(0, 2), [9990, 20]);
});

test('an uncalled bet returned at showdown is not a win', () => {
  // p0 all-in 100, p1 raises to 300, p2 folds: p1's extra 200 has no caller and comes back.
  const { table, act, ends, events, clock } = pokerSetup(3, {
    chips: [100, 10000, 10000], holes: { 0: 'AS AH', 1: 'KS KH', 2: 'QS QH' }, board: BOARD,
  });
  act(0, 'raise', 100);
  act(1, 'raise', 300);
  act(2, 'fold');
  clock.advance(3 * RUNOUT);
  const end = ends.at(-1);
  const win = events.find((e) => e.type === 'win');
  assert.equal(sum(end.deltas), 0);
  assert.deepEqual(end.deltas, { p0: 110, p1: -100, p2: -10 });
  assert.deepEqual(win.pots, [{ amount: 210, winners: [0] }, { amount: 200, winners: [1] }]);
  assert.equal(end.stats.p1.won, false);
  assert.deepEqual(end.winnerIds, ['p0']);
  assert.deepEqual(win.winners, [{ seat: 0, userId: 'p0', name: 'P0', amount: 210 }]);
  assert.deepEqual(end.summary.winners, [{ userId: 'p0', amount: 210 }]);
  assert.deepEqual(chipsOf(table).slice(0, 3), [210, 9900, 9990]);
});

test('the hand name is the best among several winning seats', () => {
  // p0 (flush, all-in 300) takes the main pot; p1 (two pair) the side pot over p2 (a pair).
  // In hand order p1 comes before p0, so the name must come from comparing, not from the order.
  const { table, act, ends, events } = pokerSetup(3, {
    chips: [300, 10000, 10000], holes: { 0: 'QH 5H', 1: 'AS KD', 2: 'QS QD' }, board: 'AH 7H 2H KS 9C',
  });
  act(0, 'raise', 300);
  act(1, 'call');
  act(2, 'call');
  assert.equal(table.hand.turn, 1);
  act(1, 'raise', 500); act(2, 'call');      // flop: a bet of 500 builds the side pot
  act(1, 'check'); act(2, 'check');
  act(1, 'check'); act(2, 'check');
  const end = ends.at(-1);
  const win = events.find((e) => e.type === 'win');
  assert.deepEqual(win.pots, [{ amount: 900, winners: [0] }, { amount: 1000, winners: [1] }]);
  assert.deepEqual(win.hands, { 0: 'Flush', 1: 'Two pair', 2: 'Pair' });
  assert.deepEqual(end.winnerIds, ['p1', 'p0']);
  assert.equal(end.summary.handName, 'Flush');
  assert.deepEqual(end.deltas, { p0: 600, p1: 200, p2: -800 });
  assert.equal(sum(end.deltas), 0);
});

/** Seeded PRNG so a failing run reproduces. */
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('random play never creates or loses chips', () => {
  const SEED = 20261216;
  const rnd = mulberry32(SEED);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const shuffled = () => {
    const d = createDeck();
    for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
    return d;
  };
  const clock = fakeClock();
  const table = new PokerTable({ settings: { bigBlind: 10, turnSeconds: 30 }, clock, deckFn: shuffled });
  const users = ['u0', 'u1', 'u2', 'u3', 'u4', 'u5'];
  const wallet = { u0: 500, u1: 1000, u2: 2000, u3: 150, u4: 5000, u5: 300 }; // chips off the table
  let total = sum(wallet);
  const seen = { hands: 0, allInStands: 0, runouts: 0, timeouts: 0, sidePots: 0, shortRefusals: 0, stands: 0, runoutStands: 0 };
  let startStacks = null;
  const where = () => `seed ${SEED}, hand ${seen.hands}`;
  const onTable = () => table.seats.reduce((a, s) => a + (s ? s.chips : 0), 0);
  const inPot = () => (table.phase === 'playing' ? sum(Object.fromEntries(Object.entries(table.hand.players).map(([k, p]) => [k, p.contributed]))) : 0);
  const conserved = () => assert.equal(onTable() + sum(wallet) + inPot(), total, `chips conserved (${where()})`);

  table.on('event', (e) => {
    if (e.type === 'sessionEnd') wallet[e.userId] += e.endChips;
    if (e.type === 'handStart') startStacks = Object.fromEntries(table.seats.filter(Boolean).map((s) => [s.userId, s.chips]));
  });
  table.on('handEnd', (end) => {
    seen.hands += 1;
    const put = Object.fromEntries(Object.values(table.hand.players).map((p) => [p.userId, p.contributed]));
    for (const [uid, d] of Object.entries(end.deltas)) {
      const others = Math.max(...Object.entries(put).filter(([u]) => u !== uid).map(([, c]) => c));
      assert.ok(-d <= others, `${uid} lost ${-d}, more than anyone else put in (${others}) (${where()})`);
    }
    assert.equal(sum(end.deltas), 0, `deltas sum to 0 (${where()})`);
    assert.equal(onTable() + sum(wallet), total, `chips conserved at hand end (${where()})`);
    for (const [uid, d] of Object.entries(end.deltas)) {
      const s = table.seats[table.seatOf(uid)];
      assert.equal(s.chips, startStacks[uid] + d, `${uid}'s stack moved by its delta (${where()})`);
    }
    if (table.lastResult.pots.length > 1) seen.sidePots += 1;
  });

  const sitDown = (u) => {
    if (wallet[u] < 10) { const n = 50 + Math.floor(rnd() * 500); wallet[u] += n; total += n; } // a rebuy from outside the table
    table.sit(u, u.toUpperCase(), wallet[u]);
    wallet[u] = 0;
  };
  for (const u of users) sitDown(u);

  let steps = 0;
  while (seen.hands < 300) {
    assert.ok(++steps < 200_000, `the table got stuck (${where()})`);
    const r = rnd();
    // Housekeeping at any time: sit back, come back from sitting out, top up, change the blind between hands.
    if (r < 0.04) {
      const u = pick(users);
      const idx = table.seatOf(u);
      if (idx === null) sitDown(u);
      else if (table.seats[idx].sittingOut) table.setSittingOut(u, false);
      else if (table.seats[idx].chips < table.settings.bigBlind) {
        table.addChips(u, 120);              // an admin top-up, mid-hand (all-in players included) or not
        total += 120;
        if (table.phase === 'playing' && u in startStacks) startStacks[u] += 120;
      }
      conserved();
      continue;
    }
    if (r < 0.05 && table.phase !== 'playing') {
      table.updateSettings({ bigBlind: pick([10, 10, 50]) });
      continue;
    }
    if (table.phase !== 'playing') { clock.advance(1000); conserved(); continue; }
    const h = table.hand;
    if (r < 0.08) {                          // someone stands mid-hand (all-in players included)
      const u = pick(table.seatedUserIds());
      const idx = table.seatOf(u);
      const p = h.players[idx];
      const wasAllIn = !!p && p.allIn && !p.folded;
      const noDecision = !!p && !p.folded && (p.allIn || h.runout);
      table.stand(u);
      seen.stands += 1;
      if (wasAllIn) seen.allInStands += 1;
      if (noDecision) {
        if (!p.allIn) seen.runoutStands += 1;
        assert.equal(p.folded, false, `a player with no decision left who stands is not folded (${where()})`);
        assert.equal(table.seats[idx].leaving, true);
      }
      conserved();
      continue;
    }
    if (h.turn === null) {                   // only during a runout
      assert.ok(h.runout, `no turn outside a runout (${where()})`);
      assert.equal(h.turnEndsAt, null);
      seen.runouts += 1;
      clock.advance(1000);
      conserved();
      continue;
    }
    const seat = h.turn;
    const p = h.players[seat];
    assert.ok(p && !p.folded && !p.allIn, `the turn is on a player who can act (${where()})`);
    if (r < 0.11) {                          // let the clock run out
      clock.advance(h.turnMs);
      seen.timeouts += 1;
      conserved();
      continue;
    }
    const uid = table.seats[seat].userId;
    const a = table.actionsFor(uid);
    const act = (type, amount) => table.act(uid, { type, amount, seq: h.seq });
    if (!a.raise && p.acted && rnd() < 0.3) {
      const before = table.seats[seat].chips;
      assert.throws(() => act('raise', table.seats[seat].chips + p.bet), { message: 'You can only call or fold' });
      assert.equal(table.seats[seat].chips, before);
      seen.shortRefusals += 1;
      continue;
    }
    const moves = ['fold'];
    if (a.check) moves.push('check', 'check', 'check');
    if (a.call !== null) moves.push('call', 'call', 'call');
    if (a.raise) moves.push('raise', 'raise');
    if (a.raise && a.raise.min === a.raise.max) moves.push('raise', 'raise', 'raise'); // a short stack shoving
    const move = pick(moves);
    if (move === 'raise') {
      const { min, max } = a.raise;
      const to = rnd() < 0.3 ? max : Math.min(max, min + Math.floor(rnd() * min * 2));
      act('raise', to);
    } else {
      act(move);
    }
    conserved();
  }
  table.destroy();
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `random play exercised ${k}`);
});
