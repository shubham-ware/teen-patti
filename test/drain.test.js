import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, seatAndDeal } from './server-helpers.js';

/** Seats 0 and 1: whoever is to act packs, ending the hand. */
const packCurrent = (socks) => {
  const s = socks[socks[0].latest.turnSeat];
  return call(s, 'act', { type: 'pack', seq: s.latest.seq });
};

test('drain lets the hand in play finish, deals no new one, and health turns 503', async () => {
  const { app, base, users } = await start();
  const socks = await users('Riya', 'Amit');
  await seatAndDeal(socks);
  const toasts = [];
  socks[0].on('toast', (t) => toasts.push(t.text));
  const done = app.drain({ maxMs: 5000 });
  assert.equal((await fetch(`${base}/healthz`)).status, 503);
  await packCurrent(socks);
  assert.deepEqual(await done, { cancelled: false });
  await until(() => toasts.includes('Server restarting after this hand'));
  assert.equal(app.db.maxHandId(), 1);
  await new Promise((r) => setTimeout(r, 200)); // result phase (50 ms) is over: still no new hand
  assert.equal(app.table.phase, 'waiting');
});

test('drain gives up after maxMs and tells the table the hand is cancelled', async () => {
  const { app, users } = await start();
  const socks = await users('Riya', 'Amit');
  await seatAndDeal(socks);
  const toasts = [];
  socks[0].on('toast', (t) => toasts.push(t.text));
  assert.deepEqual(await app.drain({ maxMs: 100 }), { cancelled: true });
  await until(() => toasts.includes('Server restarting — the hand in progress is cancelled, chips are back to where they were'));
});

test('drain does not hang while paused for a failed save', async () => {
  const { app, users } = await start();
  const socks = await users('Riya', 'Amit');
  app.db.applyHandResult = () => { throw new Error('disk full'); };
  await seatAndDeal(socks);
  await packCurrent(socks);
  await until(() => socks[0].latest.paused === 'saveFailed');
  assert.deepEqual(await app.drain({ maxMs: 2000 }), { cancelled: false });
});

test('healthz is 200 normally', async () => {
  const { base } = await start();
  const r = await fetch(`${base}/healthz`);
  assert.equal(r.status, 200);
});

test('no table can be created while the server drains', async () => {
  const { app, users } = await start();
  const [a] = await users('Riya');
  await app.drain({ maxMs: 1000 });
  assert.deepEqual(await call(a, 'table:create', { name: 'Late', boot: 10 }), {
    ok: false, error: 'Server restarting — try again in a minute',
  });
  assert.deepEqual(app.tables.ids(), [1]);
});
