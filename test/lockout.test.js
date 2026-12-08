import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLockout, formatWait } from '../server/lockout.js';
import { start } from './server-helpers.js';

test('5 wrong PINs lock that username for 30 s, others unaffected', () => {
  let t = 0;
  const L = createLockout({ now: () => t });
  for (let i = 0; i < 4; i++) L.fail('Riya');
  assert.equal(L.waitMs('riya'), 0);
  L.fail('Riya');
  assert.equal(L.waitMs('riya'), 30_000);
  assert.equal(L.waitMs('amit'), 0);
  t += 30_000;
  assert.equal(L.waitMs('riya'), 0);
});

test('repeat lockouts double up to 15 minutes; success resets', () => {
  let t = 0;
  const L = createLockout({ now: () => t });
  const lockOnce = () => {
    for (let i = 0; i < 5; i++) L.fail('riya');
    const w = L.waitMs('riya');
    t += w;
    return w;
  };
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(lockOnce), [30e3, 60e3, 120e3, 240e3, 480e3, 900e3, 900e3, 900e3]);
  L.succeed('riya');
  assert.equal(lockOnce(), 30e3);
});

test('case and surrounding spaces are the same username', () => {
  const L = createLockout({ now: () => 0 });
  ['Riya ', 'riya', ' RIYA', 'Riya', 'riYa'].forEach((n) => L.fail(n));
  assert.equal(L.waitMs('riya'), 30_000);
});

test('formatWait', () => {
  assert.equal(formatWait(30_000), '30 seconds');
  assert.equal(formatWait(60_000), '1 minute');
  assert.equal(formatWait(120_000), '2 minutes');
  assert.equal(formatWait(61_000), '2 minutes');
});

test('HTTP: one user locked out does not lock out another on the same IP', async () => {
  const { base, register } = await start();
  await register('Riya');
  await register('Amit');
  const login = (username, pin) => fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, pin }),
  });
  for (let i = 0; i < 5; i++) assert.equal((await login('Riya', '0000')).status, 401);
  const locked = await login('Riya', '1234');
  assert.equal(locked.status, 429);
  assert.match((await locked.json()).error, /^Too many attempts — wait 30 seconds$/);
  assert.equal((await login('Amit', '1234')).status, 200);
});

test('HTTP: logins for usernames that do not exist are not tracked (no way to grow the lockout list)', async () => {
  const { base } = await start();
  const login = (username) => fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, pin: '0000' }),
  });
  for (let i = 0; i < 6; i++) assert.equal((await login('nobody')).status, 401);
});
