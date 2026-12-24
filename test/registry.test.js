import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';
import { TableRegistry, BOOTS, MAX_TABLES, IDLE_CLOSE_MS, NAME_MAX } from '../server/game/registry.js';
import { COUNTDOWN_MS, RESULT_MS } from '../server/game/table.js';
import { PokerTable } from '../server/game/poker/table.js';
import { fakeClock } from './helpers.js';

let db;
let clock;
let reg;
let u1;
let u2;
let u3;

const user = (name) => db.createUser(name, 'h', 's', 10000, false).id;
const make = () => { reg = new TableRegistry({ db, clock }); return reg; };
const sit = (table, uid) => table.sit(uid, `U${uid}`, 10000);
const turnUser = (table) => table.hand.players[table.hand.turn].userId;

beforeEach(() => {
  db = openDb(':memory:');
  clock = fakeClock();
  [u1, u2, u3] = ['a', 'b', 'c'].map(user);
  make();
});

afterEach(() => {
  reg.destroy();
  db.close();
});

test('exports the limits', () => {
  assert.deepEqual(BOOTS, [10, 50, 100, 500, 1000]);
  assert.equal(MAX_TABLES, 20);
  assert.equal(IDLE_CLOSE_MS, 600_000);
  assert.equal(NAME_MAX, 24);
});

test('loads the main table and creates others with the admin defaults', () => {
  db.setSettings({ chaalLimitX: 64, turnSeconds: 20 });
  const seen = [];
  reg.on('created', (id) => seen.push(['created', id]));
  reg.on('changed', () => seen.push(['changed']));
  const id = reg.create({ name: '  Friday  ', modeId: 'ak47', boot: 100, createdBy: u1 });
  assert.deepEqual(seen, [['created', id], ['changed']]);
  assert.deepEqual(reg.list().map((r) => [r.id, r.name, r.modeId, r.boot, r.main]), [[1, 'Main table', 'classic', 10, true], [id, 'Friday', 'ak47', 100, false]]);
  assert.deepEqual(reg.get(id).settings, { boot: 100, chaalLimitX: 64, potLimitX: 1024, turnSeconds: 20, dealerShiftHands: 10, dealerLevelTips: 100 });
  assert.deepEqual(reg.list()[1], {
    id, name: 'Friday', game: 'teenpatti', modeId: 'ak47', modeName: 'AK47', seated: 0, maxSeats: 10, boot: 100, createdBy: u1, main: false, private: false,
  });
  assert.deepEqual(reg.ids(), [1, id]);
  assert.equal(reg.name(id), 'Friday');
  assert.equal(reg.get(id).id, id);
  assert.equal(reg.get(id).name, 'Friday');
  assert.equal(reg.tableIdOf(reg.get(id)), id);
  assert.equal(reg.get(999), null);
  const row = db.listTables().find((t) => t.id === id);
  assert.deepEqual([row.name, row.createdBy, row.modeId, row.settings], ['Friday', u1, 'ak47', { boot: 100, chaalLimitX: 64, potLimitX: 1024, turnSeconds: 20 }]);
});

test('create checks the name, boot, mode, one table per player and the cap', () => {
  assert.throws(() => reg.create({ name: ' ', createdBy: u1 }), /Table name must be 1–24 characters/);
  assert.throws(() => reg.create({ name: 'x'.repeat(25), createdBy: u1 }), /1–24 characters/);
  assert.throws(() => reg.create({ name: 42, createdBy: u1 }), /1–24 characters/);
  assert.throws(() => reg.create({ name: 'A', boot: 20, createdBy: u1 }), /boot/i);
  db.setEnabledModes(['classic']);
  assert.throws(() => reg.create({ name: 'A', modeId: 'joker', createdBy: u1 }), /not available/);
  assert.throws(() => reg.create({ name: 'A', modeId: 'nope', createdBy: u1 }), /not available/);
  reg.create({ name: 'Friday', createdBy: u1 });
  assert.throws(() => reg.create({ name: 'Again', createdBy: u1 }), /You already have a table open: Friday/);
  reg.create({ name: 'Anon', createdBy: null }); // no player: the one-per-player rule is skipped
  reg.create({ name: 'Anon 2', createdBy: null });
  for (let i = 0; i < 16; i++) reg.create({ name: `T${i}`, createdBy: user(`p${i}`) });
  assert.equal(reg.ids().length, MAX_TABLES);
  assert.throws(() => reg.create({ name: 'One more', createdBy: user('late') }), /There are too many tables open — join one of them/);
});

