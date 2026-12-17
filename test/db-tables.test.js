import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, MAIN_TABLE_ID } from '../server/db.js';

const SETTINGS = { boot: 100, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30 };
const tmpPath = () => join(mkdtempSync(join(tmpdir(), 'tp-tables-')), 't.db');

test('a fresh database has the main table, from the global settings', () => {
  const db = openDb(':memory:');
  assert.equal(MAIN_TABLE_ID, 1);
  const [main] = db.listTables();
  assert.equal(main.id, 1);
  assert.equal(main.name, 'Main table');
  assert.equal(main.game, 'teenpatti');
  assert.equal(main.createdBy, null);
  assert.deepEqual(main.settings, { boot: 10, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30 });
  assert.equal(main.modeId, 'classic');
  assert.deepEqual(main.enabledModes, ['classic', 'muflis', 'ak47', 'joker']);
  assert.equal(main.dealerShift, null);
});

test('migration: an existing database keeps its settings, mode, modes, dealer shift and hands', () => {
  const path = tmpPath();
  const old = openDb(path);
  const a = old.createUser('a', 'h', 's', 1000, false);
  const b = old.createUser('b', 'h', 's', 1000, false);
  old.setSettings({ boot: 50 });
  old.setTableMode('muflis');
  old.setEnabledModes(['classic', 'muflis']);
  old.setDealerShift({ currentId: 3 });
  old.applyHandResult({ pot: 20, winnerIds: [a.id], summary: {}, deltas: { [a.id]: 10, [b.id]: -10 }, stats: {} });
  // fake today's schema: no tables table, hands without table_id
  old.raw.exec(`DROP TABLE tables;
    CREATE TABLE hands2 (id INTEGER PRIMARY KEY AUTOINCREMENT, ended_at INTEGER NOT NULL, pot INTEGER NOT NULL, winner_ids TEXT NOT NULL, summary_json TEXT NOT NULL);
    INSERT INTO hands2 SELECT id, ended_at, pot, winner_ids, summary_json FROM hands;
    DROP TABLE hands; ALTER TABLE hands2 RENAME TO hands;`);
  old.close();
  const again = openDb(path);
  const [main] = again.listTables();
  assert.equal(main.settings.boot, 50);
  assert.equal(main.modeId, 'muflis');
  assert.deepEqual(main.enabledModes, ['classic', 'muflis']);
  assert.deepEqual(main.dealerShift, { currentId: 3 });
  assert.equal(again.raw.prepare('SELECT table_id FROM hands').get().table_id, 1);
  again.close();
});

test('created tables survive a reopen; closed ones do not come back', () => {
  const path = tmpPath();
  const db = openDb(path);
  const t = db.createTable({ name: 'Friday', createdBy: null, settings: SETTINGS, modeId: 'ak47', enabledModes: ['classic', 'ak47'] });
  const u = db.createTable({ name: 'Gone', createdBy: null, settings: t.settings, modeId: 'classic', enabledModes: ['classic'] });
  assert.equal(t.modeId, 'ak47');
  assert.deepEqual(t.enabledModes, ['classic', 'ak47']);
  db.closeTable(u.id);
  db.updateTable(t.id, { modeId: 'classic', dealerShift: { currentId: 'riya' } });
  db.close();
  const again = openDb(path);
  assert.deepEqual(again.listTables().map((x) => [x.id, x.name, x.modeId]), [[1, 'Main table', 'classic'], [t.id, 'Friday', 'classic']]);
  assert.deepEqual(again.listTables()[1].dealerShift, { currentId: 'riya' });
  assert.deepEqual(again.listTables()[1].settings, SETTINGS);
  again.close();
});

test('updateTable changes only the given keys', () => {
  const db = openDb(':memory:');
  const t = db.createTable({ name: 'T', createdBy: null, settings: SETTINGS, modeId: 'joker', enabledModes: ['classic', 'joker'] });
  db.updateTable(t.id, { settings: { ...SETTINGS, boot: 20 } });
  const got = db.listTables().find((x) => x.id === t.id);
  assert.equal(got.settings.boot, 20);
  assert.equal(got.modeId, 'joker');
  assert.deepEqual(got.enabledModes, ['classic', 'joker']);
});

test('a created table records its creator', () => {
  const db = openDb(':memory:');
  const u = db.createUser('a', 'h', 's', 1000, false);
  const t = db.createTable({ name: 'T', createdBy: u.id, settings: SETTINGS, modeId: 'classic', enabledModes: ['classic'] });
  assert.equal(t.createdBy, u.id);
});

test('unreadable json in a table row falls back', () => {
  const db = openDb(':memory:');
  db.raw.prepare("UPDATE tables SET enabled_modes_json = 'x', dealer_shift_json = 'x' WHERE id = 1").run();
  const [main] = db.listTables();
  assert.deepEqual(main.enabledModes, ['classic', 'muflis', 'ak47', 'joker']);
  assert.equal(main.dealerShift, null);
});

test('a hand is saved against its table', () => {
  const db = openDb(':memory:');
  const a = db.createUser('a', 'h', 's', 1000, false);
  const b = db.createUser('b', 'h', 's', 1000, false);
  const t = db.createTable({ name: 'T', createdBy: null, settings: SETTINGS, modeId: 'classic', enabledModes: ['classic'] });
  const res = { pot: 20, winnerIds: [a.id], summary: {}, deltas: { [a.id]: 10, [b.id]: -10 }, stats: {} };
  db.applyHandResult(res, t.id);
  db.applyHandResult(res);
  assert.deepEqual(db.raw.prepare('SELECT table_id FROM hands ORDER BY id').all().map((r) => r.table_id), [t.id, 1]);
});

test('createTable writes the game', () => {
  const db = openDb(':memory:');
  const t = db.createTable({
    name: 'Hold', createdBy: null, settings: { bigBlind: 10, turnSeconds: 30 }, modeId: 'holdem', enabledModes: [], game: 'poker',
  });
  assert.equal(t.game, 'poker');
  assert.equal(t.modeId, 'holdem');
  assert.deepEqual(t.enabledModes, []);
  assert.deepEqual(t.settings, { bigBlind: 10, turnSeconds: 30 });
  const raw = db.raw.prepare('SELECT game, mode, enabled_modes_json FROM tables WHERE id = ?').get(t.id);
  assert.deepEqual({ ...raw }, { game: 'poker', mode: 'holdem', enabled_modes_json: '[]' });
  const tp = db.createTable({ name: 'TP', createdBy: null, settings: SETTINGS, modeId: 'classic', enabledModes: ['classic'] });
  assert.equal(tp.game, 'teenpatti');
  assert.deepEqual(db.listTables().map((x) => x.game), ['teenpatti', 'poker', 'teenpatti']);
});
