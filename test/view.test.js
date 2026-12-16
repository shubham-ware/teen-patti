import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildView } from '../server/game/view.js';
import { setup, fakeClock, SETTINGS } from './helpers.js';
import { Table, COUNTDOWN_MS, RESULT_MS } from '../server/game/table.js';

test('own cards hidden until seen, then visible only to me', () => {
  const { table } = setup(3);
  let v = buildView(table, 'u1');
  assert.equal(v.me.seat, 1);
  assert.equal(v.me.cards, null);
  assert.equal(v.seats[1].cards, null);
  assert.equal(v.seats[1].cardCount, 3);
  table.act('u1', { type: 'see' });
  v = buildView(table, 'u1');
  assert.equal(v.me.cards.length, 3);
  assert.equal(v.seats[1].seen, true);
  for (const viewer of ['u0', 'u2', null]) {
    const o = buildView(table, viewer);
    assert.equal(o.seats[1].cards, null, `hidden from ${viewer}`);
    assert.equal(o.me.cards ?? null, null);
  }
});

test('actions and turn info are projected for the acting player', () => {
  const { table } = setup(3);
  const v = buildView(table, 'u1');
  assert.equal(v.turnSeat, 1);
  assert.equal(v.me.actions.chaal, 10);
  assert.equal(v.me.actions.raise, 20);
  assert.equal(v.seq, table.hand.seq);
  assert.ok(v.turnEndsIn > 0 && v.turnEndsIn <= 30000);
  assert.equal(buildView(table, 'u2').me.actions.chaal, null);
});

test('side-show reveal reaches only the two players', () => {
  const { table, act } = setup(3, { hands: { 1: 'AS AH AD', 2: 'KS QH 2D' } });
  table.act('u1', { type: 'see' });
  act(1, 'chaal');
  table.act('u2', { type: 'see' });
  act(2, 'sideshow');
  const prompt = buildView(table, 'u1').me.sideshowPrompt;
  assert.equal(prompt.fromSeat, 2);
  assert.equal(buildView(table, 'u0').me.sideshowPrompt, null);
  table.act('u1', { type: 'sideshowReply', accept: true });
  assert.equal(buildView(table, 'u1').seats[2].cards.length, 3);
  assert.equal(buildView(table, 'u2').seats[1].cards.length, 3);
  assert.equal(buildView(table, 'u0').seats[1].cards, null);
  assert.equal(buildView(table, 'u0').seats[2].cards, null);
  assert.equal(buildView(table, null).seats[2].cards, null);
});

test('show reveals both hands to everyone including spectators', () => {
  const { table, act } = setup(2);
  act(1, 'show');
  const v = buildView(table, null);
  assert.equal(v.phase, 'result');
  assert.equal(v.seats[0].cards.length, 3);
  assert.equal(v.seats[1].cards.length, 3);
  assert.equal(v.lastResult.winners.length, 1);
  assert.equal(v.me.seat, null);
});

test('spectator view has no actions and no seat', () => {
  const { table } = setup(2);
  const v = buildView(table, 'stranger');
  assert.equal(v.me.seat, null);
  assert.equal(v.me.actions.chaal, null);
  assert.equal(v.pot, 20);
});

test('someone sitting in a just-vacated seat during the result never sees the old hand', () => {
  const { table, act } = setup(2);
  table.act('u0', { type: 'see' });
  act(1, 'pack'); // u0 wins by fold, cards never shown
  assert.equal(table.phase, 'result');
  table.stand('u0');
  table.sit('u9', 'Newbie', 1000, 0);
  const v = buildView(table, 'u9');
  assert.equal(v.me.cards, null);
  assert.equal(v.seats[0].cards, null);
  assert.equal(v.seats[0].inHand, false);
  assert.equal(v.me.inHand, false);
});

test('a viewer gets hand names only for cards they can see', () => {
  const { table } = setup(3);
  let v = buildView(table, 'u0');
  assert.equal(v.me.cards, null);
  assert.equal(v.me.hand, null, 'blind self gets no name');
  assert.equal(v.seats[0].hand, null);
  assert.equal(v.seats[1].hand, null);
  table.act('u0', { type: 'see' });
  v = buildView(table, 'u0');
  assert.equal(typeof v.me.hand.name, 'string');
  assert.equal(v.seats[0].hand.name, v.me.hand.name);
  assert.equal(v.seats[1].hand, null, 'other hidden cards get no name');
  assert.equal(buildView(table, 'u1').seats[0].hand, null, 'another player cannot see it');
  const spec = buildView(table, null);
  for (const s of spec.seats.filter(Boolean)) assert.equal(s.hand, null);
  assert.equal(spec.me.hand ?? null, null);
});

test('hand names follow reveals at showdown', () => {
  const { table, act } = setup(2, { hands: { 0: 'AS AH AD', 1: '2S 7H 9D' } });
  act(1, 'show');
  const spec = buildView(table, null);
  assert.equal(spec.phase, 'result');
  assert.equal(typeof spec.seats[0].hand.name, 'string');
  assert.equal(spec.seats[0].hand.cat > spec.seats[1].hand.cat, true);
  assert.equal(typeof spec.seats[1].hand.name, 'string');
});

test('joker card and wild ranks are public', () => {
  const { table } = setup(3, { modeId: 'joker' });
  const v = buildView(table, null);
  assert.deepEqual(v.joker, table.hand.joker);
  assert.deepEqual(v.wildRanks, [table.hand.joker.r]);
  const c = buildView(setup(3).table, null);
  assert.equal(c.joker, null);
  assert.deepEqual(c.wildRanks, []);
});

test('a table shows no hand number before its own first hand, then its own number', () => {
  let counter = 41; // the shared counter: other tables have dealt up to hand 41
  const clock = fakeClock();
  const table = new Table({ settings: SETTINGS, clock, handNumber: counter, nextHandNumber: () => ++counter });
  assert.equal(buildView(table, null).handNumber, null);
  table.sit('a', 'A', 10000, 0);
  table.sit('b', 'B', 10000, 1);
  assert.equal(buildView(table, null).handNumber, null);
  clock.advance(COUNTDOWN_MS);
  assert.equal(buildView(table, null).handNumber, 42);
  table.act(table.hand.players[table.hand.turn].userId, { type: 'pack', seq: table.hand.seq });
  clock.advance(RESULT_MS); // the hand is over: its number stays up until the next deal
  assert.equal(table.hand, null);
  assert.equal(buildView(table, null).handNumber, 42);
  table.destroy();
});