test('hand numbers never collide across tables', () => {
  db.applyHandResult({ pot: 20, winnerIds: [u1], summary: {}, deltas: { [u1]: 10, [u2]: -10 }, stats: {} });
  reg.destroy();
  make();
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  const u4 = user('d');
  sit(reg.get(1), u1);
  sit(reg.get(1), u2);
  sit(reg.get(id), u3);
  sit(reg.get(id), u4);
  clock.advance(COUNTDOWN_MS);
  const numbers = [reg.get(1).hand.number, reg.get(id).hand.number].sort();
  assert.deepEqual(numbers, [2, 3]); // after hand 1, already in the database
});

test('an empty created table closes after 10 minutes; the main table never does', () => {
  const closed = [];
  reg.on('closed', (id) => closed.push(id));
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  clock.advance(599_000);
  assert.ok(reg.get(id));
  clock.advance(61_000);
  assert.equal(reg.get(id), null);
  assert.deepEqual(closed, [id]);
  assert.ok(reg.get(1));
  assert.equal(db.listTables().some((t) => t.id === id), false);
  clock.advance(IDLE_CLOSE_MS * 3);
  assert.ok(reg.get(1));
});

test('a table with someone seated, or a hand in play, does not close', () => {
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  clock.advance(5 * 60_000);
  sit(reg.get(id), u1);
  clock.advance(20 * 60_000);
  assert.ok(reg.get(id));
  reg.get(id).stand(u1); // empty from now on
  clock.advance(9 * 60_000);
  assert.ok(reg.get(id));
  clock.advance(2 * 60_000);
  assert.equal(reg.get(id), null);
});

test('a created table whose only player is disconnected closes after 10 minutes, ending their session', () => {
  const ends = [];
  reg.on('table:event', (x, e) => { if (e.type === 'sessionEnd') ends.push([x, e.userId]); });
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  sit(reg.get(id), u1);
  clock.advance(5 * 60_000);
  reg.get(id).setConnected(u1, false);
  clock.advance(9 * 60_000);
  assert.ok(reg.get(id));
  clock.advance(2 * 60_000);
  assert.equal(reg.get(id), null);
  assert.deepEqual(ends, [[id, u1]]);
});

test('a created table whose only player sits out closes after 10 minutes', () => {
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  sit(reg.get(id), u1);
  reg.get(id).setSittingOut(u1, true);
  clock.advance(9 * 60_000);
  assert.ok(reg.get(id));
  clock.advance(2 * 60_000);
  assert.equal(reg.get(id), null);
});

test('a connected player who is not sitting out keeps a created table open; coming back resets the wait', () => {
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  sit(reg.get(id), u1);
  clock.advance(30 * 60_000);
  assert.ok(reg.get(id));
  reg.get(id).setConnected(u1, false);
  clock.advance(9 * 60_000);
  reg.get(id).setConnected(u1, true); // back: the table is in use again
  clock.advance(9 * 60_000);
  reg.get(id).setSittingOut(u1, true);
  clock.advance(9 * 60_000);
  reg.get(id).setSittingOut(u1, false);
  clock.advance(30 * 60_000);
  assert.ok(reg.get(id));
});

test('a close listener that throws stops neither the idle close nor the next checks', (t) => {
  t.mock.method(console, 'error', () => {}); // the throw is logged; expected here
  const closed = [];
  reg.on('closed', (id) => { closed.push(id); if (closed.length === 1) throw new Error('listener broke'); });
  const a = reg.create({ name: 'A', createdBy: u1 });
  const b = reg.create({ name: 'B', createdBy: u2 });
  clock.advance(IDLE_CLOSE_MS + 60_000); // must not throw out of the timer
  assert.deepEqual(closed, [a, b]);
  const c = reg.create({ name: 'C', createdBy: u3 });
  clock.advance(IDLE_CLOSE_MS + 60_000);
  assert.deepEqual(closed, [a, b, c]);
  assert.equal(console.error.mock.callCount(), 1);
});

test('a table paused after a failed save never idle-closes', () => {
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  reg.get(id).setPaused('saveFailed');
  clock.advance(30 * 60_000);
  assert.ok(reg.get(id));
});

