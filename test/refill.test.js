import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { start, call, until } from './server-helpers.js';

const DAY = 24 * 60 * 60_000;
const T0 = 1_800_000_000_000;
function setup(chips) {
  let clock = T0;
  const db = openDb(':memory:', { now: () => clock });
  const u = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', chips, false);
  return { db, u, set: (t) => { clock = t; } };
}

test('an account below 10 chips is refilled to 10,000 with a refill ledger row', () => {
  const { db, u } = setup(7);
  assert.equal(db.refill(u.id), 9993);
  assert.equal(db.getUser(u.id).chips, 10000);
  assert.equal(db.getUser(u.id).lastRefillAt, T0);
  const last = db.raw.prepare('SELECT delta, reason FROM ledger WHERE user_id = ? ORDER BY id DESC').get(u.id);
  assert.deepEqual({ ...last }, { delta: 9993, reason: 'refill' });
});

test('no refill at 10 chips or more', () => {
  const { db, u } = setup(10);
  assert.equal(db.refill(u.id), 0);
  assert.equal(db.getUser(u.id).chips, 10);
});

test('at most one refill every 24 hours', () => {
  const { db, u, set } = setup(0);
  assert.equal(db.refill(u.id), 10000);
  db.addChips(u.id, -10000, 'hand');
  set(T0 + DAY - 1);
  assert.equal(db.refill(u.id), 0);
  set(T0 + DAY);
  assert.equal(db.refill(u.id), 10000);
});

test('refills are not winnings: the Today ranking ignores them; stats count them with top-ups', () => {
  const { db, u } = setup(0);
  db.refill(u.id);
  const row = db.leaderboardSince(0).find((r) => r.id === u.id);
  assert.equal(row?.net ?? 0, 0);
  assert.equal(db.userStats(u.id).topUps, 10000);
});

test('connecting refills an empty account', async () => {
  const { app, register, sock } = await start();
  const { token, user } = await register('Ana');
  app.db.addChips(user.id, -9997, 'hand');
  const s = await sock(token);
  await until(() => s.me?.chips === 10000);
});

test('a seated player who drops below 10 chips is refilled before the next deal', async () => {
  const { app, register, sock } = await start();
  const a = await register('Ana');
  const b = await register('Ben');
  app.db.addChips(b.user.id, -9985, 'hand'); // Ben sits with 15: the boot leaves him 5
  const sa = await sock(a.token);
  const sb = await sock(b.token);
  const toasts = [];
  sb.on('toast', (t) => toasts.push(t.text));
  await call(sa, 'sit', { seat: 0 });
  await call(sb, 'sit', { seat: 1 });
  await until(() => sb.latest?.phase === 'playing');
  await call(sb, 'act', { type: 'pack', seq: sb.latest.seq });
  await until(() => sb.latest?.seats[1]?.chips === 10000);
  assert.equal(app.db.getUser(b.user.id).chips, 10000);
  assert.ok(toasts.includes('Out of chips — here\'s 10,000. Next refill in 24 hours.'));
});
