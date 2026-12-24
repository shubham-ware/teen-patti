# ♠ Teen Patti

A casino-style Teen Patti (and No-Limit Hold'em) table that anyone can join from a phone or laptop.
**Play chips only: no real money, no prizes.** Chips can't be bought, sold or cashed out. 18+.

Players sign in with Google. A new account gets 10,000 chips; an empty account (under 10 chips) is
topped back up to 10,000 by itself, at most once every 24 hours. Refills and admin top-ups are rebuys,
not winnings.

## Run it locally

Needs Node.js 22.13 or newer (built-in SQLite).

```bash
npm install
GOOGLE_CLIENT_ID=<your client id> ADMIN_EMAILS=you@example.com npm start
```

Open http://localhost:3000 (Google sign-in works on `localhost` and on `https://` sites, not on a bare
`http://10.x.x.x` address). Data lives in `data/teenpatti.db` (change with `DB_PATH=...`). Use another port
with `PORT=4000`.

## Settings (environment variables)

| Variable | What it does |
|---|---|
| `GOOGLE_CLIENT_ID` | The OAuth client id from Google Cloud. Without it nobody can sign in. |
| `ADMIN_EMAILS` | Comma-separated Google emails that become admins when they sign in. Keep it out of git. |
| `TRUST_PROXY` | `1` on Railway: take the visitor's IP from `X-Forwarded-For` (rate limits) and send HSTS. |
| `SENTRY_DSN` | Optional: report server errors to Sentry. |
| `TZ` | The server's time zone, e.g. `Asia/Kolkata`. The owner dashboard's "today", daily charts and busiest hours use it. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Turn the shop on (all three). Without them the shop is off and its webhook answers 404. Keep them out of git. |
| `RAZORPAY_VIP_PLAN_ID` | Turns VIP on: the id of a monthly plan made in the Razorpay dashboard. |
| `PUBLIC_URL` | The site's address, e.g. `https://teenpatti.example.com`: where Razorpay sends players back after paying. |
| `DONATE_URL` | Optional: a Razorpay Payment Page (or any page) for **Support the game** in the ☰ menu. |
| `DB_PATH`, `DEALERS_DIR`, `BACKUP_DIR` | Where the database, dealer pictures and daily backups go (defaults: on the Railway volume, or `data/`). |

## Shop setup (Razorpay, once)

Nothing is charged until you set this up. Do a quick legal/GST check before taking real money.

1. Make a Razorpay account. Try everything with **test mode** keys first.
2. **API keys:** Settings → API Keys → generate. Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
3. **Webhook:** Settings → Webhooks → add `https://<your site>/api/razorpay/webhook` with a secret of your choosing (set it as `RAZORPAY_WEBHOOK_SECRET`). Tick these events: `payment_link.paid`, `refund.processed`, `subscription.activated`, `subscription.charged`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`.
4. **VIP (optional):** Subscriptions → Plans → a monthly plan at the VIP price. Set its id as `RAZORPAY_VIP_PLAN_ID`.
5. Set `PUBLIC_URL`, redeploy, and buy something in test mode: the item should appear in the shop a moment after paying.

## Google sign-in setup (once)

1. Google Cloud console → **APIs & Services → OAuth consent screen**: app name, support email, and the
   links to `https://<your domain>/privacy` and `/terms`. Publish it (Testing mode only lets listed test users in).
2. **Credentials → Create credentials → OAuth client ID → Web application.**
3. **Authorised JavaScript origins:** `https://<your Railway domain>` and `http://localhost:3000`. No redirect URIs are needed.
4. Copy the client id into `GOOGLE_CLIENT_ID`.

## Deploy on Railway

1. Railway → **New Project → Deploy from GitHub repo** → pick this repo. `railway.json` sets the build/start.
2. On the service, **add a Volume** (any mount path, e.g. `/data`). The DB goes there automatically
   via `RAILWAY_VOLUME_MOUNT_PATH`; without a volume every deploy wipes all accounts and chips.
3. **Variables:** `GOOGLE_CLIENT_ID`, `ADMIN_EMAILS`, `TRUST_PROXY=1`, `TZ` (e.g. `Asia/Kolkata`), and optionally `SENTRY_DSN`. For the shop, see **Shop setup** above.
4. **Settings → Networking → Generate Domain** (or add your own), then add it to the Google client's origins.
5. **Volume → Backups:** turn on scheduled backups. The server also writes a daily copy of the database to
   `backups/` on the volume and keeps the last 7, which covers bad writes but not a lost volume.
6. Point an uptime monitor at `https://<your domain>/healthz`.

Keep it at **1 replica**: the table state lives in memory. Around 100 players online fits comfortably.

