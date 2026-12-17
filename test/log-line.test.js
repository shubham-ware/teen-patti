import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logLine } from '../public/js/log-line.js';

const names = ['Asha', 'Bilal', 'Chitra'];
const name = (seat) => names[seat] ?? '?';

test('friendly show: request, accept, deny and no answer all reach the hand log', () => {
  assert.equal(logLine({ type: 'friendlyRequest', from: 2, to: 1 }, name), 'Friendly show: Chitra asked <b>Bilal</b> to show their cards');
  assert.equal(logLine({ type: 'friendlyResult', from: 2, to: 1, outcome: 'accepted' }, name), 'Friendly show: <b>Bilal</b> showed Chitra their cards');
  assert.equal(logLine({ type: 'friendlyResult', from: 2, to: 1, outcome: 'denied' }, name), 'Friendly show: <b>Bilal</b> declined Chitra');
  assert.equal(logLine({ type: 'friendlyResult', from: 2, to: 1, outcome: 'timeout' }, name), 'Friendly show: <b>Bilal</b> didn\'t answer Chitra');
  assert.equal(logLine({ type: 'friendlyResult', from: 2, to: 1, outcome: 'cancelled' }, name), null);
});

test('names are escaped', () => {
  const evil = () => '<img src=x>';
  assert.equal(logLine({ type: 'friendlyRequest', from: 0, to: 1 }, evil), 'Friendly show: &lt;img src=x&gt; asked <b>&lt;img src=x&gt;</b> to show their cards');
});

test('existing lines are unchanged', () => {
  assert.equal(logLine({ type: 'handStart', number: 7, boot: 10 }, name), 'Hand #7 — boot 10');
  assert.equal(logLine({ type: 'turn', seat: 1 }, name), null);
});

test('hand start names the mode; vote results are logged', () => {
  assert.equal(logLine({ type: 'handStart', number: 42, boot: 10, mode: { id: 'muflis', name: 'Muflis' } }, name), 'Hand #42 — Muflis — boot 10');
  assert.equal(logLine({ type: 'modeVoteResult', outcome: 'passed', modeName: 'Muflis', yes: 3, no: 1 }, name), 'Vote passed (3–1): <b>Muflis</b> from the next hand');
  assert.equal(logLine({ type: 'modeVoteResult', outcome: 'failed', modeName: 'Muflis', stayName: 'Classic', yes: 2, no: 2 }, name), 'Vote failed (2–2): mode stays <b>Classic</b>');
  assert.equal(logLine({ type: 'modeChanged', modeId: 'classic', modeName: 'Classic', reason: 'disabled' }, name), 'The admin turned that mode off: <b>Classic</b> from the next hand');
});

test('vote asks and cancellations are logged', () => {
  assert.equal(logLine({ type: 'modeVote', byName: 'Bilal', modeId: 'muflis', modeName: 'Muflis' }, name), 'Bilal asks to play <b>Muflis</b>');
  assert.equal(logLine({ type: 'modeVoteResult', outcome: 'cancelled', modeName: 'Muflis', yes: 0, no: 0 }, name), 'Vote cancelled');
  assert.equal(logLine({ type: 'modeVote', byName: '<i>', modeName: 'X' }, name), '&lt;i&gt; asks to play <b>X</b>');
});

test('mode names in result lines are escaped; modeChanged falls back to the id', () => {
  assert.equal(logLine({ type: 'modeVoteResult', outcome: 'failed', stayName: '<i>', yes: 1, no: 3 }, name), 'Vote failed (1–3): mode stays <b>&lt;i&gt;</b>');
  assert.equal(logLine({ type: 'modeChanged', modeId: 'classic', reason: 'disabled' }, name), 'The admin turned that mode off: <b>classic</b> from the next hand');
});

test('dealer lines: tip, shift change, level up; names escaped', () => {
  assert.equal(logLine({ type: 'tip', name: 'Bilal', dealerName: 'Meera', amount: 50 }, name), 'Bilal tipped Meera 50');
  assert.equal(logLine({ type: 'dealerShift', dealerName: 'Kavya', sameDealer: false }, name), 'Kavya takes over the table');
  assert.equal(logLine({ type: 'dealerShift', dealerName: 'Meera', sameDealer: true }, name), 'Meera starts a new shift');
  assert.equal(logLine({ type: 'dealerLevel', dealerName: 'Meera', level: 2 }, name), 'Meera reached level 2');
  assert.equal(logLine({ type: 'tip', name: '<b>', dealerName: '<i>', amount: 10 }, name), '&lt;b&gt; tipped &lt;i&gt; 10');
});

