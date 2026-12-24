import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { start, call, until, seatAndDeal, FAST } from './server-helpers.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
const tmp = () => mkdtempSync(join(tmpdir(), 'tp-dealer-'));
const ledgerTips = (app) => app.db.raw.prepare("SELECT user_id, delta FROM ledger WHERE reason = 'tip'").all().map((r) => ({ ...r }));

/** Dealers with `levels` images each, handed to the running app through an admin op. */
async function addDealers(app, admin, ...specs) {
  const ids = specs.map(([name, levels]) => {
    const id = app.db.createDealer(name);
    for (let l = 0; l < levels; l++) app.db.setDealerImage(id, l, 'png');
    return id;
  });
  const r = await call(admin, 'admin:dealer', { op: 'rename', id: ids[0], name: specs[0][0] }); // any op that refreshes the roster
  assert.equal(r.ok, true, r.error);
  return ids;
}

test('tip between hands: balance drops, ledger tip row, everyone gets the tip event', async () => {
  const { users, app } = await start();
  const [a, b] = await users('Ana', 'Ben');
  await addDealers(app, a, ['Asha', 1]);
  await call(a, 'sit', { seat: 0 });
  const r = await call(a, 'dealer:tip', { amount: 50 });
  assert.equal(r.ok, true, r.error);
  assert.equal(app.db.getUser(a.me.id).chips, 9950);
  assert.equal(app.table.seats[0].chips, 9950);
  assert.equal(app.table.seats[0].session.topUps, 0, 'a tip is not a top-up');
  assert.deepEqual(ledgerTips(app), [{ user_id: a.me.id, delta: -50 }]);
  for (const s of [a, b]) {
    const e = await until(() => s.events.find((x) => x.type === 'tip'));
    assert.equal(e.name, 'Ana');
    assert.equal(e.amount, 50);
  }
  await until(() => a.me.chips === 9950);
});

test('refused tips change nothing', async () => {
  const { users, app } = await start();
  const [a, b, spec] = await users('Ana', 'Ben', 'Cy');
  const snap = () => JSON.stringify([app.db.getUser(a.me.id).chips, app.table.seats[0]?.chips, ledgerTips(app), app.table.desk.shiftTips]);
  const refused = async (s, payload, msg) => {
    const before = snap();
    const r = await call(s, 'dealer:tip', payload);
    assert.deepEqual([r.ok, r.error], [false, msg]);
    assert.equal(snap(), before, msg);
  };
  await refused(spec, { amount: 10 }, 'Sit down to tip');
  await call(a, 'sit', { seat: 0 });
  await refused(a, { amount: 10 }, 'There is no dealer at this table');
  await call(a, 'stand');
  await addDealers(app, a, ['Asha', 1]);
  await seatAndDeal([a, b]);
  await refused(a, { amount: 10 }, 'Tip between hands, or after you pack');
  await call(a, 'stand'); // packs and leaves after the hand
  await call(b, 'stand');
  await until(() => a.latest.phase !== 'playing' && a.latest.seats[0] === null);
  await call(a, 'sit', { seat: 0 });
  await until(() => a.latest.phase === 'waiting' || a.latest.phase === 'countdown');
  app.table.setPaused('restarting');
  await until(() => app.table.phase === 'waiting' && app.table.seatOf(a.me.id) === 0);
  await refused(a, { amount: 25 }, 'Pick 10, 50 or 100');
  await refused(a, { amount: '10' }, 'Pick 10, 50 or 100');
  app.table.seats[0].chips = 5;
  await refused(a, { amount: 10 }, 'Not enough chips');
  app.table.seats[0].chips = 5000;
  assert.equal((await call(a, 'dealer:tip', { amount: 10 })).ok, true);
  await refused(a, { amount: 10 }, 'Wait a moment before tipping again');
  assert.equal(ledgerTips(app).length, 1);
});

test('a packed player may tip during the hand', async () => {
  const { users, app } = await start();
  const s = await users('Ana', 'Ben', 'Cy');
  await addDealers(app, s[0], ['Asha', 1]);
  await seatAndDeal(s);
  const first = s[s[0].latest.turnSeat];
  assert.equal((await call(first, 'act', { type: 'pack', seq: first.latest.seq })).ok, true);
  await until(() => first.latest.me.packed);
  assert.equal(app.table.phase, 'playing');
  await until(() => first.latest.me.tip.allowed);
  const r = await call(first, 'dealer:tip', { amount: 10 });
  assert.equal(r.ok, true, r.error);
  assert.equal(app.table.seats[first.latest.me.seat].chips, 10000 - 10 - 10);
});