A deploy doesn't cut a hand off: when Railway asks the old server to stop, it deals no new hand,
lets the hand in play finish (up to ~2 minutes, `drainingSeconds` in `railway.json`), then exits. If
the hand runs longer, or the server crashes, the hand is cancelled and everyone's chips are back to where
they were before it (chips are saved once per hand, at its end).

## Leaderboard and stats

- **Period:** Today, This week (from Monday) or All time, on your device's clock. All time ranks by chips now; Today and This week rank by chips won or lost in that period (side-bets included).
- **Sort:** Chips, Win rate (hands won ÷ hands played; players with fewer than 10 hands all time, 5 this week or 3 today go below) or Best pot.
- **Tap a player** (or ☰ → My stats) for their stats: chips, win rate, best hand won at a show, biggest win, current streak and longest win streak, chips won at the table and from side-bets, and a chart of their chips over time.

## Lobby and tables

- **The lobby** is at `/`: every open table with its name, mode, boot and seats filled. Tap one to go to it; each table has its own link, `/t/<id>`, which you can share. The main table (id 1) is always there.
- **Create a table** from the lobby: a name (1–24 characters), the starting mode (any the admin has on offer) and a boot of 10, 50, 100, 500 or 1000. Each player can have one open table at a time, and there can be 20 tables at most. A table you create closes by itself after 10 minutes with nobody playing at it: no hand on, and nobody seated who is both connected and not sitting out (anyone still seated stands up with their chips). The main table never closes. No table can be created while the server is restarting.
- **One seat at a time:** you sit at one table only. To sit at another table you move there with your chips; finish your hand or pack first.
- **Away alerts:** when you are on the lobby or looking at another table, a banner tells you when it is your turn at your table or someone there asks you for a side-show, with a button to jump back. It doesn't show on that table's own screen.

### Poker tables

Pick **Poker** in the create form for a No-Limit Texas Hold'em table: the big blind is one of 10, 50, 100, 500 or 1000 and the small blind is half of it. A poker table's link is `/poker/<id>`; the lobby's **Poker** filter shows only poker tables.

- **9 seats.** You are dealt in when seated, not sitting out and holding at least the big blind; a hand starts after the 5-second countdown once two such players are there.
- **Button and blinds:** the button moves one dealt-in seat clockwise every hand; small blind left of it, big blind left of that. Heads-up, the button posts the small blind, acts first before the flop and last after it.
- **Moves:** fold, check, call, bet or raise *to* an amount, all-in. A bet is at least the big blind; a raise is at least the previous bet or raise in the round. Going all-in for less is always allowed, but it doesn't reopen the betting for players who already acted.
- **Streets:** two hole cards each, then the flop (3), turn (1) and river (1), with a betting round before each and after the river. If nobody is left to bet against, the rest of the board is dealt a second apart.
- **Winning:** everyone else folds and the last player takes every pot without showing; otherwise the best five of seven cards wins (A-2-3-4-5 is a straight). Each all-in makes a side pot; each pot goes to the best hand among the players in it, a tie splits it (odd chips to the first winner clockwise from the button), and an uncalled bet goes back to whoever made it. Nobody wins more from a player than they matched: chips a folded player put in above everyone still in go back to them.
- **Hand names:** Royal flush › Straight flush › Four of a kind › Full house › Flush › Straight › Three of a kind › Two pair › Pair › High card.
- **Timer:** the table's turn seconds (default 30); running out checks if that's free, else folds. Two timeouts in a row sit you out after the hand. Leaving or being removed mid-hand folds you at once, unless you have no decision left: an all-in player, or anyone still in while the rest of the board is being dealt out, stays in and can still win. Either way the seat frees after the hand; if you're still in it, you can sit down again once it ends.
- **Not at a poker table:** dealers, tips, side-bets, game modes and reactions are Teen Patti only.

## At the table

- **Reactions:** seated players tap 😀 and pick 👍 😂 😱 🔥; it floats up from their seat on every screen (one a second).
- **Side-bets** (for people watching, not seated): back one player to win the hand, from the boot up to your balance. All side-bets on a hand form one pool; those who backed the winner share it in proportion to their bets. Nobody backed the winner: every bet is returned. Open in the first round only, until every player has moved or someone packs. One per hand; you can't sit down until it's settled.
- **Session summary:** when you leave your seat you get a card with your chips at the start and end, rebuys (admin top-ups, not counted as winnings), net won or lost, hands and wins. The table gets a one-line note.

## Accounts

