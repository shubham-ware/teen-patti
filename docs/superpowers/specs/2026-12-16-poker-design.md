# Poker tables — design

Date: 2026-12-16. Status: written after "dive in" — the user asked for a poker table mode ("a complete new
engine, at a different route, at selection screen at the home page between available table modes") and opted
out of further questions. Every rule below that the user did not state is **our call**, and is marked once here:
the variant, blinds, seats, what is left out, how it plugs into the lobby and admin.

## Intent

The office plays Teen Patti on this server. They want a second game, poker, on the same server: listed in the same
lobby, created the same way, played with the same accounts and the same chip balance. A poker table is a table like
any other — the one-seat rule, away alerts, idle close, restart drain, admin close/resume all hold — with its own
engine and its own screen.

## Goals

- **No-Limit Texas Hold'em** (our call: the poker most people know). Two hole cards, five community cards,
  preflop / flop / turn / river betting, small and big blinds.
- **All-in and side pots.** A player can always call or bet with what they have left; they can win from each
  other player at most what they matched.
- **The lobby lists poker tables** next to Teen Patti tables, with a **Poker** entry in the mode filter.
  Row: name, "Poker · Hold'em", seats filled / 9, "blinds 5/10".
- **Create a poker table** from the lobby's create form: a game choice (Teen Patti / Poker). For poker there is no
  mode; the boot choice (10, 50, 100, 500, 1000) becomes the **big blind**; the small blind is half of it.
  Every other create rule is unchanged (name 1–24, one open table per creator, 20 tables at most, refused while
  the server is restarting).
- **Its own route:** a poker table lives at `/poker/<id>`. `/t/<id>` of a poker table (old links, the away
  banner's Go) lands on the same table and the address is corrected to `/poker/<id>`; `/poker/<id>` of a Teen
  Patti table is corrected to `/t/<id>` the same way.
- **Same chips, same accounts.** You sit with your whole balance, as at Teen Patti. Moving between a Teen Patti
  and a poker table follows today's move rule (finish or fold your hand first).
- **Same persistence:** a hand's chips are saved once, at hand end, as deltas that sum to zero
  (`applyHandResult`); a failed save pauses the table until the admin's Resume, exactly as today.
- **Same stats:** poker hands count in hands played / won, win rate, biggest pot, biggest win, streaks, the chart
  and the period leaderboards. "Best hand at a show" stays Teen Patti only (it already ignores non-classic modes).
- **Admin runs poker tables too:** the table picker lists them; per table it sets big blind and turn seconds;
  close and Resume work as for Teen Patti.

## Non-goals (first version)

- Dealers and tipping, spectator side-bets, mode votes, side-show / friendly show, reactions at poker tables.
- Other poker variants (Omaha, limit, pot-limit), antes, straddles, run-it-twice, rabbit hunting, time bank.
- Choosing to muck or show at showdown: every player still in at showdown is shown.
- Buy-ins below your whole balance, rebuys, tournament play.
- Poker hands in "best hand" stats.

## Anti-goals (a failure even if it works)

- Chips created, lost or double-counted — at a split pot, a side pot, an all-in, a player leaving mid-hand, a
  failed save, a restart, moving between games.
- A player seeing anyone's hole cards before showdown, or the deck, in anything the server sends.
- A Teen Patti table behaving differently than before.
- A crash or a stuck table on a betting edge case (short all-in raise, everyone all-in, heads-up blinds,
  a player timing out or leaving at every point of a hand).

## The rules (our calls where the user didn't say)

- **Seats:** 9.
- **Dealt in:** seated, not sitting out, not leaving, with at least the big blind. A hand starts after the same
  5-second countdown once 2 such players are there.
- **Button:** moves to the next dealt-in seat clockwise every hand (first hand: the first dealt-in seat).
  Small blind left of the button, big blind left of that. **Heads-up:** the button posts the small blind, acts
  first preflop and last after the flop.
- **Action order:** preflop from the seat left of the big blind; after the flop from the first player still in
  left of the button.
- **Moves:** fold; check (nothing to call); call (the amount to call, or all you have); bet / raise *to* an
  amount; all-in. A bet is at least the big blind; a raise raises by at least the previous bet or raise in the
  round (the big blind preflop). Going all-in for less is always allowed. **An all-in that is less than a full
  raise does not reopen betting:** players who had already acted in the round may only call or fold when it
  comes back to them.
- **A betting round ends** when every player still in who isn't all-in has acted since the last full raise and
  matched the highest bet. If at most one player can still act and nobody owes chips, the remaining board is dealt
  with a short pause between streets (our call: 1 second each) and the hand goes to showdown.
- **Everyone else folds:** the last player takes the pot without showing — at most what each other player matched;
  chips nobody matched go back to whoever put them in (also when a bettor is folded by leaving or a kick).
- **Showdown:** best five of seven cards. Pots are built from what each player put in: a main pot and a side
  pot at each all-in level; folded players' chips are in the pots but they can't win them. Each pot goes to the
  best hand among the players eligible for it; a tie splits it, odd chips to the first tied winner clockwise from
  the button. A pot only one player is eligible for (an uncalled bet) goes back to them.
- **Hand names:** "Royal flush", "Straight flush", "Four of a kind", "Full house", "Flush", "Straight",
  "Three of a kind", "Two pair", "Pair", "High card". A-2-3-4-5 is a straight (five-high).
- **Turn timer:** the table's turn seconds (default 30). On timeout: check if free, else fold. Two misses in a row
  sit the player out after the hand, as at Teen Patti.
- **Leaving mid-hand / admin kick:** the player is folded now (their turn or not), unless they have no decision left
  (all-in, or the board is being dealt out): then they stay in, can still win, and are paid. The seat frees after the hand.
  While that hand is still being played they can't sit at another table.
- **Result:** shown for the same 6 seconds as Teen Patti, then the next countdown.
- **Winning cards** (asked by the user): at showdown the five cards that made each winning hand are highlighted
  (the board cards and the winner's hole cards in it); the rest are dimmed. A fold win highlights nothing.
- **Session summary** ("leave with profit"): the same summary event as Teen Patti when a player stands.

## How it plugs in

- **Engine:** a new `PokerTable` with the same outer shape as `Table`, so the registry and the socket layer keep
  working: `id`, `name`, `game: 'poker'`, `phase` (waiting / countdown / playing / result), `paused`,
  `seats[]`, `hand.players[seat].{userId, contributed}`, `hand.turn`, `hand.turnEndsAt`, `hand.turnId`, `seatOf`,
  `seatedUserIds`, `inLiveHand`, `handInPlay`, `sit`, `stand`, `setSittingOut`, `setConnected`, `setName`,
  `addChips`, `updateSettings`, `setPaused`, `unsaved`, `destroy`, and the events `change`, `event`, `handEnd`
  (same payload shape). `Table` gets `game: 'teenpatti'`.
- **Per-player view:** its own `buildPokerView(table, userId)`; the socket layer picks the view by `table.game`.
  The view says `game: 'poker'` so the browser knows which screen to show.
- **Registry:** `create` takes `game`; it branches where the games differ (no modes, no dealer desk, the
  settings keys). `list()` rows say which game they are.
- **Socket layer:** `act` passes an `amount` too. Teen-Patti-only events (side-bets, side-show, friendly show,
  mode vote, tips, reactions, dealer admin, per-table modes) answer "Not available at a poker table" there.
- **Database:** the `tables.game` column already exists; `createTable` writes it. A poker table's `mode` is
  `holdem` and its mode list empty. Hand summaries carry `mode: 'poker'` and the board.
- **Browser:** the lobby (row text, filter, create form), the route, a new poker screen, poker log lines,
  and the admin panel's per-game settings. The poker screen reuses the felt, seat, card, chip and timer styles.

## Approaches

1. **A separate engine class behind the same outer shape (chosen).** The registry, socket layer, persistence,
   drain and away alerts stay one code path for both games; the game rules don't mix. Costs a little interface
   discipline: everything outside the engine may only use the shared shape.
2. **Generalise `Table` into a game-agnostic base with Teen Patti and poker subclasses.** Cleaner in theory, but
   it rewrites the 850-line engine we just reviewed for chip safety, for no change a player would see.
3. **A second server process for poker.** Two databases or a shared one across processes, two deploys; the
   one-seat rule and the shared balance stop being a lookup. Rejected.

## Left to the builder

Exact screen layout within the existing look, animation timing, log line wording, the raise control's presets
(our suggestion: min, ½ pot, pot, all-in), and internal structure of the engine.
