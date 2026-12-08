import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Table } from '../server/game/table.js';
import { buildView } from '../server/game/view.js';
import { fakeClock, setup, SETTINGS } from './helpers.js';

test('pausing during the countdown cancels it; no hand starts until unpaused', () => {
  const clock = fakeClock();
  const t = new Table({ settings: SETTINGS, clock });
  t.sit('a', 'A', 1000, 0);
  t.sit('b', 'B', 1000, 1);
  assert.equal(t.phase, 'countdown');
  t.setPaused('restarting');
  assert.equal(t.phase, 'waiting');
  clock.advance(10_000);
  assert.equal(t.phase, 'waiting');
  t.updateSettings({ boot: 20 });
  t.addChips('a', 5);
  t.setSittingOut('a', false);
  assert.equal(t.phase, 'waiting');
  t.setPaused(null);
  assert.equal(t.phase, 'countdown');
});

test('pausing mid-hand lets the hand finish but deals no next hand', () => {
  const { table, clock, act } = setup(2);
  table.setPaused('saveFailed');
  assert.equal(table.phase, 'playing');
  act(1, 'pack');
  assert.equal(table.phase, 'result');
  clock.advance(60_000);
  assert.equal(table.phase, 'waiting');
  assert.equal(buildView(table, 'u0').paused, 'saveFailed');
});
