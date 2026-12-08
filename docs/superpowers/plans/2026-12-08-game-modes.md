# Game Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Classic, Muflis, AK47 and Joker modes, changed by a live 10-second table vote, applied from the next deal.

**Architecture:** A mode is a preset in `server/game/modes.js` (`compare`, `describe`, `wildRanks`, `joker`). The `Table` stores the mode for the next deal, stamps each hand with its mode, and routes every hand comparison/name through it; it also runs the vote. The server sends hand names and wild ranks in the view, so the browser no longer ranks hands itself.

**Tech Stack:** Node ≥ 22.13 ESM, `node:sqlite`, Socket.IO 4, `node:test`, vanilla browser JS/CSS, no build step.

**Spec:** `docs/superpowers/specs/2026-12-08-game-modes-design.md`

Branch: `feat/game-modes` (already created on top of `fix/stability-and-phone-ux`).

## Global Constraints

- Mode ids: `classic`, `muflis`, `ak47`, `joker`. Names: `Classic`, `Muflis`, `AK47`, `Joker`.
- Vote: 10 s (`timing.vote` default `10000`); passes when yes > 50% of eligible voters; silence = no; requester = automatic yes; ends early once certain.
- Failed-request cooldown: 120000 ms for the requester. Cancelled votes start no cooldown.
- Wild hands: best possible hand, the three cards of a hand all different, ties as natural; name suffix ` (wild)`.
- A hand in play never changes mode; a passed vote applies from the next deal.
- Classic is always enabled; turning off the current/next mode → Classic from the next deal; turning off a voted mode cancels the vote.
- No change to betting, chips, side-bets, friendly show. No new dependencies.
- All existing tests keep passing (`npm test`, 100 at start).

## Review Focus

