import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';

const DAY = 24 * 60 * 60_000;
const T0 = 1_800_000_000_000;
function setup() {
  let clock = T0;
  const db = openDb(':memory:', { now: () => clock });
  const user = db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, false);
  return { db, user, set: (t) => { clock = t; } };
}
const lastUsed = (db, token) => db.raw.prepare('SELECT last_used FROM sessions WHERE token = ?').get(token)?.last_used;

test('a session unused for 30 days is refused and deleted', () => {
  const { db, user, set } = setup();
  const token = db.createSession(user.id);
  set(T0 + 30 * DAY + 1);
  assert.equal(db.getSessionUser(token), null);
  assert.equal(lastUsed(db, token), undefined);
});

test('using a session keeps it alive', () => {
  const { db, user, set } = setup();
  const token = db.createSession(user.id);
  set(T0 + 20 * DAY);
  assert.equal(db.getSessionUser(token).id, user.id);
  set(T0 + 45 * DAY);
  assert.equal(db.getSessionUser(token).id, user.id);
});

test('last_used is written at most once an hour', () => {
  const { db, user, set } = setup();
  const token = db.createSession(user.id);
  set(T0 + 10 * 60_000);
  db.getSessionUser(token);
  assert.equal(lastUsed(db, token), T0);
  set(T0 + 61 * 60_000);
  db.getSessionUser(token);
  assert.equal(lastUsed(db, token), T0 + 61 * 60_000);
});
