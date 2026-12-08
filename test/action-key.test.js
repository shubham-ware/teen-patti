import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionKey } from '../public/js/action-key.js';

/** A hand in play where it is my (seat 0) turn and a packed player has asked me for a friendly show. */
function sampleView() {
  const seat = (i, extra = {}) => ({ index: i, name: `P${i}`, chips: 1000, sittingOut: false, inHand: true, packed: false, seen: false, ...extra });
  return {
    phase: 'playing',
    seq: 4,
    turnSeat: 0,
    turnEndsIn: 21000,
    countdownEndsIn: null,
    resultEndsIn: null,
    sideshow: null,
    settings: { boot: 10 },
    sideBets: { open: true, pool: 0, bets: [], min: 10 },
    seats: [seat(0, { seen: true }), seat(1), seat(2, { packed: true }), ...Array(7).fill(null)],
    me: {
      seat: 0, inHand: true, packed: false, seen: true, sideBet: null,
      actions: { see: false, pack: true, chaal: 20, raise: 40, sideshow: null, show: null, sideshowReply: false, friendly: [], friendlyReply: true },
      friendlyPrompt: { fromSeat: 2, fromName: 'P2', endsIn: 12000 },
      friendlyWaiting: null,
    },
  };
}

test('timer-only changes keep the key', () => {
  const v = sampleView();
  const k = actionKey(v);
  assert.equal(actionKey({ ...v, turnEndsIn: 1, me: { ...v.me, friendlyPrompt: { ...v.me.friendlyPrompt, endsIn: 1 } } }), k);
});

test('an action, turn or prompt change alters the key', () => {
  const v = sampleView();
  const k = actionKey(v);
  assert.notEqual(actionKey({ ...v, turnSeat: 2 }), k);
  assert.notEqual(actionKey({ ...v, me: { ...v.me, actions: { ...v.me.actions, raise: null } } }), k);
  assert.notEqual(actionKey(v, { betPick: 2 }), k);
});

test('a friendly-show request coming or going leaves the bar alone (it has its own card)', () => {
  const v = sampleView();
  const k = actionKey(v);
  assert.equal(actionKey({ ...v, me: { ...v.me, friendlyPrompt: null, actions: { ...v.me.actions, friendlyReply: false } } }), k);
});

test('a seat change the bar names or counts alters the key', () => {
  const v = sampleView();
  const k = actionKey(v);
  const seats = [...v.seats];
  seats[1] = { ...seats[1], seen: true };
  assert.notEqual(actionKey({ ...v, seats }), k);
});
