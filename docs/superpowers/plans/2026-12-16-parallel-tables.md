# Parallel Tables and Lobby Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run any number of Teen Patti tables in the one server, with a lobby at `/` that lists them, filters by mode, and lets any player create one.

**Architecture:** A new `TableRegistry` owns every `Table` (each with its own `DealerDesk`) and the table rules: the cap, one created table per player, idle close, shared hand numbers, which table a user is seated at. `server/app.js` keeps one socket.io connection per browser; a socket watching a table is in room `table:<id>`, a socket on the lobby is in room `lobby`, and player messages stay on `user:<id>`. The client gets a small router (`/`, `/t/<id>`, `/admin`) and a lobby view.

**Tech Stack:** Node ≥ 22.13, `node:sqlite`, socket.io 4, vanilla ES modules in the browser, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-16-parallel-tables-design.md`

## Global Constraints

- One seat at a time: a user has at most one seat that is not `leaving`, across all tables.
- Sitting elsewhere never packs a live hand. Refusal copy: `Finish or pack your hand at <table name> first`.
- Side-bets only while not seated at any table, and on at most one table's live hand at a time.
- Table name: trimmed, 1–24 characters. Error copy: `Table name must be 1–24 characters`.
- Boot choices when creating: `10, 50, 100, 500, 1000`; default 10. Starting mode default `classic`.
- One open created table per player. Copy: `You already have a table open: <name>`.
- At most 20 open tables, the main table included. Copy: `There are too many tables open — join one of them`.
- A created table closes after 10 minutes (600 000 ms) with no seat occupied and no hand in play. The main table (id 1, named `Main table`) never closes.
- Admin-only for every `admin:*` event, as today. The admin runs every table; creators get no powers.
- A closed or unknown table link lands on the lobby with the toast `That table has closed`.
- Away alert copy: `Your turn at <table name>` and `<name> wants a side-show at <table name>`.
- Lobby list pushed at most about once a second.
- Copy style: plain words, en dashes as today, no new jargon.

## Review Focus

- **Two browser tabs for one player, each watching a different table.** Each tab gets only its own table's state; sitting in one tab while seated via the other follows the move rule. Test in Task 4.
- **Moving tables after packing, before the hand ends.** The player sits at B with A's seat chips; A's hand still saves its deltas; the saved balance ends up equal to B's seat chips. Test in Task 4.
- **A created table closes while people watch it.** Watchers get `tableClosed` and land on the lobby; a seated player's chips are already saved because the table only closes when empty. Test in Task 5.
- **Admin closes a table with a hand in play.** The hand finishes, players are stood up with their session summaries, then it closes. Test in Task 6.
- **Restart with created tables open.** They come back with their settings, mode and dealer shift; closed ones don't. Test in Task 2.

---

## File structure

- Create `server/game/registry.js`: `TableRegistry` (table rules, no sockets).
- Modify `server/db.js`: `tables` table, `hands.table_id`, migration, table CRUD.
- Modify `server/game/table.js`: optional `nextHandNumber` hook, `seatedUserIds()`.
- Modify `server/app.js`: rooms, routing of handlers to tables, lobby, admin per table, away alerts, routes.
- Create `public/js/route.js`: `parseRoute(pathname)` (pure).
- Create `public/js/lobby-list.js`: `filterTables`, `lobbyFilters` (pure).
- Create `public/js/lobby.js`: lobby view and create form.
- Modify `public/js/app.js`, `public/js/table-view.js`, `public/js/admin.js`, `public/index.html`, `public/css/ui.css`.
- Modify `test/server-helpers.js`: sockets open table 1 by default.
- Tests: `test/db-tables.test.js`, `test/registry.test.js`, `test/tables-server.test.js`, `test/lobby-server.test.js`, `test/admin-tables.test.js`, `test/away.test.js`, `test/route.test.js`, `test/lobby-list.test.js`.
- Modify `README.md`.

---

### Task 1: Database — tables, hand table ids, migration

**Files:**
- Modify: `server/db.js`
- Test: `test/db-tables.test.js`

**Interfaces:**
- Produces (on the object `openDb` returns):
  - `listTables() → TableRow[]`: open tables (`closed_at IS NULL`), ordered by id.
  - `createTable({ name, createdBy, settings, modeId, enabledModes }) → TableRow`
  - `updateTable(id, { settings?, modeId?, enabledModes?, dealerShift? }) → void`: only the given keys change.
  - `closeTable(id) → void`: sets `closed_at`.
  - `applyHandResult(result, tableId = 1)`: as today, plus writes `hands.table_id`.
  - `TableRow = { id, name, game: 'teenpatti', createdBy: number|null, createdAt, settings: { boot, chaalLimitX, potLimitX, turnSeconds }, modeId, enabledModes: string[], dealerShift: object|null }`
  - Exported constant `MAIN_TABLE_ID = 1`.
- `getSettings`/`setSettings`, `getEnabledModes`/`setEnabledModes` keep their meaning: the global defaults and the global mode list. `getTableMode`, `setTableMode`, `getDealerShift`, `setDealerShift` are only read by the migration afterwards; leave them in place.

- [ ] **Step 1: Write the failing tests** in `test/db-tables.test.js`

```js
test('a fresh database has the main table, from the global settings', () => {
  const db = openDb(':memory:');
  const [main] = db.listTables();
  assert.equal(main.id, 1);
  assert.equal(main.name, 'Main table');
  assert.equal(main.createdBy, null);
  assert.deepEqual(main.settings, { boot: 10, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30 });
  assert.equal(main.modeId, 'classic');
  assert.deepEqual(main.enabledModes, ['classic', 'muflis', 'ak47', 'joker']);
});

