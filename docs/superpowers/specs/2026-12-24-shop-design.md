# Shop: earning money without touching chips — design

Status: built from the owner's plan ("earning money without touching chips"). The owner said "Start the plan" and "Skip the grilling", so every open question in that plan is settled below as an implementer's call, marked **Call:**. Check them before switching payments on.

## Why
The game is going public. The owner wants income that never makes it gambling: nothing paid may change chips, odds or the outcome of a hand. Chips stay free and worthless outside the game (Terms already say so).

## Goals
1. A **Support the game** link (donations).
2. **Cosmetics** players buy once and keep: card backs, felt colours, avatar badges, extra reactions.
3. **VIP**, a monthly subscription with perks that give no edge in a hand.
4. Admin tools: see payments, grant or revoke an item, and revenue today on the owner dashboard.

## Non-goals (this round)
- **Paid private rooms for groups (clubs).** This needs club-scoped admins, its own lobby and leaderboard, and maybe its own balances. It gets its own design round; the questions are listed at the end.
- Ads of any kind. **Call:** the Privacy page promises "no ads", so VIP is not sold as ad-free.
- Admin-editable prices. **Call:** prices live in one catalog file; changing one is a one-line change and a deploy.
- Our own checkout page, card forms or stored payment details.

## Anti-goals (a failure even if it works)
- Anything paid that adds chips, refills, seats at a full table, turn time or information about cards.
- Card or bank details reaching our server.
- A replayed or forged webhook granting an item.
- A paid feature that works with payments switched off, or a broken page when they are off.

## Approaches considered
- **A. Hosted pages (Razorpay Payment Links and Subscriptions) plus signed webhooks.** The server asks Razorpay for a link and sends the player there. Razorpay calls our webhook when they pay. No client script and no CSP change; card details never touch us. **Chosen.**
- B. Razorpay Checkout.js popup. It's smoother in-page, but it needs a third-party script and frame in our CSP, plus order/signature handling in the client. More attack surface for little gain at this size.
- C. Stripe Checkout. It's the same shape as A. **Call:** Razorpay, because the players and the owner are in India (INR, UPI). The provider code sits in one module (`server/shop/razorpay.js`), so a Stripe version is a swap of that one file.

