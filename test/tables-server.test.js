import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, seatAndDeal } from './server-helpers.js';

/** The socket whose turn it is at `table` packs, ending a two-player hand. */
const packCurrent = (socks, table) => call(socks[table.hand.turn], 'act', { type: 'pack', seq: table.hand.seq });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a socket only gets the state and events of the table it watches', async () => {
  const { users, app } = await start();
  const [a, b, c, d] = await users('Ana', 'Ben', 'Cy', 'Di');
  const t2 = app.tables.create({ name: 'Two', createdBy: null }); // no creator: the test owns it
  for (const s of [c, d]) assert.equal((await call(s, 'table:open', { tableId: t2 })).ok, true);
  c.states.length = 0; // from here on: only table 2's
  await seatAndDeal([a, b]); // table 1
  assert.equal(c.latest.tableId, t2);
  assert.equal(c.latest.tableName, 'Two');
  assert.ok(c.states.every((st) => st.tableId === t2));
  assert.equal(c.events.some((e) => e.type === 'handStart'), false);
  assert.ok(a.events.some((e) => e.type === 'handStart'));
  assert.equal(a.latest.tableId, 1);
  assert.equal(a.latest.tableName, 'Main table');
});

test('a seated player\'s cards never reach another table\'s watchers', async () => {
  const { users, app } = await start();
  const [a, b, c] = await users('Ana', 'Ben', 'Cy');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  await call(c, 'table:open', { tableId: t2 });
  await seatAndDeal([a, b]);
  for (const s of [a, b]) assert.equal((await call(s, 'act', { type: 'see' })).ok, true);
  await until(() => a.latest.me.cards && b.latest.me.cards);
  const seen = JSON.stringify(c.states);
  for (const p of Object.values(app.table.hand.players).filter(Boolean)) {
    for (const card of p.cards) assert.equal(seen.includes(JSON.stringify(card)), false);
  }
});

test('actions go to the table you are seated at, even while watching another', async () => {
  const { users, app } = await start();
  const socks = await users('Ana', 'Ben');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  await seatAndDeal(socks);
  const mover = socks[app.table.hand.turn];
  assert.equal((await call(mover, 'table:open', { tableId: t2 })).ok, true);
  assert.equal(mover.latest.tableId, t2);
  assert.equal((await packCurrent(socks, app.table)).ok, true);
  await until(() => app.db.maxHandId() === 1); // the hand at table 1 ended and was saved
  assert.equal(app.tables.get(t2).phase, 'waiting');
});

test('unknown table → That table has closed', async () => {
  const { users } = await start();
  const [a] = await users('Ana');
  assert.deepEqual(await call(a, 'table:open', { tableId: 999 }), { ok: false, error: 'That table has closed' });
});

test('sit needs an open table, and not one that is closing', async () => {
  const { app, sock, register } = await start();
  const a = await sock((await register('Ana')).token, { open: null });
  assert.deepEqual(await call(a, 'sit', { seat: 0 }), { ok: false, error: 'Open a table first' });
  assert.equal(a.latest, null, 'no state before a table is opened');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  await call(a, 'table:open', { tableId: t2 });
  // Keep it open while it is closing: a hand is playing there.
  const [c, d] = await Promise.all(['Cy', 'Di'].map(async (n) => sock((await register(n)).token, { open: t2 })));
  await seatAndDeal([c, d]);
  app.tables.requestClose(t2);
  assert.deepEqual(await call(a, 'sit', { seat: 3 }), { ok: false, error: 'This table is closing' });
});

