# Teen Patti — going public

Date: 2026-12-24. Follows the hosted Railway deploy (one replica, SQLite on a volume).

## Intent

The game was built for 5–10 colleagues. The user wants strangers on the internet to play it:
about 1,000 accounts and ~100 people online at the busiest time. Today anyone can create unlimited
accounts with 10,000 free chips each, PINs are 4 digits, sessions never expire, the built-in
dealer photo isn't ours, and nothing on the site says "play chips only".

## Decisions (from the grill, 2026-12-24)

- **Not stateless.** Stay on one replica with the table in memory. Deploys already finish the hand in
  play (drain). A crash cancels the hand in play and nobody loses chips (chips are written once per
  hand, at the end). ~100 online is ~10–15 tables: under the 20-table cap and far under what one
  Node process handles. Revisit if crashes stop being rare or the number online passes ~150.
- **Google-only sign-in.** Old username + PIN accounts link to a Google account once; PIN login
  then goes away.
- **10,000 chips** for a new account (unchanged `startingChips`).
- **Daily refill:** an empty account is topped back up to 10,000 by itself, at most once every
  24 hours. Refills are recorded like admin top-ups: rebuys, not winnings.
- **No default dealer.** Riya and `public/img/dealer.jpg` are deleted.

## Defaults the user did not set (veto any)

| Item | Default |
|---|---|
| "Empty" for the refill | fewer than 10 chips (the smallest boot / big blind in the create form) |
| Session lifetime | ends after 30 days unused; each use pushes it out |
| No dealer uploaded | the table shows no dealer area and tipping is off |
| Dealer level pictures | kept; only admins upload them |
| Username | still chosen by the player (2–16 letters, digits, spaces, _), never the Google name or email |
| Reserved usernames | admin, administrator, moderator, mod, dealer, system, support, staff, owner (any case, spaces and _ ignored), plus a short list of slurs |

## Design

### 1. Google sign-in

- Browser: Google Identity Services button (`https://accounts.google.com/gsi/client`). It hands the
  page an ID token (a signed JWT).
- Server verifies the token itself, no new dependency: fetch Google's keys from
  `https://www.googleapis.com/oauth2/v3/certs` (cached per `Cache-Control`), check the RS256 signature
  with `node:crypto`, then `iss` (accounts.google.com), `aud` (= `GOOGLE_CLIENT_ID`), `exp`, and
  `email_verified`. Tests inject a fake verifier into `createApp`.
- `users` gets `google_sub` (unique, nullable) and `email`. The PIN columns stay (SQLite can't drop
  NOT NULL cheaply); new accounts store empty strings there.
- Endpoints (replace `/api/login` and `/api/register`):
  - `POST /api/google {credential}` — known `sub`: returns `{token, user}`. Unknown: returns
    `{needsAccount: true, pending}`; `pending` is a random id the server holds for 10 minutes with
    the verified `sub` and email.
  - `POST /api/google/create {pending, username}` — new account with 10,000 chips.
  - `POST /api/google/link {pending, username, pin}` — links an unlinked old account after checking
    its PIN; the wrong-PIN lockout applies. Once linked, that account's PIN never works again.
- Admins: `ADMIN_EMAILS` (comma-separated) makes those Google accounts admins when they sign in.
  "The first account becomes admin" is removed. Existing admins stay admins.
- Consequence: Google only signs in on `https://` sites or `http://localhost`, so the office-LAN mode
  (`http://10.x.x.x:3000`) stops working. Local development on `localhost` still works after adding it
  as an authorised origin on the Google client.

### 2. Sessions

- `sessions.last_used`; a session unused for 30 days is refused and deleted. Using it updates
  `last_used` (at most once an hour, to spare writes).
- ☰ → **Log out everywhere**: deletes every session of the player and disconnects their sockets.

### 3. Chip refill

- When an account has fewer than 10 chips and its last refill was 24 hours ago or more (or never), it
  is topped up to 10,000. Checked when the player connects and after each hand result or tip that
  changes their balance.
