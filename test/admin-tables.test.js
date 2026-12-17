import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, seatAndDeal } from './server-helpers.js';

/** The socket whose turn it is at `table` packs, ending a two-player hand. */
const packCurrent = (socks, table) => call(socks[table.hand.turn], 'act', { type: 'pack', seq: table.hand.seq });

/** Ana (the admin: registered first) and Ben, plus a second table nobody created. */
async function setup(...more) {
  const s = await start();
  const [admin, other, ...rest] = await s.users('Ana', 'Ben', ...more);
  const t2 = s.app.tables.create({ name: 'Two', createdBy: null });
  return { ...s, admin, other, rest, t2 };
}

test('settings apply to the picked table only', async () => {
  const { app, admin, other, t2 } = await setup();
  const r = await call(admin, 'admin:tableSettings', { tableId: t2, boot: 50 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.settings.boot, 50);
  assert.equal(app.tables.get(t2).settings.boot, 50);
  assert.equal(app.table.settings.boot, 10);
  assert.equal(app.db.listTables().find((t) => t.id === t2).settings.boot, 50);
  assert.match((await call(admin, 'admin:tableSettings', { tableId: t2, turnSeconds: 5 })).error, /turnSeconds must be a whole number from 10 to 120/);
  assert.equal((await call(other, 'admin:tableSettings', { tableId: t2, boot: 100 })).error, 'Admins only');
  assert.equal(app.tables.get(t2).settings.boot, 50);
});

test('new-table defaults are separate and only affect new tables', async () => {
  const { app, admin, other, t2 } = await setup();
  const r = await call(admin, 'admin:settings', { turnSeconds: 45 });
  assert.equal(r.ok, true, r.error);
  assert.equal(app.tables.get(t2).settings.turnSeconds, 30);
  assert.equal(app.table.settings.turnSeconds, 30);
  const t3 = (await call(other, 'table:create', { name: 'New' })).tableId;
  assert.equal(app.tables.get(t3).settings.turnSeconds, 45);
  const users = await call(admin, 'admin:users', {});
  assert.deepEqual(users.defaults, { chaalLimitX: 128, potLimitX: 1024, turnSeconds: 45 });
});

test('global settings no longer take boot; dealer keys reach every table', async () => {
  const { app, admin, t2 } = await setup();
  assert.equal((await call(admin, 'admin:settings', { boot: 25, dealerShiftHands: 3 })).ok, true);
  assert.equal(app.table.settings.boot, 10);
  assert.equal(app.tables.get(t2).settings.boot, 10);
  assert.equal(app.table.settings.dealerShiftHands, 3);
  assert.equal(app.tables.get(t2).settings.dealerShiftHands, 3);
});

test('global and per-table modes', async () => {
  const { app, admin, other, t2 } = await setup();
  assert.equal((await call(admin, 'admin:tableModes', { tableId: t2, enabled: ['classic', 'muflis'] })).ok, true);
  assert.deepEqual(app.tables.get(t2).enabledModes, ['classic', 'muflis']);
  assert.equal(app.table.enabledModes.length, 4, 'the main table keeps its own list');
  assert.equal((await call(admin, 'admin:modes', { enabled: ['ak47'] })).ok, true);
  assert.deepEqual(app.tables.get(t2).enabledModes, ['classic']);
  assert.deepEqual(app.table.enabledModes, ['classic', 'ak47']);
  const r = await call(admin, 'admin:users', { tableId: t2 });
  assert.deepEqual(r.modes.map((m) => [m.id, m.global, m.enabled]),
    [['classic', true, true], ['muflis', false, true], ['ak47', true, false], ['joker', false, false]]);
  assert.equal(r.modes[1].name, 'Muflis');
  // Turning muflis back on globally brings it back at table 2.
  await call(admin, 'admin:modes', { enabled: ['muflis', 'ak47'] });
  assert.deepEqual(app.tables.get(t2).enabledModes, ['classic', 'muflis']);
  assert.equal((await call(admin, 'admin:tableModes', { tableId: t2, enabled: ['nope'] })).ok, false);
  assert.equal((await call(other, 'admin:tableModes', { tableId: t2, enabled: [] })).error, 'Admins only');
});

test('admin closes a table with a hand in play: it ends, players stand, then it closes', async () => {
  const { app, admin, rest: [c, d], t2 } = await setup('Cy', 'Di');
  for (const s of [c, d]) assert.equal((await call(s, 'table:open', { tableId: t2 })).ok, true);
  const closed = [];
  for (const s of [c, d]) s.on('tableClosed', (m) => closed.push(m));
  await seatAndDeal([c, d]);
  const two = app.tables.get(t2);
  assert.equal((await call(admin, 'admin:closeTable', { tableId: t2 })).ok, true);
  assert.equal(app.tables.get(t2), two, 'still open while the hand is in play');
  assert.equal(two.phase, 'playing');
  assert.equal((await packCurrent([c, d], two)).ok, true);
  await until(() => closed.length === 2);
  assert.deepEqual(closed[0], { tableId: t2 });
  assert.equal(app.tables.get(t2), null);
  assert.equal(app.db.maxHandId(), 1, 'one hand dealt, none after the close');
  for (const s of [c, d]) {
    const end = await until(() => s.events.find((e) => e.type === 'sessionEnd' && e.userId === s.me.id));
    assert.equal(app.db.getUser(s.me.id).chips, end.endChips);
    await until(() => s.me.tableId === null);
  }
  assert.equal((await call(admin, 'admin:closeTable', { tableId: t2 })).error, 'That table has closed');
});

test('the main table cannot be closed; non-admins cannot close', async () => {
  const { app, admin, other, t2 } = await setup();
  assert.match((await call(admin, 'admin:closeTable', { tableId: 1 })).error, /main table/);
  assert.equal((await call(other, 'admin:closeTable', { tableId: t2 })).ok, false);
  assert.ok(app.tables.get(t2));
  assert.ok(app.table);
});

test('the player list shows which table each player sits at', async () => {
  const { admin, other, t2 } = await setup();
  await call(other, 'table:open', { tableId: t2 });
  assert.equal((await call(other, 'sit', { seat: 0 })).ok, true);
  await call(admin, 'sit', { seat: 0 }); // table 1
  const r = await call(admin, 'admin:users', {});
  const row = (name) => r.users.find((u) => u.username === name);
  assert.deepEqual([row('Ben').tableId, row('Ben').seated], [t2, true]);
  assert.deepEqual([row('Ana').tableId, row('Ana').seated], [1, true]);
  assert.equal((await call(other, 'stand', {})).ok, true);
  const after = (await call(admin, 'admin:users', {})).users.find((u) => u.username === 'Ben');
  assert.deepEqual([after.tableId, after.seated], [null, false]);
});

test('admin:users describes the picked table and lists every table', async () => {
  const { app, admin, t2 } = await setup();
  await call(admin, 'admin:tableSettings', { tableId: t2, boot: 100 });
  const r = await call(admin, 'admin:users', { tableId: t2 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.table, { id: t2, settings: app.tables.get(t2).settings, paused: null });
  assert.equal(r.table.settings.boot, 100);
  assert.deepEqual(r.tables.map((t) => [t.id, t.name]), [[1, 'Main table'], [t2, 'Two']]);
  const main = await call(admin, 'admin:users', {});
  assert.equal(main.table.id, 1);
  assert.equal(main.table.settings.boot, 10);
});

test('every admin event with a tableId refuses a table that is not open', async () => {
  const { admin } = await setup();
  const cases = [
    ['admin:users', {}], ['admin:tableSettings', { boot: 50 }], ['admin:tableModes', { enabled: [] }],
    ['admin:resume', {}], ['admin:closeTable', {}], ['admin:dealers', {}], ['admin:dealer', { op: 'changeNow' }],
    ['admin:dealer', { op: 'create', name: 'Asha' }],
  ];
  for (const [ev, payload] of cases) {
    for (const tableId of [999, 'x', 0]) {
      const r = await call(admin, ev, { ...payload, tableId });
      assert.deepEqual(r, { ok: false, error: 'That table has closed' }, `${ev} ${tableId}`);
    }
  }
});

test('dealer shift info and changes act on the picked table', async () => {
  const { app, admin, t2 } = await setup();
  for (const name of ['Asha', 'Bela']) {
    const id = app.db.createDealer(name);
    app.db.setDealerImage(id, 0, 'png');
  }
  const bela = app.db.listDealers()[1].id;
  assert.equal((await call(admin, 'admin:dealer', { op: 'rename', id: bela, name: 'Bela' })).ok, true); // refreshes every desk
  const two = app.tables.get(t2);
  assert.equal(two.desk.current.name, 'Asha');
  let r = await call(admin, 'admin:dealer', { op: 'pickNext', id: bela, tableId: t2 });
  assert.equal(r.shift.nextName, 'Bela');
  r = await call(admin, 'admin:dealer', { op: 'changeNow', tableId: t2 });
  assert.equal(r.ok, true, r.error);
  assert.equal(two.desk.current.name, 'Bela');
  assert.equal(app.table.desk.current.name, 'Asha');
  assert.equal(r.shift.currentName, 'Bela');
  assert.equal((await call(admin, 'admin:dealers', { tableId: t2 })).shift.currentName, 'Bela');
  assert.equal((await call(admin, 'admin:dealers', {})).shift.currentName, 'Asha');
});

test('a failed save names its table; Resume during a restart saves it without dealing', async (t) => {
  t.mock.method(console, 'error', () => {}); // the failed save is logged; expected here
  const { app, admin, rest: [c, d], t2 } = await setup('Cy', 'Di');
  const toasts = [];
  admin.on('toast', (m) => toasts.push(m.text));
  for (const s of [c, d]) await call(s, 'table:open', { tableId: t2 });
  const real = app.db.applyHandResult;
  app.db.applyHandResult = () => { throw new Error('disk full'); };
  await seatAndDeal([c, d]);
  const two = app.tables.get(t2);
  const hand = two.handNumber;
  await packCurrent([c, d], two);
  await until(() => two.paused === 'saveFailed');
  await until(() => toasts.length);
  assert.equal(toasts[0], `Couldn't save hand #${hand} at Two: disk full. Fix it, then press Resume in the admin panel.`);
  const drained = app.drain({ maxMs: 2000 });
  app.db.applyHandResult = real;
  assert.equal((await call(admin, 'admin:resume', { tableId: t2 })).ok, true);
  assert.equal(app.db.maxHandId(), hand);
  assert.equal(two.paused, 'restarting');
  await new Promise((r) => setTimeout(r, 150)); // past the countdown
  assert.equal(two.phase, 'waiting');
  assert.deepEqual(await drained, { cancelled: false });
});

test('closing a table paused after a failed save says it waits for Resume, then closes on Resume', async (t) => {
  t.mock.method(console, 'error', () => {}); // the failed save is logged; expected here
  const { app, admin, rest: [c, d], t2 } = await setup('Cy', 'Di');
  for (const s of [c, d]) await call(s, 'table:open', { tableId: t2 });
  const real = app.db.applyHandResult;
  app.db.applyHandResult = () => { throw new Error('disk full'); };
  await seatAndDeal([c, d]);
  const two = app.tables.get(t2);
  await packCurrent([c, d], two);
  await until(() => two.paused === 'saveFailed');
  assert.deepEqual(await call(admin, 'admin:closeTable', { tableId: t2 }), { ok: true, waitsForResume: true });
  assert.equal(app.tables.get(t2), two);
  app.db.applyHandResult = real;
  assert.equal((await call(admin, 'admin:resume', { tableId: t2 })).ok, true);
  await until(() => app.tables.get(t2) === null);
});

test('a table\'s own flag for a globally-off mode survives a per-table save that sends it back', async () => {
  const { app, admin, t2 } = await setup();
  await call(admin, 'admin:modes', { enabled: ['ak47', 'joker'] }); // muflis off globally; table 2 still has it in its own list
  // What the panel sends: the ticked boxes plus the table's own flags for modes that are off globally.
  assert.deepEqual(await call(admin, 'admin:tableModes', { tableId: t2, enabled: ['classic', 'ak47', 'muflis'] }), {
    ok: true, enabled: ['classic', 'muflis', 'ak47'],
  });
  await call(admin, 'admin:modes', { enabled: ['muflis', 'ak47', 'joker'] });
  assert.deepEqual(app.tables.get(t2).enabledModes, ['classic', 'muflis', 'ak47']);
  assert.equal((await call(admin, 'admin:closeTable', { tableId: t2 })).waitsForResume, false);
});
