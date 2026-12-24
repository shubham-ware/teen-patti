# Teen Patti — owner dashboard

Date: 2026-12-24. Builds on `2026-12-24-go-public-design.md` (branch `feat/go-public`: Google sign-in, bans,
daily refills, delete account). Not merged yet; this work goes on top of it.

## Intent

The game is going public (~1,000 accounts, ~100 online at peak). The user wants a near-real-time dashboard
"like the owner of the casino": one screen that shows how the house is doing right now and whether it is
growing, with a security watchlist as one panel of it (not a security-desk screen).

Today the ⚙️ admin panel is a per-table settings form. The only live facts in it are an online dot per player
and which table they sit at. The server already holds far more (connected users, every table's state, the
20-table cap, the ledger and hand history), but none of it is shown.

## Goals

- A full-page dashboard at `/admin`, for admins only, readable on a phone and a laptop.
- **Live** facts refresh every ~2 s while the page is open; **trends** about once a minute.
- The sketch the user approved (below), panel for panel.
- Online-player **history**: a sample every 5 minutes, kept 30 days (user decided: "yes record the history").
- Act from the dashboard: open a table, remove a player from their seat, ban.

## Non-goals

- Replacing the ⚙️ settings panel. It stays, reached from a button on the dashboard ("Settings").
- External monitoring (Grafana, Prometheus), server CPU/memory charts.
- Money, revenue or ads metrics: there is no money in this game.
- Exporting data, emails or push notifications for alerts.

## Anti-goals (a failure even if it works)

- The dashboard slowing the game: no query on the 2-second tick, and only the 5-minute sample and alert check
  when no admin has it open.
- Leaking anything to non-admins: emails, other players' cards, alerts. Admin-only on the server, not just hidden in the page.
- Showing hole cards or hidden hands on the floor view (pot and phase only).
- Alerts that cry wolf so often the owner stops reading them.

## The approved sketch

```
┌ LIVE ───────────────────────────────────────────────────────────┐
│ 37 online (peak today 52) │ 9/20 tables │ 41 seated │ 212 hands/hr │
├ GROWTH ─────────────────┬ CHIP ECONOMY (today) ─────────────────┤
│ Signups  14 today, 96/wk │ Created  +180k (signups, refills, top-ups)│
│ Active   ▁▃▅▆▇▆█ 7 days  │ Removed   −12k (tips, deletions)        │
│ Returning 61%            │ In circulation 8.4M  ▲ 2.1% today       │
├ THE FLOOR ──────────────────────────────────────────────────────┤
│ Main table  Teen Patti·Classic  6/10  hand #431  pot 1,280  ●live │
│ Riya's room Poker 50/100        4/9   hand #88   pot 6,400  ●live │
│ Late night  Teen Patti·Joker    0/10  closes in 7 min      ○idle │
├ WATCHLIST ────────────────────────┬ POPULAR ────────────────────┤
│ ⚠ Ana → Ben: 9 hands, 41k moved   │ Classic 48% · Poker 30% ·…  │
│ ⚠ Hand at "Late night" not saved  │ Busiest hours: 9–11 pm      │
│   [Open table] [Ban]              │ Top winners today: …        │
└───────────────────────────────────┴─────────────────────────────┘
```

## Approaches considered

1. **Full-page dashboard at `/admin`, pushed over the existing Socket.IO connection** — picked. New screen in
   the existing client, no build step, no new service. The server pushes a snapshot to admins who have it open.
2. **An "Overview" tab in the ⚙️ modal** — least work, but the modal is a narrow form; a floor list plus
   watchlist would be cramped, worst on phones.
3. **External tool (Grafana fed by a metrics endpoint)** — good charts, but another service to run, and no
   actions (ban, remove from seat). Possible later for server health only.

The user handed over the how ("Just a near real time dashboard"); approach 1 is the implementer's pick.

## Design

### Delivery

- Client: `/admin` shows the dashboard view instead of opening the ⚙️ modal over the lobby (today
  `parseRoute('/admin')` → `{ view: 'admin' }` opens the modal). The dashboard's **Settings** button opens the
  existing modal on top of it.
