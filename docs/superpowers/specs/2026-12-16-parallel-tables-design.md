# Teen Patti — parallel tables and a table lobby — Design

Date: 2026-12-16
Status: Approved 2026-12-16
Builds on: `feat/dealers`.

## 1. Intent

Today the server runs exactly one table, and everyone who logs in lands on it. The user wants:

- **Parallel tables:** several tables running at once.
- **A landing screen (lobby):** after logging in, you see every open table, can filter the list
  by mode, and pick one to go to.
- **Anyone can create a table.**

This is the first of three pieces of work. The second is the lobby (covered here as well). The
third is a **poker engine**, a second game at its own route that appears in the same lobby. Poker
is designed separately, later. This work must leave a clean place for it: a table has a game type,
and the lobby and server don't assume every table is Teen Patti.

## 2. Goals

- Any number of Teen Patti tables run at the same time in the one server process, each with its
  own hand, seats, mode, mode vote, dealer shift, timers and pause state.
- `/` is the lobby: every open table, a mode filter, and a "Create table" button.
- Each table has its own link, `/t/<id>`. Sending it to a colleague takes them straight there.
- A player can be **seated at one table at a time** and watch any table.
- The **admin runs every table**. The admin panel gets a table picker.
- The table everyone uses today carries over as the first table, with its settings, mode and
  dealer shift, and never closes.
- Chips, the leaderboard and stats stay global (one balance per player).

## 3. Non-goals

- The poker engine and its table screen (next design).
- Sitting at several tables at once.
- Table hosts: the creator has no powers over the table after creating it.
- Private or password-protected tables.
- Per-table leaderboards or per-table stats.
- Running tables across several server processes.

## 4. Anti-goals

- **Chips counted twice.** A player's chips are on at most one seat at a time, and never on a seat
  and in a side-bet at the same time.
- **A player's hand folded for them by the move rule.** Sitting at another table never packs a live
  hand. (Missing a turn while away still packs, as today; see §8, "Away from your table".)
- **One table's private information reaching another table's viewers.** Cards, hand-specific
  prompts and events go only to the people watching that table, with the same per-viewer rules as
  today (`buildView`).
- **Losing the current table.** Nothing people use today goes away or gets harder to reach.
- **A lobby full of dead tables.**

## 5. Decided by the user

- The first screen after login lists all available tables, with a filter on mode. The player picks
  one. Any player can create a table.
- One seat at a time.
- The admin runs every table; a creator only sets up the table they create.
- Built as **one socket.io connection with a room per table** (§10).

## 6. The lobby

```
 ♠ Tables                                    [ + Create table ]
 Filter:  All · Classic · Muflis · AK47 · Joker
 ─────────────────────────────────────────────────────────────
 ● Friday Night      Teen Patti · Classic    6/10   boot 10    ›   ← you're seated here
   High Rollers      Teen Patti · AK47       3/10   boot 100   ›
```

- Each row: name, game, current mode, seats taken / 10, boot. Tapping a row opens `/t/<id>`.
- The table you're seated at is marked, so you can get back to it.
- **Filter:** All, then one entry per mode the admin has enabled. A Teen Patti table can vote to
  change its mode, so the filter and each row use the mode the table is on **right now**, and the
  list updates live. (Our call. Once poker exists, the filter also gets a Poker entry.)
- The list updates live while you're on it: tables opening and closing, seat counts, mode changes.
- The table screen gets a way back to the lobby (a "Tables" button in the header). Going back to
  the lobby does **not** stand you up: you stay seated (see §8, "Away from your table").
- `/` and `/t/<id>` are real links: reloading either lands on the same screen, and the browser's
  back button moves between them. `/admin` keeps working (lobby, then the admin panel opens).
- A link to a closed or unknown table lands on the lobby with a toast: "That table has closed".

## 7. Creating a table

A short form from the lobby:

- **Name**, 1–24 characters (trimmed). Names don't have to be unique.
- **Starting mode**, from the modes the admin has enabled. Defaults to Classic.
- **Boot**, picked from 10, 50, 100, 500, 1000. Defaults to 10.

