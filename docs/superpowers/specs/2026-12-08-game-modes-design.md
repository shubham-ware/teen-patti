# Teen Patti — game modes with a live table vote — Design

Date: 2026-12-08
Status: Approved 2026-12-08
Builds on: `fix/stability-and-phone-ux` (stability and phone UX fixes; not yet merged to `main`).

## 1. Intent

Colleagues want more variety than Classic Teen Patti. The table gets **game modes**: named rule
presets the server reads for each hand. Any seated player can propose a different mode; the table
decides with a **live 10-second vote**, and the change applies from the next deal.

The rules become **configurable** (the user's ask: "make it customisable which could help adapt
different modes") so later modes — 4-card, 999, others — are mostly a new preset plus a ranking
function, not an engine rewrite.

## 2. Goals

- Four modes in this release: **Classic, Muflis, AK47, Joker** (see §6).
- Any seated player can request a mode change; a 10 s live vote; passes on **> 50% yes**.
- The current mode is always visible at the table; a passed change is announced and applies from
  the next deal.
- The admin chooses which modes are on offer.
- Hand ranking for every show, side-show and pot-limit showdown follows the hand's mode.
- Every saved hand records its mode; stats stay correct.

## 3. Non-goals

- 4-card modes (pick your best 3) and 999 — need new card-picking/scoring UI; later, with the UX rework.
- Per-mode betting rules (boot, chaal/pot limits, timers stay table settings, same for all modes).
- Any change to side-bets, friendly show, session summary, leaderboard periods beyond what §9 says.
- Real money, as always.

## 4. Anti-goals

- A hand changing rules while it's being played.
- A few players flipping the mode while others aren't looking.
- Vote spam interrupting play.
- A player's cards or the hidden deck leaking through the new mode data (e.g. a wild-card hand name
  sent to someone who may not see those cards).
- Chip accounting changing in any way (modes only change who wins, never how the pot is paid).

## 5. Decided by the user

- Modes are chosen by the table: **request → live vote for 10 seconds → passes if more than 50% say yes**
  (replaces the earlier "dealer's choice" idea).
- Modes for this release: Classic, Muflis, AK47, Joker; 4-card and 999 left out. ("Good to go" on the
  proposal below.)
- Rules should be configurable so new modes are easy to add.

## 6. The modes

| Mode | Cards | Wild cards | Winner |
|---|---|---|---|
| **Classic** | 3 | none | today's ranking: Trail › Pure seq › Seq › Color › Pair › High card |
| **Muflis** | 3 | none | **lowest** hand wins: the Classic order exactly reversed (so 5-3-2 off-suit beats everything; A-A-A is worst) |
| **AK47** | 3 | every **A, K, 4, 7** | best hand the cards can make, wilds standing in for any card |
| **Joker** | 3 | after the deal one card from the rest of the deck is turned **face up** for all to see; every card of that **rank** is wild | as AK47 |

Wild-card rules (Claude's call, common house rules):
- A wild card becomes whatever card makes the **best possible hand** (any rank, any suit — even a card
  already dealt to someone else), **but the three cards of one hand must all be different cards**: a
  wild can't copy a card already in that hand (no A♠ A♠ 9♠), as in a real deck. (Claude's call, from
  the builder check: copies would let a "suited pair" score as a Color above natural Colors.)
- A hand made with wilds ranks exactly like the same natural hand (no "natural beats wild" bonus).
  Ties follow the existing tie rules (show: the asker loses; side-show: the requester loses;
  pot-limit: split).
- The hand name says it used wilds, e.g. "Trail (wild)".
- Joker: the face-up card is public for the whole hand (all players and spectators), shown at the
  centre of the table, and is not in anyone's hand.

## 7. Mode change vote

- **Who can ask:** any seated player who isn't sitting out, at any time (also mid-hand). They pick
  a mode from those the admin has enabled, other than the current/next one.
- **One at a time:** a request is refused while another vote is running.
- **Who votes:** players seated and not sitting out **when the vote starts**. The requester counts
  as an automatic **yes**. Players who sit down after it starts don't vote.
- **Passes:** yes votes **> 50% of those eligible voters**; **not voting counts as no**. (Claude's
  call, so a couple of players can't flip the mode while others aren't looking.)
- **Duration:** 10 s. It ends early as soon as the result is certain (yes > half, or no ≥ half).
- **Visible to all:** who asked, which mode, live yes/no tally, and a draining 10 s bar. Spectators
  see it but can't vote.
- **Result:** passed → "Muflis from the next hand"; the change applies at the next deal (a hand in
  play never changes rules). Failed → "Mode stays Classic".
- **Cooldown:** a player whose request fails can't ask again for **2 minutes** (Claude's call).
- **Leaving:** an eligible voter who stands up mid-vote counts as no; if the requester stands up,
  the vote is cancelled.
- **Persistence:** the table keeps a mode until another vote passes. The current mode survives a
  server restart (stored with the table settings).