test('lobby:open leaves the table: no more state, and the table list comes back', async () => {
  const { users, app } = await start();
  const [a, b, c] = await users('Ana', 'Ben', 'Cy');
  const r = await call(c, 'lobby:open', {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.tables.map((t) => t.name), ['Main table']);
  c.states.length = 0;
  await seatAndDeal([a, b]);
  assert.equal(c.states.length, 0);
  assert.equal(c.events.some((e) => e.type === 'handStart'), false);
  assert.deepEqual(await call(c, 'sit', { seat: 2 }), { ok: false, error: 'Open a table first' });
  assert.equal(app.table.seatOf(c.me.id), null);
});

test('seated-only actions need a seat somewhere; me carries the seated table', async () => {
  const { users, app } = await start();
  const [a, b] = await users('Ana', 'Ben');
  assert.deepEqual(await call(a, 'stand', {}), { ok: false, error: 'You are not seated' });
  assert.deepEqual(await call(a, 'sitOut', { value: true }), { ok: false, error: 'You are not seated' });
  assert.equal(a.me.tableId, null);
  await call(a, 'sit', { seat: 0 });
  await until(() => a.me.tableId === 1);
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  await call(a, 'table:open', { tableId: t2 });
  assert.equal((await call(a, 'sitOut', { value: true })).ok, true);
  assert.equal(app.table.seats[0].sittingOut, true);
  assert.equal((await call(a, 'stand', {})).ok, true);
  assert.equal(app.table.seatOf(a.me.id), null);
  await until(() => a.me.tableId === null);
  assert.equal(b.me.tableId, null);
});

test('reactions go to the seated table\'s room only', async () => {
  const { users, app } = await start();
  const [a, b, c] = await users('Ana', 'Ben', 'Cy');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  await call(c, 'table:open', { tableId: t2 });
  await call(a, 'sit', { seat: 4 });
  assert.equal((await call(a, 'react', { emoji: '🔥' })).ok, true);
  await until(() => b.events.some((e) => e.type === 'reaction'));
  await sleep(50);
  assert.equal(c.events.some((e) => e.type === 'reaction'), false);
});

test('the session summary reaches the player and the table room', async () => {
  const { users, app } = await start();
  const [a, b, c] = await users('Ana', 'Ben', 'Cy');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  await call(a, 'sit', { seat: 0 });
  await call(a, 'table:open', { tableId: t2 }); // a no longer watches table 1
  await call(c, 'table:open', { tableId: t2 });
  await call(a, 'stand', {});
  await until(() => a.events.some((e) => e.type === 'sessionEnd'));
  await until(() => b.events.some((e) => e.type === 'sessionEnd'));
  await sleep(50);
  assert.equal(a.events.filter((e) => e.type === 'sessionEnd').length, 1);
  assert.equal(c.events.some((e) => e.type === 'sessionEnd'), false);
  assert.equal(app.table.seatOf(a.me.id), null);
});

test('a failed save pauses only its table', async (t) => {
  t.mock.method(console, 'error', () => {}); // the failed save is logged; expected here
  const { users, app } = await start();
  const [a, b, c, d] = await users('Ana', 'Ben', 'Cy', 'Di');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  for (const s of [c, d]) await call(s, 'table:open', { tableId: t2 });
  const real = app.db.applyHandResult;
  app.db.applyHandResult = (r, tableId) => {
    if (tableId === t2) throw new Error('disk full');
    return real.call(app.db, r, tableId);
  };
  await seatAndDeal([a, b]);
  await seatAndDeal([c, d]);
  const two = app.tables.get(t2);
  await packCurrent([c, d], two);
  await packCurrent([a, b], app.table);
  await until(() => two.paused === 'saveFailed');
  await until(() => app.db.maxHandId() > 0);
  assert.equal(app.table.paused, null);
  assert.equal(c.latest.paused, 'saveFailed');
  // Resume for table 2 saves it once the disk is back.
  app.db.applyHandResult = real;
  // Ana registered first: the admin
  assert.equal((await call(a, 'admin:resume', { tableId: t2 })).ok, true);
  assert.equal(two.paused, null);
});

test('an unsaved hand at one table blocks side-bets at another until Resume', async (t) => {
  t.mock.method(console, 'error', () => {}); // the failed save is logged; expected here
  const { users, app } = await start();
  const [a, b, c, d] = await users('Ana', 'Ben', 'Cy', 'Di'); // Ana registered first: the admin
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  for (const s of [c, d]) await call(s, 'table:open', { tableId: t2 });
  const real = app.db.applyHandResult;
  app.db.applyHandResult = (r, tableId) => {
    if (tableId === t2) throw new Error('disk full');
    return real.call(app.db, r, tableId);
  };
  await seatAndDeal([c, d]);
  const two = app.tables.get(t2);
  await packCurrent([c, d], two);
  await until(() => two.paused === 'saveFailed');
  assert.equal((await call(c, 'stand', {})).ok, true); // between hands: the seat is freed
  await call(c, 'table:open', { tableId: 1 });
  await seatAndDeal([a, b]);
  assert.deepEqual(await call(c, 'sideBet', { seat: 0, amount: 10 }), {
    ok: false, error: 'The table is paused — you can sit down once the admin resumes it',
  });
  app.db.applyHandResult = real;
  assert.equal((await call(a, 'admin:resume', { tableId: t2 })).ok, true);
  assert.equal((await call(c, 'sideBet', { seat: 0, amount: 10 })).ok, true);
});

test('drain waits for hands at every table', async () => {
  const { users, app } = await start();
  const [a, b, c, d] = await users('Ana', 'Ben', 'Cy', 'Di');
  const t2 = app.tables.create({ name: 'Two', createdBy: null });
  for (const s of [c, d]) await call(s, 'table:open', { tableId: t2 });
  await seatAndDeal([a, b]);
  await seatAndDeal([c, d]);
  let result = null;
  const done = app.drain({ maxMs: 2000 }).then((r) => { result = r; });
  assert.equal(app.tables.get(t2).paused, 'restarting');
  assert.equal(app.table.paused, 'restarting');
  await packCurrent([a, b], app.table);
  await sleep(50);
  assert.equal(result, null, 'table 2 still has a hand in play');
  await packCurrent([c, d], app.tables.get(t2));
  await done;
  assert.deepEqual(result, { cancelled: false });
});
