# SEO landing — design

**Date:** 2026-12-29 · **Branch:** `feat/seo` · **Domain:** https://teen-patti.up.railway.app (kept for now; a custom domain later means re-pointing canonical/sitemap)

## Intent

Today Google sees a page titled "Teen Patti" with no description and a sign-in panel that starts hidden: nothing to rank, and shared WhatsApp links show a blank preview. Goal: be findable for searches we can win — "teen patti rules", "teen patti hand ranking", "free teen patti with friends, no real money" — and give shared links a proper preview. The head term "teen patti" belongs to large real-money apps; the no-money angle is the niche.

## Goals / non-goals / anti-goals

- **Goals:** real, crawlable content on `/`; meta + share tags; structured data; `robots.txt` + `sitemap.xml`; app-only URLs kept out of the index; compressed, revalidated static files.
- **Non-goals:** custom domain; moving the session to a cookie; a blog; Google Search Console setup (the owner does that with their account).
- **Anti-goals:** returning players seeing the landing flash on every visit; rules text that contradicts how the tables actually play; any wording that suggests real money or prizes.

## Approaches

- **A. Separate `/how-to-play` page**, `/` keeps a short intro. Simplest, no app change. Not picked.
- **B. All content on `/` under the sign-in card. Picked by the owner** — one strong page for Google.
- C. Move the session to a cookie so the server renders landing vs app. Rejected: rewrites auth for SEO.

## Design (B)

**Page.** `#login-view` stops being `hidden` in the HTML, so the content is in the raw page. Layout, scrolling top to bottom:

```
   ♠ ♥ ♦ ♣ ♠  (card fan)
   TEEN PATTI
   Free Teen Patti online with friends — play chips only
   [ Continue with Google ]   notice · Terms · Privacy
   ───────────────────────────────
   What is this          (free, 10k chips, daily refill, 18+, no money)
   How to play           (boot, Blind vs Seen, Chaal, Pack, Show, Side-show)
   Hand rankings         (Trail > Pure sequence > Sequence > Colour > Pair > High card, with card pictures)
   Game modes            (Classic, Muflis, AK47, Joker — and Poker tables)
   FAQ                   (5–7 questions)
   footer: Terms · Privacy
```

Only the hero + sign-in card show above the fold; the sections are plain semantic HTML (`<section>`, `<h2>`, lists) styled to the existing look. Signup and link-old-account cards stay as they are.

**No flash for returning players.** A tiny synchronous `/js/boot.js` in `<head>` (CSP allows `'self'`) adds `has-session` to `<html>` when `tp-token` is in localStorage; CSS hides `#login-view` under `.has-session`. `showLogin()` removes the class (expired token, sign-out, account deleted), so the landing appears exactly when the app wants it.

**Head.** Title "Teen Patti — Free online with friends, play chips only"; meta description; canonical `https://teen-patti.up.railway.app/`; Open Graph + Twitter card with a 1200×630 PNG share image and a PNG icon / apple-touch-icon; JSON-LD `VideoGame` (free, `isAccessibleForFree`) + `FAQPage` matching the visible FAQ. The canonical/OG base URL comes from `PUBLIC_URL`, falling back to the request host, so a future domain is one env change.

**Crawl control.** `GET /robots.txt`: allow all, disallow `/admin`, `/api/`, `/socket.io/`, with a `Sitemap:` line. `GET /sitemap.xml`: `/`, `/terms`, `/privacy`. `X-Robots-Tag: noindex` on `/admin`, `/shop`, `/t/<n>`, `/poker/<n>` (they serve the same page as `/`).

**Speed.** gzip (node:zlib, no dependency) for text types when the client accepts it; `ETag` + `304 Not Modified`; keep `cache-control: no-cache` (no hashed filenames, so long caching would serve stale code after a deploy).

**Content source.** Rules, rankings, modes and side-show conditions are written from the game code (`server/game/evaluate.js`, `modes.js`, `table.js`, poker), in our own words — nothing copied from other sites.

## Left to the builder

Exact copy; styling details; how the share image and PNG icon are produced (a rendered screenshot of the hero is fine); whether `/terms` and `/privacy` also get descriptions; test shape (server tests for robots/sitemap/noindex/gzip/304; HTML tests for the sections, canonical, JSON-LD parse, boot class handling).
