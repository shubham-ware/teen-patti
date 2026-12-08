import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';

const NAME_ERR = /Dealer name must be 1–20 characters/;

test('createDealer appends by position and listDealers orders them', () => {
  const db = openDb(':memory:');
  const a = db.createDealer('Asha');
  const b = db.createDealer('  Bela ');
  assert.deepEqual(db.listDealers().map((d) => [d.id, d.name, d.position]), [[a, 'Asha', 1], [b, 'Bela', 2]]);
  assert.deepEqual(db.listDealers()[0], { id: a, name: 'Asha', position: 1, images: [], levels: 0, versions: [] });
});

test('names are trimmed and 1-20 characters', () => {
  const db = openDb(':memory:');
  assert.throws(() => db.createDealer('   '), NAME_ERR);
  assert.throws(() => db.createDealer('x'.repeat(21)), NAME_ERR);
  const id = db.createDealer('x'.repeat(20));
  assert.throws(() => db.renameDealer(id, ''), NAME_ERR);
  db.renameDealer(id, '  Neha ');
  assert.equal(db.listDealers()[0].name, 'Neha');
  assert.throws(() => db.renameDealer(999, 'Z'), /No such dealer/);
});

test('moveDealer swaps with neighbour and is a no-op at the ends', () => {
  const db = openDb(':memory:');
  const [a, b, c] = ['A', 'B', 'C'].map((n) => db.createDealer(n));
  const order = () => db.listDealers().map((d) => d.id);
  db.moveDealer(c, -1);
  assert.deepEqual(order(), [a, c, b]);
  db.moveDealer(a, -1);
  assert.deepEqual(order(), [a, c, b]);
  db.moveDealer(b, 1);
  assert.deepEqual(order(), [a, c, b]);
  db.moveDealer(a, 1);
  assert.deepEqual(order(), [c, a, b]);
  assert.throws(() => db.moveDealer(999, 1), /No such dealer/);
});

test('setDealerImage appends, replaces, bumps versions and rejects gaps', () => {
  const db = openDb(':memory:');
  const id = db.createDealer('A');
  assert.throws(() => db.setDealerImage(id, 1, 'png'), /Upload level 0 first/);
  assert.equal(db.setDealerImage(id, 0, 'png'), 1);
  assert.equal(db.setDealerImage(id, 1, 'jpeg'), 1);
  assert.throws(() => db.setDealerImage(id, 3, 'png'), /Upload level 2 first/);
  assert.equal(db.setDealerImage(id, 0, 'webp'), 2);
  assert.equal(db.setDealerImage(id, 0, 'webp'), 3);
  const d = db.listDealers()[0];
  assert.deepEqual(d.images, [{ type: 'webp', version: 3 }, { type: 'jpeg', version: 1 }]);
  assert.equal(d.levels, 2);
  assert.deepEqual(d.versions, [3, 1]);
  assert.throws(() => db.setDealerImage(id, 0, 'gif'), /Bad image type/);
  assert.throws(() => db.setDealerImage(999, 0, 'png'), /No such dealer/);
});

test('deleteLastDealerLevel pops one level and is a no-op when empty', () => {
  const db = openDb(':memory:');
  const id = db.createDealer('A');
  db.deleteLastDealerLevel(id);
  assert.equal(db.listDealers()[0].levels, 0);
  db.setDealerImage(id, 0, 'png');
  db.setDealerImage(id, 1, 'png');
  db.deleteLastDealerLevel(id);
  assert.equal(db.listDealers()[0].levels, 1);
  assert.throws(() => db.deleteLastDealerLevel(999), /No such dealer/);
});

test('deleteDealer removes the dealer', () => {
  const db = openDb(':memory:');
  const a = db.createDealer('A');
  const b = db.createDealer('B');
  db.deleteDealer(a);
  assert.deepEqual(db.listDealers().map((d) => d.id), [b]);
});

test('dealer shift snapshot round-trips; bad JSON gives null', () => {
  const db = openDb(':memory:');
  assert.equal(db.getDealerShift(), null);
  const snap = { currentId: 2, handsThisShift: 3, shiftTips: 150, nextId: null, changePending: false, levelFloor: 1 };
  db.setDealerShift(snap);
  assert.deepEqual(db.getDealerShift(), snap);
  db.raw.prepare("UPDATE settings SET value = '{nope' WHERE key = 'dealerShift'").run();
  assert.equal(db.getDealerShift(), null);
});

test('getSettings has dealer defaults and stays numeric', () => {
  const db = openDb(':memory:');
  db.setDealerShift({ currentId: 1 });
  const s = db.getSettings();
  assert.equal(s.dealerShiftHands, 10);
  assert.equal(s.dealerLevelTips, 100);
  assert.ok(Object.values(s).every((v) => typeof v === 'number'));
  assert.equal(db.setSettings({ dealerShiftHands: 5 }).dealerShiftHands, 5);
});

test('a re-uploaded level never reuses an earlier version', () => {
  const db = openDb(':memory:');
  const id = db.createDealer('Asha');
  const first = db.setDealerImage(id, 0, 'png');
  db.deleteLastDealerLevel(id);
  const again = db.setDealerImage(id, 0, 'png');
  assert.notEqual(again, first);
  assert.ok(again > first);
});