test('migration: an existing database keeps its settings, mode, modes, dealer shift and hands', () => {
  // open a file db, write boot 50 / mode 'muflis' / enabledModes ['classic','muflis'] / dealerShift {currentId:3}
  // and one hand via the old settings keys, then DROP TABLE tables and drop hands.table_id
  // (rebuild hands without the column) to fake today's schema; close; reopen.
  const [main] = again.listTables();
  assert.equal(main.settings.boot, 50);
  assert.equal(main.modeId, 'muflis');
  assert.deepEqual(main.enabledModes, ['classic', 'muflis']);
  assert.deepEqual(main.dealerShift, { currentId: 3 });
  assert.equal(again.raw.prepare('SELECT table_id FROM hands').get().table_id, 1);
});

test('created tables survive a reopen; closed ones do not come back', () => {
  const t = db.createTable({ name: 'Friday', createdBy: 2, settings: { boot: 100, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30 }, modeId: 'ak47', enabledModes: ['classic', 'ak47'] });
  const u = db.createTable({ name: 'Gone', createdBy: 3, settings: t.settings, modeId: 'classic', enabledModes: ['classic'] });
  db.closeTable(u.id);
  db.updateTable(t.id, { modeId: 'classic', dealerShift: { currentId: 'riya' } });
  // reopen the file
  assert.deepEqual(again.listTables().map((x) => [x.id, x.name, x.modeId]), [[1, 'Main table', 'classic'], [t.id, 'Friday', 'classic']]);
  assert.deepEqual(again.listTables()[1].dealerShift, { currentId: 'riya' });
});