Everything else (chaal limit ×, pot limit ×, turn seconds) comes from the admin's defaults at the
moment of creation and is stored with the table. After creating, the player lands on the new table
(not seated; they sit like anywhere else).

Limits (our call, to keep the list tidy and stop spam):

- A player can have **one table they created open at a time**. "You already have a table open:
  Friday Night."
- At most **20 open tables** in all. "There are too many tables open — join one of them."
- A created table **closes when nobody has been seated at it for 10 minutes**. A table with a hand
  in play never closes. The original table never closes.

## 8. Moving between tables (one seat at a time)

- Watching is free: open any table, any number of times.
- **Sitting at table B while seated at table A:**
  - A is between hands, or you've packed at A: you leave A, and your chips go with you to B.
  - You're in a live hand at A: B refuses. "Finish or pack your hand at Friday Night first." Your
    hand at A is never folded for you.
  - Your last hand at A hasn't been saved yet (A is paused after a save failure): B refuses, the
    same way sitting does today.
- **Side-bets** keep today's rule, read across all tables: you can only place one when you aren't
  seated anywhere. Your chips are never on a seat and riding a side-bet at once.
- Reactions, tips, the mode vote and "Leave seat" act on the table you're seated at.
- Sitting out, the turn timer and missed-turn rules work per table, as today.

**Away from your table** (decided 2026-12-16): a player seated at A who is on the lobby or watching
table B keeps today's rules. They are dealt in, a missed turn packs them, and two missed hands in a
row sit them out. Wherever they are in the app, they get an alert: "Your turn at Friday Night", with
a button that opens A. The same alert comes for a side-show request aimed at them. The alert goes to
the player (room `user:<id>`), not to A's room, and clears when the turn or request ends. On A's
own screen nothing changes.

## 9. The admin

- The admin panel gets a **table picker** at the top. Settings (boot, chaal limit ×, pot limit ×,
  turn seconds), the table's enabled modes, Resume after a save failure, "change dealer now" and
  removing a player apply to the picked table. There is no new manual pause control (our call):
  the only pauses stay the existing save-failure and restart ones, now per table.
- **New table defaults** (our call): the admin panel gets a separate "New table defaults" section
  for chaal limit ×, pot limit × and turn seconds. These are today's global `settings` rows. A new
  table copies them when it's created; changing them later doesn't change open tables. Table 1's own
  settings move into its `tables` row at migration, starting from the same values. Starting chips,
  dealer shift length and dealer level tips stay global.
- The admin can **close** any created table. Players at it are stood up once any hand in play ends,
  then it closes. The original table can be paused but not closed.
- The admin's player list shows which table each seated player is at.
- **Enabled modes** (our call on the details): today the admin chooses which modes are on offer at
  the table. This becomes two checklists in the panel:
  - **Global:** what can be picked when creating a table, and what the lobby filter shows.
  - **Per table:** the same choice as today, limiting that table's mode vote. A new table starts
    with the whole global list.
  A table's modes in effect are its own list intersected with the global one. Each table's own list
  is stored as set, so disabling a mode globally takes it off every table, and re-enabling it brings
  it back on the tables that had it. A table playing a mode that's no longer in effect falls back to
  Classic from the next deal, as today. Classic is always on.
- **Save failures** pause only the table whose hand didn't save. The admin's Resume on that table
  saves it, as today.
- **Restarting the server** (drain) pauses every table and waits for every hand in play to end, up
  to the same limit as today.

## 10. Approaches (how it's built)

- **A. One connection, a room per table (picked).** The server keeps a registry of running tables.
  A socket that opens a table joins socket.io room `table:<id>`; table messages go to that room.
  Player messages (`me`, toasts, leaderboard) stay on the one connection, as today. It changes the
  least of what works today, the one-seat rule is a lookup in one process, and poker becomes another
  table type in the same registry.
- **B. A socket.io namespace per table.** Table messages are isolated by design, but each browser
  needs a second connection for player messages, every handler moves, and the one-seat check reaches
  across namespaces.
