# Teen Patti — dealer shifts, tipping and dealer levels — Design

Date: 2026-12-08
Status: Awaiting approval
Builds on: `feat/game-modes` (PR #3, not yet merged to `main`).

## 1. Intent

The dealer in the middle of the table is one fixed photo today (`public/img/dealer.jpg`). The
user wants **variety**: a roster of dealers that the whole table shares, who take **shifts**. Players
can **tip the dealer** as a lucky ritual ("hopefully better cards"). Tips raise the dealer's
**level**, and each level shows a different image of that dealer, supplied by the admin.

## 2. Goals

- A roster of dealers; one is on shift; everyone at the table sees the same dealer.
- Shifts change automatically every N hands (admin setting), only between hands, with a short
  announcement at the table.
- The admin can pick who is on shift next and can change the dealer at the end of the current hand.
- A "Tip the dealer" action: fixed amounts, chips leave the game, the dealer reacts by name, a log line.
- Tips during a shift add up; crossing a threshold raises the dealer's level; each level shows that
  dealer's image for that level. The level resets when her shift ends.
- The admin creates dealers and uploads one image per level from the admin panel. Images are stored
  on the Railway volume, never in git, and served only to signed-in players.
- The current dealer, her level and the shift progress survive a restart.

## 3. Non-goals

- Tips changing the cards, the shuffle, the odds or anything about the game. The deck stays fair.
  The README says so plainly.
- Images found on the internet or of real people. The game shows only what the admin uploads.
- Each player having their own dealer.
- Per-dealer custom voice lines or animations beyond the shared reactions in §6.
- A vote to change the dealer.

## 4. Anti-goals

- Tips becoming pay-to-win in any way.
- Dealer images being reachable by anyone who isn't signed in, or ending up in the public repo.
- A tip changing a stack in the middle of a hand the player is still in (betting maths must not change).
- Tip spam flooding the table with animations.

## 5. Constraints

- Node ≥ 22, `node:sqlite`, Socket.IO 4, vanilla browser JS/CSS, no build step, **no new dependencies**
  (uploads are parsed without a library: one image per request as a raw body).
- Railway: single replica, one volume (`RAILWAY_VOLUME_MOUNT_PATH`) that already holds the database.
- The repo `shubham-ware/teen-patti` is public on GitHub.
- No change to betting, chips in play, side-bets, friendly show or game modes.
- All existing tests keep passing.

## 6. Approaches

1. **Images in the repo** (`public/img/dealers/...`). Simplest, but every image becomes public on
   GitHub and at a guessable URL. Rejected: the repo is public.
2. **Admin upload, stored on the volume, served only to signed-in players.** More to build (upload,
   checks, signed-in image loading), but the art stays private to the table and dealers change
   without a deploy. **Chosen by the user.**
3. Images on the volume with no upload form. Railway makes copying files onto a volume awkward;
   this is option 2 without the form. Rejected.

## 7. Behaviour

### 7.1 The roster

- A dealer has: an id, a name (1–20 characters), a position in the roster, and images for levels
  0, 1, 2, … Level 0 is required; a dealer is **ready** when she has a level-0 image.
  Her levels are her uploaded images in order; she has as many levels as images (no gaps: uploading
  level *n* requires level *n − 1*).
- The existing photo stays as the built-in dealer **"Riya"** with one level (level 0, from
  `public/img/dealer.jpg`). She is on shift whenever no uploaded dealer is ready, so the table never
  has an empty middle. *(Builder's name for her; the admin can rename uploaded dealers, not Riya.)*
- Shift order is roster order, skipping dealers who aren't ready. Riya is in the rotation only when
  no uploaded dealer is ready.

### 7.2 Shifts

- Setting `dealerShiftHands`: default **10**, range 1–100, in the existing admin settings form.
- A shift counts hands **dealt** while she is on shift. After the hand that completes the shift ends,
  the next dealer takes over **between hands** (before the next deal), never during a hand.
- The admin sees "On shift: Meera (hand 4 of 10) · Next: Kavya". The admin can:
  - **Pick next**: choose any ready dealer to be next (overrides roster order once).
  - **Change now**: the change happens at the end of the current hand, or immediately if no hand is
    in play.
- A shift change emits an event; the table shows a short banner "Kavya takes over the table" and a
  log line; the old image fades out, the new one fades in. The new dealer starts at level 0.
- Deleting the dealer on shift, or removing her level-0 image, ends her shift at the next point
  between hands (immediately if no hand is in play).
- While Riya is filling in, the first uploaded dealer to become ready takes over at the next point
  between hands, without waiting for Riya's shift to finish. *(My call: the admin wants to see new art.)*
- A tip made while the shift-ending hand is showing its result still goes to the outgoing dealer;
  the change happens just before the next deal. *(My call.)*

### 7.3 Tipping

- Amounts: **10, 50, 100** chips (buttons in a small tip sheet opened by tapping the dealer or from
  ☰ → Tip the dealer).
- Who can tip: a seated player who is **not currently in a live hand** (waiting, between hands, packed,
  or sitting out). This keeps every stack in play untouched (§4). A tip larger than the player's
  chips is refused.
- Rate: at most one tip per player every **3 seconds**.
- Chips leave the game: the player's balance drops, a ledger row with reason `tip` is written, and
  the leaderboard and stats see the drop like any other loss. Tips are final.
- Everyone sees: a chip flies from the tipper's seat to the dealer, a speech bubble
  "Thank you, Bilal — good luck!" (a few shared lines with the tipper's name, chosen at random), and a
  log line "Bilal tipped Meera 50". The deck and the cards are not touched.

### 7.4 Levels

- Shift tips add up across all players: `shiftTips`.
- Setting `dealerLevelTips`: chips needed per level, default **100**, range 10–1,000,000, in the
  admin settings form.
- Level = `min(floor(shiftTips / dealerLevelTips), levels − 1)`. Reaching a new level emits an event:
  the dealer's image changes for everyone, with a short flourish and a log line "Meera reached level 2".
- The level never goes down during a shift and resets to 0 at a shift change. If the admin deletes
  the image for the level she is on, she shows her highest remaining level. *(My call.)*
- **Per-player opt-in** *(my call — the table is colleagues)*: a ☰ menu toggle **"Show dealer levels"**,
  off by default and remembered on that device. With it off, that player always sees level 0; tips,
  reactions and the level number still show. The admin panel always shows thumbnails.

### 7.5 Admin panel — Dealers section

- List of dealers in roster order: name, ready or not, a thumbnail per level, buttons:
  rename, move up/down, upload image for the next level, replace an image, delete the last level,
  delete the dealer (with a confirm in the panel, not a browser dialog).
- "Add dealer": name → created with no images (not ready).
- Shift status line and **Pick next** / **Change now** (§7.2).
- Upload: JPEG, PNG or WebP; at most **2 MB** per image; the server checks the file's real type from its
  first bytes, not the name. Images are stored as-is (no resizing). Recommended size: 4:5, at least
  592×756, like the current photo.

### 7.6 Storage and serving

- Images live in `<volume>/dealers/<dealerId>/<level>.<ext>` (local dev: `data/dealers/`). Dealer rows
  (id, name, position, image list with type and a version number) live in SQLite.
- Shift state (current dealer id, hands dealt this shift, `shiftTips`, next-dealer override) is saved in
  the settings table, like the game mode, so it survives a restart.
- Uploads: `POST /api/admin/dealers/<id>/levels/<n>` with the session token in an `Authorization:
  Bearer` header and the image as the raw body; admin only.
- Images: `GET /dealer-img/<id>/<level>?v=<version>` requires the session token (header). The client
  loads images with `fetch` + the token and shows them through object URLs. Responses are
  `Cache-Control: private`. Non-signed-in requests get 401.
- The view sends: `dealer: { id, name, level, levels, imageVersion }`, shift progress, and the tip
  rules (amounts, cooldown left for me, whether I may tip now).

## 8. What's left to the builder

- The exact reaction lines (3–5, friendly, short), the flourish and banner styling, where the tip
  sheet opens on phones (keep the action bar untouched, like the vote card).
- How the client caches object URLs, and how it falls back while an image loads.
- Admin panel layout for the Dealers section, within the existing panel style.
- Test fixtures: small generated placeholder images (e.g. coloured PNGs with the level number) for
  tests and the browser check; they are not shipped as dealers.
