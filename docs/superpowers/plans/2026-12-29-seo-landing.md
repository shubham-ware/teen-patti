# SEO Landing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `/` crawlable and shareable: guide content under the sign-in card, head/share/structured-data tags, robots + sitemap + noindex on app routes, gzip + ETag.

**Architecture:** Pure helpers in a new `server/seo.js` (robots, sitemap, noindex test, site base, gzip/etag) wired into `serveStatic` in `server/app.js`. `index.html` gains the guide sections and head tags, using the literal placeholder `__SITE__` that the server replaces with the site base. A synchronous `public/js/boot.js` hides the landing for players who hold a session token.

**Tech Stack:** Node ≥22.13 ESM, `node:test`, `node:zlib`, `node:crypto`, plain HTML/CSS/JS.

**Spec:** `docs/superpowers/specs/2026-12-29-seo-landing-design.md`

## Global Constraints

- No new dependencies.
- Site base = `PUBLIC_URL` (already passed to `createApp` as `publicUrl`), else `https://<host>` from the request, else `''`.
- Keep `cache-control: no-cache` on static files.
- Copy: "play chips only"; never imply real money, prizes or cash-out. 18+.
- Rules copy must match the code: rankings Trail > Pure sequence > Sequence > Colour > Pair > High card; A-K-Q is the top sequence, A-2-3 second; seen players pay 2× the stake; Show only with 2 players left, costs 2× stake; Side-show needs 3+ players in, you and the previous player both seen, tie → requester packs; pot limit forces a show; modes Classic, Muflis (lowest hand wins), AK47 (A, K, 4, 7 wild), Joker (face-up joker's rank is wild); Poker tables play Texas Hold'em; 10,000 chips to start, daily 10,000 refill when empty.
- Title: `Teen Patti — Free online with friends, play chips only`.

## Review Focus

1. A request with a hostile `Host` header (quotes, `<`, spaces) while `PUBLIC_URL` is unset → nothing from it reaches the HTML; base falls back to `''`. (Task 1 test `siteBase rejects a hostile host`.)
2. A returning player whose token has expired → `showLogin()` removes `has-session`, so the landing shows instead of a blank screen. (Task 2 test `showLogin clears has-session`.)
3. Private mode where `localStorage` throws → `boot.js` must not throw and the landing stays visible. (Task 2 test `boot.js survives a throwing localStorage`.)
4. A client sending `If-None-Match` for the gzip variant then asking without gzip → different ETags per encoding, `Vary: Accept-Encoding` set. (Task 1 test `etag differs by encoding`.)
5. Deep links `/t/5`, `/poker/3` → still serve the app, with `X-Robots-Tag: noindex`. (Task 1 test `app routes are noindex`.)

---

### Task 1: Crawl control and faster static files

**Files:**
- Create: `server/seo.js`
- Modify: `server/app.js` (`serveStatic`, router before `serveStatic`)
- Test: `test/seo.test.js`

**Interfaces:**
- Produces:
  - `siteBase(publicUrl: string|null, req): string` — `publicUrl` if set; else `https://${host}` when `host` matches `/^[a-z0-9.-]+(:\d{1,5})?$/i`; else `''`.
  - `robotsTxt(base: string): string` — `User-agent: *`, `Allow: /`, `Disallow: /admin`, `Disallow: /api/`, `Disallow: /socket.io/`, and `Sitemap: ${base}/sitemap.xml` when `base` is non-empty.
  - `sitemapXml(base: string): string` — urlset with `${base}/`, `${base}/terms`, `${base}/privacy`.
  - `isNoindex(path: string): boolean` — true for `/admin`, `/shop`, `/t/<digits>`, `/poker/<digits>`.
  - `COMPRESSIBLE: Set<string>` of extensions `.html .js .css .svg .json .txt .xml`.
- Server behaviour: `GET|HEAD /robots.txt` (text/plain) and `/sitemap.xml` (application/xml); `index.html` has every `__SITE__` replaced by `siteBase(...)`; text bodies gzip-compressed when `accept-encoding` includes `gzip`, with `content-encoding: gzip` and `vary: accept-encoding`; strong `etag` = `"<sha1 of sent bytes, 16 hex>"`; `if-none-match` match → `304` with no body; HEAD sends headers only.

- [ ] **Step 1: Write the failing tests** in `test/seo.test.js` (unit + HTTP via `createApp({ dbPath: ':memory:', port: 0, host: '127.0.0.1', verifyGoogle: fakeGoogle, publicUrl })`):
  - `siteBase prefers PUBLIC_URL` → `siteBase('https://x.test', {headers:{host:'y'}}) === 'https://x.test'`
  - `siteBase uses a clean host` → `'https://a.b:8080'`
  - `siteBase rejects a hostile host` → for `'a"><script>'`, `'a b'`, `''`, missing → `''`
  - `robots.txt lists the sitemap and blocks app paths` → status 200, `text/plain`, contains `Disallow: /admin`, `Disallow: /api/`, `Sitemap: https://x.test/sitemap.xml`
  - `sitemap.xml lists the public pages` → `application/xml`, three `<loc>`: `https://x.test/`, `/terms`, `/privacy`
  - `app routes are noindex` → `/admin`, `/shop`, `/t/5`, `/poker/3` have `x-robots-tag: noindex` and 200 HTML; `/`, `/terms` do not
  - `index.html gets the site base` → body of `/` has no `__SITE__` and contains `https://x.test/`
  - `text is gzipped when accepted` → `accept-encoding: gzip` on `/js/app.js` gives `content-encoding: gzip`, `vary` includes `accept-encoding`, gunzipped body equals the file
  - `etag revalidates` → second request with the returned `if-none-match` gets 304 and empty body
  - `etag differs by encoding` → ETag with gzip ≠ ETag without
  - `HEAD sends no body` → HEAD `/` has status 200, empty body
  - (Use `http.request`/`node:http` for gzip checks; `fetch` auto-decompresses.)

- [ ] **Step 2: Run and watch them fail.** Run: `node --test test/seo.test.js` — Expected: FAIL (`Cannot find module '../server/seo.js'`).

- [ ] **Step 3: Implement `server/seo.js`** with the exports above, and wire it in `server/app.js`: robots/sitemap routes before the static fallback; in `serveStatic` read file → replace `__SITE__` for `index.html` → gzip if compressible and accepted (`zlib.gzipSync`) → etag → 304 or 200; add `x-robots-tag: noindex` when `isNoindex(path)` (the original path, before rewriting to `/index.html`). Add `.txt`/`.xml` to `MIME`.

- [ ] **Step 4: Run.** `node --test test/seo.test.js` — Expected: all pass. Then `npm test` — Expected: whole suite passes.

- [ ] **Step 5: Commit** `feat(seo): robots, sitemap, noindex app routes, gzip + etag`.

### Task 2: Landing content, head tags, no-flash boot

**Files:**
- Create: `public/js/boot.js`, `public/img/og.png` (1200×630), `public/img/icon-192.png`, `public/img/apple-touch-icon.png` (180×180)
- Modify: `public/index.html` (head; `#login-view` loses `hidden`; guide sections after the cards), `public/css/ui.css` (guide styling, `.has-session #login-view{display:none}`), `public/js/app.js` (`showLogin()` removes `has-session`)
- Test: `test/landing.test.js`

**Interfaces:**
- Consumes: Task 1's `__SITE__` replacement.
- Produces: `<html>` class `has-session` set by `boot.js` when `localStorage['tp-token']` exists; removed by `showLogin()`.

- [ ] **Step 1: Write the failing tests** in `test/landing.test.js` (read `public/index.html` as text; run `boot.js` with `node:vm`):
  - `title and description` → `<title>` equals the Global Constraints title; `<meta name="description"` present, 120–160 chars
  - `canonical and share tags use the site base` → `<link rel="canonical" href="__SITE__/">`, `og:url`, `og:image` = `__SITE__/img/og.png`, `twitter:card` = `summary_large_image`
  - `landing is visible in the raw HTML` → the `<section id="login-view"` tag has no `hidden` attribute
  - `guide sections exist` → `<h2>`s: `What is this`, `How to play`, `Hand rankings`, `Game modes`, `FAQ`
  - `rankings are in order` → the six names appear in the Hand rankings section in order Trail, Pure sequence, Sequence, Colour, Pair, High card
  - `structured data parses and matches the FAQ` → every `application/ld+json` block `JSON.parse`s; one has `@type` `VideoGame` with `isAccessibleForFree: true`; the `FAQPage` questions equal the FAQ section's `<h3>` texts in order
  - `boot.js sets has-session when a token exists` / `…not without one` / `boot.js survives a throwing localStorage`
  - `boot.js loads before the stylesheets` → its `<script src="/js/boot.js">` (no `defer`/`async`/`type=module`) appears in `<head>` before the first `<link rel="stylesheet"`
  - `showLogin clears has-session` → `app.js` source's `showLogin` body contains `classList.remove('has-session')`
  - `share images exist` → the three PNGs exist and start with the PNG signature; `og.png` IHDR is 1200×630

- [ ] **Step 2: Run and watch them fail.** `node --test test/landing.test.js` — Expected: FAIL on title/sections/boot.js missing.

- [ ] **Step 3: Implement.** Write the head tags, boot.js (try/catch around storage), CSS, the `showLogin` line, and the five guide sections in our own words from the Global Constraints rules; FAQ of 5–7 questions (is it free / real money? how do I get chips? what's a side-show? blind vs seen? can I play with friends? is there poker?). Produce the PNGs by rendering a small HTML card (brand + tagline on the game's dark/gold palette) with headless Chrome `--screenshot --window-size=W,H`.

- [ ] **Step 4: Run.** `node --test test/landing.test.js` then `npm test` — Expected: all pass. Then run the app locally and check in the browser: signed-out `/` shows hero + guide; with a token set, no landing flash; the Google button still renders.

- [ ] **Step 5: Commit** `feat(seo): landing guide, share tags, structured data, no-flash boot`.
