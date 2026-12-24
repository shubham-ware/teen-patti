import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until } from './server-helpers.js';

const disconnected = (s) => new Promise((resolve) => { if (!s.connected) resolve(); else s.once('disconnect', resolve); });

test('ban stands up a mid-hand player, ends their sessions and keeps them out', async () => {
  const { app, register, sock } = await start();
  const boss = await sock((await register('Boss')).token);
  const ana = await register('Ana');
  const sa = await sock(ana.token);
  const sb = await sock((await register('Ben')).token);
  await call(sa, 'sit', { seat: 0 });
  await call(sb, 'sit', { seat: 1 });
  await until(() => sa.latest?.phase === 'playing');
  const gone = disconnected(sa);
  assert.equal((await call(boss, 'admin:ban', { userId: ana.user.id, value: true })).ok, true);
  await gone;
  await until(() => app.tables.seatedTableOf(ana.user.id) === null);
  await assert.rejects(sock(ana.token), /unauthorized/);
  const row = (await call(boss, 'admin:users', {})).users.find((u) => u.id === ana.user.id);
  assert.equal(row.banned, true);
});

test('unban lets them sign in again', async () => {
  const { app, post, register, sock } = await start();
  const boss = await sock((await register('Boss')).token);
  const ana = await register('Ana');
  await call(boss, 'admin:ban', { userId: ana.user.id, value: true });
  assert.equal((await post('/api/google', { credential: 'test:Ana' })).status, 403);
  assert.equal((await call(boss, 'admin:ban', { userId: ana.user.id, value: false })).ok, true);
  assert.equal(app.db.getUser(ana.user.id).bannedAt, null);
  assert.equal((await post('/api/google', { credential: 'test:Ana' })).status, 200);
});

test('admins cannot be banned; non-admins cannot ban', async () => {
  const { register, sock } = await start();
  const bossR = await register('Boss');
  const boss = await sock(bossR.token);
  const ana = await register('Ana');
  const sa = await sock(ana.token);
  assert.equal((await call(boss, 'admin:ban', { userId: bossR.user.id, value: true })).error, 'Can\'t ban an admin');
  assert.equal((await call(sa, 'admin:ban', { userId: bossR.user.id, value: true })).error, 'Admins only');
});

test('log out everywhere ends every session of the player', async () => {
  const { app, post, register, sock } = await start();
  const ana = await register('Ana');
  const second = (await post('/api/google', { credential: 'test:Ana' })).body.token;
  const s1 = await sock(ana.token);
  const s2 = await sock(second);
  const gone = Promise.all([disconnected(s1), disconnected(s2)]);
  assert.equal((await call(s1, 'account:logoutAll', {})).ok, true);
  await gone;
  assert.equal(app.db.getSessionUser(ana.token), null);
  assert.equal(app.db.getSessionUser(second), null);
});

test('delete my account: confirm by username, not while seated; the Google account starts fresh after', async () => {
  const { app, post, register, sock } = await start();
  await register('Boss');
  const ana = await register('Ana');
  const sa = await sock(ana.token);
  assert.equal((await call(sa, 'account:delete', { confirm: 'nope' })).error, 'Type your username to confirm');
  await call(sa, 'sit', { seat: 0 });
  assert.equal((await call(sa, 'account:delete', { confirm: 'ana' })).error, 'Stand up first');
  await call(sa, 'stand', {});
  await until(() => app.tables.seatedTableOf(ana.user.id) === null);
  const gone = disconnected(sa);
  assert.equal((await call(sa, 'account:delete', { confirm: 'ana' })).ok, true);
  await gone;
  assert.equal(app.db.getUser(ana.user.id).username, `deleted-${ana.user.id}`);
  assert.equal((await post('/api/google', { credential: 'test:Ana' })).body.needsAccount, true);
});

test('delete is refused while a hand you stood up from, or a side-bet of yours, is still on', async () => {
  const { app, register, sock } = await start();
  const boss = await sock((await register('Boss')).token);
  const ana = await register('Ana');
  const sa = await sock(ana.token);
  const sb = await sock((await register('Ben')).token);
  await call(boss, 'sit', { seat: 0 });
  await call(sa, 'sit', { seat: 1 });
  await call(sb, 'sit', { seat: 2 });
  await until(() => sa.latest?.phase === 'playing');
  await call(sa, 'stand', {});
  const r = await call(sa, 'account:delete', { confirm: 'Ana' });
  assert.equal(r.error, 'Wait for your hand to finish');
  assert.equal(app.db.getUser(ana.user.id).username, 'Ana');
});

test('signing up again after deleting starts at 0 chips, with no refill on connect', async () => {
  const { post, register, sock } = await start();
  await register('Boss');
  const ana = await register('Ana');
  const sa = await sock(ana.token);
  const gone = disconnected(sa);
  assert.equal((await call(sa, 'account:delete', { confirm: 'Ana' })).ok, true);
  await gone;
  const pending = (await post('/api/google', { credential: 'test:Ana' })).body.pending;
  const again = (await post('/api/google/create', { pending, username: 'AnaAgain' })).body;
  assert.equal(again.user.chips, 0);
  const s2 = await sock(again.token);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(s2.me.chips, 0);
});
