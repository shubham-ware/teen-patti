import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { recordSample, samplesSince, computeTrends, startOfDay } from '../server/dashboard/stats.js';

const H = 60 * 60_000;
const DAY = 24 * H;
const NOON = new Date(2026, 11, 24, 12, 0).getTime(); // local noon "today"

function world(at = NOON) {
  const clock = { t: at };
  const db = openDb(':memory:', { now: () => clock.t });
  let n = 0;
  const user = (name, chips = 10000) => db.createGoogleUser(name, `sub-${++n}`, `${name}@x.co`, chips, false);
  /** A won hand: winner takes `amount` from loser. */
  const hand = (winner, loser, amount, mode = 'classic') => db.applyHandResult({
    pot: amount * 2, winnerIds: [winner.id], summary: { mode, winners: [{ userId: winner.id, amount: amount * 2 }] },
    deltas: { [winner.id]: amount, [loser.id]: -amount }, stats: { [winner.id]: { won: true }, [loser.id]: { won: false } },
  });
  return { db, clock, user, hand };
}

test('startOfDay is local midnight', () => {
  assert.equal(startOfDay(NOON), new Date(2026, 11, 24).getTime());
});

test('recordSample prunes rows older than 30 days', () => {
  const { db } = world();
  recordSample(db, { online: 3, seated: 2, tables: 1 }, NOON - 31 * DAY);
  recordSample(db, { online: 5, seated: 4, tables: 2 }, NOON - 29 * DAY);
  recordSample(db, { online: 7, seated: 6, tables: 3 }, NOON);
  assert.deepEqual(samplesSince(db, 0).map((s) => s.online), [5, 7]);
});

test('empty game: zeros and nulls, no NaN', () => {
  const { db, user } = world();
  user('Boss');
  const t = computeTrends(db, NOON);
  assert.equal(t.growth.signupsToday, 1);
  assert.equal(t.growth.signups7d, 1);
  assert.deepEqual(t.growth.active7d, [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(t.growth.returningPct, null);
  assert.deepEqual(t.online7d, []);
  assert.equal(t.busiestHours, null);
  assert.deepEqual(t.popular, { byMode: [], topWinners: [] });
  assert.ok(t.economy.changePct === null || Number.isFinite(t.economy.changePct));
  assert.ok(!JSON.stringify(t).includes('NaN'));
});

test('signups and active players per day; returning share', () => {
  const { db, clock, user, hand } = world(NOON - 2 * DAY);
  const a = user('Ana');
  const b = user('Ben');
  hand(a, b, 100);
  clock.t = NOON - DAY;
  const c = user('Cy');
  hand(a, c, 100);
  clock.t = NOON;
  const d = user('Di');
  hand(a, d, 100); // today: Ana (returning) and Di (new)
  const t = computeTrends(db, NOON);
  assert.equal(t.growth.signupsToday, 1);
  assert.equal(t.growth.signups7d, 4);
  assert.deepEqual(t.growth.active7d.slice(-3), [2, 2, 2]);
  assert.equal(t.growth.returningPct, 50);
});

test('economy: created, removed, circulation, change', () => {
  const { db, clock, user } = world(NOON - DAY);
  user('Old'); // yesterday: 10000 in circulation at the start of today
  clock.t = NOON;
  const a = user('Ana', 10000);
  const b = user('Ben', 10000);
  db.addChips(a.id, 500, 'admin_add');
  db.addChips(a.id, -50, 'tip');
  db.addChips(b.id, -9995, 'hand');
  db.refill(b.id); // +9995
  db.deleteAccount(b.id); // −10000
  const e = computeTrends(db, NOON).economy;
  assert.equal(e.created, 10000 + 10000 + 500 + 9995);
  assert.equal(e.removed, 50 + 10000);
  assert.equal(e.circulation, 10000 + 10450);
  // start of day = circulation − created + removed + the hand loss (hands move chips between players, not in or out)
  assert.ok(Number.isFinite(e.changePct));
});

test('popular by mode, and top winners exclude banned and deleted', () => {
  const { db, user, hand } = world();
  const [a, b, c, d] = ['Ana', 'Ben', 'Cy', 'Di'].map((n) => user(n));
  hand(a, b, 300, 'classic');
  hand(a, b, 300, 'classic');
  hand(c, b, 200, 'poker');
  hand(d, b, 900, 'muflis');
  db.setBanned(d.id, true);
  const p = computeTrends(db, NOON).popular;
  assert.deepEqual(p.byMode.map((m) => [m.name, m.share]), [['Classic', 50], ['Poker', 25], ['Muflis', 25]]);
  assert.deepEqual(p.topWinners.map((w) => [w.username, w.net]), [['Ana', 600], ['Cy', 200]]);
});

test('busiest 2-hour window from samples', () => {
  const { db } = world();
  const day = startOfDay(NOON) - DAY;
  for (let h = 0; h < 24; h++) recordSample(db, { online: h === 21 || h === 22 ? 40 : 5, seated: 0, tables: 1 }, day + h * H);
  const t = computeTrends(db, NOON);
  assert.deepEqual(t.busiestHours, { startHour: 21, endHour: 23 });
  assert.equal(t.online7d.length, 24);
});

test('online history is hourly means, oldest first', () => {
  const { db } = world();
  const hour = startOfDay(NOON) + 3 * H;
  for (let m = 0; m < 60; m += 5) recordSample(db, { online: m < 30 ? 10 : 20, seated: 0, tables: 1 }, hour + m * 60_000);
  recordSample(db, { online: 7, seated: 0, tables: 1 }, hour + H);
  assert.deepEqual(computeTrends(db, NOON).online7d, [{ at: hour, online: 15 }, { at: hour + H, online: 7 }]);
});