- *(Implementer's call)* Getting there: in the lobby, ⚙️ goes to `/admin`; ☰ gains **Dashboard** (→ `/admin`)
  next to **Admin panel**. **At a table, ⚙️ keeps opening the settings modal for that table**, so an admin who is
  playing never leaves their hand by tapping it. That needs `admin.open(tableId)` to start on the given table
  (today it always starts on the main table).
- Socket events (admin-only, refused with "Admins only" otherwise):
  - `admin:dash:watch` → the socket joins room `dash` and gets `admin:dash:live` and `admin:dash:trends`
    at once. `admin:dash:unwatch` (or leaving the page / disconnect) leaves it.
  - Server pushes `admin:dash:live` every 2 s and `admin:dash:trends` every 60 s, **only while room `dash`
    has a member**. Timers start on the first watcher and stop with the last.
- A player who stops being an admin is removed from room `dash` (on `admin:setAdmin` to false).

### Live snapshot (`admin:dash:live`, every 2 s, from memory only)

- `online`: distinct connected users now; `peakToday`: highest `online` since local midnight (kept in memory,
  seeded from today's samples at startup).
- `tables`: open / `MAX_TABLES`; `seated`: seats taken across all tables (not leaving).
- `handsLastHour`: hands ended in the last 60 minutes (in-memory ring of hand-end times, seeded from the
  `hands` table at startup).
- `floor`: one row per open table, main table first, then by most seated:
  name, id, game, mode name or blinds, boot, seated / max seats, phase (`waiting`, `countdown`, `playing`,
  `result`), hand number, pot (current hand's pot; 0 when no hand), paused reason if any,
  `closesInMs` for an idle created table (from the registry's idle tracking; null for the main table or a
  table in use), and the seated players' names and ids (for the act buttons). Never cards.
- `alerts`: the live watchlist (below), newest first, at most 20.

### Trends snapshot (`admin:dash:trends`, every 60 s, from SQLite, computed once per minute and cached)

Days are server-local calendar days (`TZ` env on Railway; default UTC — the README says to set it, e.g.
`Asia/Kolkata`).

- **Growth:** signups today and last 7 days (`users.created_at`; a since-deleted account still counts as a signup
  that happened); **active players** per day for the last 7 days = distinct
  users with a `hand` or `sidebet` ledger row that day; **returning** = share of today's active players who
  were also active on any earlier day.
- **Online history:** the last 7 days of 5-minute samples, for a sparkline of online players, plus
  **busiest hours** = the 2-hour window with the highest average online count over the last 7 days.
- **Chip economy (today):** created = sum of positive `signup`, `refill`, `admin_add` ledger rows; removed =
  `tip` and `deleted` rows (shown as a positive number); in circulation = sum of `users.chips` over rows that
  are not deleted; change today = created − removed, also as a % of circulation at the start of the day.
- **Popular:** share of today's hands by game and mode (`hands.summary_json` mode; poker counts as "Poker");
  **top winners today** = top 5 by net `hand` + `sidebet` today (banned and deleted excluded).

### Online history storage

- New table `online_samples (at INTEGER PRIMARY KEY, online INTEGER NOT NULL, seated INTEGER NOT NULL,
  tables INTEGER NOT NULL)`. A sample every 5 minutes, whether or not anyone watches the dashboard. Rows older
  than 30 days are deleted when a sample is written. The timer is `unref`'d and stops on `close()`.

### Watchlist

Each alert: `{ id, kind, at, text, tableId?, userIds? }`, with the act buttons that fit (Open table / Remove
from seat / Ban). Kept in memory (lost on restart; fine), deduplicated by `kind + subject` so one situation
is one row that updates.

*(Implementer's calls)* When an alert leaves the list:
- It **clears itself** when the situation is over: `unsaved` when Resume saves the hand (or the table closes);
  `chipFlow` and `newAccountDump` when the next check no longer finds them (the pair drops under the threshold
  in the 24 h window, or the account turns 48 h old); `bigWin` and `signInBurst` 1 hour after they fired.
- **Dismiss** is shared by all admins and kept on the server (in memory): a dismissed alert stays hidden until
  it clears and fires again, so the owner doesn't see the same row on every visit. A `chipFlow` that grows
  while dismissed stays dismissed until it has cleared once.
- A ban of a player removes the alerts that name only banned players.

| Kind | Fires when | Default threshold |
|---|---|---|
| `chipFlow` | In the last 24 h, one player lost ≥ X chips to the same other player across ≥ N hands they played together (loser's negative `hand` delta in hands the other won) — the alt-account pattern | X = 20,000, N = 5 |
| `bigWin` | A single hand's pot ≥ 50,000 | 50,000 |
| `unsaved` | A hand failed to save and its table is paused | always |
| `signInBurst` | ≥ 50 refused sign-ins (429 or 401) in 10 minutes | 50 |
| `newAccountDump` | An account under 24 h old lost ≥ 90 % of its starting chips, mostly (≥ 80 %) to one player | 90 % / 80 % |

*(Implementer's call)* `chipFlow` and `newAccountDump` are computed from the ledger **every 5 minutes with the
online sample, whether or not anyone watches**, so a quick alt-account dump isn't missed while the owner is away;
`newAccountDump` looks at what each account did in its first 24 hours, for accounts up to 48 h old. Both are
two indexed queries over the last 48 h of ledger rows: cheap. `bigWin` and `unsaved` come from the hand-end
event; `signInBurst` from a counter in the sign-in handler (refused sign-ins: 401 and 429, including the
per-IP rate limit). For a hand with several winners, a loser's loss is split between them by their share of the
winnings. Thresholds are constants in one module, not admin settings (YAGNI).

### Acting

The buttons reuse the existing admin events: Open table → navigate to `/t/<id>` or `/poker/<id>`;
Remove from seat → `admin:kick`; Ban → `admin:ban` (with the same tap-again-to-confirm as the panel).

## Constraints

- Node ≥ 22.13, plain browser JS, no build step, no new dependencies (no chart library: sparklines are inline SVG).
- One server process; all data from the registry, the `online` map and SQLite.
- The live tick does no SQL. The trends query runs at most once a minute, and only while someone watches
  (the 5-minute sample and the two ledger alert checks run regardless).
- A non-admin at `/admin` sees the lobby, as today.
- Same CSP as the rest of the site (no inline scripts).

## Left to the builder

- Exact layout and styling within the sketch's order; the panels stack in one column on phones.
- How the in-memory hand-time ring and peak are seeded at startup.
- SQL shape and indexes, as long as the trends query stays fast at ~1,000 users and a year of ledger rows
  (add an index on `hands(ended_at)` and `users(created_at)` if needed).
- Number formatting (k / M) matching the existing UI.

## Testing

- Server: non-admins are refused and never receive dash events; snapshots go only to watchers and stop when
  the last leaves; live snapshot fields against a scripted table (seated, phase, pot, hand number, no cards);
  trends against seeded ledger rows (signups, active, returning, economy, popular, top winners exclude
  banned/deleted); online samples written every 5 min (injected clock) and pruned after 30 days; each alert
  kind fires at its threshold and not below; dedupe.
- Client: pure helpers (formatting, sparkline path, busiest-hours window) unit-tested like the existing
  `public/js/*.js` helpers; a browser check of the page on a local server.
