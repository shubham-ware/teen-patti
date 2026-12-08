import { test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { start, call, until, seatAndDeal } from './server-helpers.js';

test('resetting a PIN ends every session of that player', async () => {
  const { base, register, sock } = await start();
  const admin = await sock((await register('Boss')).token); // registered first → admin
  const riya = await register('Riya');
  const d1 = await sock(riya.token);
  const d2 = await sock(riya.token);
  assert.equal((await call(admin, 'admin:resetPin', { userId: riya.user.id, pin: '5678' })).ok, true);
  await until(() => !d1.connected && !d2.connected);
  const again = connect(base, { auth: { token: riya.token }, transports: ['websocket'], forceNew: true });
  const err = await new Promise((r) => again.on('connect_error', r));
  assert.equal(err.message, 'unauthorized');
  again.close();
  assert.equal(admin.connected, true);
});

test('a hand that cannot be saved pauses the table; resume saves it and deals again', async () => {
  const { app, register, sock } = await start();
  const a = await sock((await register('Boss')).token); // registered first → admin
  const b = await sock((await register('Riya')).token);
  const real = app.db.applyHandResult;
  let failing = true;
  app.db.applyHandResult = (r) => { if (failing) throw new Error('disk full'); return real(r); };
  await seatAndDeal([a, b]);
  const toasts = [];
  a.on('toast', (t) => toasts.push(t.text));
  const mover = [a, b][a.latest.turnSeat]; // seats 0 and 1: whoever is to act packs
  await call(mover, 'act', { type: 'pack', seq: mover.latest.seq });
  await until(() => a.latest.paused === 'saveFailed' && a.latest.phase === 'waiting');
  assert.ok(toasts.some((t) => /disk full/.test(t)));
  assert.equal((await call(a, 'admin:users')).paused, 'saveFailed');
  assert.equal((await call(a, 'admin:resume')).ok, false); // still failing → stays paused
  assert.equal(a.latest.paused, 'saveFailed');
  failing = false;
  assert.equal((await call(a, 'admin:resume')).ok, true);
  await until(() => a.latest.phase === 'playing');
  assert.equal(app.db.maxHandId(), 1);
});

test('a non-admin cannot resume', async () => {
  const { register, sock } = await start();
  await register('Boss');
  const b = await sock((await register('Riya')).token);
  assert.equal((await call(b, 'admin:resume')).ok, false);
});

test('while a failed save is pending, its players cannot sit back down at a stale balance', async () => {
  const { app, register, sock } = await start();
  const ra = await register('Boss');
  const rb = await register('Riya');
  const a = await sock(ra.token);
  const b = await sock(rb.token);
  const real = app.db.applyHandResult;
  let failing = true;
  app.db.applyHandResult = (r) => { if (failing) throw new Error('disk full'); return real(r); };
  await seatAndDeal([a, b]);
  const loser = [a, b][a.latest.turnSeat];
  const loserId = loser === a ? ra.user.id : rb.user.id;
  await call(loser, 'act', { type: 'pack', seq: loser.latest.seq });
  await until(() => a.latest.paused === 'saveFailed' && a.latest.phase === 'waiting');
  assert.equal((await call(loser, 'stand')).ok, true);
  const refused = await call(loser, 'sit', { seat: 5 });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /paused/i);
  failing = false;
  assert.equal((await call(a, 'admin:resume')).ok, true);
  assert.equal((await call(loser, 'sit', { seat: 5 })).ok, true);
  assert.equal(app.table.seats[5].chips, app.db.getUser(loserId).chips);
});
