import { test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { start, call, until } from './server-helpers.js';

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
