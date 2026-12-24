# Owner Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A near-real-time owner dashboard at `/admin`: live row, floor, growth, chip economy, popular, online history and a watchlist with actions.

**Architecture:** Server-side modules under `server/dashboard/` compute a live snapshot from memory (registry, `online` map) and a trends snapshot from SQLite; `server/app.js` pushes them over Socket.IO to admins in room `dash` (2 s / 60 s, only while watched). A 5-minute job writes online samples and runs the two ledger alert checks regardless. The client gets a new dashboard view in the existing no-build browser app.

**Tech Stack:** Node ≥ 22.13 (`node:sqlite`, `node:test`), Socket.IO 4, plain browser JS, inline SVG sparklines.

**Spec:** `docs/superpowers/specs/2026-12-24-owner-dashboard-design.md`

## Global Constraints

- No new dependencies; no build step; no chart library.
- Live tick (2 s): no SQL. Trends (60 s): only while room `dash` has a member. Sample + `chipFlow` + `newAccountDump` checks: every 5 min, always.
- Online samples kept 30 days. Days are server-local calendar days (`TZ` env).
- Admin-only on the server: every `admin:dash:*` event refused with "Admins only" for non-admins; non-admins never receive `admin:dash:*`.
- Floor rows never carry cards.
- Alert thresholds (constants in `server/dashboard/alerts.js`): `chipFlow` X = 20,000 over N = 5 hands in 24 h; `bigWin` pot ≥ 50,000; `signInBurst` ≥ 50 refused sign-ins in 10 min; `newAccountDump` ≥ 90 % of starting chips lost in the first 24 h, ≥ 80 % of it to one player, accounts up to 48 h old. `bigWin`/`signInBurst` clear 1 h after firing. At most 20 alerts listed, newest first.
- Each task ends with `npm test` fully green.

## Review Focus

1. Empty game (no hands, no samples, no users besides the admin) → every panel renders zeros/"—", no NaN, no division by zero (returning %, circulation change %). (Task 1, Task 5)
2. A table closes or is created between two live ticks → the floor simply changes; no stale row, no crash. (Task 3)
3. An admin is demoted while watching → they stop receiving `admin:dash:*` at once. (Task 4)
4. Poker table mid-hand → floor pot is the sum of chips put in this hand; Teen Patti → `hand.pot`; between hands → 0. (Task 3)
5. Server restart → `peakToday` and `handsLastHour` are seeded from today's samples and the `hands` table, not reset to 0. (Task 3)

---

### Task 1: Online samples and trends queries

**Files:**
- Create: `server/dashboard/stats.js`
- Modify: `server/db.js` (schema: `online_samples`; indexes `hands(ended_at)`, `users(created_at)`)
- Test: `test/dash-stats.test.js`

**Interfaces:**
- Produces:
  - `recordSample(db, { online, seated, tables }, now: number) -> void` — insert at `now`; delete rows with `at < now - 30 days`.
  - `startOfDay(t: number) -> number` — local midnight of `t` (uses `Date#setHours(0,0,0,0)`).
  - `samplesSince(db, since) -> Array<{at, online, seated, tables}>` (ascending).
  - `computeTrends(db, now) -> { growth: { signupsToday, signups7d, active7d: number[7] (oldest→today), returningPct: number|null }, online7d: Array<{at, online}>, busiestHours: { startHour, endHour } | null, economy: { created, removed, circulation, changePct: number|null }, popular: { byMode: Array<{ mode, name, share }>, topWinners: Array<{ id, username, net }> } }`
  - Definitions exactly as spec §Trends: active = distinct users with a `hand`/`sidebet` ledger row that day; returning = today's active who were active on an earlier day ÷ today's active (null when none active); created = Σ positive `signup` + `refill` + `admin_add`; removed = −Σ `tip` + `deleted`; circulation = Σ `chips` where `deleted_at IS NULL`; changePct = (created − removed) ÷ (circulation − created + removed) × 100, null when the denominator ≤ 0; byMode from today's `hands.summary_json` `$.mode` (`poker` → name "Poker", else `modeById(mode).name`), shares sum to 100; topWinners = top 5 by Σ `hand` + `sidebet` today, banned and deleted excluded, net > 0 only; busiestHours = the 2-hour window (start hour 0–22) with the highest mean online over the last 7 days' samples, null without samples.

