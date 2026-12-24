// The dashboard's queries run on the game's only thread: they must stay fast as the ledger grows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { computeTrends, RETURNING_SQL } from '../server/dashboard/stats.js';
import { findNewAccountDumps, createBurstCounter } from '../server/dashboard/alerts.js';

const H = 60 * 60_000;
const NOW = new Date(2026, 11, 24, 12).getTime();

/** Lots of old hands (a year of history in miniature) and a busy last 48 hours with many broke newcomers. */
function bigWorld({ oldRows = 500_000, fresh = 150, recentHands = 15_000 } = {}) {
  const db = openDb(':memory:', { now: () => NOW });
  const ins = db.raw.prepare('INSERT INTO users (username, username_lc, pin_hash, pin_salt, chips, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)');
  const led = db.raw.prepare('INSERT INTO ledger (user_id, delta, reason, at, hand_id) VALUES (?, ?, ?, ?, ?)');
  db.raw.exec('BEGIN');
  const veterans = [];
  for (let i = 0; i < 300; i++) veterans.push(Number(ins.run(`v${i}`, `v${i}`, '', '', 10000, NOW - 400 * 24 * H).lastInsertRowid));
  let hand = 0;
  for (let i = 0; i < oldRows / 2; i++) {
    const at = NOW - 30 * 24 * H - (i % 300) * 24 * H - i;
    hand++;
    led.run(veterans[i % 300], 50, 'hand', at, hand);
    led.run(veterans[(i + 1) % 300], -50, 'hand', at, hand);
  }
  for (let i = 0; i < recentHands; i++) {
    const at = NOW - (i % 47) * H - i;
    hand++;
    led.run(veterans[i % 300], 40, 'hand', at, hand);
    led.run(veterans[(i + 7) % 300], -40, 'hand', at, hand);
  }
  for (let i = 0; i < fresh; i++) {
    const created = NOW - 20 * H - i * 1000;
    const id = Number(ins.run(`f${i}`, `f${i}`, '', '', 500, created).lastInsertRowid);
    led.run(id, 10000, 'signup', created, null);
    hand++;
    led.run(id, -9500, 'hand', created + 1000, hand);
    led.run(veterans[0], 9500, 'hand', created + 1000, hand);
  }
  db.raw.exec('COMMIT');
  return db;
}

const timed = (fn) => { const t = performance.now(); const r = fn(); return { ms: performance.now() - t, r }; };

// Budgets are far above the fixed code's times and far below the old code's (2.2 s, 110 s): parallel test runs stay green.
test('the new-account check stays fast on a big ledger', () => {
  const db = bigWorld();
  computeTrends(db, NOW); // and the trends still run on it
  const dumps = timed(() => findNewAccountDumps(db, NOW));
  assert.equal(dumps.r.length, 150, 'every broke newcomer is still found');
  assert.ok(dumps.ms < 600, `findNewAccountDumps took ${dumps.ms.toFixed(0)} ms`);
});

test('the returning-players query never scans the whole ledger', () => {
  const db = openDb(':memory:');
  const plan = db.raw.prepare(`EXPLAIN QUERY PLAN ${RETURNING_SQL}`).all(0, 0).map((r) => r.detail);
  assert.ok(!plan.some((d) => /^SCAN (ledger|l|p)\b/.test(d)), plan.join(' / '));
});

test('the refused sign-in counter stays cheap under a flood', () => {
  let t = NOW;
  const b = createBurstCounter({ now: () => t });
  const { ms } = timed(() => { for (let i = 0; i < 100_000; i++) { t += 2; b.hit(); b.count(); } });
  assert.ok(ms < 1500, `100,000 refusals took ${ms.toFixed(0)} ms`);
  assert.equal(b.count(), 100_000, 'all within the last 10 minutes');
});
