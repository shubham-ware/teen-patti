import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until } from './server-helpers.js';

const vip = (app, s) => app.db.setVip(s.me.id, Date.now() + 10 * 86400_000, `sub_${s.me.id}`);
const make = (s, extra = {}) => call(s, 'table:create', { name: 'Hideout', boot: 10, ...extra });

test('only VIPs can make private tables, and they are hidden from everyone else\'s lobby', async () => {
  const { app, users } = await start();
  const [a, b, c] = await users('Boss', 'Ana', 'Ben');
  assert.equal((await make(b, { private: true })).error, 'Private tables are for VIP members');
  vip(app, b);
  const r = await make(b, { private: true });
  assert.ok(r.tableId);
  await call(c, 'lobby:open', {});
  await until(() => c.lobbyEvents >= 1 || true);
  const others = await call(c, 'lobby:open', {});
  assert.ok(!others.tables.some((t) => t.id === r.tableId), 'hidden from Ben');
  const mine = await call(b, 'lobby:open', {});
  assert.equal(mine.tables.find((t) => t.id === r.tableId)?.private, true, 'its creator sees it');
  await new Promise((res) => setTimeout(res, 1200)); // the lobby push after the create
  assert.ok(!(c.lobbyRows ?? []).some((t) => t.id === r.tableId), 'pushed lobby rows hide it too');
  void a;
});

test('a private table opens only with its invite (or for its creator, a seated player or an admin)', async () => {
  const { app, users } = await start();
  const [a, b, c] = await users('Boss', 'Ana', 'Ben');
  vip(app, b);
  const { tableId } = await make(b, { private: true });
  const own = await call(b, 'table:open', { tableId });
  assert.equal(typeof own.invite, 'string');
  assert.equal(own.invite.length, 8);
  assert.equal((await call(c, 'table:open', { tableId })).error, 'That table has closed');
  assert.equal((await call(c, 'table:open', { tableId, invite: 'wrongone' })).error, 'That table has closed');
  const guest = await call(c, 'table:open', { tableId, invite: own.invite });
  assert.equal(guest.ok, true);
  assert.equal(guest.invite, undefined, 'only the creator is handed the invite');
  assert.equal((await call(c, 'sit', { seat: 0, tableId })).ok, true);
  await call(c, 'lobby:open', {});
  assert.equal((await call(c, 'table:open', { tableId })).ok, true, 'seated: no invite needed to come back');
  assert.equal((await call(a, 'table:open', { tableId })).ok, true, 'admins can look in');
});

test('VIPs can have two tables open, others one; a lapsed VIP can\'t make a private table', async () => {
  const { app, users } = await start();
  const [, b, c] = await users('Boss', 'Ana', 'Ben');
  vip(app, b);
  assert.ok((await make(b, { name: 'One' })).tableId);
  assert.ok((await make(b, { name: 'Two', private: true })).tableId);
  assert.match((await make(b, { name: 'Three' })).error, /You already have 2 tables open/);
  assert.ok((await make(c, { name: 'Mine' })).tableId);
  assert.match((await make(c, { name: 'Again' })).error, /You already have a table open/);
  app.db.setVip(c.me.id, Date.now() - 1, 'sub_old');
  assert.equal((await make(c, { name: 'P', private: true })).error, 'Private tables are for VIP members');
});

test('a seat shows its player\'s card back, badge and VIP star to others; felt stays personal', async () => {
  const { app, users } = await start();
  const [a, b] = await users('Boss', 'Ana');
  app.db.grant(b.me.id, 'cardBack:gold', 'gift');
  app.db.grant(b.me.id, 'avatar:crown', 'gift');
  app.db.grant(b.me.id, 'felt:purple', 'gift');
  vip(app, b);
  await call(b, 'sit', { seat: 1 });
  assert.equal((await call(b, 'shop:equip', { kind: 'cardBack', value: 'gold' })).ok, true);
  await call(b, 'shop:equip', { kind: 'avatar', value: 'crown' });
  await call(b, 'shop:equip', { kind: 'felt', value: 'purple' });
  const seat = await until(() => a.latest?.seats[1]?.look?.cardBack === 'gold' && a.latest.seats[1]);
  assert.deepEqual(seat.look, { cardBack: 'gold', badge: '👑', vip: true });
  await until(() => b.me?.look?.felt === 'purple');
  assert.equal(b.me.vip, true);
  assert.deepEqual(b.me.owned.sort(), ['avatar:crown', 'cardBack:gold', 'felt:purple']);
  assert.ok(!JSON.stringify(a.latest).includes('purple'), 'others never see your felt');
});