- [ ] **Step 1: Write failing tests** in `test/dash-stats.test.js` with `openDb(':memory:', { now })` and seeded rows (use `createGoogleUser`, `addChips`, `applyHandResult`, `refill`, `setBanned`, `deleteAccount`):
  - `recordSample prunes rows older than 30 days`.
  - `empty game: zeros and nulls, no NaN` (only one user) → `signupsToday 1`, `active7d` all 0, `returningPct null`, `changePct` finite or null, `byMode []`, `topWinners []`, `busiestHours null`.
  - `signups and active players per day` (users created on two days; hands on three days → `active7d` counts per day).
  - `returning share` (A active yesterday and today, B only today → 50).
  - `economy: created, removed, circulation` (signup 10000 ×2, refill, admin_add 500, tip 50, a deleted account) — exact numbers.
  - `popular by mode and top winners exclude banned and deleted`.
  - `busiest 2-hour window from samples`.
- [ ] **Step 2: Run** `node --test test/dash-stats.test.js` → FAIL (module missing).
- [ ] **Step 3: Implement** `server/dashboard/stats.js` and the schema/indexes in `db.js` (migration block, `IF NOT EXISTS`).
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(dashboard): online samples and trends queries`.

### Task 2: Watchlist alerts

**Files:**
- Create: `server/dashboard/alerts.js`
- Test: `test/dash-alerts.test.js`

**Interfaces:**
- Produces:
  - Constants: `CHIP_FLOW_MIN = 20000`, `CHIP_FLOW_HANDS = 5`, `BIG_WIN_POT = 50000`, `SIGNIN_BURST = 50`, `SIGNIN_WINDOW_MS = 600000`, `DUMP_SHARE = 0.9`, `DUMP_TO_ONE = 0.8`, `FIRE_TTL_MS = 3600000`, `MAX_LISTED = 20`.
  - `createWatchlist({ now = Date.now }) -> { upsert(alert: { kind, subject, text, tableId?, userIds?, ttlMs? }), clear(kind, subject), replaceKind(kind, alerts[]) /* set of currently-true alerts of a kind: upsert those, clear the rest */, dismiss(id), list() -> Array<{ id, kind, at, text, tableId?, userIds? }>, dropUser(userId) /* remove alerts that name only this user (after a ban) */ }`. `id` = `${kind}:${subject}`. `upsert` of an existing id updates text/at and keeps `dismissed`. A dismissed alert is hidden from `list()` until `clear` removes it; a later `upsert` after a clear is a fresh, undismissed alert. `list()` drops alerts past their `ttlMs`, hides dismissed, sorts newest first, caps at `MAX_LISTED`.
  - `findChipFlows(db, now) -> Array<{ loserId, winnerId, loserName, winnerName, hands, amount }>` — last 24 h of `hand` ledger rows; in each hand, each loser's loss split among that hand's winners by their share of winnings; pairs with `hands >= 5 && amount >= 20000`.
  - `findNewAccountDumps(db, now) -> Array<{ userId, name, lost, toId, toName }>` — accounts created within 48 h; over their first 24 h, lost ≥ 90 % of their `signup` amount (net `hand` + `sidebet`), with ≥ 80 % of that loss going to one player (same split rule).
  - `createBurstCounter({ now }) -> { hit(), count() }` — refused sign-ins in the last 10 min.

- [ ] **Step 1: Write failing tests:**
  - `upsert dedupes by kind+subject and updates text`.
  - `dismiss hides until cleared; re-firing after a clear shows again; growing while dismissed stays hidden`.
  - `ttl alerts expire after an hour`; `list caps at 20 newest first`.
  - `replaceKind clears alerts no longer true`; `dropUser removes alerts naming only that user`.
  - `chip flow fires at 5 hands and 20,000, not at 4 hands or 19,999` (seed with `applyHandResult` between two Google users).
  - `chip flow splits a loss between two winners` (one hand, two winners 60/40 → amounts split 60/40).
  - `new account dump fires for a fresh account that lost 9,500 of 10,000 mostly to one player; not for a 3-day-old account`.
  - `burst counter counts the last 10 minutes only`.
- [ ] **Step 2: Run** `node --test test/dash-alerts.test.js` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(dashboard): watchlist alerts`.