- Ledger reason `refill`. The Today / This week leaderboard and win rate already only count `hand`,
  `sidebet` and `tip`, so refills don't count as winnings. The session summary counts them with
  rebuys. If the player is seated, their seat balance is topped up too (same path as an admin
  top-up). `users.last_refill_at` holds the time.
- A toast tells the player: "Out of chips — here's 10,000. Next refill in 24 hours."

### 4. Moderation

- **Ban** (admin panel): sets `users.banned_at`, deletes their sessions, disconnects them and stands
  them up (same path as kick). A banned Google account can't sign in or create a new account.
  **Unban** clears it.
- **Delete my account** (☰): the player confirms by typing their username. Their row is kept for the
  hand history and ledger, but the username becomes `deleted-<id>`, `google_sub`, email and sessions
  are cleared, and chips go to 0. Not allowed while seated, while a hand they stood up from or a side-bet is
  still on. A hash of the Google account id is kept: signing up again with it starts at 0 chips and waits
  24 h for a refill. Banned and deleted players are left off the leaderboards.
- **Username check** on create: the reserved list above.

### 5. Dealer

- Delete `public/img/dealer.jpg` and Riya (server `RIYA`, client fallback). With no uploaded dealer
  that has a level-0 image, the table shows no dealer, the tip button and ☰ → Tip the dealer are hidden,
  and the server refuses tips.

### 6. Abuse limits

- Per-IP limit on the `/api/google*` endpoints: 20 requests a minute. The client IP is the last
  `X-Forwarded-For` entry (the one Railway's proxy added) only when `TRUST_PROXY=1` (set on Railway), else the socket address.
- Per-socket event limit: at most 20 events a second; extra events are refused with
  "Slow down". Existing per-action limits (reactions, tips, lobby) stay.

### 7. Notices and pages

- Sign-in screen: "Play chips only. No real money, no prizes. Chips can't be bought, sold or cashed
  out. 18+." and "By signing in you agree to the Terms and Privacy."
- `/terms` and `/privacy` (static pages). Terms: free play chips with no value, no trading chips for
  anything of value, one person may be banned for cheating, alt accounts or abuse, 18+. Privacy: we
  store your Google account id, email, username, game history and chips; no ads, no tracking, no
  selling; delete your account from ☰. Not legal advice: the user should check before promoting it.
- README rewritten for the public site (the office-LAN text goes).

### 8. Security headers

On every HTML response: `Content-Security-Policy` (`default-src 'self'`; scripts `'self'` and
`https://accounts.google.com/gsi/client`; frames and styles also allow `https://accounts.google.com/gsi/`;
`img-src 'self' data: blob:`; `connect-src 'self' https://accounts.google.com/gsi/`;
`frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
and `Strict-Transport-Security` when the request came in over https.

### 9. Operations

- **Backups:** once a day the server writes `VACUUM INTO` copies to `<volume>/backups/`, keeping the
  last 7. That covers bad writes, not a lost volume: the user also turns on Railway's volume backups.
- **Errors:** `@sentry/node`, only when `SENTRY_DSN` is set. Log and report unhandled rejections.
- **Uptime:** an external monitor on `/healthz` (set up once the domain is live).

## Not doing

- Stateless / multiple replicas, Redis.
- Captcha: Google sign-in already costs a would-be alt maker a Google account.
- Buying chips, chat.

## Open risks (ranked)

1. Gmail alts still bring in 10k a day each. Today / This week / win rate stay honest; **All time
   ranks by balance** and can be inflated. Mitigation: ban.
2. Linking needs the old PIN, so someone who already knows a colleague's PIN can take that account.
   The window closes once everyone has linked.
3. A crash cancels the hand in play.

## Testing

- Unit: token verification (good, bad signature, wrong `aud`, expired, unverified email), refill rules
  (threshold, 24 h, seated top-up, ledger reason, leaderboard unaffected), session expiry,
  username reserved list, ban/unban, delete account, rate limits.
- Server tests keep using the injected verifier; the existing login helpers move to it.
- All existing tests keep passing.
