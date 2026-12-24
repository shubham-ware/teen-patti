import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.js';

test('createGoogleUser gives starting chips and a signup ledger row; found by sub', () => {
  const db = openDb(':memory:');
  const u = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, false);
  assert.equal(u.chips, 10000);
  assert.equal(u.googleSub, 'sub-1');
  assert.equal(u.email, 'r@x.co');
  assert.equal(db.getUserByGoogleSub('sub-1').id, u.id);
  assert.equal(db.getUserByGoogleSub('nope'), null);
  const rows = db.raw.prepare('SELECT delta, reason FROM ledger WHERE user_id = ?').all(u.id);
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ delta: 10000, reason: 'signup' }]);
  assert.throws(() => db.createGoogleUser('Other', 'sub-1', 'o@x.co', 10000, false));
});

test('linkGoogle attaches a Google account to an old user', () => {
  const db = openDb(':memory:');
  const old = db.createUser('Amit', 'h', 's', 5000, false);
  db.linkGoogle(old.id, 'sub-9', 'a@x.co');
  const u = db.getUserByGoogleSub('sub-9');
  assert.equal(u.id, old.id);
  assert.equal(u.chips, 5000);
});

test('deleteAccount renames, clears Google, zeroes chips and ends sessions', () => {
  const db = openDb(':memory:');
  const u = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, true);
  const token = db.createSession(u.id);
  db.deleteAccount(u.id);
  const after = db.getUser(u.id);
  assert.equal(after.username, `deleted-${u.id}`);
  assert.equal(after.googleSub, null);
  assert.equal(after.email, null);
  assert.equal(after.chips, 0);
  assert.equal(after.isAdmin, false);
  assert.equal(db.getSessionUser(token), null);
  assert.equal(db.getUserByName('Riya'), null);
  const last = db.raw.prepare('SELECT delta, reason FROM ledger WHERE user_id = ? ORDER BY id DESC').get(u.id);
  assert.deepEqual({ ...last }, { delta: -10000, reason: 'deleted' });
});

test('setBanned sets and clears bannedAt', () => {
  const db = openDb(':memory:');
  const u = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, false);
  assert.equal(u.bannedAt, null);
  db.setBanned(u.id, true);
  assert.ok(db.getUser(u.id).bannedAt > 0);
  db.setBanned(u.id, false);
  assert.equal(db.getUser(u.id).bannedAt, null);
});

test('an old database gains the new columns and keeps its rows', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'tp-')), 'old.db');
  const raw = new DatabaseSync(path);
  raw.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL, pin_salt TEXT NOT NULL, chips INTEGER NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
    hands_played INTEGER NOT NULL DEFAULT 0, hands_won INTEGER NOT NULL DEFAULT 0, biggest_pot INTEGER NOT NULL DEFAULT 0,
    last_seen INTEGER, created_at INTEGER NOT NULL);
    CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL);
    INSERT INTO users (username, username_lc, pin_hash, pin_salt, chips, created_at) VALUES ('Old', 'old', 'h', 's', 777, 1);
    INSERT INTO sessions (token, user_id, created_at) VALUES ('tok', 1, ${Date.now()});`);
  raw.close();
  const db = openDb(path);
  const u = db.getUserByName('old');
  assert.equal(u.chips, 777);
  assert.equal(u.googleSub, null);
  assert.equal(u.lastRefillAt, null);
  assert.equal(db.getSessionUser('tok').id, u.id, 'last_used backfilled from created_at');
  db.close();
});

test('a Google account that deleted its account starts again with 0 chips and no refill for 24 h', () => {
  let clock = 1_800_000_000_000;
  const db = openDb(':memory:', { now: () => clock });
  const first = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, false);
  db.deleteAccount(first.id);
  clock += 60_000;
  const again = db.createGoogleUser('Riya2', 'sub-1', 'r@x.co', 10000, false);
  assert.equal(again.chips, 0);
  assert.equal(db.refill(again.id), 0, 'deleting counts as the day\'s refill');
  clock += 24 * 60 * 60_000;
  assert.equal(db.refill(again.id), 10000);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM deleted_subs WHERE sub_hash LIKE 'sub-1'").get().n, 0, 'only a hash is kept');
});

test('a deleted account is never refilled', () => {
  const db = openDb(':memory:');
  const u = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, false);
  db.deleteAccount(u.id);
  assert.equal(db.refill(u.id), 0);
  assert.ok(db.getUser(u.id).deletedAt > 0);
});

test('banned and deleted players are left off both leaderboards', () => {
  const db = openDb(':memory:');
  const a = db.createGoogleUser('Ana', 'a', 'a@x.co', 10000, false);
  const b = db.createGoogleUser('Ben', 'b', 'b@x.co', 10000, false);
  const c = db.createGoogleUser('Cy', 'c', 'c@x.co', 10000, false);
  db.addChips(a.id, 5, 'tip');
  db.addChips(b.id, 5, 'tip');
  db.addChips(c.id, 5, 'tip');
  db.setBanned(b.id, true);
  db.deleteAccount(c.id);
  assert.deepEqual(db.leaderboard().map((r) => r.id), [a.id]);
  assert.deepEqual(db.leaderboardSince(0).map((r) => r.id), [a.id]);
});
