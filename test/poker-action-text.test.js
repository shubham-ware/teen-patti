import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionText } from '../public/js/poker-action-text.js';

test('each betting move reads as a short sentence', () => {
  assert.equal(actionText({ kind: 'fold', amount: 0, to: 0 }, 'Ana'), 'Ana folds');
  assert.equal(actionText({ kind: 'check', amount: 0, to: 0 }, 'Ana'), 'Ana checks');
  assert.equal(actionText({ kind: 'call', amount: 200, to: 400 }, 'Ana'), 'Ana calls 200');
  assert.equal(actionText({ kind: 'bet', amount: 1500, to: 1500 }, 'Ana'), 'Ana bets 1,500');
  assert.equal(actionText({ kind: 'raise', amount: 900, to: 1200 }, 'Ana'), 'Ana raises to 1,200');
  assert.equal(actionText({ kind: 'allin', amount: 3000, to: 3500 }, 'Ana'), 'Ana is all-in for 3,500');
});

test('an unknown move has no text', () => {
  assert.equal(actionText({ kind: 'dance', amount: 0, to: 0 }, 'Ana'), null);
});