test('seatedTableOf ignores a leaving seat', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const a = reg.get(id);
  [u1, u2, u3].forEach((u) => sit(a, u));
  clock.advance(COUNTDOWN_MS);
  assert.equal(a.phase, 'playing');
  assert.equal(reg.seatedTableOf(u1), a);
  a.stand(u1); // mid-hand: packed, the seat is leaving until the hand ends
  assert.ok(a.seats.some((s) => s?.userId === u1 && s.leaving));
  assert.equal(reg.seatedTableOf(u1), null);
  assert.equal(reg.seatedTableOf(u2), a);
  assert.deepEqual(a.seatedUserIds().sort(), [u1, u2, u3].sort());
  assert.equal(reg.list().find((r) => r.id === id).seated, 2);
});

test('sideBetTableOf finds the table whose live hand has the user\'s side-bet', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const a = reg.get(id);
  sit(a, u1);
  sit(a, u2);
  clock.advance(COUNTDOWN_MS);
  assert.equal(reg.sideBetTableOf(u3), null);
  a.placeSideBet(u3, 'c', 10000, a.seatOf(u1), 50);
  assert.equal(reg.sideBetTableOf(u3), a);
  assert.equal(reg.sideBetTableOf(u1), null);
});

test('global modes intersect each table; re-enabling restores a table\'s own list', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  assert.deepEqual(reg.get(id).enabledModes, ['classic', 'muflis', 'ak47', 'joker']); // starts with the whole global list
  reg.setTableModes(id, ['classic', 'muflis']);
  reg.setGlobalModes(['classic']);
  assert.deepEqual(db.getEnabledModes(), ['classic']);
  assert.deepEqual(reg.get(id).enabledModes, ['classic']);
  assert.deepEqual(reg.get(1).enabledModes, ['classic']);
  reg.setGlobalModes(['classic', 'muflis', 'ak47']);
  assert.deepEqual(reg.get(id).enabledModes, ['classic', 'muflis']);
  assert.deepEqual(reg.get(1).enabledModes, ['classic', 'muflis', 'ak47']);
  assert.deepEqual(db.listTables().find((t) => t.id === id).enabledModes, ['classic', 'muflis']);
});

test('a table playing a mode that is switched off falls back to classic, and that is saved', () => {
  const id = reg.create({ name: 'A', modeId: 'ak47', createdBy: u1 });
  reg.setTableModes(id, ['classic', 'muflis']);
  assert.equal(reg.get(id).modeId, 'classic');
  assert.equal(db.listTables().find((t) => t.id === id).modeId, 'classic');
});

test('dealer settings reach every table; table settings only the one, and are saved', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  reg.updateDealerSettings({ dealerShiftHands: 3 });
  assert.equal(reg.get(1).settings.dealerShiftHands, 3);
  assert.equal(reg.get(id).settings.dealerShiftHands, 3);
  reg.updateTableSettings(id, { turnSeconds: 45, boot: 50 });
  assert.equal(reg.get(id).settings.turnSeconds, 45);
  assert.equal(reg.get(1).settings.turnSeconds, 30);
  assert.deepEqual(db.listTables().find((t) => t.id === id).settings, { boot: 50, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 45 });
});

test('a roster change reaches every desk', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const did = db.createDealer('Asha');
  db.setDealerImage(did, 0, 'png');
  reg.setRoster(db.listDealers());
  assert.equal(reg.get(1).desk.current.id, did);
  assert.equal(reg.get(id).desk.current.id, did);
});

test('admin close waits for the hand in play, then stands everyone and closes', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const a = reg.get(id);
  const closed = [];
  const ends = [];
  reg.on('closed', (x) => closed.push(x));
  reg.on('table:event', (x, e) => { if (e.type === 'sessionEnd') ends.push([x, e.userId]); });
  sit(a, u1);
  sit(a, u2);
  clock.advance(COUNTDOWN_MS);
  reg.requestClose(id);
  assert.equal(a.paused, 'closing');
  assert.equal(reg.get(id), a);
  a.act(turnUser(a), { type: 'pack', seq: a.hand.seq });
  assert.equal(a.phase, 'result');
  assert.equal(reg.get(id), a); // the result shows first
  clock.advance(RESULT_MS);
  assert.equal(reg.get(id), null);
  assert.deepEqual(closed, [id]);
  assert.deepEqual(ends.map(([x]) => x), [id, id]);
  assert.deepEqual(ends.map(([, u]) => u).sort(), [u1, u2].sort());
  assert.equal(db.listTables().some((t) => t.id === id), false);
  assert.throws(() => reg.requestClose(1), /The main table can't be closed/);
});

