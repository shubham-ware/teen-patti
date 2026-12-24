import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { validateUsername, validatePin, hashPin, checkPin } from '../server/auth.js';

/** A player as the Google flow makes one (sub = name). */
let subs = 0;
const register = (db, name) => ({ user: db.createGoogleUser(name, `sub-${++subs}`, `${name}@x.co`, db.getSettings().startingChips, false) });

const fresh = () => openDb(':memory:');

test('validatePin wants exactly 4 digits', () => {
  assert.throws(() => validatePin('12a4'), /PIN/);
  assert.throws(() => validatePin('12345'), /PIN/);
  assert.equal(validatePin('0420'), '0420');
});

test('validateUsername refuses reserved and malformed names', () => {
  for (const n of ['Admin', 'ad_min', 'Mod erator', 'SYSTEM', 'x', 'a!']) assert.throws(() => validateUsername(n), (e) => e instanceof Error, n);
  assert.throws(() => validateUsername('Admin'), /reserved/);
  assert.equal(validateUsername('  Riya 2 '), 'Riya 2');
});

test('checkPin accepts the right PIN only', () => {
  const { hash, salt } = hashPin('1234');
  assert.equal(checkPin('1234', hash, salt), true);
  assert.equal(checkPin('0000', hash, salt), false);
});

test('applyHandResult updates chips, stats and ledger atomically', () => {
  const db = fresh();
  const a = register(db, 'Riya', '1234').user;
  const b = register(db, 'Amit', '5678').user;
  const handId = db.applyHandResult({
    pot: 40, winnerIds: [a.id], summary: { x: 1 },
    deltas: { [a.id]: 20, [b.id]: -20 },
    stats: { [a.id]: { won: true }, [b.id]: { won: false } },
  });
  assert.ok(handId > 0);
  assert.equal(db.getUser(a.id).chips, 10020);
  assert.equal(db.getUser(b.id).chips, 9980);
  const ra = db.getUser(a.id);
  assert.equal(ra.handsPlayed, 1);
  assert.equal(ra.handsWon, 1);
  assert.equal(ra.biggestPot, 40);
  assert.equal(db.getUser(b.id).handsWon, 0);
  assert.equal(db.maxHandId(), handId);
});

test('applyHandResult refuses deltas that do not sum to zero', () => {
  const db = fresh();
  const a = register(db, 'Riya', '1234').user;
  assert.throws(() => db.applyHandResult({ pot: 10, winnerIds: [a.id], summary: {}, deltas: { [a.id]: 5 }, stats: {} }), /sum/);
  assert.equal(db.getUser(a.id).chips, 10000);
});

test('addChips and leaderboard ordering', () => {
  const db = fresh();
  const a = register(db, 'Riya', '1234').user;
  const b = register(db, 'Amit', '5678').user;
  db.addChips(b.id, 500, 'admin_add');
  const lb = db.leaderboard();
  assert.equal(lb[0].username, 'Amit');
  assert.equal(lb[0].chips, 10500);
  assert.equal(lb[1].id, a.id);
});

test('settings have defaults and can be changed', () => {
  const db = fresh();
  assert.deepEqual(db.getSettings(), { boot: 10, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30, startingChips: 10000, dealerShiftHands: 10, dealerLevelTips: 100 });
  db.setSettings({ boot: 20 });
  assert.equal(db.getSettings().boot, 20);
  register(db, 'Riya', '1234');
  db.setSettings({ startingChips: 500 });
  assert.equal(register(db, 'Amit', '1234').user.chips, 500);
});
