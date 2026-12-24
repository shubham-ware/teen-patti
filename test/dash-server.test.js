import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, seatAndDeal } from './server-helpers.js';

const DASH = { liveMs: 40, trendsMs: 200, sampleMs: 60, firstSampleMs: 20 };
const begin = () => start({ dashTiming: DASH });
/** Record every dash event a socket gets. */
const tap = (s) => {
  s.live = [];
  s.trends = [];
  s.on('admin:dash:live', (d) => s.live.push(d));
  s.on('admin:dash:trends', (d) => s.trends.push(d));
  return s;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('non-admins are refused and get no dash events', async () => {
  const { users } = await begin();
  const [, b] = await users('Boss', 'Ana');
  tap(b);
  assert.equal((await call(b, 'admin:dash:watch', {})).error, 'Admins only');
  assert.equal((await call(b, 'admin:dash:dismiss', { id: 'x' })).error, 'Admins only');
  await wait(150);
  assert.equal(b.live.length + b.trends.length, 0);
});

test('a watcher gets live and trends right away, then live on every tick; ticks stop when the last watcher leaves', async () => {
  const { users } = await begin();
  const [a] = await users('Boss');
  tap(a);
  assert.equal((await call(a, 'admin:dash:watch', {})).ok, true);
  await until(() => a.live.length >= 1 && a.trends.length >= 1);
  await until(() => a.live.length >= 4);
  assert.ok(Array.isArray(a.trends[0].growth.active7d));
  await call(a, 'admin:dash:unwatch', {});
  await wait(60);
  const n = a.live.length;
  await wait(200);
  assert.equal(a.live.length, n);
});

test('a demoted admin stops receiving dash events', async () => {
  const { users } = await begin();
  const [a, b] = await users('Boss', 'Ana');
  await call(a, 'admin:setAdmin', { userId: b.me.id, value: true });
  tap(b);
  await call(b, 'admin:dash:watch', {});
  await until(() => b.live.length >= 2);
  await call(a, 'admin:setAdmin', { userId: b.me.id, value: false });
  await wait(60);
  const n = b.live.length;
  await wait(200);
  assert.equal(b.live.length, n);
});

test('live shows online, tables, seated and the floor of a hand in play', async () => {
  const { users } = await begin();
  const [a, b] = await users('Boss', 'Ana');
  tap(a);
  await call(a, 'admin:dash:watch', {});
  await seatAndDeal([a, b]);
  const s = await until(() => a.live.find((l) => l.floor[0]?.phase === 'playing'));
  assert.equal(s.online, 2);
  assert.deepEqual(s.tables, { open: 1, max: 20 });
  assert.equal(s.seated, 2);
  assert.equal(s.floor[0].pot, 20);
  assert.ok(s.peakToday >= 2);
  assert.ok(!JSON.stringify(s).includes('"cards"'));
});

test('a failed save raises an unsaved alert that clears on Resume; dismiss hides an alert for every admin', async () => {
  const { app, users } = await begin();
  const [a, b] = await users('Boss', 'Ana');
  tap(a);
  await call(a, 'admin:dash:watch', {});
  const real = app.db.applyHandResult;
  const err = console.error;
  console.error = () => {};
  app.db.applyHandResult = () => { throw new Error('disk full'); };
  try {
    await seatAndDeal([a, b]);
    const first = a.latest.turnSeat === 0 ? a : b;
    await call(first, 'act', { type: 'pack', seq: first.latest.seq });
    await until(() => a.live.at(-1)?.alerts.some((x) => x.kind === 'unsaved'));
    app.db.applyHandResult = real;
    assert.equal((await call(a, 'admin:resume', { tableId: 1 })).ok, true);
    await until(() => !a.live.at(-1)?.alerts.some((x) => x.kind === 'unsaved'));
  } finally {
    app.db.applyHandResult = real;
    console.error = err;
  }
  app.dash.watchlist.upsert({ kind: 'bigWin', subject: 't', text: 'Pot of 60,000 at Main table' });
  await until(() => a.live.at(-1)?.alerts.some((x) => x.id === 'bigWin:t'));
  await call(a, 'admin:dash:dismiss', { id: 'bigWin:t' });
  await until(() => !a.live.at(-1)?.alerts.some((x) => x.id === 'bigWin:t'));
});

test('samples are written on the sample timer, watched or not', async () => {
  const { app, users } = await begin();
  await users('Boss', 'Ana');
  // The first sample may land before both have connected: wait for one taken after.
  const latest = () => app.db.raw.prepare('SELECT online, tables FROM online_samples ORDER BY at DESC').get();
  const row = await until(() => latest()?.online === 2 && latest());
  assert.deepEqual({ ...row }, { online: 2, tables: 1 });
});

test('refused sign-ins add up to a sign-in burst alert', async () => {
  const { app, post } = await start({ dashTiming: DASH, trustProxy: true });
  for (let i = 0; i < 50; i++) {
    await fetch(`http://127.0.0.1:${app.port}/api/google`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `7.7.${i}.1` }, body: '{"credential":"bad"}',
    });
  }
  assert.ok(app.dash.watchlist.list().some((x) => x.kind === 'signInBurst'));
  void post;
});