### Task 3: Live snapshot

**Files:**
- Modify: `server/game/table.js`, `server/game/poker/table.js` (add `currentPot() -> number`), `server/game/registry.js` (add `floor(now) -> rows`)
- Create: `server/dashboard/live.js`
- Test: `test/dash-live.test.js`

**Interfaces:**
- Produces:
  - `table.currentPot()`: Teen Patti → `this.hand?.pot ?? 0` while `phase === 'playing'`, else 0; poker → sum of `_contributed()` while playing, else 0.
  - `registry.floor(now) -> Array<{ id, name, game, modeName, boot?, smallBlind?, bigBlind?, seated, maxSeats, phase, handNumber, pot, paused, closesInMs, players: Array<{ userId, name }> }>` — main table first, then by `seated` desc; `closesInMs = idleSince + IDLE_CLOSE_MS - now` for a non-main table with `idleSince` set, else null; `players` from non-leaving seats.
  - `createLiveStats({ now, seed: { handEnds: number[], samplesToday: Array<{online}> } }) -> { handEnded(at), observeOnline(n), snapshot({ online, registry, maxTables, alerts }) -> { online, peakToday, tables: { open, max }, seated, handsLastHour, floor, alerts } }` — hand ring keeps the last hour; `peakToday` resets at local midnight (`startOfDay` from Task 1).

- [ ] **Step 1: Write failing tests:**
  - `currentPot`: Teen Patti mid-hand equals the boot × players then grows with a chaal; poker mid-hand equals the blinds; both 0 between hands (use `test/helpers.js` `setup()` and `test/poker-helpers.js`).
  - `floor rows: main first, seated counts, phase, hand number, pot, no cards` (assert no key named `cards` anywhere via `JSON.stringify`).
  - `closesInMs counts down for an idle created table; null for the main table`.
  - `a table closed between ticks disappears from the floor`.
  - `peakToday keeps the max, resets after local midnight, and is seeded from today's samples`.
  - `handsLastHour counts the last 60 minutes and is seeded from hand-end times`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(dashboard): live floor snapshot`.

### Task 4: Wire it into the server

**Files:**
- Modify: `server/app.js`
- Test: `test/dash-server.test.js`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (socket, all admin-only):
  - `admin:dash:watch` → join room `dash`; reply `{ ok: true }`, then emit `admin:dash:live` and `admin:dash:trends` to that socket.
  - `admin:dash:unwatch` → leave room. `admin:dash:dismiss { id }` → `watchlist.dismiss(id)`, then push live to the room.
  - Timers: live every 2000 ms and trends every 60000 ms while `io.sockets.adapter.rooms.get('dash')?.size > 0`; started on the first watch, stopped when the room empties (check on unwatch and disconnect). Trends cached for 60 s.
  - Every 5 min (always, `unref`): `recordSample` + `watchlist.replaceKind('chipFlow', …)` + `replaceKind('newAccountDump', …)`; one run 10 s after start.
  - Hooks: `table:handEnd` → `live.handEnded(now)`; pot ≥ 50,000 → `upsert({ kind: 'bigWin', subject: handId-or-tableId+handNumber, ttlMs: FIRE_TTL_MS })`. Save failure → `upsert unsaved` for that table; `admin:resume` success or table close → `clear('unsaved', tableId)`. Sign-in 401/429 → burst counter; at ≥ 50 → `upsert signInBurst` (ttl 1 h). `admin:ban` → `watchlist.dropUser`. `admin:setAdmin` to false → `io.in('user:<id>').socketsLeave('dash')`.
  - `createApp({ dashTiming })` option `{ liveMs = 2000, trendsMs = 60000, sampleMs = 300000, firstSampleMs = 10000 }` so tests run fast.
  - Alert text (exact): `chipFlow` "`<loser>` → `<winner>`: `<hands>` hands, `<amount>` moved"; `bigWin` "Pot of `<pot>` at `<table>`"; `unsaved` "Hand at `<table>` not saved — Resume in Settings"; `signInBurst` "`<n>` refused sign-ins in 10 minutes"; `newAccountDump` "New account `<name>` lost `<lost>`, mostly to `<toName>`". Numbers formatted with `toLocaleString('en-US')`.

- [ ] **Step 1: Write failing tests** (with fast `dashTiming`):
  - `non-admins are refused and get no dash events`.
  - `a watcher gets live and trends right away, then live on every tick`.
  - `ticks stop when the last watcher leaves` (count events after unwatch: none within 3 ticks).
  - `a demoted admin stops receiving dash events`.
  - `live shows online, tables, seated and the floor of a hand in play`.
  - `a failed save raises an unsaved alert that clears on Resume` (reuse the `applyHandResult` throw trick from `test/admin.test.js`).
  - `samples are written on the sample timer`.
  - `dismiss hides an alert for every admin`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(dashboard): push live and trends to admins; samples and alert checks`.

