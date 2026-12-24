import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { createGoogleVerifier } from '../server/google.js';

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const good = pair();
const other = pair();
const jwk = { ...good.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

const T0 = 1_800_000_000_000;
function sign(payload, { key = good.privateKey, kid = 'k1' } = {}) {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const body = b64(payload);
  const s = createSign('RSA-SHA256');
  s.update(`${head}.${body}`);
  return `${head}.${body}.${s.sign(key).toString('base64url')}`;
}
const claims = (over = {}) => ({
  iss: 'https://accounts.google.com', aud: 'cid', sub: '123', email: 'a@b.co', email_verified: true, exp: T0 / 1000 + 600, ...over,
});

function setup({ fail = false, maxAge = 3600 } = {}) {
  let clock = T0;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (fail === 'throw') throw new Error('network down');
    if (fail) return { ok: false, status: 500, headers: new Headers(), json: async () => ({}) };
    return { ok: true, headers: new Headers({ 'cache-control': `public, max-age=${maxAge}` }), json: async () => ({ keys: [jwk] }) };
  };
  const v = createGoogleVerifier({ clientId: 'cid', fetchImpl, now: () => clock });
  return { v, calls: () => calls, tick: (ms) => { clock += ms; } };
}

const rejectsWith = (p, status) => assert.rejects(p, (e) => e.status === status);

test('verify accepts a good token', async () => {
  const { v } = setup();
  assert.deepEqual(await v.verify(sign(claims())), { sub: '123', email: 'a@b.co' });
  assert.deepEqual(await v.verify(sign(claims({ iss: 'accounts.google.com' }))), { sub: '123', email: 'a@b.co' });
});

test('verify rejects bad tokens with 401', async () => {
  const { v } = setup();
  await rejectsWith(v.verify(sign(claims({ aud: 'someone-else' }))), 401);
  await rejectsWith(v.verify(sign(claims({ iss: 'evil.com' }))), 401);
  await rejectsWith(v.verify(sign(claims({ exp: T0 / 1000 - 1 }))), 401);
  await rejectsWith(v.verify(sign(claims({ email_verified: false }))), 401);
  await rejectsWith(v.verify(sign(claims(), { key: other.privateKey })), 401);
  await rejectsWith(v.verify(sign(claims(), { kid: 'nope' })), 401);
  await rejectsWith(v.verify('a.b'), 401);
  await rejectsWith(v.verify(undefined), 401);
  const unsigned = `${b64({ alg: 'none', kid: 'k1' })}.${b64(claims())}.`;
  await rejectsWith(v.verify(unsigned), 401);
});

test('keys are cached until max-age passes', async () => {
  const { v, calls, tick } = setup({ maxAge: 100 });
  await v.verify(sign(claims()));
  await v.verify(sign(claims()));
  assert.equal(calls(), 1);
  tick(101_000);
  await v.verify(sign(claims({ exp: (T0 + 101_000) / 1000 + 600 })));
  assert.equal(calls(), 2);
});

test('key fetch failure gives 503', async () => {
  await rejectsWith(setup({ fail: true }).v.verify(sign(claims())), 503);
  await rejectsWith(setup({ fail: 'throw' }).v.verify(sign(claims())), 503);
});