- **Sign in with Google.** First time: pick a username (2–16 letters, digits, spaces or _; staff-looking names such as "admin" are reserved). Your email is never shown to other players.
- **Played here before the switch to Google?** After signing in with Google, choose **I played here before**, then enter your old username and 4-digit PIN once. Your chips and stats come with you, and from then on you sign in with Google. 5 wrong PINs lock that username for 30 s; each further lockout doubles, up to 15 minutes. Forgot your PIN? An admin can reset it so you can link.
- Sign in on as many devices as you like. A sign-in ends after 30 days unused. ☰ → **Log out everywhere** ends all of them.
- ☰ → **Delete my account** (type your username to confirm; stand up first): your username, email, Google link and chips are removed; hands you played stay in the history without your name.
- [Terms](public/terms.html) · [Privacy](public/privacy.html) (served at `/terms` and `/privacy`).

## Shop

Players open ☰ → **Shop**. Everything sold is looks or perks; **nothing gives chips, refills or an edge in a hand**, and the chip ledger never sees a payment.

- **Card backs** (₹49): everyone sees them on your cards. **Table felts** (₹49): only you see yours. **Badges** (₹29): an emoji by your name at the table. **Party reactions** (₹29): 🎉 😎 🙏 💸.
- **VIP** (₹149/month): private tables (hidden from the lobby, joined only with their invite link from ☰ → **Copy invite link**), two open tables instead of one, and a ★ by your name. VIP lasts until the paid month ends plus 3 days' grace; **Stop renewing** in the shop cancels the renewal at Razorpay (the paid month stays), and deleting the account cancels it at once. Buying again before paying reuses the same link, so nobody is billed twice.
- Buy takes you to Razorpay's page and back. The item arrives when Razorpay's signed webhook does, usually within seconds. A refund made in the Razorpay dashboard takes the item back.
- Prices live in `server/shop/catalog.js`.
- **Admin:** Settings lists the latest 50 payments; each player has **Give** and **Take back** for any item (gifts, mistakes). The owner dashboard shows **revenue today** once the shop is on.

## Owner dashboard

Admins open `/admin` (☰ → **Dashboard**, or ⚙️ from the lobby) to see how the house is doing. It refreshes on its own while it is open; nobody but admins gets these numbers.

- **Live** (every 2 s): players online and today's peak, open tables out of 20, players seated, hands in the last hour.
- **Growth** (every minute): signups today and this week, players active on each of the last 7 days, and the share of today's players who had played before.
- **Chip economy · today** (every minute): chips created (signups, refills, admin top-ups), chips removed (tips, deleted accounts), chips in circulation and how much that changed today.
- **The floor** (every 2 s): every open table with its game, seats taken, hand number, pot and whether a hand is on, paused or the table is about to close. Tap a table to open it. Each seated player has **Remove** (stands them up) and **Ban**; both ask for a second tap. Cards are never shown.
- **Watchlist:** what needs a look. Each alert clears when it stops being true; **Dismiss** hides it for every admin until then.
  - **Chip flow:** one player lost 20,000 or more to the same player over 5 or more hands in the last 24 hours (checked every 5 minutes).
  - **New account dump:** an account up to 48 hours old lost 90% of its starting chips in its first day, 80% of that to one player (checked every 5 minutes).
  - **Big pot:** a hand with a pot of 50,000 or more (shown for an hour).
  - **Sign-in burst:** 50 or more refused sign-ins in 10 minutes (shown for an hour).
  - **Hand not saved:** a table paused because a hand couldn't be saved, until **Resume** saves it.
- **Popular** (every minute): today's hands by game, the busiest 2 hours over the last 7 days, and today's top 5 winners (banned and deleted players left out).

Online counts are recorded every 5 minutes and kept for 30 days. "Today" starts at midnight in the server's time zone (`TZ`).

## Admin settings