### Task 5: Dashboard page

**Files:**
- Create: `public/js/dashboard.js` (view), `public/js/dash-format.js` (pure helpers), `public/css/dashboard.css`
- Modify: `public/index.html` (a `<main id="dash-view" hidden>` with the panel containers; stylesheet link; ☰ **Dashboard** item `m-dash`), `public/js/route.js` (`/admin` → `{ view: 'dashboard' }`), `public/js/app.js` (show/hide the view, watch/unwatch on enter/leave, ⚙️ behaviour), `public/js/admin.js` (`open(tableId?)` starts on that table)
- Test: `test/dash-format.test.js`, `test/route.test.js`

**Interfaces:**
- Consumes: Task 4 events and payloads.
- Produces: `dash-format.js` exports `fmtChips(n) -> string` (1,234 → "1.2k", 8,400,000 → "8.4M", < 1000 as is), `pct(n|null) -> string` (null → "—", 2.13 → "2.1%"), `sparkPath(values: number[], w, h) -> string` (SVG path `d`; empty array → ""; all-equal values → a flat line at mid-height), `hourRange({startHour,endHour}|null) -> string` (21,23 → "9–11 pm"; null → "—"), `ago(ms) -> string`.
- Page: panels in the sketch's order (Live, Growth | Economy, Floor, Watchlist | Popular), one column under 720 px. Floor rows link to the table; seated names have Remove (→ `admin:kick`, tap-again confirm) and Ban (→ `admin:ban`, tap-again confirm). Watchlist rows have Open table / Ban as their fields allow, and Dismiss (→ `admin:dash:dismiss`). **Settings** button → `admin.open()`. Header ⚙️: in the lobby → navigate to `/admin`; at a table → `admin.open(route.tableId)`. ☰ **Dashboard** → `/admin` (admins only).
- Non-admin at `/admin` → lobby (as today).

- [ ] **Step 1: Write failing tests:** `dash-format.test.js` for each helper including the empty/null cases above; `route.test.js`: `parseRoute('/admin')` → `{ view: 'dashboard' }`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** helpers, then the view and wiring.
- [ ] **Step 4: Run** `npm test` → PASS; on a local dev server with two players at a table and seeded history: open `/admin` as admin, see every panel fill, a pot update within 2 s, Dismiss and Remove work, no CSP errors in the console, phone width stacks to one column; ⚙️ at a table opens that table's settings.
- [ ] **Step 5: Commit** `feat(dashboard): owner dashboard page at /admin`.

### Task 6: Docs

**Files:**
- Modify: `README.md` (Admin panel section → "Owner dashboard" + "Settings"; env table gains `TZ`, e.g. `Asia/Kolkata`, for what "today" means)

- [ ] **Step 1:** Write the README section: what each panel shows, refresh rates, the five alerts with thresholds, that dismiss is shared, history kept 30 days.
- [ ] **Step 2: Run** `npm test` → PASS.
- [ ] **Step 3: Commit** `docs: owner dashboard`.