1. **Exactly half say yes** (2 of 4) → the vote fails (strictly more than 50%). (Task 4 test)
2. **A vote passes mid-hand** → that hand's show still uses the old mode; the next hand uses the new one. (Task 3 test)
3. **Joker card** is never also in a player's hand and is visible to spectators too. (Task 3 + Task 5 tests)
4. **Sitting out when the vote starts / sitting down during it** → not eligible, not counted. (Task 4 test)
5. **Hand names never leak** → a viewer gets a hand name only for cards they may see (blind self, others' hidden cards: none). (Task 5 test)

---

### Task 1: Mode registry with Classic and Muflis

**Files:**
- Create: `server/game/modes.js`
- Test: `test/modes.test.js`

**Interfaces:**
- Produces:
  - `MODES: Mode[]` in order classic, muflis, ak47, joker (ak47/joker added in Task 2); `modeById(id: string): Mode` (unknown id → `classic`).
  - `Mode = { id, name, blurb, joker: boolean, wildRanks(ctx) → number[], compare(a, b, ctx) → -1|0|1, describe(cards, ctx) → { name, cat, big } }`; `ctx = { joker: Card|null }`.
  - Classic: `compare` = `compareHands`; `describe` = `evaluate` → `{ name, cat, big: cat >= CATEGORY.PURE_SEQ }`; `wildRanks` → `[]`.
  - Muflis: `compare(a,b) = -compareHands(a,b)` (0 stays 0); names as Classic; `big: cat === HIGH && key[0] <= 7`.
  - Blurbs: Classic `Classic rules`; Muflis `Lowest hand wins`; AK47 `Every A, K, 4 and 7 is wild`; Joker `A face-up card: every card of its rank is wild`.

- [ ] **Step 1: Write the failing tests** (use `h()` from `test/helpers.js`):

```js
test('modeById falls back to classic', () => {
  assert.equal(modeById('nope').id, 'classic');
  assert.deepEqual(MODES.map((m) => m.id).slice(0, 2), ['classic', 'muflis']);
});
test('classic ranks as today', () => {
  const m = modeById('classic');
  assert.equal(m.compare(h('AS AH AD'), h('KS QS JS'), { joker: null }), 1);
  assert.deepEqual(m.describe(h('AS KS QS'), { joker: null }), { name: 'Pure Sequence', cat: 4, big: true });
});
test('muflis: the Classic order exactly reversed', () => {
  const m = modeById('muflis');
  const ctx = { joker: null };
  assert.equal(m.compare(h('5S 3H 2D'), h('AS AH AD'), ctx), 1);
  assert.equal(m.compare(h('5S 3H 2D'), h('6S 3H 2D'), ctx), 1);
  assert.equal(m.compare(h('AS 2H 3D'), h('AS KH QD'), ctx), 1); // A-2-3 is below A-K-Q in Classic
  assert.equal(m.compare(h('5S 3H 2D'), h('5C 3D 2H'), ctx), 0);
  assert.equal(m.describe(h('5S 3H 2D'), ctx).big, true);
});
```

- [ ] **Step 2:** `node --test test/modes.test.js` → FAIL (module not found).
- [ ] **Step 3:** Implement Classic and Muflis per Interfaces, importing from `./evaluate.js`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: mode registry with Classic and Muflis`.

---

### Task 2: Wild-card modes (AK47, Joker)

**Files:**
- Modify: `server/game/modes.js`
- Test: `test/modes.test.js`

**Interfaces:**
- Produces: `bestWithWilds(cards, isWild: (card) → boolean) → { cat, key, name, wild: boolean }` (exported for tests). AK47 `wildRanks` → `[14, 13, 4, 7]`; Joker `wildRanks(ctx)` → `ctx.joker ? [ctx.joker.r] : []`, `joker: true`. Both: `compare` by `bestWithWilds` then Classic category/key order; `describe` → `{ name, cat, big: cat >= 4 }` with `name` suffixed ` (wild)` when any wild was in the hand.
- Algorithm (exact): w = number of wild cards. w=0 → `evaluate`. w=3 → Trail of Aces. w=2 → Trail of the natural card's rank. w=1 → try every card of the 52 not already in the hand as the substitute; keep the best by `compareHands`.

- [ ] **Step 1: Write the failing tests**:

```js
const AK = { joker: null };
test('ak47: one wild makes the best hand from distinct cards', () => {
  const m = modeById('ak47');
  assert.equal(m.describe(h('4S QH QD'), AK).name, 'Trail (wild)');
  assert.equal(m.describe(h('7S QS JS'), AK).name, 'Pure Sequence (wild)'); // K-Q-J or Q-J-T suited
  assert.equal(m.describe(h('2S 3S 9D'), AK).name, 'High Card'); // no wilds
});
test('ak47: two wilds → trail of the natural card; three → trail of aces', () => {
  const m = modeById('ak47');
  assert.deepEqual(bestWithWilds(h('AS KH 9D'), (c) => [14, 13, 4, 7].includes(c.r)).key, [9]);
  assert.deepEqual(bestWithWilds(h('AS KH 4D'), (c) => [14, 13, 4, 7].includes(c.r)).key, [14]);
});
test('joker: a wild never copies a card already in the hand', () => {
  const isWild = (c) => c.r === 5;
  const best = bestWithWilds(h('AS 9S 5D'), isWild);
  assert.deepEqual([best.cat, best.key], [2, [14, 13, 9]]); // Color A-K-9 (K♠), not "A♠ A♠ 9♠"
});
test('joker mode uses the face-up card for wild ranks', () => {
  const m = modeById('joker');
  const ctx = { joker: { r: 9, s: 'H' } };
  assert.deepEqual(m.wildRanks(ctx), [9]);
  assert.equal(m.compare(h('9S 2D 2C'), h('KS KD 3C'), ctx), 1); // trail of 2s beats pair of kings
});
test('a wild-made hand ties the same natural hand', () => {
  const m = modeById('ak47');
  assert.equal(m.compare(h('4S QH QD'), h('QS QC QD'), AK), 0);
});
```

(Why `[2, [14, 13, 9]]`: with 5♦ wild and A♠ 9♠, the best *distinct* substitute is K♠ → Color A-K-9; A♥ only makes a pair of aces, which is lower; A♠ is already in the hand.)

- [ ] **Step 2:** `node --test test/modes.test.js` → the new tests FAIL.
- [ ] **Step 3:** Implement per Interfaces.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: AK47 and Joker wild-card modes`.

---

### Task 3: The table plays each hand in its mode

**Files:**
- Modify: `server/game/table.js` (constructor, `_startHand`, `_showdown`, `_checkPotLimit`, `show`, `_resolveSideshow`, `_finish`)
- Test: `test/table-modes.test.js` (new); extend `stackDeck` in `test/helpers.js` with an optional `extra` card list placed right after the dealt cards (the joker draw).

**Interfaces:**
- Consumes: `modeById` (Task 1–2).
- Produces:
  - Constructor option `modeId = 'classic'`; `table.modeId` = mode for the **next deal**.
  - `hand.modeId`, `hand.joker: Card|null` (Joker mode: `deck.shift()` right after the deal); `table._mode()` → `modeById(hand.modeId)`; `table._ctx()` → `{ joker: hand.joker }`.
  - Every `compareHands`/`evaluate` call in `table.js` goes through the hand's mode; `_finish`'s `handName` comes from `describe(...).name`, plus `handCat` and `handBig` on the `win` event and `lastResult`.
  - `handStart` event gains `mode: { id, name }`; `handEnd` `summary` gains `mode: hand.modeId`.

- [ ] **Step 1: Write the failing tests**:

```js
test('a muflis hand: the lower hand wins the show', () => { /* setup(2, …) with table.modeId='muflis' before the deal; seat 1 shows; '5S 3H 2D' beats 'AS AH AD' */ });
test('changing modeId mid-hand affects only the next hand', () => {
  // classic hand dealt; set table.modeId = 'muflis'; show → classic winner; next hand's handStart.mode.id === 'muflis'
});
test('joker: face-up card comes from the deck after the deal, not from any hand, and is public', () => {
  // stackDeck(..., extra=[{r:2,s:'H'}]); after deal: table.hand.joker equals 2H; no player holds 2H;
  // a show with '2S 9D 9C' vs 'KS KD 3C' → 2s wild → trail of 9s wins; win.handName === 'Trail (wild)'
});
test('handEnd summary and handStart carry the mode', () => { /* summary.mode === 'classic'; handStart.mode.name === 'Classic' */ });
```

Write each body with `setup()`/`stackDeck()` from `test/helpers.js`; to set the mode before the first deal, give `setup` a `modeId` option passed to the `Table` constructor.

- [ ] **Step 2:** `node --test test/table-modes.test.js` → FAIL.
- [ ] **Step 3:** Implement per Interfaces.
- [ ] **Step 4:** `npm test` → all pass (existing tests run in Classic).
- [ ] **Step 5:** Commit `feat: each hand is played in its mode`.

---

### Task 4: The mode vote

**Files:**
- Modify: `server/game/table.js` (vote methods, `stand`, `setSittingOut` untouched), `server/game/view.js` (vote fields)
- Test: `test/vote.test.js` (new)

**Interfaces:**
- Consumes: `table.modeId`, `MODES`, `modeById`.
- Produces:
  - `table.enabledModes: string[]` (constructor option, default all four; `classic` always added).
  - `table.setEnabledModes(ids: string[])`: stores (with `classic`); cancels a running vote for a now-disabled mode (`modeVoteResult` outcome `'cancelled'`); if `modeId` is now disabled → `modeId = 'classic'`, emits event `{ type: 'modeChanged', modeId: 'classic', reason: 'disabled' }` and `this.emit('modeId', 'classic')`.
  - `table.proposeMode(userId, modeId)`: fails (GameError, message) unless seated and not sitting out; mode enabled; `modeId !== table.modeId`; no vote running; not in cooldown (`Wait N seconds before asking again`). Starts `table.vote = { by, byName, modeId, eligible: userId[], yes: Set, no: Set, endsAt }` — eligible = seated, not sitting out, not leaving, at this moment; requester in `yes`. Emits `{ type: 'modeVote', byName, modeId, modeName }`.
  - `table.voteMode(userId, yes: boolean)`: fails unless eligible and not yet voted.
  - Resolution (on each vote, on `stand`, and at `endsAt`): passed when `yes.size > eligible.length / 2`; failed when `no.size >= eligible.length / 2` or time is up. Passed → `modeId = vote.modeId`, `this.emit('modeId', modeId)`. Failed → requester cooldown until `now + 120000`. Emits `{ type: 'modeVoteResult', outcome: 'passed'|'failed'|'cancelled', modeId, modeName, yes, no }`; `vote = null`.
  - `stand(userId)`: an eligible voter → moved to `no`; the requester → vote cancelled (no cooldown).
  - View: `mode: { id, name, blurb }` (hand's mode while a hand is in play/result, else `modeId`'s), `nextMode` (`modeId` when it differs from the hand's, else `null`), `modes: [{ id, name, blurb, enabled }]`, `vote: { byName, modeId, modeName, eligible, yes, no, endsIn } | null`, `me.vote: { canVote, mine: 'yes'|'no'|null } | null`, `me.modeRequest: { allowed: boolean, cooldownEndsIn: number|null }`.

- [ ] **Step 1: Write the failing tests** (fake clock; 4 seated `u0..u3` via `setup(4)` or `sit` on a fresh `Table`):

```js
test('requester is yes; 3 of 4 yes passes early and sets the next mode', () => { /* propose u0 muflis; vote u1,u2 yes → passed; modeId === 'muflis' */ });
test('exactly half yes fails', () => { /* u0 propose, u1 yes, u2 no, u3 no → failed at the no that makes no >= 2 */ });
test('silence is no: time runs out → failed, requester in cooldown 2 minutes', () => { /* advance 10000 → failed; propose again → /Wait 120 seconds/; advance 120000 → allowed */ });
test('sitting out at the start: not eligible; sitting down mid-vote: cannot vote', () => { /* u3 sits out; vote eligible === 3; new user sits → voteMode throws */ });
test('requester leaving cancels without cooldown; a voter leaving counts as no', () => {});
test('one vote at a time; disabled and current modes are refused; classic always enabled', () => {});
test('disabling the voted mode cancels the vote; disabling the next mode falls back to classic', () => {});
test('view: spectators see the vote but cannot vote', () => { /* buildView(table, 'spectator').me.vote.canVote === false */ });
```

Write each body with explicit `assert.equal`s on `outcome`, `table.modeId`, `vote` and thrown messages.

- [ ] **Step 2:** `node --test test/vote.test.js` → FAIL.
- [ ] **Step 3:** Implement per Interfaces (vote timer on `this.clock`; clear it in `destroy`).
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: live table vote to change the mode`.

---

### Task 5: Hand names and wild ranks in the view

**Files:**
- Modify: `server/game/view.js`
- Test: `test/view.test.js`

**Interfaces:**
- Consumes: hand mode (Task 3).
- Produces: `seats[i].hand: { name, cat, big } | null` — present only when `seats[i].cards` is present in that viewer's view; `me.hand` likewise for `me.cards`; `joker: Card | null` (public while the hand is in play or in result); `wildRanks: number[]` for the hand's mode and joker.

- [ ] **Step 1: Write the failing tests**:

```js
test('a viewer gets hand names only for cards they can see', () => {
  // classic, 3 players; u0 not seen: buildView(.., 'u0').me.hand === null; seats[1].hand === null
  // u0 sees: me.hand.name is a string; a spectator's view has every seats[i].hand === null
});
test('joker card and wild ranks are public', () => {
  // joker mode hand: buildView(table, 'spectator').joker deep-equals hand.joker; wildRanks === [joker.r]
});
```

- [ ] **Step 2:** `node --test test/view.test.js` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: server sends hand names, joker and wild ranks`.

---

### Task 6: Server wiring, persistence and stats

**Files:**
- Modify: `server/db.js` (`getTableMode`, `setTableMode`, `getEnabledModes`, `setEnabledModes`; `userStats` best hand from Classic hands only)
- Modify: `server/app.js` (Table construction, socket events, persistence)
- Test: `test/modes-server.test.js` (new), `test/stats.test.js`

**Interfaces:**
- Produces:
  - DB: settings keys `mode` (text) and `enabledModes` (JSON array) — read/written by the four functions, not by `getSettings` (which stays numeric).
  - Table built with `modeId: db.getTableMode()`, `enabledModes: db.getEnabledModes()`; `table.on('modeId', db.setTableMode)`.
  - Socket: `mode:propose { modeId }` → `table.proposeMode`; `mode:vote { yes }` → `table.voteMode`; `admin:modes { enabled: string[] }` (admin only; unknown ids refused) → `db.setEnabledModes` + `table.setEnabledModes`; `admin:users` reply gains `modes: [{ id, name, enabled }]`.
  - `userStats.bestHand`: only hands whose `summary.mode` is missing or `'classic'`.

- [ ] **Step 1: Write the failing tests**:

```js
test('a passed vote survives a restart', async () => { /* temp dbPath; 2 users seat; propose muflis; other votes yes; close; createApp same dbPath → app.table.modeId === 'muflis' */ });
test('admin turns modes on/off; non-admins cannot; classic stays on', async () => {});
test('propose/vote over sockets reach everyone as events and state', async () => {});
```

In `test/stats.test.js`: `'best hand counts classic hands only'` — apply two won hands via `db.applyHandResult` with summaries `{ mode: 'muflis', handName: 'Trail' }` and `{ handName: 'Pair' }` → `bestHand === 'Pair'`.

- [ ] **Step 2:** Run the two files → FAIL.
- [ ] **Step 3:** Implement per Interfaces.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: modes persisted, wired to sockets and admin`.

---

### Task 7: Browser — mode on the table, vote card, hand names

**Files:**
- Modify: `public/index.html`, `public/js/table-view.js`, `public/js/app.js`, `public/js/admin.js`, `public/js/log-line.js`, `public/js/action-key.js` (no change expected — vote lives outside the bar), `public/css/table.css`, `public/css/ui.css`
- Test: `test/log-line.test.js`

**Interfaces:**
- Consumes: view fields from Tasks 4–5; socket events from Task 6; events `modeVote`, `modeVoteResult`, `modeChanged`, `handStart.mode`, `win.handBig`.

- [ ] **Step 1: Write the failing log-line tests**:

```js
test('hand start names the mode; vote results are logged', () => {
  assert.equal(logLine({ type: 'handStart', number: 42, boot: 10, mode: { id: 'muflis', name: 'Muflis' } }, name), 'Hand #42 — Muflis — boot 10');
  assert.equal(logLine({ type: 'modeVoteResult', outcome: 'passed', modeName: 'Muflis', yes: 3, no: 1 }, name), 'Vote passed (3–1): <b>Muflis</b> from the next hand');
  assert.equal(logLine({ type: 'modeVoteResult', outcome: 'failed', modeName: 'Muflis', yes: 2, no: 2 }, name), 'Vote failed (2–2): mode stays');
  assert.equal(logLine({ type: 'modeChanged', modeId: 'classic', reason: 'disabled' }, name), 'The admin turned that mode off: <b>Classic</b> from the next hand');
});
```

Update the existing `'existing lines are unchanged'` expectation to the new hand-start format when `mode` is absent: keep `'Hand #7 — boot 10'`.

- [ ] **Step 2:** `node --test test/log-line.test.js` → FAIL. Implement in `log-line.js`; → PASS.
- [ ] **Step 3:** Table UI:
  - remove the `evaluate` import from `table-view.js`; hand names from `seats[i].hand` / `me.hand`; confetti from `win.handBig`;
  - mode badge under the pot (`Muflis · lowest hand wins`; with `nextMode`: `Next hand: AK47`);
  - Joker: the face-up card beside the pot while `view.joker` is set;
  - cards whose rank is in `view.wildRanks` get class `wild` (gold ★ corner) in your hand and in revealed spots;
  - ☰ menu item `Change mode` (shown when `me.modeRequest.allowed`; else disabled with the cooldown) opens a mode list (enabled modes other than the next one, name + blurb); tapping sends `mode:propose`;
  - vote card `#vote-card`, floating like `#friendly-card` (stacked above it when both show, never in the action bar): `Bilal wants Muflis — lowest hand wins`, tally `Yes 2 · No 1 of 4`, 10 s bar, Yes/No buttons when `me.vote.canVote && !me.vote.mine`.
- [ ] **Step 4:** Admin panel: `Modes on offer` checkboxes (Classic checked and disabled) → `admin:modes`.
- [ ] **Step 5: Browser check** at 390×844 (same-origin iframe, as in the fixes plan) with 3 scripted players + 1 in the browser: start a vote from the menu; the action buttons' `getBoundingClientRect()` and DOM nodes are unchanged while the vote card shows; vote passes → badge shows `Next hand: Muflis`, then `Muflis` after the deal; in a Joker hand the face-up card shows and wild cards are starred; admin checkboxes toggle a mode off. `npm test` → all pass.
- [ ] **Step 6:** Commit `feat: modes and voting in the browser`.

---

### Task 8: README

- [ ] **Step 1:** README "Rules used" gains a **Game modes** section: the four modes (one line each, per spec §6), the vote (10 s, > 50% of seated players, silence = no, from the next hand, 2-minute cooldown after a failed ask), admin "Modes on offer". Commit `docs: README for game modes`.
