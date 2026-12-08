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