## Switching it on
Everything paid is **off** until its variables are set; the UI hides what is off.
- `DONATE_URL`: a Razorpay Payment Page (made in their dashboard, no code). It shows **Support the game** in ☰ and on the Terms page.
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`: turn on the shop.
- `RAZORPAY_VIP_PLAN_ID`: a monthly plan made in the Razorpay dashboard. It turns on VIP.
- Webhook URL to register in Razorpay: `https://<site>/api/razorpay/webhook`, with events `payment_link.paid`, `refund.processed`, `subscription.activated`, `subscription.charged`, `subscription.halted`, `subscription.cancelled` and `subscription.completed`.
- Before charging real money: a quick legal/GST check (owner's to-do).

## Catalog (`server/shop/catalog.js`)
Prices are in paise. **Call:** these prices are placeholders.
- Card backs ₹49 each: Royal blue, Crimson, Midnight, Gold leaf. They are drawn in CSS; no image files.
- Felt colours ₹49 each: Royal blue, Burgundy, Charcoal, Purple. Felt is what *you* see on your screen; others keep theirs. **Call:** the table is shared, so a per-viewer felt is the only version that doesn't fight.
- Avatar badges ₹29 each: 🦁 🐯 🦅 👑 💎 🎩. Shown next to your name at your seat, to everyone.
- Reaction pack ₹29: 🎉 😎 🙏 💸. Usable once owned, by the same rate limit.
- VIP ₹149/month (the plan price is set in Razorpay; the catalog only shows it).
- The defaults stay free: the standard card back and green felt, no badge, and the four existing reactions.

## What others see
- Seats carry `look: { cardBack, avatar }` for each player. Card backs show on that player's face-down cards; the badge sits by the name.
- Your felt is in your own `me`, not in the table view.
- None of it reaches game logic: the table engine never reads it. The view layer adds it from the database cache.

## VIP perks
**Call:** these replace the plan's list.
- **Private tables:** a VIP can create a table hidden from the lobby. It is opened by its invite link `/t/<id>?invite=<code>`; anyone holding the link may sit. The table's creator can copy the link from the table menu.
- **Two open tables at once** instead of one. The 20-table server cap stays; VIP tables don't reserve slots.
- **VIP badge** (★) by the name.
- Dropped from the plan: "custom table names" (everyone can name tables already) and "longer stats history" (there is no history screen to extend yet).
- VIP lasts while the subscription is active: until `current_end` from Razorpay, plus 3 days of grace for a late renewal. Once it lapses, a private table keeps running until it closes by itself; no new one can be made.

## Data
- `entitlements(user_id, item, source 'purchase'|'gift', payment_id NULL, granted_at, revoked_at NULL)`, unique on (user_id, item) for live rows.
- `payments(id, user_id, kind 'item'|'vip', item, amount, currency, provider_ref UNIQUE, status 'created'|'paid'|'refunded'|'failed', created_at, paid_at, provider_payment_id)`. Payments get their own ledger; the chip `ledger` is never touched.
- `webhook_events(event_id PRIMARY KEY, received_at)`, so a replayed event does nothing.
- `users.look_json` (equipped items), `users.vip_until`, `users.vip_sub_id`.
- Tables gain `private` and `invite` (in memory, as tables are).

## Flows
- **Buy:** ☰ → **Shop** shows the catalog, owned items and equip buttons.
  - Buy → `shop:buy {item}` → the server makes a Payment Link with `reference_id = payment row id`, `notes.userId` and `callback_url = /shop?paid=<id>` → the client goes to `short_url`.
  - Razorpay calls the webhook. The server checks the HMAC-SHA256 of the raw body against `X-Razorpay-Signature` (constant-time), dedupes on `x-razorpay-event-id`, marks the payment paid and grants the item. If the player is online, they get `me` and a toast.
  - The callback page only says "Thanks — your item appears in a moment". It grants nothing.
- **VIP:** `shop:vip` → a subscription with `notes.userId` → `short_url`.
  - `subscription.activated` and `subscription.charged` set `vip_until = current_end + 3 days`.
  - `halted` and `cancelled` leave `vip_until` as is, so the paid time runs out.
- **Refund** (done in the Razorpay dashboard): `refund.processed` → the payment is marked refunded and its item revoked; it is unequipped if worn.
- **Admin:** Settings gains a **Payments** list (latest 50) and, per player, **Give item** and **Revoke**. The owner dashboard Live row gains **Revenue today** (sum of paid today, in ₹) once the shop is on.

## Safety and tests
- Webhook: a bad signature gets 400, and so does a body over 64 KB. A replayed event id → 200 and nothing changes. An unknown reference → 200 and it is logged. Webhooks are excluded from the sign-in rate limit but have their own (300/min).
- **Nothing paid changes chips:** one test grants, equips, refunds and activates VIP, then checks that every user's chips and the chip `ledger` are unchanged.
- Equip refuses an item you don't own. React refuses a pack reaction you don't own.
- With no Razorpay variables: `shop:buy` → "The shop is closed", the ☰ Shop item is hidden, and the webhook gets 404.
- Private tables: absent from `lobby:open` for others; `table:open` without the right invite → "That table has closed" (the same reply as a missing table, so ids can't be probed).

## Terms and Privacy
- Terms: what's sold (cosmetics and VIP perks, never chips or advantage); purchases are final except where the law says otherwise; refunds revoke the item; VIP renews monthly until cancelled from the Razorpay link or email.
- Privacy: Razorpay processes payments, and we never see card or bank details. We store what was bought, when, the amount and Razorpay's reference ids.

## Left to the builder
Shop sheet layout and the exact CSS of card backs and felts, within the existing gold-on-dark style.

## Clubs — questions for their own design round
- Do club members use their global account and chips, or a separate balance per club?
- Who is a club admin, and what can they do that a site admin can't (and vice versa)?
- Is a club's leaderboard separate, and do club hands count on the global one?
- Billing: per club per month, a seat limit, or tiers?
