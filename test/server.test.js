import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect } from 'socket.io-client';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';

const FAST = { countdown: 50, result: 50, sideshow: 500 };
const apps = [];
const sockets = [];
after(async () => {
  sockets.forEach((s) => s.close());
  for (const a of apps) await a.close();
});

async function start(opts = {}) {
  const app = await createApp({ dbPath: ':memory:', port: 0, host: '127.0.0.1', timing: FAST, ...opts });
  apps.push(app);
  const base = `http://127.0.0.1:${app.port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const sock = (token) => new Promise((resolve, reject) => {
    const s = connect(base, { auth: { token }, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.latest = null;
    s.on('state', (st) => { s.latest = st; });
    s.on('connect', () => s.emit('table:open', { tableId: 1 }, () => resolve(s))); // watch the main table
    s.on('connect_error', reject);
  });
  return { app, base, post, sock };
}

const call = (s, ev, payload) => new Promise((resolve) => s.emit(ev, payload, resolve));
const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out waiting');
};

test('register/login over HTTP; bad socket token is refused', async () => {
  const { post, sock } = await start();
  const r = await post('/api/register', { username: 'Riya', pin: '1234' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.isAdmin, true);
  assert.equal((await post('/api/login', { username: 'riya', pin: '9999' })).status, 401);
  assert.equal((await post('/api/login', { username: 'riya', pin: '1234' })).status, 200);
  await assert.rejects(sock('nope'));
});

test('static files are served and path traversal is blocked', async () => {
  const { base } = await start();
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /html/);
  const bad = await fetch(base + '/..%2fpackage.json');
  assert.equal(bad.status, 404);
  const ev = await fetch(base + '/js/evaluate.js');
  assert.equal(ev.status, 200);
  assert.match(await ev.text(), /export function evaluate/);
});

test('two devices of one user get identical state; a double tap applies once', async () => {
  const { post, sock } = await start();
  const a = (await post('/api/register', { username: 'Riya', pin: '1234' })).body;
  const b = (await post('/api/register', { username: 'Amit', pin: '1234' })).body;
  const a1 = await sock(a.token);
  const a2 = await sock(a.token);
  const b1 = await sock(b.token);
  assert.equal((await call(a1, 'sit', { seat: 0 })).ok, true);
  assert.equal((await call(b1, 'sit', { seat: 1 })).ok, true);
  await until(() => a1.latest?.phase === 'playing' && a2.latest?.phase === 'playing' && b1.latest?.phase === 'playing');
  assert.deepEqual(a1.latest, a2.latest);
  // dealer seat 0 → seat 1 (Amit) acts first; Riya acts second. Make it Riya's turn.
  assert.equal((await call(b1, 'act', { type: 'chaal', seq: b1.latest.seq })).ok, true);
  await until(() => a1.latest.turnSeat === 0 && a2.latest.turnSeat === 0);
  const seq = a1.latest.seq;
  const [r1, r2] = await Promise.all([call(a1, 'act', { type: 'chaal', seq }), call(a2, 'act', { type: 'chaal', seq })]);
  assert.equal([r1, r2].filter((r) => r.ok).length, 1);
  await until(() => a1.latest.seq > seq);
  assert.equal(a1.latest.seats[0].chips, 10000 - 10 - 10);
  assert.equal(a1.latest.pot, 40);
});

test('spectators never receive hidden cards', async () => {
  const { post, sock } = await start();
  const users = [];
  for (const n of ['A1', 'B2', 'C3', 'D4']) users.push((await post('/api/register', { username: n, pin: '1234' })).body);
  const s = await Promise.all(users.map((u) => sock(u.token)));
  for (let i = 0; i < 3; i++) await call(s[i], 'sit', { seat: i });
  const seen = [];
  s[3].on('state', (st) => seen.push(st));
  await until(() => s[0].latest?.phase === 'playing');
  for (let i = 0; i < 3; i++) await call(s[i], 'act', { type: 'see' });
  await until(() => s[3].latest?.seats[2]?.seen);
  for (const st of seen) {
    if (st.phase !== 'playing') continue;
    for (const seat of st.seats) assert.equal(seat?.cards ?? null, null);
  }
});

test('admin-only actions; added chips show up in leaderboard and seat', async () => {
  const { post, sock } = await start();
  const admin = (await post('/api/register', { username: 'Boss', pin: '1234' })).body;
  const pl = (await post('/api/register', { username: 'Amit', pin: '1234' })).body;
  const sa = await sock(admin.token);
  const sp = await sock(pl.token);
  let lb = null;
  sp.on('leaderboard', (l) => { lb = l; });
  const denied = await call(sp, 'admin:addChips', { userId: pl.user.id, amount: 100 });
  assert.equal(denied.ok, false);
  assert.equal((await call(sa, 'admin:addChips', { userId: pl.user.id, amount: -5 })).ok, false);
  await call(sp, 'sit', { seat: 3 });
  const ok = await call(sa, 'admin:addChips', { userId: pl.user.id, amount: 2500 });
  assert.equal(ok.ok, true);
  await until(() => lb?.find((r) => r.id === pl.user.id)?.chips === 12500);
  await until(() => sp.latest?.seats[3]?.chips === 12500);
  const users = await call(sa, 'admin:users');
  assert.equal(users.ok, true);
  assert.equal(users.users.find((u) => u.id === pl.user.id).online, true);
  assert.equal((await call(sa, 'admin:setAdmin', { userId: admin.user.id, value: false })).ok, false); // last admin
  assert.equal((await call(sa, 'admin:resetPin', { userId: pl.user.id, pin: '4321' })).ok, true);
  assert.equal((await post('/api/login', { username: 'Amit', pin: '4321' })).status, 200);
  assert.equal((await call(sa, 'admin:tableSettings', { tableId: 1, boot: 0 })).ok, false);
  assert.equal((await call(sa, 'admin:tableSettings', { tableId: 1, boot: 25 })).ok, true);
  await until(() => sa.latest?.settings.boot === 25); // Amit's socket was logged out by the PIN reset
});

test('a hand interrupted by a restart leaves DB balances at their pre-hand values', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-'));
  const dbPath = join(dir, 'tp.db');
  const { app, post, sock } = await start({ dbPath });
  const a = (await post('/api/register', { username: 'Riya', pin: '1234' })).body;
  const b = (await post('/api/register', { username: 'Amit', pin: '1234' })).body;
  const sa = await sock(a.token);
  const sb = await sock(b.token);
  await call(sa, 'sit', { seat: 0 });
  await call(sb, 'sit', { seat: 1 });
  await until(() => sa.latest?.phase === 'playing');
  await call(sb, 'act', { type: 'raise', seq: sb.latest.seq });
  sa.close();
  sb.close();
  await app.close();
  const db = openDb(dbPath);
  assert.equal(db.getUser(a.user.id).chips, 10000);
  assert.equal(db.getUser(b.user.id).chips, 10000);
  db.close();
});

test('finished hands are written to the DB', async () => {
  const { app, post, sock } = await start();
  const a = (await post('/api/register', { username: 'Riya', pin: '1234' })).body;
  const b = (await post('/api/register', { username: 'Amit', pin: '1234' })).body;
  const sa = await sock(a.token);
  const sb = await sock(b.token);
  await call(sa, 'sit', { seat: 0 });
  await call(sb, 'sit', { seat: 1 });
  await until(() => sb.latest?.phase === 'playing');
  await call(sb, 'act', { type: 'pack', seq: sb.latest.seq });
  await until(() => app.db.getUser(a.user.id).chips === 10010);
  assert.equal(app.db.getUser(b.user.id).chips, 9990);
});

test('admins can kick a seated player (packed mid-hand, seat freed); others cannot', async () => {
  const { post, sock } = await start();
  const boss = (await post('/api/register', { username: 'Boss', pin: '1234' })).body;
  const amit = (await post('/api/register', { username: 'Amit', pin: '1234' })).body;
  const sb = await sock(boss.token);
  const sa = await sock(amit.token);
  const toasts = [];
  sa.on('toast', (t) => toasts.push(t.text));
  await call(sb, 'sit', { seat: 0 });
  await call(sa, 'sit', { seat: 1 });
  await until(() => sb.latest?.phase === 'playing');
  assert.equal((await call(sa, 'admin:kick', { userId: boss.user.id })).ok, false); // not an admin
  const ok = await call(sb, 'admin:kick', { userId: amit.user.id });
  assert.equal(ok.ok, true);
  await until(() => sb.latest?.seats[1] === null);
  assert.equal(sb.latest.seats[0].userId, boss.user.id);
  await until(() => toasts.some((t) => /removed you/i.test(t)));
  const again = await call(sb, 'admin:kick', { userId: amit.user.id });
  assert.equal(again.ok, false);
  assert.match(again.error, /not seated/i);
});
