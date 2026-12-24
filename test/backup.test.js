import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';
import { backupNow } from '../server/backup.js';

const DAY = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 11, 24, 3, 0);

test('backupNow writes a readable copy named by date', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-bak-'));
  const db = openDb(join(dir, 'live.db'));
  db.createGoogleUser('Riya', 'sub-1', 'r@x.co', 10000, false);
  const path = backupNow(db, join(dir, 'backups'), { now: () => T0 });
  assert.equal(path, join(dir, 'backups', 'teenpatti-2026-12-24.db'));
  const copy = openDb(path);
  assert.equal(copy.getUserByName('riya').chips, 10000);
  copy.close();
  db.close();
});

test('keeps only the newest 7; a second backup the same day replaces it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-bak-'));
  const db = openDb(':memory:');
  for (let i = 0; i < 9; i++) backupNow(db, dir, { now: () => T0 + i * DAY });
  backupNow(db, dir, { now: () => T0 + 8 * DAY + 60_000 });
  const files = readdirSync(dir).sort();
  assert.equal(files.length, 7);
  assert.equal(files[0], 'teenpatti-2026-12-26.db');
  assert.equal(files[6], 'teenpatti-2027-01-01.db');
});