- **Pause/drain:** a vote may still run while the table is paused; it only changes the next hand.
- **Edge cases (Claude's calls, from the builder check):**
  - A player who stood up mid-hand isn't seated, so can't start or join a vote.
  - The mode on offer in a request must differ from the mode that will apply at the next deal
    (so "go back to Classic" is allowed while Muflis is waiting to start).
  - A cancelled vote (requester left, mode turned off) doesn't start the requester's cooldown.
  - What's stored for a restart is the mode that will apply at the next deal.

## 8. Admin

- New table setting: **modes on offer** (checkboxes; Classic always on).
- Turning off the current or waiting mode: the table switches to Classic from the next deal, with a
  note to the table. A running vote for a mode that gets turned off is cancelled.
- (Claude's call) No admin "set mode now" button — the vote is the way to change mode.

## 9. Stats and history

- Each saved hand's summary records its `mode`.
- Hands saved before this change have no mode and count as Classic.
- "Best hand" on the stats page counts **Classic hands only** (Claude's call: a Muflis "win with High
  Card" or a wild-made Trail isn't comparable). Win rate, net, streaks, best pot count all modes.
- The hand log names the mode at each hand start: "Hand #42 — Muflis — boot 10".

## 10. Approaches (how it's built)

1. **Rules object per mode, read every hand (chosen).** A mode is a preset: `{ id, name, wild(card,
   hand) → bool, compare(a, b, ctx) → -1|0|1, evaluate(cards, ctx) → { name, … }, dealExtras(deck) }`.
   The `Table` takes the mode at deal time and calls its functions wherever it compares hands today.
   Adding a mode = one preset + its tests. This is what the user asked for ("customisable").
2. **Admin toggles only** (e.g. "lowest wins" checkbox). Rejected: can't express wild cards; each
   new mode would need new toggles and special cases.
3. **A separate engine per mode.** Rejected: duplicates the hand state machine (betting, side-show,
   friendly show, side-bets, timers, pause), so every fix would have to be made N times.

Vote model alternatives considered: dealer's choice (replaced by the user), admin sets mode, random
from proposals. The user picked the vote.

## 11. Shape of the change

- **`server/game/modes.js`** (new, no Node APIs, shared with the browser like `evaluate.js` is):
  the presets above and `modeById(id)`. Classic wraps today's `evaluate`/`compareHands` unchanged.
- **Wild-card evaluation:** best hand over all substitutions of each wild by any of the 52 cards.
  (2 wilds + X can't beat Trail of X except when X is A — shortcuts allowed; max 3 wilds.)
- **`Table`:**
  - holds `mode` (current) and `nextMode` (applies at next deal); the hand stores the mode it was
    dealt under and, for Joker, the face-up card;
  - every `compareHands`/`evaluate` call goes through the hand's mode;
  - the vote: `proposeMode(userId, modeId)`, `voteMode(userId, yes)`, timer on the table clock,
    emits `modeVote`, `modeVoteResult`, `modeChanged` events; `actionsFor` gains `canProposeMode`.
- **`buildView`:** `mode`, `nextMode`, the vote (requester, mode, eligible count, yes/no, `endsIn`, my
  vote), Joker card, and **hand names computed on the server** for every card set the viewer may
  see (`me.handName`, `seats[i].handName`) — the browser stops evaluating hands itself, since wild
  rules depend on the mode and the joker. Browser code that checks hand names as text (e.g. the confetti for
  'Trail' / 'Pure Sequence' in `table-view.js`) switches to a category the server sends with the name.
- **Persistence:** `mode` and `enabledModes` stored in `settings` (today `getSettings` coerces every
  value to a number — mode values are strings and need handling). `handEnd` summary gets `mode`.
- **Browser:** mode badge by the pot; Joker face-up card at the centre; wild cards in your hand
  marked; "Change mode" in the ☰ menu (opens a mode list); a vote card with Yes/No, tally and bar,
  stacked with the friendly-show card (never moving the action buttons — same rule as the friendly
  show fix); admin panel checkboxes for modes on offer.

## 12. Testing

- Ranking per mode: Muflis full reversal incl. A-2-3 and A-K-Q; AK47/Joker substitutions (1, 2, 3
  wilds), wild-made vs natural tie, hand names with "(wild)".
- Engine: showdown/side-show/pot-limit use the hand's mode; mode change never affects a hand in play;
  Joker card dealt from the deck (not duplicated in hands) and public in every view.
- Vote: eligibility snapshot, requester auto-yes, silence = no, early end, cooldown, one at a time,
  requester leaving cancels, voter leaving = no, spectators can't vote, disabled modes refused,
  persists across restart.
- Views: no hand name for cards the viewer can't see.
- Browser: vote card at 390×844 doesn't move the action buttons; joker and badge visible.
- All existing tests keep passing.

## 13. Left to the builder

- Exact preset object shape and file split inside `server/game/`.
- Wild-substitution algorithm/shortcuts (must be exact, not heuristic).
- Socket event names and payload shapes.
- Visual styling of badge, joker card, wild marker, vote card; copy for messages not fixed above.
- Commit granularity.