test('poker win: everyone else folded, or a showdown with the hand name; split winners joined with &', () => {
  const fold = { type: 'win', reason: 'fold', pot: 150, winners: [{ seat: 1, userId: 2, name: 'Bilal', amount: 150 }], pots: [{ amount: 150, winners: [1] }], reveals: {}, hands: {}, handName: null };
  assert.equal(logLine(fold, name), '<b>Bilal</b> won <b>150</b> (everyone else folded)');
  const showdown = { type: 'win', reason: 'showdown', pot: 1200, winners: [{ seat: 0, userId: 1, name: 'Asha', amount: 1200 }], pots: [{ amount: 1200, winners: [0] }], reveals: {}, hands: {}, handName: 'Full house' };
  assert.equal(logLine(showdown, name), '<b>Asha</b> won <b>1,200</b> with Full house');
  const split = {
    type: 'win', reason: 'showdown', pot: 400, pots: [{ amount: 400, winners: [0, 2] }], reveals: {}, hands: {}, handName: 'Straight',
    winners: [{ seat: 0, userId: 1, name: 'Asha', amount: 200 }, { seat: 2, userId: 3, name: '<i>', amount: 200 }],
  };
  assert.equal(logLine(split, name), '<b>Asha</b> & <b>&lt;i&gt;</b> won <b>400</b> with Straight');
});

test('poker win counts what the winners took, not an uncalled bet handed back to someone else', () => {
  // Asha shoved 500, Bilal called all-in for 200: the 300 uncalled goes back to Asha, Bilal wins the 400 main pot.
  const e = {
    type: 'win', reason: 'showdown', pot: 700, handName: 'Pair', reveals: {}, hands: {},
    pots: [{ amount: 400, winners: [1] }, { amount: 300, winners: [0] }],
    winners: [{ seat: 1, userId: 2, name: 'Bilal', amount: 400 }],
  };
  assert.equal(logLine(e, name), '<b>Bilal</b> won <b>400</b> with Pair');
});

test('poker streets: the new board cards', () => {
  const flop = [{ r: 2, s: 'C' }, { r: 7, s: 'D' }, { r: 9, s: 'H' }];
  assert.equal(logLine({ type: 'street', street: 'flop', board: flop }, name), 'Flop: 2♣ 7♦ 9♥');
  const turn = [...flop, { r: 11, s: 'S' }];
  assert.equal(logLine({ type: 'street', street: 'turn', board: turn }, name), 'Turn: J♠');
  assert.equal(logLine({ type: 'street', street: 'river', board: [...turn, { r: 3, s: 'D' }] }, name), 'River: 3♦');
  assert.equal(logLine({ type: 'street', street: 'river', board: [...turn, { r: 14, s: 'S' }] }, name), 'River: A♠');
  assert.equal(logLine({ type: 'street', street: 'turn', board: [...flop, { r: 10, s: 'H' }] }, name), 'Turn: 10♥');
});

test('poker actions: only an all-in is logged', () => {
  assert.equal(logLine({ type: 'action', seat: 1, kind: 'allin', amount: 1490, to: 1500 }, name), '<b>Bilal</b> is all-in for 1,500');
  for (const kind of ['fold', 'check', 'call', 'bet', 'raise']) {
    assert.equal(logLine({ type: 'action', seat: 1, kind, amount: 20, to: 20 }, name), null, kind);
  }
  assert.equal(logLine({ type: 'blind', seat: 0, amount: 5 }, name), null);
  assert.equal(logLine({ type: 'deal', order: [0, 1] }, name), null);
});

test('poker hand start names the blinds instead of a boot', () => {
  assert.equal(logLine({ type: 'handStart', number: 3, button: 0, sbSeat: 1, bbSeat: 2, smallBlind: 5, bigBlind: 10 }, name), 'Hand #3 — blinds 5/10');
});

test('teen patti win lines are unchanged', () => {
  const winners = [{ seat: 0, name: 'Asha', amount: 300 }];
  assert.equal(logLine({ type: 'win', reason: 'fold', winners, pot: 300, handName: null, reveals: {} }, name), '<b>Asha</b> won <b>300</b> (everyone else packed)');
  assert.equal(logLine({ type: 'win', reason: 'show', winners, pot: 300, handName: 'Trail', reveals: {} }, name), '<b>Asha</b> won <b>300</b> with Trail');
});
