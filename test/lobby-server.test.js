import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until } from './server-helpers.js';

test('create a table and it shows in everyone\'s lobby', async () => {
  const { users } = await start();
  const [a, b] = await users('Ana', 'Ben');
  await call(b, 'lobby:open', {});
  const r = await call(a, 'table:create', { name: 'Friday', modeId: 'muflis', boot: 50 });
  assert.equal(r.ok, true);
  const row = await until(() => b.lobbyRows?.find((t) => t.id === r.tableId));
  assert.deepEqual([row.name, row.modeId, row.boot, row.seated, row.createdBy], ['Friday', 'muflis', 50, 0, a.me.id]);
});

test('table:create passes registry errors back', async () => {
  const { users } = await start();
  const [a] = await users('Ana');
  assert.equal((await call(a, 'table:create', { name: '  ', boot: 10 })).error, 'Table name must be 1–24 characters');
  assert.equal((await call(a, 'table:create', { name: 'One' })).ok, true);
  assert.equal((await call(a, 'table:create', { name: 'Two' })).error, 'You already have a table open: One');
});

test('lobby:open replies with the enabled modes in order', async () => {
  const { users, app } = await start();
  const [a] = await users('Ana');
  app.db.setEnabledModes(['classic', 'joker']);
  const r = await call(a, 'lobby:open', {});
  assert.deepEqual(r.modes.map((m) => m.id), ['classic', 'joker']);
  assert.ok(r.modes.every((m) => typeof m.name === 'string' && m.name));
  assert.deepEqual(r.modes[0], { id: 'classic', name: r.modes[0].name });
});

test('lobby updates are throttled to about once a second, and end up current', async () => {
  const { users } = await start();
  const [a, b] = await users('Ana', 'Ben');
  await call(b, 'lobby:open', {});
  for (let i = 0; i < 5; i++) {
    await call(a, 'sit', { seat: 0 });
    await call(a, 'stand', {});
  }
  await call(a, 'sit', { seat: 0 });
  await until(() => b.lobbyRows?.[0].seated === 1);
  await new Promise((r) => setTimeout(r, 1200));
  assert.ok(b.lobbyEvents <= 2, `got ${b.lobbyEvents} lobby events`);
  assert.equal(b.lobbyRows[0].seated, 1);
});

test('watchers of a closed table are told and let go', async () => {
  const { users, app } = await start();
  const [a, c] = await users('Ana', 'Cy');
  const { tableId } = await call(a, 'table:create', { name: 'Gone' });
  await call(c, 'table:open', { tableId });
  let told = null;
  c.on('tableClosed', (m) => { told = m; });
  app.tables.requestClose(tableId);
  await until(() => told);
  assert.deepEqual(told, { tableId });
  assert.deepEqual((await call(c, 'sit', { seat: 0 })).error, 'Open a table first');
});

test('GET /t/5 serves the app page', async () => {
  const { base } = await start();
  const r = await fetch(`${base}/t/5`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /<!DOCTYPE html>/i);
});
