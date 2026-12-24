import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { register, login, validateUsername } from '../server/auth.js';

const fresh = () => openDb(':memory:');

test('register rejects bad usernames and PINs', () => {
  const db = fresh();
  assert.throws(() => register(db, 'a', '1234'), /username/i);
  assert.throws(() => register(db, 'way_too_long_username_x', '1234'), /username/i);
  assert.throws(() => register(db, 'bad!name', '1234'), /username/i);
  assert.throws(() => register(db, 'riya', '12a4'), /PIN/);
  assert.throws(() => register(db, 'riya', '12345'), /PIN/);
});

test('validateUsername refuses reserved and malformed names', () => {
  for (const n of ['Admin', 'ad_min', 'Mod erator', 'SYSTEM', 'x', 'a!']) assert.throws(() => validateUsername(n), (e) => e instanceof Error, n);
  assert.throws(() => validateUsername('Admin'), /reserved/);
  assert.equal(validateUsername('  Riya 2 '), 'Riya 2');
});

test('first user is admin with starting chips; second is not admin', () => {
  const db = fresh();
  const a = register(db, 'Riya', '1234');
  const b = register(db, 'Amit', '5678');
  assert.equal(a.user.isAdmin, true);
  assert.equal(b.user.isAdmin, false);
  assert.equal(a.user.chips, 10000);
  assert.ok(a.token.length >= 32);
});

test('duplicate username rejected case-insensitively', () => {
  const db = fresh();
  register(db, 'Riya', '1234');
  assert.throws(() => register(db, 'riya', '1111'), /taken/i);
});

test('login checks PIN and returns a working session', () => {
  const db = fresh();
  register(db, 'Riya', '1234');
  assert.throws(() => login(db, 'riya', '0000'), /wrong/i);
  assert.throws(() => login(db, 'nobody', '0000'), /wrong/i);
  const { token, user } = login(db, 'RIYA', '1234');
  assert.equal(user.username, 'Riya');
  assert.equal(db.getSessionUser(token).id, user.id);
  db.deleteSession(token);
  assert.equal(db.getSessionUser(token), null);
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
