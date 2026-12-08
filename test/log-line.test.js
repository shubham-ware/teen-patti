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