**Settings** on the dashboard, or ⚙️ at a table, opens the admin settings (on that table, if you're at one). Admins can run every table. The **table picker** at the top chooses which table the Players, Dealers, Modes at this table and Table settings sections work on:

- **Add chips** to any player (also works mid-hand — it tops up their balance, not the pot)
- Reset a forgotten PIN, so a player can link their old account (logs that player out on every device)
- **Ban / Unban** a player (not an admin): a ban stands them up, logs them out everywhere and stops them signing in
- **Resume table** — shown only if a finished hand couldn't be saved; the table pauses until it is saved
- Make / remove admins
- **Table settings** for the picked table: boot, chaal limit, pot limit, turn timer (apply from the next hand)
- **New table defaults:** chaal limit, pot limit and turn timer used by tables created from now on (existing tables keep theirs), plus the global starting chips, dealer shift and tips per level
- **Modes:** "Modes on offer" is the global list; "Modes at this table" is that table's own list. A mode is in play at a table only when it is on in both. Classic is always on.
- **Close table:** shown for any table except the main one. A hand in play finishes first, then the table closes and everyone is sent to the lobby.

## Rules used

- Boot goes into the pot; everyone starts **blind**. Tap your cards (or **See**) to look.
- Blind chaal = current stake; seen chaal = 2× stake. **Raise** doubles the stake.
- **Side-show** (seen players, 3+ left): compare privately with the previous player, who may accept or deny. Lower hand packs; a tie goes against whoever asked.
- **Friendly show** (free, packed players only): ask any player still in the hand who has seen their own cards to show them to you (blind players can't be asked). They get Accept / Deny (15 s, no answer = deny); the hand and their turn carry on meanwhile. Only you see the cards; the table only sees who asked whom and the answer. One ask per player per hand, one open ask at a time.
- **Show** when two remain: costs 2× stake, blind or seen; hands revealed to all; a tie goes against whoever asked.
- Chaal limit (default 128× boot) stops raises; pot limit (default 1024× boot) forces a showdown among everyone left, ties split the pot.
- Hand ranking: Trail › Pure sequence › Sequence › Color › Pair › High card. A-K-Q is the top sequence, A-2-3 second.
- 30 s turn timer; running out packs you. Two timed-out hands in a row → sitting out (tap "I'm back").

### Game modes

Change the mode from ☰ → **Change mode**. Four modes:

- **Classic:** today's rules.
- **Muflis:** lowest hand wins (the Classic order reversed).
- **AK47:** every A, K, 4 and 7 is wild.
- **Joker:** after the deal, one card is turned face up beside the pot; every card of that rank is wild.

A wild card becomes whatever card makes the best hand, but the three cards of a hand are always all different. A wild-made hand ties with the same natural hand, and its name gets a "(wild)" suffix, e.g. "Trail (wild)".

- **Vote:** any seated player who isn't sitting out or leaving can ask. The vote lasts 10 s and passes when more than half of the voters say yes, so exactly half fails. Voters are the seated players who aren't sitting out or leaving when it starts; the asker counts as yes and silence counts as no. It ends early once the result is certain. Only one vote runs at a time.
- A passed vote applies from the next hand; the hand in play never changes.
- A failed ask puts the asker on a 2-minute cooldown; a cancelled vote doesn't. A vote is cancelled if the asker leaves their seat; a voter who leaves counts as no.
- **Admin:** "Modes on offer" (all tables) and "Modes at this table" together control which modes can be voted for. Classic is always on. Turning off the next hand's mode returns the table to Classic from the next hand; turning off a mode being voted on cancels the vote.
- The "best hand" stat counts Classic hands only.

## Dealers

Each table has one dealer at a time, who works a shift of `dealerShiftHands` hands (default 10). She changes only between hands, just before the next deal, with a "<name> takes over the table" banner. In the admin settings' Dealers section, **Pick next** chooses who takes the next shift, and **Change now** switches at the end of the hand in play (or straight away if no hand is on).

**Tipping:** tap the dealer, or use ☰ → **Tip the dealer**. Amounts are 10, 50 or 100. You can tip while seated and between hands, or after you pack or while sitting out, but not during a live hand or while your last hand is still being saved. Each player can tip once every 3 seconds, and never more than their chips. Tipped chips leave the game: they come off your balance and count as a loss on the leaderboard.

**Tips never change the cards, the shuffle or the odds.**

**Levels:** every `dealerLevelTips` chips (default 100) tipped during a shift raises her a level, up to her highest image. A level never drops during a shift, and resets to 0 when the next shift starts. ☰ → **Show dealer levels** lets you see her level pictures; it is off by default and remembered on that device. With it off you always see level 0, though the level badge still shows once she's past level 0.

**Images:** the admin creates dealers and uploads one image per level, in order, starting at level 0. Images can be replaced. Upload JPEG, PNG or WebP up to 2 MB (the server checks the real file type); 4:5 at 592×756 or larger works best. Use only pictures you have the right to use. Images are stored on the Railway volume in a `dealers` folder (or `data/dealers` locally; `DEALERS_DIR` overrides this). They are never in git, and only signed-in players can load them. There is no built-in dealer: until a dealer has a level-0 image, the table shows no dealer and nobody can tip.

## Develop

```bash
npm test
```

`server/game/` is the pure game engine (`table.js`), hand ranking (`evaluate.js`) and the
per-player view (`view.js`) that keeps other players' cards off the wire. `server/app.js`
wires HTTP + Socket.IO + SQLite. `public/` is the browser client (no build step).
Design and plan: `docs/superpowers/`.
