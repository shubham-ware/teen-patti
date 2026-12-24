import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { TableRegistry, IDLE_CLOSE_MS, MAX_TABLES } from '../server/game/registry.js';
import { createLiveStats } from '../server/dashboard/live.js';
import { setup, fakeClock } from './helpers.js';
import { pokerSetup } from './poker-helpers.js';

const H = 60 * 60_000;

test('currentPot: Teen Patti hand pot, poker chips put in, 0 between hands', () => {
  const tp = setup(3);
  assert.equal(tp.table.currentPot(), 30);
  tp.act(1, 'chaal');
  assert.equal(tp.table.currentPot(), 40);
  tp.act(2, 'pack');
  tp.act(0, 'pack');
  assert.equal(tp.table.currentPot(), 0, 'hand over');
  const pk = pokerSetup(3, { bigBlind: 10 });
  assert.equal(pk.table.currentPot(), 15);
});

function registry() {
  const db = openDb(':memory:');
  const clock = fakeClock();
  const reg = new TableRegistry({ db, clock });
  const ids = ['a', 'b', 'c', 'd'].map((n) => db.createUser(n, 'h', 's', 10000, false).id);
  return { db, clock, reg, ids };
}

test('floor rows: main first, then by seated; phase, hand number, pot, players; never cards', () => {
  const { clock, reg, ids } = registry();
  const t2 = { id: reg.create({ name: 'Busy', boot: 50, createdBy: ids[0] }) };
  reg.get(t2.id).sit(ids[0], 'a', 10000);
  reg.get(t2.id).sit(ids[1], 'b', 10000);
  clock.advance(5000);
  const rows = reg.floor(clock.now());
  assert.deepEqual(rows.map((r) => r.name), ['Main table', 'Busy']);
  const busy = rows[1];
  assert.equal(busy.seated, 2);
  assert.equal(busy.phase, 'playing');
  assert.equal(busy.pot, 100);
  assert.equal(busy.boot, 50);
  assert.ok(busy.handNumber >= 1);
  assert.deepEqual(busy.players.map((p) => p.name).sort(), ['a', 'b']);
  assert.ok(!JSON.stringify(rows).includes('"cards"'));
  reg.destroy();
});

test('closesInMs counts down for an idle created table; null for the main table; a closed table disappears', () => {
  const { clock, reg, ids } = registry();
  const t2 = { id: reg.create({ name: 'Quiet', createdBy: ids[0] }) };
  clock.advance(3 * 60_000);
  const rows = reg.floor(clock.now());
  assert.equal(rows.find((r) => r.main).closesInMs, null);
  assert.equal(rows.find((r) => r.id === t2.id).closesInMs, IDLE_CLOSE_MS - 3 * 60_000);
  reg.requestClose(t2.id);
  assert.deepEqual(reg.floor(clock.now()).map((r) => r.name), ['Main table']);
  reg.destroy();
});

test('peakToday keeps the max, is seeded from today, and resets after local midnight', () => {
  const noon = new Date(2026, 11, 24, 12).getTime();
  let t = noon;
  const live = createLiveStats({ now: () => t, seed: { handEnds: [], samplesToday: [{ online: 9 }] } });
  live.observeOnline(4);
  assert.equal(live.snapshot({ online: 4, registry: { floor: () => [] }, maxTables: MAX_TABLES, alerts: [] }).peakToday, 9);
  live.observeOnline(12);
  assert.equal(live.snapshot({ online: 12, registry: { floor: () => [] }, maxTables: MAX_TABLES, alerts: [] }).peakToday, 12);
  t = new Date(2026, 11, 25, 0, 5).getTime();
  assert.equal(live.snapshot({ online: 2, registry: { floor: () => [] }, maxTables: MAX_TABLES, alerts: [] }).peakToday, 2);
});

test('handsLastHour counts the last 60 minutes and is seeded from hand-end times; tables and seated come from the floor', () => {
  let t = 10 * H;
  const live = createLiveStats({ now: () => t, seed: { handEnds: [t - 2 * H, t - 30 * 60_000], samplesToday: [] } });
  live.handEnded(t - 1000);
  const floor = [{ seated: 3 }, { seated: 2 }];
  const s = live.snapshot({ online: 5, registry: { floor: () => floor }, maxTables: MAX_TABLES, alerts: [{ id: 'x' }] });
  assert.equal(s.handsLastHour, 2);
  assert.deepEqual(s.tables, { open: 2, max: MAX_TABLES });
  assert.equal(s.seated, 5);
  assert.equal(s.online, 5);
  assert.deepEqual(s.alerts, [{ id: 'x' }]);
  t += H;
  assert.equal(live.snapshot({ online: 5, registry: { floor: () => [] }, maxTables: MAX_TABLES, alerts: [] }).handsLastHour, 0);
});