test('admin close waits for a failed save to be resumed', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const a = reg.get(id);
  reg.on('table:handEnd', () => a.setPaused('saveFailed')); // as the app does when the result won't save
  sit(a, u1);
  sit(a, u2);
  clock.advance(COUNTDOWN_MS);
  reg.requestClose(id);
  a.act(turnUser(a), { type: 'pack', seq: a.hand.seq });
  clock.advance(RESULT_MS + IDLE_CLOSE_MS * 2);
  assert.equal(reg.get(id), a);
  a.setPaused(null); // the admin's Resume, once the hand is saved
  assert.equal(reg.get(id), null);
});

test('admin close of a table already paused after a failed save waits for Resume', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const a = reg.get(id);
  sit(a, u1);
  a.setPaused('saveFailed');
  reg.requestClose(id);
  assert.equal(a.paused, 'saveFailed'); // the admin's Resume still saves the hand
  assert.equal(reg.get(id), a);
  clock.advance(IDLE_CLOSE_MS * 2);
  assert.equal(reg.get(id), a);
  a.setPaused(null); // Resume
  assert.equal(reg.get(id), null);
});

test('admin close of a table with no hand in play is immediate', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  sit(reg.get(id), u1);
  const ends = [];
  reg.on('table:event', (x, e) => { if (e.type === 'sessionEnd') ends.push(e.userId); });
  reg.requestClose(id);
  assert.equal(reg.get(id), null);
  assert.deepEqual(ends, [u1]);
});

test('re-emits each table\'s events, changes and hand ends with its id', () => {
  const id = reg.create({ name: 'A', createdBy: u1 });
  const a = reg.get(id);
  const got = [];
  reg.on('table:change', (x) => got.push(['change', x]));
  reg.on('table:handEnd', (x, r) => got.push(['handEnd', x, r.pot]));
  reg.on('table:event', (x, e) => { if (e.type === 'win') got.push(['win', x]); });
  sit(a, u1);
  sit(a, u2);
  clock.advance(COUNTDOWN_MS);
  a.act(turnUser(a), { type: 'pack', seq: a.hand.seq });
  assert.ok(got.some(([k, x]) => k === 'change' && x === id));
  assert.ok(got.some(([k, x]) => k === 'win' && x === id));
  assert.deepEqual(got.find(([k]) => k === 'handEnd'), ['handEnd', id, 20]);
});

test('restart: created tables come back with settings, mode and dealer shift', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'tp-registry-')), 't.db');
  const fdb = openDb(path);
  const owner = fdb.createUser('a', 'h', 's', 10000, false).id;
  let r = new TableRegistry({ db: fdb, clock });
  const id = r.create({ name: 'Friday', modeId: 'ak47', boot: 500, createdBy: owner });
  r.updateTableSettings(id, { turnSeconds: 45 });
  r.setTableModes(id, ['classic', 'ak47', 'muflis']);
  const t = r.get(id);
  t.modeId = 'muflis';
  t.emit('modeId', 'muflis'); // as a passed vote does
  t.desk.tip({ userId: owner, name: 'a', amount: 50 });
  r.destroy();
  fdb.close();

  const again = openDb(path);
  r = new TableRegistry({ db: again, clock });
  const back = r.get(id);
  assert.equal(r.name(id), 'Friday');
  assert.equal(back.settings.boot, 500);
  assert.equal(back.settings.turnSeconds, 45);
  assert.equal(back.modeId, 'muflis');
  assert.deepEqual(back.enabledModes, ['classic', 'muflis', 'ak47']);
  assert.equal(back.desk.shiftTips, 50);
  assert.equal(r.list().find((x) => x.id === id).createdBy, owner);
  assert.throws(() => r.create({ name: 'Again', createdBy: owner }), /You already have a table open: Friday/);
  r.destroy();
  again.close();
});

