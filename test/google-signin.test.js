import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPin } from '../server/auth.js';
import { start } from './server-helpers.js';

const google = (post, sub) => post('/api/google', { credential: `test:${sub}` });
const seedOld = (app, name, pin = '1234', chips = 4321) => {
  const { hash, salt } = hashPin(pin);
  return app.db.createUser(name, hash, salt, chips, false);
};

test('new Google account: needsAccount, then create with starting chips', async () => {
  const { post, sock } = await start();
  const r = await google(post, 'g-new');
  assert.equal(r.status, 200);
  assert.equal(r.body.needsAccount, true);
  assert.equal(typeof r.body.pending, 'string');
  const c = await post('/api/google/create', { pending: r.body.pending, username: 'Newbie' });
  assert.equal(c.status, 200);
  assert.equal(c.body.user.chips, 10000);
  assert.equal(c.body.user.isAdmin, false, 'the first account is not admin any more');
  const s = await sock(c.body.token);
  assert.equal(s.me.username, 'Newbie');
});

test('a known Google account signs straight in', async () => {
  const { post } = await start();
  const p = (await google(post, 'g-1')).body.pending;
  const made = (await post('/api/google/create', { pending: p, username: 'Riya' })).body;
  const again = await google(post, 'g-1');
  assert.equal(again.status, 200);
  assert.equal(again.body.user.id, made.user.id);
  assert.ok(again.body.token);
});

test('create refuses reserved, taken and malformed names', async () => {
  const { app, post } = await start();
  seedOld(app, 'Taken');
  const p = (await google(post, 'g-2')).body.pending;
  assert.match((await post('/api/google/create', { pending: p, username: 'Admin' })).body.error, /reserved/);
  assert.match((await post('/api/google/create', { pending: p, username: 'taken' })).body.error, /taken/);
  assert.equal((await post('/api/google/create', { pending: p, username: 'x' })).status, 400);
  assert.equal((await post('/api/google/create', { pending: p, username: 'Fine' })).status, 200, 'a refused name keeps the pending');
});

test('pending is single-use and expires after 10 minutes', async () => {
  let clock = 1_800_000_000_000;
  const { post } = await start({ now: () => clock });
  const p = (await google(post, 'g-3')).body.pending;
  assert.equal((await post('/api/google/create', { pending: p, username: 'Once' })).status, 200);
  const reuse = await post('/api/google/create', { pending: p, username: 'Twice' });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.body.error, 'Sign in with Google again');
  const p2 = (await google(post, 'g-4')).body.pending;
  clock += 10 * 60_000 + 1;
  assert.equal((await post('/api/google/create', { pending: p2, username: 'Late' })).body.error, 'Sign in with Google again');
  assert.equal((await post('/api/google/create', { pending: 'made-up', username: 'Nope' })).status, 400);
});

test('link an old PIN account once: chips kept, lockout applies, no second link', async () => {
  const { app, post } = await start();
  const old = seedOld(app, 'Amit');
  const p = (await google(post, 'g-amit')).body.pending;
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/google/link', { pending: p, username: 'Amit', pin: '0000' })).status, 401);
  assert.equal((await post('/api/google/link', { pending: p, username: 'Amit', pin: '1234' })).status, 429);
  const fresh = seedOld(app, 'Bela', '1111', 900);
  const pb = (await google(post, 'g-bela')).body.pending;
  const linked = await post('/api/google/link', { pending: pb, username: 'bela', pin: '1111' });
  assert.equal(linked.status, 200);
  assert.equal(linked.body.user.id, fresh.id);
  assert.equal(linked.body.user.chips, 900);
  assert.equal((await google(post, 'g-bela')).body.user.id, fresh.id, 'signs straight in afterwards');
  const px = (await google(post, 'g-other')).body.pending;
  const second = await post('/api/google/link', { pending: px, username: 'Bela', pin: '1111' });
  assert.equal(second.status, 400);
  assert.equal(second.body.error, 'That account is already linked to a Google account');
  assert.equal(app.db.getUser(old.id).googleSub, null);
});

test('ADMIN_EMAILS makes that Google account an admin', async () => {
  const { post } = await start({ adminEmails: ['boss@test.dev'] });
  const p = (await google(post, 'boss')).body.pending;
  assert.equal((await post('/api/google/create', { pending: p, username: 'Boss' })).body.user.isAdmin, true);
  const p2 = (await google(post, 'pleb')).body.pending;
  assert.equal((await post('/api/google/create', { pending: p2, username: 'Pleb' })).body.user.isAdmin, false);
});

test('a banned Google account is refused', async () => {
  const { app, post } = await start();
  const p = (await google(post, 'g-bad')).body.pending;
  const u = (await post('/api/google/create', { pending: p, username: 'Bad' })).body.user;
  app.db.setBanned(u.id, true);
  const r = await google(post, 'g-bad');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'This account is banned');
});

test('PIN endpoints are gone; bad credentials and verifier outages pass their status through', async () => {
  const down = async () => { throw Object.assign(new Error('Google sign-in is unavailable — try again'), { status: 503 }); };
  const { post } = await start();
  assert.equal((await post('/api/login', { username: 'a', pin: '1234' })).status, 404);
  assert.equal((await post('/api/register', { username: 'a', pin: '1234' })).status, 404);
  assert.equal((await post('/api/google', { credential: 'garbage' })).status, 401);
  const { post: post2 } = await start({ verifyGoogle: down });
  const r = await post2('/api/google', { credential: 'test:x' });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'Google sign-in is unavailable — try again');
});

test('/api/config gives the Google client id', async () => {
  const { base } = await start({ googleClientId: 'cid-123' });
  const cfg = await (await fetch(`${base}/api/config`)).json();
  assert.equal(cfg.googleClientId, 'cid-123');
  assert.equal(cfg.shop, false);
  assert.equal(cfg.vip, false);
  assert.equal(cfg.donateUrl, null);
  assert.ok(Array.isArray(cfg.rtc?.iceServers) && cfg.rtc.iceServers.length > 0);
});
