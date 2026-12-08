import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeLines, nextModeId } from '../public/js/mode-text.js';

const modes = [
  { id: 'classic', name: 'Classic', blurb: 'Best hand wins', enabled: true },
  { id: 'muflis', name: 'Muflis', blurb: 'Lowest hand wins', enabled: true },
];
const view = (over = {}) => ({ mode: modes[0], nextMode: null, modes, ...over });

test('no next mode: badge only, next-deal mode is the current one', () => {
  assert.deepEqual(badgeLines(view()), { text: 'Classic · best hand wins', next: null });
  assert.equal(nextModeId(view()), 'classic');
});

test('nextMode is an id: resolved against the mode list', () => {
  const v = view({ nextMode: 'muflis' });
  assert.equal(badgeLines(v).next, 'Next hand: Muflis');
  assert.equal(badgeLines(v).text, 'Classic · best hand wins');
  assert.equal(nextModeId(v), 'muflis');
});

test('an unknown next id is not shown as undefined', () => {
  assert.equal(badgeLines(view({ nextMode: 'zzz' })).next, null);
});