test('a hand is saved against its table', () => {
  const t = db.createTable({ /* … */ });
  db.applyHandResult({ pot: 20, winnerIds: [a.id], summary: {}, deltas: { [a.id]: 10, [b.id]: -10 }, stats: {} }, t.id);
  assert.equal(db.raw.prepare('SELECT table_id FROM hands').get().table_id, t.id);
});
```

- [ ] **Step 2: Run `node --test test/db-tables.test.js`.** Expected: FAIL, `db.listTables is not a function`.

- [ ] **Step 3: Implement in `server/db.js`.**
  - Schema: `CREATE TABLE IF NOT EXISTS tables (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, game TEXT NOT NULL DEFAULT 'teenpatti', created_by INTEGER REFERENCES users(id), created_at INTEGER NOT NULL, closed_at INTEGER, settings_json TEXT NOT NULL, mode TEXT NOT NULL, enabled_modes_json TEXT NOT NULL, dealer_shift_json TEXT)`.
  - Migration runs in `openDb` after `SCHEMA`, inside one `tx`: if `PRAGMA table_info(hands)` lacks `table_id`, `ALTER TABLE hands ADD COLUMN table_id INTEGER NOT NULL DEFAULT 1`. If `tables` has no row with id 1, insert it from `getSettings()` (the four table keys), `getTableMode()`, `getEnabledModes()`, `getDealerShift()`.
  - Unreadable JSON in a row falls back like `getEnabledModes` does today: modes → all four, shift → null.

- [ ] **Step 4: Run `npm test`.** Expected: all pass (existing tests untouched).

- [ ] **Step 5: Commit** `feat(db): tables, hand table ids, migration of the main table`

---

### Task 2: TableRegistry

**Files:**
- Create: `server/game/registry.js`
- Modify: `server/game/table.js` (constructor option `nextHandNumber`; method `seatedUserIds()`)
- Test: `test/registry.test.js`

**Interfaces:**
- Consumes: Task 1's db functions; `Table`, `DealerDesk`, `modeById`.
- Produces:
  - `new Table({ …, nextHandNumber })`: when given, `_startHand` sets `this.handNumber = nextHandNumber()` instead of `+= 1`.
  - `table.seatedUserIds() → number[]`: users with a seat, `leaving` included.
  - `export const BOOTS = [10, 50, 100, 500, 1000]`, `MAX_TABLES = 20`, `IDLE_CLOSE_MS = 600_000`, `NAME_MAX = 24`.
  - `class TableRegistry extends EventEmitter`
    - `constructor({ db, clock = realClock, timing, random })`: loads every open row: one `Table` + one `DealerDesk` (roster `db.listDealers()`, state `row.dealerShift`, settings from `db.getSettings()`), enabled modes = row's list ∩ `db.getEnabledModes()`. Hand counter starts at `db.maxHandId()`.
    - `get(id) → Table | null`; `name(id) → string`; `ids() → number[]`
    - `list() → LobbyRow[]` where `LobbyRow = { id, name, game: 'teenpatti', modeId, modeName, seated, maxSeats: 10, boot, createdBy, main: boolean }`. `seated` counts seats that are not `leaving`; `modeId` is `table.modeId` (the next deal's mode).
    - `create({ name, modeId = 'classic', boot = 10, createdBy }) → number`: validates per Global Constraints and that `modeId` is in the global list (`createdBy: null` skips the one-per-player rule; tests and the migration use it); copies `chaalLimitX, potLimitX, turnSeconds` from `db.getSettings()`.
    - `seatedTableOf(userId) → Table | null`: the table where the user's seat is not `leaving`.
    - `tableIdOf(table) → number`
    - `sideBetTableOf(userId) → Table | null`: a table whose live hand has a side-bet by the user.
    - `requestClose(id)`: throws `The main table can't be closed` for id 1. Pauses the table with reason `'closing'`; once no hand is in play, stands every seated user and closes.
    - `setGlobalModes(ids)`: `db.setEnabledModes`, then each table's `setEnabledModes(own ∩ global)`.
    - `setTableModes(id, ids)`: stores the table's own list, applies `own ∩ global`.
    - `setRoster(roster)`: every desk, with that table's `handInPlay()`.
    - `updateDealerSettings(partial)`: every table's `updateSettings(partial)` (dealer keys only).
    - `updateTableSettings(id, partial)`: `table.updateSettings`, persists the four table keys.
    - `destroy()`: clears the idle timer, destroys every table.
    - Events: `'created' (id)`, `'closed' (id)`, `'changed' ()` (any table's `change`, create or close; feeds the lobby), and re-emitted per table: `'table:event' (id, e)`, `'table:change' (id)`, `'table:handEnd' (id, r)`.
  - Persistence: a table's `modeId` event → `db.updateTable(id, { modeId })`; desk `state` → `db.updateTable(id, { dealerShift: desk.snapshot() })`.
  - Idle close: on each table `change`, a table with no seats and no hand in play records `emptySince` (cleared when someone sits). A check every 60 s (with `clock.setTimeout`, re-armed) closes created tables empty for ≥ `IDLE_CLOSE_MS`.

- [ ] **Step 1: Write the failing tests** in `test/registry.test.js` (fake clock from `test/helpers.js`, `:memory:` db with two users created)

```js
test('loads the main table and creates others with the admin defaults', () => {
  db.setSettings({ chaalLimitX: 64, turnSeconds: 20 });
  const id = reg.create({ name: '  Friday  ', modeId: 'ak47', boot: 100, createdBy: u1 });
  assert.deepEqual(reg.list().map((r) => [r.id, r.name, r.modeId, r.boot, r.main]), [[1, 'Main table', 'classic', 10, true], [id, 'Friday', 'ak47', 100, false]]);
  assert.deepEqual(reg.get(id).settings, { boot: 100, chaalLimitX: 64, potLimitX: 1024, turnSeconds: 20, dealerShiftHands: 10, dealerLevelTips: 100 });
});

test('create checks the name, boot, mode, one table per player and the cap', () => {
  assert.throws(() => reg.create({ name: ' ', createdBy: u1 }), /1–24 characters/);
  assert.throws(() => reg.create({ name: 'x'.repeat(25), createdBy: u1 }), /1–24 characters/);
  assert.throws(() => reg.create({ name: 'A', boot: 20, createdBy: u1 }), /boot/i);
  db.setEnabledModes(['classic']);
  assert.throws(() => reg.create({ name: 'A', modeId: 'joker', createdBy: u1 }), /not available/);
  reg.create({ name: 'Friday', createdBy: u1 });
  assert.throws(() => reg.create({ name: 'Again', createdBy: u1 }), /You already have a table open: Friday/);
  // users u2..u20 create 18 more → 20 open; the next one:
  assert.throws(() => reg.create({ name: 'One more', createdBy: u21 }), /too many tables open/);
});

test('hand numbers never collide across tables', () => {
  // seat two users at table 1 and two at a created table, advance past countdown
  assert.notEqual(reg.get(1).hand.number, reg.get(id).hand.number);
});

test('an empty created table closes after 10 minutes; the main table never does', () => {
  const id = reg.create({ name: 'Friday', createdBy: u1 });
  clock.advance(599_000);
  assert.ok(reg.get(id));
  clock.advance(61_000);
  assert.equal(reg.get(id), null);
  assert.ok(reg.get(1));
  assert.equal(db.listTables().some((t) => t.id === id), false);
});

test('a table with someone seated, or a hand in play, does not close', () => {
  // sit u1 at the created table; advance 20 min → still open
});

test('seatedTableOf ignores a leaving seat', () => {
  // u1, u2 seated at A, hand in play; u1 packs; A.stand(u1) → seat is leaving
  assert.equal(reg.seatedTableOf(u1), null);
});

test('global modes intersect each table; re-enabling restores a table\'s own list', () => {
  reg.setTableModes(id, ['classic', 'muflis']);
  reg.setGlobalModes(['classic']);
  assert.deepEqual(reg.get(id).enabledModes, ['classic']);
  reg.setGlobalModes(['classic', 'muflis', 'ak47']);
  assert.deepEqual(reg.get(id).enabledModes, ['classic', 'muflis']);
});

test('admin close waits for the hand in play, then stands everyone and closes', () => {
  // seat u1,u2 at A, deal; reg.requestClose(A) → A.paused === 'closing', table still there
  // finish the hand (u2 packs) and advance past the result → reg.get(A) === null, 'closed' emitted,
  // and a 'sessionEnd' table:event was emitted for u1 and u2
  assert.throws(() => reg.requestClose(1), /main table can't be closed/);
});

test('restart: created tables come back with settings, mode and dealer shift', () => {
  // file db; create; vote/set mode via reg.get(id).setEnabledModes path or table.modeId + emit;
  // reg.destroy(); new TableRegistry on the same db → same id, boot, modeId.
});
```

- [ ] **Step 2: Run `node --test test/registry.test.js`.** Expected: FAIL, cannot find module `registry.js`.

- [ ] **Step 3: Implement `server/game/registry.js`** and the two `table.js` additions per Interfaces.

- [ ] **Step 4: Run `npm test`.** Expected: all pass.

- [ ] **Step 5: Commit** `feat: table registry with idle close, caps and shared hand numbers`

---

### Task 3: App on the registry — rooms and table routing

The app stops holding one `table`. Behaviour at the main table stays as today.

**Files:**
- Modify: `server/app.js`, `server/game/view.js` (add `tableId`, `tableName` to the view), `test/server-helpers.js`
- Test: `test/tables-server.test.js`; existing server tests keep passing

**Interfaces:**
- Consumes: `TableRegistry` (Task 2).
- Produces (socket protocol; all replies `{ ok, error? }` as today):
  - `table:open { tableId } → { ok }`: leaves `lobby` and any previous `table:<id>` room, joins `table:<tableId>`, stores `socket.data.tableId`, then emits `state` for that table. Unknown/closed id → `{ ok: false, error: 'That table has closed' }`.
  - `lobby:open {} → { ok, tables: LobbyRow[] }`: leaves its table room, joins `lobby`, `socket.data.tableId = null`.
  - `state` now goes only to sockets watching that table, built per socket's user with `buildView(table, userId)`; the view carries `tableId` and `tableName`.
  - `event`s from a table go to `table:<id>`. `sessionEnd` goes to `user:<e.userId>` plus the room except that user (`io.to(room).except(\`user:${e.userId}\`)`).
  - Handler targets: `sit`, `sideBet` → the watched table (`socket.data.tableId`; none → `Open a table first`). `stand`, `sitOut`, `act`, `friendlyShow`, `friendlyReply`, `mode:propose`, `mode:vote`, `react`, `dealer:tip` → `registry.seatedTableOf(id)` (none → `You are not seated`). Reactions go to that table's room, not `io.emit` as today.
  - `me` gains `tableId` (the seated table's id or `null`); `liveChips` reads that table's seat.
  - Save failures: `pendingSaves: Map<tableId, result>`; `handEnd` saves with `db.applyHandResult(r, tableId)`; failure pauses only that table.
  - Disconnect: `setConnected(id, false)` on every table where the user has a seat.
  - `drain` pauses every table with `'restarting'` and resolves when none is `playing` (or after `maxMs`, `cancelled: true`).
  - The returned app object keeps `table` as a getter for `registry.get(1)` and adds `tables` (the registry).
- `test/server-helpers.js`: `sock(token, { open = 1 } = {})` emits `table:open { tableId: open }` after connecting unless `open` is `null`, and resolves once acked.

- [ ] **Step 1: Write the failing tests** in `test/tables-server.test.js`

```js
test('a socket only gets the state and events of the table it watches', async () => {
  const { users, app } = await start();
  const [a, b, c, d] = await users('Ana', 'Ben', 'Cy', 'Di');
  const t2 = app.tables.create({ name: 'Two', createdBy: null }); // no creator: the test owns it
  for (const s of [c, d]) assert.equal((await call(s, 'table:open', { tableId: t2 })).ok, true);
  await seatAndDeal([a, b]);              // table 1
  assert.equal(c.latest.tableId, t2);
  assert.ok(c.states.every((st) => st.tableId === t2));
  assert.equal(c.events.some((e) => e.type === 'handStart'), false);
  assert.ok(a.events.some((e) => e.type === 'handStart'));
});

test('a seated player\'s cards never reach another table\'s watchers', async () => {
  // a, b play at table 1; c watches t2; JSON.stringify(c.states) has no card of a's or b's hand
});

test('actions go to the table you are seated at, even while watching another', async () => {
  // a, b seated and dealt at 1; a opens t2; a's 'act' (pack) still packs at table 1
});

test('unknown table → That table has closed', async () => {
  assert.deepEqual(await call(a, 'table:open', { tableId: 999 }), { ok: false, error: 'That table has closed' });
});

test('a failed save pauses only its table', async () => {
  // make db.applyHandResult throw for table t2 only (wrap it); finish a hand at t2 and at 1
  // → app.tables.get(t2).paused === 'saveFailed', app.table.paused === null
});

test('drain waits for hands at every table', async () => {
  // hands in play at 1 and t2; app.drain({ maxMs: 2000 }) resolves { cancelled: false } only after both end
});
```

- [ ] **Step 2: Run `node --test test/tables-server.test.js`.** Expected: FAIL, `app.tables` undefined.

- [ ] **Step 3: Implement in `server/app.js`, `server/game/view.js`, `test/server-helpers.js`** per Interfaces. Per-table `change` → a microtask-batched broadcast per table id (same batching as today's `broadcastState`, keyed by table), emitting to each socket in `table:<id>` (`io.in(room).fetchSockets()` is async; instead keep `watchers: Map<tableId, Set<socket>>` updated in `table:open`/`lobby:open`/`disconnect`). `me` for every online user is still sent after a change at the table they're seated at.

- [ ] **Step 4: Run `npm test`.** Expected: all pass, existing server tests included.

- [ ] **Step 5: Commit** `feat: tables as socket rooms, handlers routed to the right table`

---

### Task 4: One seat at a time

**Files:**
- Modify: `server/app.js` (`sit`, `sideBet`)
- Test: `test/tables-server.test.js`

**Interfaces:**
- Consumes: `registry.seatedTableOf`, `registry.sideBetTableOf`, `pendingSaves` (Task 3).
- `sit { seat }` at watched table B:
  1. B is already the seated table → the existing `You are already seated`.
  2. Any pending save involving the user → today's paused message.
  3. `registry.sideBetTableOf(id)` is a table other than B → `You have a side-bet at <name> — sit down once it ends`.
  4. Seated at A: `A.inLiveHand(id)` → `Finish or pack your hand at <A name> first`. Otherwise chips = A's seat chips; `B.sit(...)` first (it throws without side effects), then `A.stand(id)`.
  5. Not seated: chips = saved balance, as today.
- `sideBet`: seated anywhere → `Only people watching can place side-bets` (the table's existing copy); `sideBetTableOf(id)` is another table → `You already have a side-bet at <name>`.

- [ ] **Step 1: Write the failing tests**

```js
test('moving between hands carries your chips and leaves the old seat', async () => {
  // a sits at 1 (alone, no hand); a opens t2, sits
  assert.equal(app.table.seatOf(aId), null);
  assert.equal(app.tables.get(t2).seats[0].chips, 10000);
  assert.equal(a.me.tableId, t2);
});

test('moving mid-hand is refused and the hand is untouched', async () => {
  // a, b dealt at 1; a opens t2; sit → { ok:false, error: 'Finish or pack your hand at Main table first' }
  assert.equal(app.table.hand.players[0].packed, false);
});

test('after packing, you move with your seat chips and the old hand still saves', async () => {
  // a, b, c dealt at 1 (3 players so the hand goes on); a packs; a opens t2 and sits
  const seatChips = app.tables.get(t2).seats[0].chips;
  assert.equal(seatChips, 10000 - 10);           // boot already taken
  // b packs → hand ends at 1 → saved
  await until(() => app.db.getUser(aId).chips === seatChips);
});

test('two tabs for one player: the move rule holds across them', async () => {
  // a1 and a2 are two sockets for Ana; a1 watches 1 and sits; a2 watches t2; a2 sit → moves (no hand) and a1's state shows the seat empty
});

test('side-bets: not while seated anywhere, and one table at a time', async () => {
  // b, c dealt at 1; d dealt with e at t2; a (unseated) side-bets at 1 → ok; a opens t2, side-bets → 'You already have a side-bet at Main table'
  // a sits at t2 while the bet at 1 is live → 'You have a side-bet at Main table — sit down once it ends'
});

test('the session summary reaches a player who moved', async () => {
  // a sits at 1, no hand; a opens t2 and sits → a gets a sessionEnd event for its stay at table 1
});
```

- [ ] **Step 2: Run them.** Expected: FAIL (moving says `You are already seated` / succeeds mid-hand).
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit** `feat: one seat at a time across tables`

---

### Task 5: Lobby and creating tables (server)

**Files:**
- Modify: `server/app.js`
- Test: `test/lobby-server.test.js`

**Interfaces:**
- Consumes: `registry.list`, `registry.create`, registry `'changed'`/`'closed'` (Task 2).
- Produces:
  - `table:create { name, modeId, boot } → { ok, tableId }`, `createdBy` = the socket's user.
  - `lobby` event to room `lobby`: `LobbyRow[]`, sent after registry `'changed'`, at most once per 1000 ms, and only when the JSON differs from the last one sent.
  - On registry `'closed' (id)`: `tableClosed { tableId }` to `table:<id>`, then those sockets leave the room (`socket.data.tableId = null`).
  - `serveStatic` serves `index.html` for `/^\/t\/\d+$/`.

- [ ] **Step 1: Write the failing tests**

```js
test('create a table and it shows in everyone\'s lobby', async () => {
  const [a, b] = await users('Ana', 'Ben');
  await call(b, 'lobby:open', {});
  const r = await call(a, 'table:create', { name: 'Friday', modeId: 'muflis', boot: 50 });
  assert.equal(r.ok, true);
  const rows = await until(() => b.lobbyRows?.find((t) => t.id === r.tableId)); // helper records 'lobby' events
  assert.deepEqual([rows.name, rows.modeId, rows.boot, rows.seated], ['Friday', 'muflis', 50, 0]);
});

test('lobby updates are throttled to about once a second', async () => {
  // b in lobby; a sits/stands 5 times at table 1 within 200 ms → b gets at most 2 'lobby' events in that second
});

test('watchers of a closed table are told', async () => {
  // fake: app.tables.requestClose(t) with nobody seated → watcher c gets tableClosed { tableId: t }
});

test('GET /t/5 serves the app page', async () => {
  const r = await fetch(`${base}/t/5`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /<!DOCTYPE html>/i);
});
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces; `server-helpers.js` sockets also record `s.lobbyRows` from `lobby` events.
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit** `feat: lobby list and table creation`

---

### Task 6: Admin per table

**Files:**
- Modify: `server/app.js`
- Test: `test/admin-tables.test.js`; update `test/admin.test.js`, `test/modes-server.test.js` and dealer server tests where they call changed events

**Interfaces:**
- Consumes: registry (Task 2).
- Produces (all `requireAdmin`):
  - `admin:users { tableId = 1 }` → as today, plus `tables: LobbyRow[]`, `defaults: { chaalLimitX, potLimitX, turnSeconds }`, `table: { id, settings, paused }`, `modes` = for the picked table `{ id, name, global: bool, enabled: bool }`; each user gains `tableId` (seated table or null) instead of only `seated`.
  - `admin:tableSettings { tableId, boot?, chaalLimitX?, potLimitX?, turnSeconds? } → { settings }`; ranges from `SETTING_RANGES`.
  - `admin:settings` (global): `startingChips, dealerShiftHands, dealerLevelTips` and the defaults `chaalLimitX, potLimitX, turnSeconds`. Dealer keys go to every table via `registry.updateDealerSettings`. `boot` is no longer accepted here.
  - `admin:modes { enabled }` → global list (`registry.setGlobalModes`); `admin:tableModes { tableId, enabled }` → `registry.setTableModes`.
  - `admin:resume { tableId }`, `admin:closeTable { tableId }` (→ `registry.requestClose`).
  - `admin:dealers { tableId = 1 }` and `admin:dealer { …, tableId = 1 }`: shift info and `pickNext`/`changeNow` use that table's desk; roster changes go to `registry.setRoster`.
  - `admin:kick`, `admin:addChips`: the user's seated table.

- [ ] **Step 1: Write the failing tests**

```js
test('settings apply to the picked table only', async () => {
  await call(admin, 'admin:tableSettings', { tableId: t2, boot: 50 });
  assert.equal(app.tables.get(t2).settings.boot, 50);
  assert.equal(app.table.settings.boot, 10);
});

test('new-table defaults are separate and only affect new tables', async () => {
  await call(admin, 'admin:settings', { turnSeconds: 45 });
  assert.equal(app.tables.get(t2).settings.turnSeconds, 30);
  const t3 = (await call(other, 'table:create', { name: 'New' })).tableId;
  assert.equal(app.tables.get(t3).settings.turnSeconds, 45);
});

test('global and per-table modes', async () => {
  await call(admin, 'admin:tableModes', { tableId: t2, enabled: ['classic', 'muflis'] });
  await call(admin, 'admin:modes', { enabled: ['ak47'] });
  assert.deepEqual(app.tables.get(t2).enabledModes, ['classic']);
});

test('admin closes a table with a hand in play: it ends, players stand, then it closes', async () => {
  // dealt at t2; admin:closeTable → still open; finish the hand → tableClosed; both players have sessionEnd; db chips equal their seat chips
});

test('the main table cannot be closed; non-admins cannot close', async () => {
  assert.match((await call(admin, 'admin:closeTable', { tableId: 1 })).error, /main table/);
  assert.equal((await call(other, 'admin:closeTable', { tableId: t2 })).ok, false);
});

test('the player list shows which table each player sits at', async () => {
  // other sits at t2 → admin:users row for other has tableId t2
});
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces; update the existing admin/modes/dealer server tests to the new payloads (main table = `tableId` 1 default, so most stay as they are).
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit** `feat: admin runs every table`

---

### Task 7: Away alerts (server)

**Files:**
- Modify: `server/app.js`
- Test: `test/away.test.js`

**Interfaces:**
- Produces:
  - After each table `change` (batched with its state broadcast), compute that table's prompts: hand in play with a side-show → `{ [toUserId]: { kind: 'sideshow', fromName, endsIn } }`; otherwise the turn seat's user → `{ kind: 'turn', endsIn }`.
  - Compare with the table's previous prompts. New or changed: `away { tableId, tableName, kind, fromName?, endsIn }` to `user:<id>`. Gone: `away:clear { tableId }` to `user:<id>`.
  - Sent whatever the user is watching; the client decides whether to show it (Task 8).

- [ ] **Step 1: Write the failing tests**

```js
test('your turn at a table you are not watching sends an away alert, cleared when the turn ends', async () => {
  // a, b dealt at 1; a opens lobby; when it's a's turn, a receives away { tableId: 1, tableName: 'Main table', kind: 'turn' }
  // b's turn instead → a receives away:clear { tableId: 1 }
});

test('a side-show request aimed at you sends an away alert', async () => {
  // 3 players seen at 1; target opens the lobby; requester asks → target gets away { kind: 'sideshow', fromName }
});
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit** `feat: away alerts for your turn and side-show requests`

---

### Task 8: Client — router, lobby, create form, Tables button, away banner

**Files:**
- Create: `public/js/route.js`, `public/js/lobby-list.js`, `public/js/lobby.js`
- Modify: `public/js/app.js`, `public/js/table-view.js`, `public/index.html`, `public/css/ui.css`
- Test: `test/route.test.js`, `test/lobby-list.test.js`

**Interfaces:**
- Consumes: the socket protocol of Tasks 3–7.
- Produces:
  - `parseRoute(pathname) → { view: 'lobby' } | { view: 'table', tableId: number } | { view: 'admin' }`: `/t/<digits>` → table; `/admin` → admin; anything else → lobby.
  - `lobbyFilters(globalModes: {id,name}[]) → { id: 'all'|modeId, label }[]`: `All` first, then each mode.
  - `filterTables(rows: LobbyRow[], filter) → LobbyRow[]`: `'all'` → all; else rows whose `modeId === filter`. Order: the main table first, then by id.
  - `createLobby({ send, onOpenTable(id), getMe })` in `lobby.js` → `{ show(rows), hide(), update(rows) }`: renders §6's list (name, `Teen Patti · <mode>`, `seated/10`, `boot <n>`, a ● marker on `me.tableId`), the filter (stored in `localStorage` `tp-lobby-filter`) and the "Create table" form (§7 fields; boot select from `10, 50, 100, 500, 1000`; mode select from the global modes). On success it calls `onOpenTable(tableId)`.
  - `app.js`: after login, route from `location.pathname`: lobby → `lobby:open`; table → `table:open`, on error toast `That table has closed` and go to the lobby (`history.replaceState`); admin → lobby, then open the admin panel. Navigation uses `history.pushState`; `popstate` re-routes. On reconnect, re-send the current route's open. `tableClosed` for the open table → toast `That table has closed`, go to the lobby.
  - Header: a "Tables" button (`#btn-tables`) in the game view goes to the lobby; the header shows `tableName`.
  - Away banner (`#away-banner`): shows the latest `away` whose `tableId` isn't the table on screen. Copy `Your turn at <table name>` / `<fromName> wants a side-show at <table name>`, with a button `Go` that opens that table. `away:clear` for that table hides it.
  - The game view's sit/side-bet/action code is unchanged; it renders whatever `state` arrives. `table-view.js` adds the paused copy for `'closing'`: `This table is closing`.

- [ ] **Step 1: Write the failing tests**

```js
test('parseRoute', () => {
  assert.deepEqual(parseRoute('/'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/t/12'), { view: 'table', tableId: 12 });
  assert.deepEqual(parseRoute('/t/abc'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/admin'), { view: 'admin' });
});

test('filterTables: all, by mode, main table first', () => {
  const rows = [{ id: 3, modeId: 'ak47', main: false }, { id: 1, modeId: 'classic', main: true }, { id: 2, modeId: 'ak47', main: false }];
  assert.deepEqual(filterTables(rows, 'all').map((r) => r.id), [1, 2, 3]);
  assert.deepEqual(filterTables(rows, 'ak47').map((r) => r.id), [2, 3]);
  assert.deepEqual(filterTables(rows, 'joker'), []);
});

test('lobbyFilters puts All first', () => {
  assert.deepEqual(lobbyFilters([{ id: 'classic', name: 'Classic' }]).map((f) => f.label), ['All', 'Classic']);
});
```

- [ ] **Step 2: Run them.** Expected: FAIL, modules missing.
- [ ] **Step 3: Implement** the pure modules, then `lobby.js`, the `index.html` sections (`#lobby-view`, create form dialog, `#btn-tables`, `#away-banner`) and `app.js` routing. Lobby styles reuse the existing card/button classes; phones get a single column. The lobby needs the global mode list: add `modes: { id, name }[]` (global, enabled) to the `lobby:open` reply.
- [ ] **Step 4: Run `npm test`, then `npm start` and check by hand in two browser windows:** log in → lobby at `/`; create a table → lands on `/t/<id>`; reload keeps it; back button returns to the lobby; filter narrows rows; seat at one table, open the lobby, and get the "Your turn" banner with a working Go button; open `/t/999` → lobby with the toast.
- [ ] **Step 5: Commit** `feat: lobby, table links and away alerts in the browser`

---

### Task 9: Client — admin table picker, defaults, close, modes; README

**Files:**
- Modify: `public/js/admin.js`, `public/index.html`, `README.md`

**Interfaces:**
- Consumes: Task 6's admin events.
- Produces in the admin panel:
  - A table picker (select of `tables`) at the top; switching re-fetches `admin:users { tableId }` and `admin:dealers { tableId }`.
  - The settings form for the picked table (boot, chaal limit ×, pot limit ×, turn seconds) → `admin:tableSettings`.
  - A "New table defaults" section (chaal limit ×, pot limit ×, turn seconds) plus the global settings (starting chips, dealer shift, level tips) → `admin:settings`.
  - Two mode checklists: "Modes on offer" (global → `admin:modes`) and "Modes at this table" (→ `admin:tableModes`; a mode off globally shows disabled).
  - Resume (when the picked table is `saveFailed`) and "Close table" (hidden for the main table) → `admin:closeTable`.
  - The player list shows the table name each player sits at.
- README: the lobby, creating tables (limits, idle close), one seat at a time, away alerts, admin per table.

- [ ] **Step 1: Implement** per Interfaces.
- [ ] **Step 2: Run `npm test`, then check by hand:** pick a created table, change its boot, close it while a hand is in play and watch it end then close; change a default and see only new tables get it.
- [ ] **Step 3: Commit** `feat: admin table picker; docs: README for tables`