- Dropped: **a server process per table.** Railway runs one instance over one SQLite file; keeping
  chips correct across processes is its own project.

## 11. Shape of the change

### Server

- **Table registry** (new module): creates, looks up, lists and closes tables; owns the 20-table
  cap, the one-created-table-per-player rule and the 10-minute idle close; finds which table a user
  is seated at (`seatedTableOf(userId)`).
- **Each table** is a `Table` with its own `DealerDesk`. Dealers come from the one shared roster;
  each desk keeps its own shift state. The same dealer may be on shift at two tables at once.
- **`server/app.js`** stops holding one `table`. Socket handlers resolve the table they act on:
  - `table:open {tableId}` (new): the socket leaves its previous table room, joins `table:<id>`, and
    gets that table's state. A socket watches one table at a time; the lobby is "no table".
  - `sit`, `sideBet`: the table the socket is watching.
  - `stand`, `sitOut`, `act`, `friendlyShow`, `friendlyReply`, `mode:propose`, `mode:vote`, `react`,
    `dealer:tip`: the table the user is seated at.
  - `table:create`, `lobby` (new): create a table; get the lobby list.
  - Admin handlers take a `tableId`.
- **Broadcasts:** a table's `event`s go to its room only. A table's `state` goes to each socket in
  its room, built per viewer with `buildView` as today. `me` (live chips) reads the seat at whichever
  table the user is seated at.
- **Lobby updates:** sockets in the lobby are in room `lobby` and get the table list when it
  changes, at most about once a second.
- **Routes:** `serveStatic` serves `index.html` for `/t/<id>` as it already does for `/` and
  `/admin`.

### Database

- New `tables` table: id, name, game (`teenpatti`), created_by, created_at, closed_at, and the
  table's settings, current mode, enabled modes and dealer shift state.
- `hands` gets a `table_id` column.
- **Migration:** on first start, the existing table becomes table 1, taking today's settings, mode,
  enabled modes and dealer shift. Old hands get `table_id = 1`.
- Created tables survive a server restart; closed ones don't come back.

### Client

- A lobby view (§6) and the create form (§7), alongside the existing login and game views.
- A small router on `location.pathname` with `history.pushState`: `/` shows the lobby, `/t/<id>`
  opens that table, `/admin` opens the panel.
- The game view gets the "Tables" button. Its state and events come from the table it's showing.
- The admin panel gets the table picker and the close button.

### Details found in review (for the builder)

- A player who has packed at A and sits at B starts at B with A's **seat** chips, not their saved
  balance: the saved balance doesn't include A's hand until it ends.
- A player who isn't seated anywhere may have side-bets at only one table at a time, so two bets are
  never each checked against the full saved balance.
- The end-of-session summary for a player moving from A to B goes to the player (`user:<id>`), since
  they've left A's room.

## 12. Testing

Unit and server tests in the existing `node:test` style:

- Registry: create, list, cap of 20, one created table per player, idle close after 10 minutes
  (fake clock), the original table never closes, a table with a hand in play never closes.
- One seat at a time: moving between hands carries chips; moving mid-hand is refused and the hand
  isn't touched; side-bets refused while seated anywhere.
- Rooms: a table's events and state reach only its viewers; one player's cards never reach another
  table's viewers.
- Admin: actions apply to the picked table only; closing a table with a hand in play waits for it;
  a save failure pauses only its table.
- Migration from a database with today's schema keeps settings, mode, dealer shift and hands.
- Drain pauses every table and waits for every hand.
- Away alerts: a seated player watching another table, or the lobby, gets the turn and side-show
  alerts; they clear when the turn ends.

## 13. Left to the builder

- Hand numbers: today a table counts from the highest saved hand id. With several tables, number
  hands so they don't collide (e.g. one shared counter in the registry).
- Exact look of the lobby and the create form, in the existing table styles; on phones the lobby is
  a single column.
- The shape of the `lobby` payload and how the client diffs it.
- How a table's settings are stored (columns or JSON).
- The name table 1 gets at migration, and whether the 20-table cap counts it.