test('shift changes before the deal after dealerShiftHands hands', async () => {
  const { users, app } = await start();
  const [admin, b] = await users('Ana', 'Ben');
  await addDealers(app, admin, ['Asha', 1], ['Bela', 1]);
  assert.equal((await call(admin, 'admin:settings', { dealerShiftHands: 1 })).ok, true);
  app.table.setPaused('restarting');
  await call(admin, 'sit', { seat: 0 });
  await call(b, 'sit', { seat: 1 });
  app.table.setPaused(null);
  await until(() => admin.latest.phase === 'playing');
  assert.equal(admin.latest.dealer.name, 'Asha');
  assert.deepEqual(admin.latest.dealerShift, { hand: 1, of: 1 });
  const first = admin.latest.turnSeat === 0 ? admin : b;
  await call(first, 'act', { type: 'pack', seq: first.latest.seq });
  await until(() => admin.latest.phase === 'playing' && admin.latest.handNumber === 2);
  assert.equal(admin.latest.dealer.name, 'Bela');
  assert.ok(admin.events.some((e) => e.type === 'dealerShift' && e.dealerName === 'Bela'));
  assert.deepEqual(admin.latest.dealerShift, { hand: 1, of: 1 });
});

test('restart mid-shift keeps dealer, hand count and level', async () => {
  const dir = tmp();
  const dbPath = join(dir, 't.db');
  const dealersDir = join(dir, 'img');
  try {
    const { users, app } = await start({ dbPath, dealersDir });
    const [admin, b] = await users('Ana', 'Ben');
    await addDealers(app, admin, ['Asha', 1], ['Bela', 2]);
    await call(admin, 'admin:dealer', { op: 'pickNext', id: app.db.listDealers()[1].id });
    await call(admin, 'admin:dealer', { op: 'changeNow' });
    assert.equal(app.table.desk.current.name, 'Bela');
    await seatAndDeal([admin, b]);
    app.table.setPaused('restarting');
    const first = admin.latest.turnSeat === 0 ? admin : b;
    await call(first, 'act', { type: 'pack', seq: first.latest.seq });
    await until(() => app.table.phase === 'result');
    assert.equal((await call(admin, 'dealer:tip', { amount: 100 })).ok, true);
    const want = { id: app.table.desk.current.id, hands: 1, tips: 100, level: 1 };
    assert.deepEqual({ id: want.id, hands: app.table.desk.handsThisShift, tips: app.table.desk.shiftTips, level: app.table.desk.level }, want);
    await app.close();
    const again = await createApp({ dbPath, dealersDir, port: 0, host: '127.0.0.1', timing: FAST });
    try {
      const d = again.table.desk;
      assert.deepEqual({ id: d.current.id, hands: d.handsThisShift, tips: d.shiftTips, level: d.level }, want);
    } finally {
      await again.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admin deletes the dealer on shift mid-hand: hand finishes, next deal has the next dealer', async () => {
  const { users, app } = await start({ dealersDir: tmp() });
  const [admin, b] = await users('Ana', 'Ben');
  const [asha] = await addDealers(app, admin, ['Asha', 1], ['Bela', 1]);
  app.table.setPaused('restarting');
  await call(admin, 'sit', { seat: 0 });
  await call(b, 'sit', { seat: 1 });
  app.table.setPaused(null);
  await until(() => admin.latest.phase === 'playing');
  assert.equal(admin.latest.dealer.name, 'Asha');
  const r = await call(admin, 'admin:dealer', { op: 'delete', id: asha });
  assert.equal(r.ok, true, r.error);
  assert.equal(admin.latest.phase, 'playing');
  await until(() => admin.latest.dealer.name === 'Asha' && admin.latest.phase === 'playing');
  const first = admin.latest.turnSeat === 0 ? admin : b;
  assert.equal((await call(first, 'act', { type: 'pack', seq: first.latest.seq })).ok, true);
  await until(() => admin.latest.phase === 'playing' && admin.latest.handNumber === 2);
  assert.equal(admin.latest.dealer.name, 'Bela');
  assert.equal(r.dealers.length, 1);
});

test('admin:dealer ops are admin-only and validate input', async () => {
  const dealersDir = tmp();
  const { users, app } = await start({ dealersDir });
  const [admin, other] = await users('Ana', 'Ben');
  assert.deepEqual((await call(other, 'admin:dealer', { op: 'create', name: 'X' })).error, 'Admins only');
  assert.equal((await call(other, 'admin:dealers', {})).ok, false);
  const err = async (p) => (await call(admin, 'admin:dealer', p)).error;
  assert.equal(await err({ op: 'explode' }), 'Unknown dealer action');
  assert.equal(await err({}), 'Unknown dealer action');
  assert.equal(await err({ op: 'create', name: '' }), 'Dealer name must be 1–20 characters');
  assert.equal(await err({ op: 'create', name: 5 }), 'Dealer name must be 1–20 characters');
  assert.equal(await err({ op: 'rename', id: 999, name: 'Z' }), 'No such dealer');
  assert.equal(await err({ op: 'rename', id: 'x', name: 'Z' }), 'No such dealer');
  assert.equal(await err({ op: 'move', id: 999, dir: 1 }), 'No such dealer');
  assert.equal(await err({ op: 'move', id: 1, dir: 'up' }), 'Direction must be -1 or 1');
  assert.equal(await err({ op: 'delete', id: 999 }), 'No such dealer');
  assert.equal(await err({ op: 'deleteLevel', id: 999 }), 'No such dealer');
  let r = await call(admin, 'admin:dealer', { op: 'create', name: 'Asha' });
  assert.equal(r.ok, true, r.error);
  const id = r.dealers[0].id;
  assert.deepEqual(Object.keys(r.shift).sort(), ['currentId', 'currentName', 'handsThisShift', 'nextId', 'nextName', 'shiftHands']);
  assert.equal(await err({ op: 'pickNext', id }), 'That dealer is not ready');
  app.db.setDealerImage(id, 0, 'png');
  app.db.setDealerImage(id, 1, 'png');
  await call(admin, 'admin:dealer', { op: 'rename', id, name: 'Asha' }); // refreshes the desk's roster, as an upload does
  r = await call(admin, 'admin:dealer', { op: 'pickNext', id });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.shift.nextId, id);
  r = await call(admin, 'admin:dealer', { op: 'deleteLevel', id });
  assert.equal(r.dealers[0].levels, 1);
  r = await call(admin, 'admin:dealer', { op: 'changeNow' });
  assert.equal(r.shift.currentId, id);
  r = await call(admin, 'admin:dealers', {});
  assert.equal(r.dealers.length, 1);
  r = await call(admin, 'admin:dealer', { op: 'delete', id });
  assert.deepEqual([r.ok, r.dealers.length, r.shift.currentId], [true, 0, 'none']);
  assert.equal((await call(admin, 'admin:settings', { dealerShiftHands: 0 })).ok, false);
  assert.equal((await call(admin, 'admin:settings', { dealerLevelTips: 5 })).ok, false);
  assert.equal((await call(admin, 'admin:settings', { dealerShiftHands: 3, dealerLevelTips: 20 })).ok, true);
});

test('view: dealer and me.tip fields; spectators get allowed:false', async () => {
  const { users, app } = await start();
  const [a, b, spec] = await users('Ana', 'Ben', 'Cy');
  await until(() => a.latest && spec.latest);
  assert.equal(spec.latest.dealer, null, 'no dealer uploaded: no dealer');
  assert.deepEqual(spec.latest.dealerShift, { hand: 0, of: 10 });
  assert.deepEqual(spec.latest.me.tip, { amounts: [10, 50, 100], allowed: false, reason: 'Sit down to tip', waitMs: 0 });
  await call(a, 'sit', { seat: 0 });
  await until(() => a.latest.me.tip.reason === 'There is no dealer at this table');
  await addDealers(app, a, ['Asha', 1]);
  await until(() => a.latest.me.tip.allowed);
  await until(() => spec.latest.dealer?.name === 'Asha');
  assert.equal(a.latest.me.tip.reason, null);
  await call(a, 'dealer:tip', { amount: 10 });
  await until(() => a.latest.me.tip.reason === 'Wait a moment before tipping again');
  assert.ok(a.latest.me.tip.waitMs > 0 && a.latest.me.tip.waitMs <= 3000);
  await call(b, 'sit', { seat: 1 });
  await until(() => b.latest.phase === 'playing');
  assert.deepEqual([b.latest.me.tip.allowed, b.latest.me.tip.reason], [false, 'Tip between hands, or after you pack']);
  assert.equal(app.table.desk.shiftTips, 10);
});

test('an unexpected upload failure is a 500 that does not leak paths; image GETs are nosniff', async () => {
  const dir = tmp();
  try {
    const notADir = join(dir, 'file');
    writeFileSync(notADir, 'x');
    const { register, base, app } = await start({ dealersDir: notADir });
    const admin = (await register('Boss')).token;
    const id = app.db.createDealer('Asha');
    const origError = console.error;
    const logged = [];
    console.error = (...a) => logged.push(a);
    let r;
    try {
      r = await fetch(`${base}/api/admin/dealers/${id}/levels/0`, { method: 'POST', headers: { authorization: `Bearer ${admin}` }, body: PNG });
    } finally {
      console.error = origError;
    }
    assert.equal(r.status, 500);
    assert.deepEqual(await r.json(), { error: 'Could not save the image' });
    assert.ok(logged.length >= 1);
    assert.equal(app.db.listDealers()[0].levels, 0);

    const good = await start({ dealersDir: join(dir, 'ok') });
    const t2 = (await good.register('Boss')).token;
    const id2 = good.app.db.createDealer('Bela');
    assert.equal((await fetch(`${good.base}/api/admin/dealers/${id2}/levels/0`, { method: 'POST', headers: { authorization: `Bearer ${t2}` }, body: PNG })).status, 200);
    const img = await fetch(`${good.base}/dealer-img/${id2}/0`, { headers: { authorization: `Bearer ${t2}` } });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('view: a seated player with under 10 chips sees why they cannot tip', async () => {
  const { users, app } = await start();
  const [a] = await users('Ana');
  await addDealers(app, a, ['Asha', 1]);
  await call(a, 'sit', { seat: 0 });
  await until(() => a.latest.me.tip.allowed);
  app.table.addChips(a.me.id, -9995, { topUp: false });
  await until(() => a.latest.me.tip.reason === 'Not enough chips');
  assert.equal(a.latest.me.tip.allowed, false);
});

test('no tip while your last hand is unsaved: refused, nothing moves', async () => {
  const { users, app } = await start();
  const [a, b] = await users('Ana', 'Ben');
  await addDealers(app, a, ['Asha', 1]);
  const real = app.db.applyHandResult;
  app.db.applyHandResult = () => { throw new Error('disk full'); };
  const err = console.error;
  console.error = () => {};
  try {
    await seatAndDeal([a, b]);
    const mover = [a, b][a.latest.turnSeat];
    await call(mover, 'act', { type: 'pack', seq: mover.latest.seq });
    await until(() => a.latest.paused === 'saveFailed' && a.latest.phase === 'waiting');
  } finally {
    console.error = err;
  }
  const winner = mover_other(a, b, a.latest);
  const before = JSON.stringify([app.db.getUser(winner.me.id).chips, app.table.seats[winner.latest.me.seat].chips, ledgerTips(app)]);
  await until(() => winner.latest.me.tip.reason === 'Your last hand is still being saved — try again in a moment');
  const r = await call(winner, 'dealer:tip', { amount: 100 });
  assert.deepEqual([r.ok, r.error], [false, 'Your last hand is still being saved — try again in a moment']);
  assert.equal(JSON.stringify([app.db.getUser(winner.me.id).chips, app.table.seats[winner.latest.me.seat].chips, ledgerTips(app)]), before);
  app.db.applyHandResult = real;
  assert.equal((await call(a, 'admin:resume')).ok, true);
  await until(() => winner.latest.me.tip.reason !== 'Your last hand is still being saved — try again in a moment');
});
function mover_other(a, b, st) { return [a, b][1 - st.turnSeat]; }

test('delete the on-shift dealer mid-hand with no one else ready: hand finishes, Riya deals next', async () => {
  const { users, app } = await start({ dealersDir: tmp() });
  const [admin, b] = await users('Ana', 'Ben');
  const [asha] = await addDealers(app, admin, ['Asha', 1]);
  app.table.setPaused('restarting');
  await call(admin, 'sit', { seat: 0 });
  await call(b, 'sit', { seat: 1 });
  app.table.setPaused(null);
  await until(() => admin.latest.phase === 'playing');
  assert.equal(admin.latest.dealer.name, 'Asha');
  assert.equal((await call(admin, 'admin:dealer', { op: 'delete', id: asha })).ok, true);
  assert.equal(admin.latest.dealer.name, 'Asha');
  const first = admin.latest.turnSeat === 0 ? admin : b;
  assert.equal((await call(first, 'act', { type: 'pack', seq: first.latest.seq })).ok, true);
  await until(() => admin.latest.phase === 'playing' && admin.latest.handNumber === 2);
  assert.equal(admin.latest.dealer, null);
});

test('after a tip the tipper gets a fresh state once the gap ends, on a quiet table', async () => {
  const { users, app } = await start();
  const [a] = await users('Ana');
  await addDealers(app, a, ['Asha', 1]);
  await call(a, 'sit', { seat: 0 });
  await until(() => a.latest.me.tip.allowed);
  assert.equal((await call(a, 'dealer:tip', { amount: 10 })).ok, true);
  await until(() => a.latest.me.tip.reason === 'Wait a moment before tipping again');
  await until(() => a.latest.me.tip.allowed, 3500);
});
