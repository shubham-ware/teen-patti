# Teen Patti — fixes before the UX rework and game modes — Design

Date: 2026-12-08
Status: Approved 2026-12-08

## Intent

The game is live on Railway and colleagues are playing it. Before reworking the UI and adding game
modes, fix what is broken or risky today: things that can lose or misstate chips, lock people out,
expose PINs, or make the table awkward on phones.

Order agreed with the user: **(1) these fixes → (2) UX rework → (3) configurable rules, then new modes.**

## Goals

1. Stop shipping PIN data in the repo.
2. Login lockout doesn't lock out the whole office.
3. Chips on screen and chips in the database never silently diverge.
4. A deploy never cuts a hand off without telling anyone.
5. Resetting a PIN logs out that player's other devices.
6. Friendly show is smooth: no flicker, no jumping buttons, a visible timer, less noise.
7. The top bar fits on a phone (360 px wide and up), admin included.

## Non-goals

- The UX rework (project 2) — the header fix here is the minimum to stop overflow, not a redesign.
- Game modes / configurable rules (project 3).
- Changes to game rules, side-bets, stats, or the leaderboard.

## Anti-goals

- Any change to how a hand plays or how chips are counted.
- A fix that makes a colleague lose chips or be unable to log in with no way back.

## Approaches

Each item has one sensible fix; the alternatives considered are noted inline. The bigger choice —
how to build configurable rules — belongs to project 3 (user leaned towards a rules object with
named presets; to be confirmed there).

## Design

### 1. Leaked PIN data (the repo is public)

- `seed/teenpatti.db` is in a **public** GitHub repo. Every 4-digit PIN hash in it is crackable in
  seconds.
- **User's steps (outward-facing, their call):** make the repo private; decide whether to rewrite
  git history to drop the file (forks/clones made while public may still have it).
- **In code:** delete `seed/teenpatti.db` and the first-boot seeding in `server/index.js` (user
  confirmed the Railway volume is already seeded). Add `seed/` to `.gitignore`.
- **No PIN rotation** (user's decision): no change-PIN or forced-reset feature in this round.

### 2. Login lockout

- Today: failures counted per IP (`req.socket.remoteAddress`); behind Railway's proxy everyone shares
  it, so one person's typos lock everyone out.
- Fix: count per **lower-cased username**. 5 wrong PINs → 30 s; each further lockout of the same
  username doubles it (1 min, 2 min, …) up to 15 min. A successful login resets it. The message
  shows the real wait. Only existing usernames are tracked (an unknown name has no PIN to guess; tracking it would let anyone grow the list).

### 3. Failed hand save

- Today: if `applyHandResult` throws, it's only logged; seats keep the new balances, the DB keeps
  the old, and a player who stands and sits again jumps back.
- Fix: retry once. If it still fails, **pause the table**: no new hand starts, every screen shows
  "Table paused — the last hand couldn't be saved", admins get a toast with the error. The failed
  hand result is kept in memory; admin **Resume** retries the save, and dealing restarts only once
  it succeeds. (Rolling seats back to DB balances was rejected: it undoes a hand people just saw won.)

### 4. Deploys / restarts

- On `SIGTERM`: stop starting new hands, tell every screen "Server restarting after this hand", let
  the current hand finish, then exit. If it isn't over within the drain window, exit anyway and
  broadcast "Server restarting — the hand in progress is cancelled, chips are back to where they
  were" just before (true today: chips are only saved at hand end; side-bets likewise).
- `railway.json`: set the drain window (Railway's `drainingSeconds`, ~120 s); health check moves
  to a `/healthz` route that returns 503 while draining.
- After restart, seats are empty as today (restoring seats is out of scope).

### 5. PIN reset ends sessions

- `admin:resetPin` also calls `db.deleteSessionsForUser` and disconnects that user's sockets; their
  devices land on the login screen.

### 6. Friendly show

- **No rebuild on every update:** the action bar is only rebuilt when something it shows changes
  (a key built from phase, turn, my actions, prompts, side-bet state); timers animate by CSS, not by
  re-render. Applies to the whole action bar, so betting buttons stop flickering too.
- **The request floats, it doesn't push:** the "X asks to see your cards" card is an overlay
  pinned above the action bar, so the player's own Pack / Chaal / Raise never move under their
  thumb. Deny / Show buttons are clearly separated from the betting buttons.
- **Visible countdown:** both the asked player's card and the asker's "Waiting for X…" show a
  15 s bar (same style as side-show).
- **Clear reveal for the asker:** on accept, the shown player's cards flip face-up at their seat
  with a short highlight.
- **Less noise:** other players no longer get a toast for every request and answer; it goes to the
  hand log only.

### 7. Header on phones

- Below ~600 px wide: the top bar keeps **♠ logo, chips, ☰**. Sound, Leaderboard and Admin move
  into the ☰ menu; the 😀 reaction button moves next to the player's own seat panel at the bottom.
  Wider screens unchanged. Checked at 360, 390 and 430 px wide, as admin and non-admin.

## Testing

- Unit/integration (node:test) for 1, 2, 3, 4, 5: lockout per username and
  escalation; save failure pauses and resume retries; SIGTERM drains and cancels; reset PIN kills
  sessions; server starts with no seed file.
- Friendly show and header: browser check at phone sizes (390×844 and 360×740) — no layout shift
  when a request arrives mid-turn, timers visible, header fits.
- All existing 77 tests keep passing.

## Left to the builder

- Exact shape of the action-bar change key; overlay styling; animation timings.
- Exact drain window value within Railway's limits.
- Commit granularity (one commit per item).

## Steps only the user can do

- Make the GitHub repo private (and decide on a history rewrite) — still open.
- Coordinate with hitesh-wrktalk, who is also changing `table.js` / `table-view.js`.