test('a saved poker table is reloaded as a poker table', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'tp-registry-')), 't.db');
  const fdb = openDb(path);
  const owner = fdb.createUser('a', 'h', 's', 10000, false).id;
  fdb.setSettings({ turnSeconds: 25 });
  let r = new TableRegistry({ db: fdb, clock });
  const id = r.create({ game: 'poker', name: 'Hold', modeId: 'joker', boot: 100, createdBy: owner });
  const bare = r.create({ game: 'poker', name: 'Bare', boot: 50, createdBy: null });
  assert.deepEqual(r.get(id).settings, { bigBlind: 100, turnSeconds: 25 });
  r.updateTableSettings(id, { turnSeconds: 45, bigBlind: 500, boot: 10, chaalLimitX: 2 });
  r.destroy();
  fdb.raw.prepare("UPDATE tables SET settings_json = '{}' WHERE id = ?").run(bare);
  fdb.close();

  const again = openDb(path);
  const row = again.listTables().find((t) => t.id === id);
  assert.deepEqual([row.game, row.modeId, row.enabledModes, row.settings], ['poker', 'holdem', [], { bigBlind: 500, turnSeconds: 45 }]);
  r = new TableRegistry({ db: again, clock });
  const back = r.get(id);
  assert.ok(back instanceof PokerTable);
  assert.equal(back.game, 'poker');
  assert.equal(back.name, 'Hold');
  assert.deepEqual(back.settings, { bigBlind: 500, turnSeconds: 45 });
  assert.deepEqual(r.get(bare).settings, { bigBlind: 10, turnSeconds: 25 }, 'missing keys fall back');
  assert.equal(r.get(1).game, 'teenpatti');
  assert.deepEqual(r.list().find((x) => x.id === id), {
    id, name: 'Hold', game: 'poker', modeId: 'holdem', modeName: "Hold'em", seated: 0, maxSeats: 9,
    smallBlind: 250, bigBlind: 500, createdBy: owner, main: false, private: false,
  });
  assert.throws(() => r.create({ name: 'Again', createdBy: owner }), /You already have a table open: Hold/);
  r.destroy();
  again.close();
});

test('unknown game is refused', () => {
  assert.throws(() => reg.create({ game: 'chess', name: 'A', createdBy: u1 }), /^Error: Unknown game$/);
  assert.throws(() => reg.create({ game: undefined, name: 'A', boot: 20, createdBy: u1 }), /boot/); // undefined: Teen Patti
  assert.throws(() => reg.create({ game: 'poker', name: 'A', boot: 20, createdBy: u1 }), /Pick a big blind of 10, 50, 100, 500 or 1000/);
  assert.deepEqual(reg.ids(), [1]);
});

test('poker tables: no dealer desk or modes; Teen Patti-only changes skip or refuse them; both games count to the cap', () => {
  db.setEnabledModes(['classic']); // poker ignores the mode lists
  const id = reg.create({ game: 'poker', name: 'Hold', modeId: 'joker', boot: 10, createdBy: u1 });
  const p = reg.get(id);
  assert.deepEqual(reg.ownModes(id), []);
  assert.equal(reg.entries.get(id).desk, null);
  const did = db.createDealer('Asha');
  db.setDealerImage(did, 0, 'png');
  reg.setRoster(db.listDealers());
  reg.setGlobalModes(['classic', 'muflis']);
  reg.updateDealerSettings({ dealerShiftHands: 3 });
  assert.deepEqual(p.settings, { bigBlind: 10, turnSeconds: 30 });
  assert.throws(() => reg.setTableModes(id, ['muflis']), /^Error: Not available at a poker table$/);
  // A hand in play at the poker table, and a side-bet at a Teen Patti one: the lookup skips poker.
  sit(p, u1);
  sit(p, u2);
  clock.advance(COUNTDOWN_MS);
  assert.equal(p.phase, 'playing');
  assert.equal(reg.sideBetTableOf(u3), null);
  // Close and destroy cope with no desk.
  reg.requestClose(id);
  p.act(turnUser(p), { type: 'fold', seq: p.hand.seq });
  clock.advance(RESULT_MS);
  assert.equal(reg.get(id), null);
  for (let i = 0; i < 9; i++) reg.create({ game: 'poker', name: `P${i}`, createdBy: null });
  for (let i = 0; i < 10; i++) reg.create({ name: `T${i}`, createdBy: null });
  assert.throws(() => reg.create({ game: 'poker', name: 'One more', createdBy: null }), /too many tables/);
});

test('a private table keeps its invite across a restart; VIP creators may hold two', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'tp-priv-')), 'tp.db');
  const fdb = openDb(path);
  const owner = fdb.createUser('a', 'h', 's', 10000, false).id;
  let r = new TableRegistry({ db: fdb, clock });
  const pub = r.create({ name: 'Open', createdBy: owner, maxOwn: 2 });
  const id = r.create({ name: 'Hideout', createdBy: owner, invite: 'abcd1234', maxOwn: 2 });
  assert.throws(() => r.create({ name: 'Third', createdBy: owner, maxOwn: 2 }), /You already have 2 tables open/);
  assert.equal(r.list().find((t) => t.id === id).private, true);
  assert.equal(r.privacyOf(pub), null);
  r.destroy();
  fdb.close();
  const again = openDb(path);
  r = new TableRegistry({ db: again, clock });
  assert.deepEqual(r.privacyOf(id), { invite: 'abcd1234', createdBy: owner });
  r.destroy();
  again.close();
});
