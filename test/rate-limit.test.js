import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimit, clientIp } from '../server/rate-limit.js';
import { start, call } from './server-helpers.js';

test('the 21st hit in a window is refused; a new window allows again', () => {
  let t = 0;
  const rl = createRateLimit({ limit: 20, windowMs: 60_000, now: () => t });
  for (let i = 0; i < 20; i++) assert.equal(rl.hit('a'), true);
  assert.equal(rl.hit('a'), false);
  assert.equal(rl.hit('b'), true, 'keys are separate');
  t = 60_000;
  assert.equal(rl.hit('a'), true);
});

test('clientIp trusts X-Forwarded-For only when told to', () => {
  const req = { headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }, socket: { remoteAddress: '10.0.0.9' } };
  assert.equal(clientIp(req, true), '10.0.0.1', 'the entry our proxy added, not one the client wrote');
  assert.equal(clientIp(req, false), '10.0.0.9');
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '10.0.0.9' } }, true), '10.0.0.9');
});

test('sign-in endpoints allow 20 requests a minute per IP', async () => {
  const { post } = await start();
  for (let i = 0; i < 20; i++) assert.notEqual((await post('/api/google', { credential: 'x' })).status, 429);
  const r = await post('/api/google', { credential: 'x' });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'Slow down');
});

test('behind a trusted proxy each forwarded IP has its own limit', async () => {
  const { base } = await start({ trustProxy: true });
  const send = (ip) => fetch(`${base}/api/google/create`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: '{}',
  });
  for (let i = 0; i < 20; i++) await send('1.1.1.1');
  assert.equal((await send('1.1.1.1')).status, 429);
  assert.notEqual((await send('2.2.2.2')).status, 429);
});

test('rotating a made-up leftmost X-Forwarded-For entry does not get around the limit', async () => {
  const { base } = await start({ trustProxy: true });
  const send = (i) => fetch(`${base}/api/google`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `6.6.6.${i}, 9.9.9.9` }, body: '{}',
  });
  for (let i = 0; i < 20; i++) await send(i);
  assert.equal((await send(99)).status, 429);
});

test('a socket sending more than 100 events in 5 seconds is told to slow down', async () => {
  const { users } = await start();
  const [a] = await users('Ana');
  const replies = await Promise.all(Array.from({ length: 105 }, () => call(a, 'sitOut', { value: false })));
  assert.equal(replies.filter((r) => r.error === 'Slow down').length, 6, 'table:open on connect was the first of the 100');
});
