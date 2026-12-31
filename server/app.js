import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { openDb, MAIN_TABLE_ID } from './db.js';
import { randomBytes } from 'node:crypto';
import { checkPin, hashPin, validatePin, validateUsername, publicUser } from './auth.js';
import { TableRegistry, NOT_AT_POKER, MAX_TABLES } from './game/registry.js';
import { recordSample, samplesSince, computeTrends, startOfDay } from './dashboard/stats.js';
import { createWatchlist, createBurstCounter, findChipFlows, findNewAccountDumps, BIG_WIN_POT, SIGNIN_BURST, FIRE_TTL_MS } from './dashboard/alerts.js';
import { createLiveStats } from './dashboard/live.js';
import { MODES, modeById } from './game/modes.js';
import { buildView } from './game/view.js';
import { buildPokerView } from './game/poker/view.js';
import { TIP_AMOUNTS, TIP_GAP_MS, NO_DEALER, NO_DEALER_TIP } from './game/dealers.js';
import { MAX_IMAGE_BYTES, sniffImage, createImageStore } from './dealer-images.js';
import { createLockout, formatWait } from './lockout.js';
import { createRateLimit, clientIp } from './rate-limit.js';
import { CATALOG, LOOK_SLOTS, DEFAULT_LOOK, PACK_REACTIONS, PACK_ITEM, VIP, itemOf } from './shop/catalog.js';
import { siteBase, robotsTxt, sitemapXml, isNoindex, COMPRESSIBLE, sendBody } from './seo.js';
import { createRtcHub, iceServersFromEnv } from './rtc.js';
import { SOUNDBOARD_BY_ID, SOUNDBOARD_COOLDOWN_MS, SOUNDBOARD_TABLE_COOLDOWN_MS } from '../public/js/soundboard-list.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
// Server modules that the browser also uses (no Node APIs inside).
const SHARED = {
  '/js/evaluate.js': fileURLToPath(new URL('./game/evaluate.js', import.meta.url)),
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm',
};
const GSI = 'https://accounts.google.com/gsi/';
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'wasm-unsafe-eval' ${GSI}client`,
  `style-src 'self' 'unsafe-inline' ${GSI}style`, // the Google button injects a <style> element
  `frame-src ${GSI}`,
  `connect-src 'self' ${GSI}`,
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');
/** Pages that aren't the app: path -> file in public/. */
const PAGES = { '/terms': '/terms.html', '/privacy': '/privacy.html' };
const SETTING_RANGES = {
  boot: [1, 100000], chaalLimitX: [2, 4096], potLimitX: [4, 1000000], turnSeconds: [10, 120], startingChips: [0, 1000000000],
  dealerShiftHands: [1, 100], dealerLevelTips: [10, 1000000], bigBlind: [2, 100000],
};
/** What the admin sets per table. */
const TABLE_SETTINGS = ['boot', 'chaalLimitX', 'potLimitX', 'turnSeconds'];
const POKER_TABLE_SETTINGS = ['bigBlind', 'turnSeconds'];
/** New-table defaults: a table copies them when it's created. */
const DEFAULT_KEYS = ['chaalLimitX', 'potLimitX', 'turnSeconds'];
/** Global settings: the defaults, plus what every table shares. */
const GLOBAL_SETTINGS = ['startingChips', 'dealerShiftHands', 'dealerLevelTips', ...DEFAULT_KEYS];
export const REACTIONS = ['👍', '😂', '😱', '🔥'];
const REACT_GAP_MS = 1000; // per user: at most one reaction a second
const isPoker = (table) => table.game === 'poker';
/** The view of the table this user may see, by game. */
const viewFor = (table, userId) => (isPoker(table) ? buildPokerView(table, userId) : buildView(table, userId));
const INVITE_BYTES = 6; // 8 base64url characters
/** Teen-Patti-only actions: refused before any Teen-Patti-only part of the table is touched. */
const teenPattiOnly = (table) => {
  if (isPoker(table)) throw new Error(NOT_AT_POKER);
  return table;
};

const PENDING_MS = 10 * 60_000; // a verified Google sign-in waits this long for its username or link
const unavailableGoogle = async () => { throw Object.assign(new Error('Google sign-in is not set up on this server'), { status: 503 }); };

export async function createApp({
  dbPath = 'data/teenpatti.db', port = 3000, host = '0.0.0.0', timing, dealersDir = 'data/dealers',
  verifyGoogle = unavailableGoogle, googleClientId = null, adminEmails = [], now = Date.now, trustProxy = false, dashTiming = {},
  razorpay = null, vipPlanId = null, donateUrl = null, publicUrl = null, iceServers = iceServersFromEnv(),
} = {}) {
  const db = openDb(dbPath);
  const images = createImageStore(dealersDir);
  const registry = new TableRegistry({ db, timing });
  const allTables = () => registry.ids().map((tid) => registry.get(tid));
  /** The roster changed (or a dealer's pictures did): every desk re-reads it. A change waits for the next deal while a hand is on. */
  const onDealersChanged = () => registry.setRoster(db.listDealers());
  const lockout = createLockout(); // wrong PINs, per username
  const lastReaction = new Map(); // userId -> time of their last reaction
  const lastSoundboard = new Map(); // userId -> time of their last soundboard clip
  const lastTableSoundboard = new Map(); // tableId -> time of the last soundboard clip at that table

  // ---------- HTTP ----------
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const readBody = (req) => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 8192) { reject(new Error('Body too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('Bad JSON')); } });
  });

  // ---------- sign-in (Google only) ----------
  const admins = new Set(adminEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  const pending = new Map(); // id -> { sub, email, until }: a verified Google account with no player yet
  const httpError = (message, status) => Object.assign(new Error(message), { status });
  const takePending = (id, { keep = false } = {}) => {
    const p = typeof id === 'string' && pending.get(id);
    if (!p || p.until <= now()) {
      if (p) pending.delete(id);
      throw httpError('Sign in with Google again', 400);
    }
    if (!keep) pending.delete(id);
    return p;
  };
  /** A session for this player; an email on ADMIN_EMAILS makes them admin. */
  const signedIn = (user, email) => {
    if (email && admins.has(email) && !user.isAdmin) db.setAdmin(user.id, true);
    const fresh = db.getUser(user.id);
    broadcastLeaderboard();
    return { token: db.createSession(fresh.id), user: publicUser(fresh) };
  };

  async function googleSignIn(body) {
    const { sub, email } = await verifyGoogle(body.credential);
    const user = db.getUserByGoogleSub(sub);
    if (user) {
      if (user.bannedAt) throw httpError('This account is banned', 403);
      return signedIn(user, email);
    }
    if (pending.size > 1000) for (const [k, p] of pending) if (p.until <= now()) pending.delete(k);
    const id = randomBytes(16).toString('hex');
    pending.set(id, { sub, email, until: now() + PENDING_MS });
    return { needsAccount: true, pending: id };
  }

  function googleCreate(body) {
    const p = takePending(body.pending, { keep: true });
    let name;
    try { name = validateUsername(body.username); } catch (e) { throw httpError(e.message, 400); }
    if (db.getUserByName(name)) throw httpError('That username is taken', 400);
    if (db.getUserByGoogleSub(p.sub)) throw httpError('Sign in with Google again', 400); // made in another tab meanwhile
    pending.delete(body.pending);
    const user = db.createGoogleUser(name, p.sub, p.email, db.getSettings().startingChips, false);
    return signedIn(user, p.email);
  }

  function googleLink(body) {
    const p = takePending(body.pending, { keep: true });
    const wait = lockout.waitMs(body.username);
    if (wait > 0) throw httpError(`Too many attempts — wait ${formatWait(wait)}`, 429);
    const user = db.getUserByName(String(body.username ?? '').trim());
    if (!user || !user.pinHash || !checkPin(String(body.pin ?? ''), user.pinHash, user.pinSalt)) {
      // Only real accounts have a PIN to guess; tracking made-up names would let anyone grow this list.
      if (user?.pinHash) lockout.fail(body.username);
      throw httpError('Wrong username or PIN', 401);
    }
    lockout.succeed(body.username);
    if (user.googleSub) throw httpError('That account is already linked to a Google account', 400);
    if (user.bannedAt) throw httpError('This account is banned', 403);
    if (db.getUserByGoogleSub(p.sub)) throw httpError('Sign in with Google again', 400);
    pending.delete(body.pending);
    db.linkGoogle(user.id, p.sub, p.email);
    return signedIn(user, p.email);
  }

  const signInLimit = createRateLimit({ limit: 20, windowMs: 60_000 }); // per IP
  const webhookLimit = createRateLimit({ limit: 300, windowMs: 60_000 }); // per IP: junk from one address can't block Razorpay's
  const buyLimit = createRateLimit({ limit: 10, windowMs: 60_000 }); // per player: each one asks Razorpay for a link
  const SIGN_IN = { '/api/google': googleSignIn, '/api/google/create': googleCreate, '/api/google/link': googleLink };

  async function api(req, res, path) {
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    if (path === '/api/logout') {
      if (typeof body.token === 'string') db.deleteSession(body.token);
      return json(res, 200, { ok: true });
    }
    try {
      return json(res, 200, await SIGN_IN[path](body));
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) console.error('sign-in failed', e);
      if (status === 401 || status === 429) refusedSignIn();
      return json(res, status, { error: status === 500 ? 'Something went wrong' : e.message });
    }
  }

  const bearer = (req) => {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    return m ? db.getSessionUser(m[1]) : null;
  };

  /** Collect at most MAX_IMAGE_BYTES. Past that, keep draining (so the client still gets a reply) but keep nothing. */
  const readImage = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_IMAGE_BYTES) { over = true; chunks.length = 0; } else if (!over) chunks.push(c);
    });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', reject);
  });

  async function uploadDealerImage(req, res, match) {
    const user = bearer(req);
    if (!user) return json(res, 401, { error: 'Sign in first' });
    if (!user.isAdmin) return json(res, 403, { error: 'Admins only' });
    const id = Number(match[1]);
    const level = Number(match[2]);
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(level)) return json(res, 404, { error: 'No such dealer' });
    const dealer = db.listDealers().find((d) => d.id === id);
    if (!dealer) return json(res, 404, { error: 'No such dealer' });
    const tooBig = () => json(res, 413, { error: 'Images must be 2 MB or less' });
    if (Number(req.headers['content-length']) > MAX_IMAGE_BYTES) { req.resume(); return tooBig(); }
    let body;
    try { body = await readImage(req); } catch { return json(res, 400, { error: 'Upload failed' }); }
    if (!body) return tooBig();
    const type = sniffImage(body);
    if (!type) return json(res, 400, { error: 'Upload a JPEG, PNG or WebP image' });
    if (level > dealer.levels) return json(res, 400, { error: `Upload level ${dealer.levels} first` });
    let version;
    try {
      images.write(id, level, type, body);
      try {
        version = db.setDealerImage(id, level, type);
      } catch (e) {
        images.removeLevel(id, level); // a replaced file is already gone; the row still points at it
        throw e;
      }
    } catch (e) {
      console.error('could not save a dealer image', e);
      return json(res, 500, { error: 'Could not save the image' });
    }
    try { onDealersChanged(); } catch (e) { console.error('could not refresh the dealers', e); }
    return json(res, 200, { ok: true, version });
  }

  function serveDealerImage(req, res, match) {
    if (!bearer(req)) return json(res, 401, { error: 'Sign in first' });
    const id = Number(match[1]);
    const level = Number(match[2]);
    const img = Number.isSafeInteger(id) && Number.isSafeInteger(level) && db.listDealers().find((d) => d.id === id)?.images[level];
    const data = img && images.read(id, level, img.type);
    if (!data) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': `image/${img.type}`, 'cache-control': 'private, max-age=86400', 'content-length': data.length, 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  const securityHeaders = (req) => ({
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    ...(trustProxy && req.headers['x-forwarded-proto'] === 'https' && { 'strict-transport-security': 'max-age=31536000' }),
  });

  async function serveStatic(req, res, path) {
    let rel;
    try { rel = decodeURIComponent(path); } catch { rel = '/'; }
    const noindex = isNoindex(rel);
    if (rel === '/' || noindex) rel = '/index.html';
    else if (Object.hasOwn(PAGES, rel)) rel = PAGES[rel];
    const file = SHARED[rel] ?? normalize(join(PUBLIC_DIR, rel));
    if (!SHARED[rel] && (!file.startsWith(PUBLIC_DIR) || file.includes(`${sep}..`))) { res.writeHead(404); return res.end('Not found'); }
    let data;
    try { data = await readFile(file); } catch {
      res.writeHead(404);
      return res.end('Not found');
    }
    if (rel === '/index.html') data = Buffer.from(data.toString('utf8').replaceAll('__SITE__', siteBase(publicUrl, req)));
    const ext = extname(file);
    sendBody(req, res, 200, {
      ...securityHeaders(req), 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-cache',
      ...(noindex && { 'x-robots-tag': 'noindex' }),
    }, data, COMPRESSIBLE.has(ext));
  }

  function serveText(req, res, type, text) {
    sendBody(req, res, 200, { ...securityHeaders(req), 'content-type': type, 'cache-control': 'no-cache' }, Buffer.from(text), true);
  }

  // ---------- shop: Razorpay webhook ----------
  const WEBHOOK_MAX = 64 * 1024;
  const readRaw = (req) => new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > WEBHOOK_MAX) { reject(new Error('Body too large')); req.destroy(); } else parts.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
  /** A player's look or items changed: their `me`, and their seat wherever they sit (see lookChanged below). */
  const lookChanged = (userId) => {
    lookCache.delete(userId);
    sendMe(userId);
    const t = registry.seatedTableOf(userId);
    if (t) broadcastState(t.id);
  };
  async function razorpayWebhook(req, res) {
    if (!webhookLimit.hit(clientIp(req, trustProxy))) { req.resume(); return json(res, 429, { error: 'Slow down' }); }
    let raw;
    try { raw = await readRaw(req); } catch (e) { return json(res, 400, { error: e.message }); }
    // The signature is over the exact bytes received: check it before parsing anything.
    if (!razorpay.verify(raw, req.headers['x-razorpay-signature'])) return json(res, 400, { error: 'Bad signature' });
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: 'Bad JSON' }); }
    const eventId = String(req.headers['x-razorpay-event-id'] ?? '');
    const after = []; // pushes to players: only once everything is saved
    try {
      // The event id and every change it makes are saved together: if anything fails, nothing is kept and Razorpay's retry runs it again.
      const repeat = db.atomically(() => {
        if (eventId && db.seenEvent(eventId)) return true;
        handleRazorpayEvent(body, after);
        return false;
      });
      if (repeat) return json(res, 200, { ok: true, repeat: true });
    } catch (e) {
      console.error('[teen-patti] Razorpay webhook failed', e);
      return json(res, 500, { error: 'Something went wrong' }); // Razorpay retries
    }
    for (const fn of after) fn();
    return json(res, 200, { ok: true });
  }
  function handleRazorpayEvent({ event, payload } = {}, after) {
    if (typeof event !== 'string' || !payload || typeof payload !== 'object') return;
    const entity = (k) => payload[k]?.entity ?? null;
    if (event === 'payment_link.paid') {
      const link = entity('payment_link');
      const r = link && db.markPaid(link.id, entity('payment')?.id ?? null);
      if (!r) return console.warn('[teen-patti] Razorpay: payment for an unknown link', link?.id);
      if (!r.fresh || !r.payment.item) return;
      const uid = r.payment.userId;
      if (db.grant(uid, r.payment.item, 'purchase', r.payment.id)) {
        after.push(() => {
          lookChanged(uid);
          if (online.has(uid)) io.to(`user:${uid}`).emit('toast', { text: `Thanks! ${CATALOG[r.payment.item]?.name ?? 'Your item'} is yours.` });
        });
      } else {
        console.warn(`[teen-patti] Razorpay: payment ${r.payment.id} paid but not granted (deleted account or already owned) — consider a refund`);
      }
    } else if (event === 'refund.processed') {
      const p = db.markRefunded(entity('refund')?.payment_id);
      if (p) after.push(() => lookChanged(p.userId));
      else console.warn('[teen-patti] Razorpay: refund for a payment not paid here yet', entity('refund')?.payment_id);
    } else if (event.startsWith('subscription.')) {
      const sub = entity('subscription');
      if (!sub) return;
      if (sub.plan_id !== vipPlanId) return console.warn('[teen-patti] Razorpay: subscription to another plan', sub.id, sub.plan_id);
      const user = db.getUserByVipSub(sub.id) ?? db.getUser(Number(sub.notes?.userId));
      if (!user) return console.warn('[teen-patti] Razorpay: subscription for an unknown player', sub.id);
      const pay = entity('payment');
      if (event === 'subscription.charged' && pay?.id) db.recordVipCharge(user.id, pay.amount, pay.id); // recorded even for a deleted account: the owner may owe a refund
      if (user.deletedAt) return console.warn(`[teen-patti] Razorpay: subscription ${sub.id} event for a deleted account — check it is cancelled`);
      if (event === 'subscription.activated' || event === 'subscription.charged') {
        db.clearVipPending(sub.id);
        if (sub.current_end) db.setVip(user.id, Math.max(db.vipUntil(user.id) ?? 0, sub.current_end * 1000 + VIP.graceMs), sub.id);
      } else {
        db.clearVipPending(sub.id); // halted / cancelled / completed: vip_until stays, so the paid time runs out by itself
      }
      after.push(() => lookChanged(user.id));
    }
  }
  const shopOpen = () => { if (!razorpay) throw new Error('The shop is closed'); };
  const isVip = (userId) => (db.vipUntil(userId) ?? 0) > now();
  /** Where Razorpay sends the player back to after paying. */
  const backTo = (socket) => publicUrl ?? `https://${socket.handshake.headers.host}`;

  let draining = false; // set once a restart is on its way: health check turns 503
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/healthz') {
      res.writeHead(draining ? 503 : 200, { 'content-type': 'text/plain' });
      return res.end(draining ? 'draining' : 'ok');
    }
    if (req.method === 'POST' && Object.hasOwn(SIGN_IN, path) && !signInLimit.hit(clientIp(req, trustProxy))) {
      req.resume();
      refusedSignIn();
      return json(res, 429, { error: 'Slow down' });
    }
    if (req.method === 'POST' && (path === '/api/logout' || Object.hasOwn(SIGN_IN, path))) return api(req, res, path);
    if (req.method === 'GET' && path === '/api/config') return json(res, 200, { googleClientId, shop: !!razorpay, vip: !!(razorpay && vipPlanId), donateUrl, rtc: { iceServers } });
    if (req.method === 'POST' && path === '/api/razorpay/webhook' && razorpay) return razorpayWebhook(req, res);
    const up = req.method === 'POST' && /^\/api\/admin\/dealers\/(\d+)\/levels\/(\d+)$/.exec(path);
    if (up) return uploadDealerImage(req, res, up);
    if (path.startsWith('/dealer-img/')) {
      const img = (req.method === 'GET' || req.method === 'HEAD') && /^\/dealer-img\/(\d+)\/(\d+)$/.exec(path);
      if (img) return serveDealerImage(req, res, img);
      res.writeHead(req.method === 'GET' || req.method === 'HEAD' ? 404 : 405);
      return res.end();
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/robots.txt') return serveText(req, res, MIME['.txt'], robotsTxt(siteBase(publicUrl, req)));
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/sitemap.xml') return serveText(req, res, MIME['.xml'], sitemapXml(siteBase(publicUrl, req)));
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, path);
    if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
    res.writeHead(405);
    res.end();
  });

  // ---------- Socket.IO ----------
  const io = new Server(server, { serveClient: true });
  const rtc = createRtcHub({ io, iceServers });
  const online = new Map(); // userId -> connected socket count
  const watchers = new Map(); // tableId -> Set of sockets watching that table

  // ---------- owner dashboard ----------
  const DASH = { liveMs: 2000, trendsMs: 60_000, sampleMs: 300_000, firstSampleMs: 10_000, ...dashTiming };
  const fmtNum = (n) => Math.round(n).toLocaleString('en-US');
  const watchlist = createWatchlist({ now });
  const signInBurst = createBurstCounter({ now });
  const liveStats = createLiveStats({
    now,
    seed: {
      handEnds: db.raw.prepare('SELECT ended_at FROM hands WHERE ended_at > ?').all(now() - 60 * 60_000).map((r) => r.ended_at),
      samplesToday: samplesSince(db, startOfDay(now())),
    },
  });
  let trendsCache = null; // { at, data }: computed at most once per trends tick
  const trendsNow = () => {
    if (!trendsCache || now() - trendsCache.at >= DASH.trendsMs / 2) trendsCache = { at: now(), data: computeTrends(db, now()) };
    return trendsCache.data;
  };
  const liveNow = () => ({
    ...liveStats.snapshot({ online: online.size, registry, maxTables: MAX_TABLES, alerts: watchlist.list() }),
    revenueToday: razorpay ? db.revenueSince(startOfDay(now())) : null, // one indexed sum over today's payments
  });
  const dashWatchers = () => io.sockets.adapter.rooms.get('dash')?.size ?? 0;
  const dashTimers = { live: null, trends: null, sample: null, firstSample: null };
  const pushLive = () => { if (dashWatchers()) io.to('dash').emit('admin:dash:live', liveNow()); };
  const pushTrends = () => {
    if (!dashWatchers()) return;
    try { io.to('dash').emit('admin:dash:trends', trendsNow()); } catch (e) { console.error('[teen-patti] dashboard trends failed', e); }
  };
  /** The 2 s and 60 s pushes run only while an admin has the dashboard open. */
  const dashStart = () => {
    if (dashTimers.live) return;
    dashTimers.live = setInterval(pushLive, DASH.liveMs);
    dashTimers.trends = setInterval(pushTrends, DASH.trendsMs);
  };
  const dashStopIfEmpty = () => {
    if (dashWatchers() || !dashTimers.live) return;
    clearInterval(dashTimers.live);
    clearInterval(dashTimers.trends);
    dashTimers.live = dashTimers.trends = null;
  };
  /** Every 5 minutes, watched or not: an online sample and the two ledger checks for alt accounts. */
  const dashSample = () => {
    try {
      const tables = registry.list();
      recordSample(db, { online: online.size, seated: tables.reduce((a, t) => a + t.seated, 0), tables: tables.length }, now());
      watchlist.replaceKind('chipFlow', findChipFlows(db, now()).map((f) => ({
        subject: `${f.loserId}>${f.winnerId}`, userIds: [f.loserId, f.winnerId],
        users: [{ id: f.loserId, name: f.loserName }, { id: f.winnerId, name: f.winnerName }],
        text: `${f.loserName} → ${f.winnerName}: ${f.hands} hands, ${fmtNum(f.amount)} moved`,
      })));
      watchlist.replaceKind('newAccountDump', findNewAccountDumps(db, now()).map((d) => ({
        subject: String(d.userId), userIds: [d.userId, d.toId],
        users: [{ id: d.userId, name: d.name }, { id: d.toId, name: d.toName }],
        text: `New account ${d.name} lost ${fmtNum(d.lost)}, mostly to ${d.toName}`,
      })));
    } catch (e) {
      console.error('[teen-patti] dashboard sample failed', e);
    }
  };
  dashTimers.firstSample = setTimeout(() => {
    dashSample();
    dashTimers.sample = setInterval(dashSample, DASH.sampleMs);
    dashTimers.sample.unref();
  }, DASH.firstSampleMs);
  dashTimers.firstSample.unref();
  function refusedSignIn() {
    signInBurst.hit();
    const n = signInBurst.count();
    if (n >= SIGNIN_BURST) watchlist.upsert({ kind: 'signInBurst', subject: 'all', text: `${n} refused sign-ins in 10 minutes`, ttlMs: FIRE_TTL_MS });
  }

  /** A seat at any table, one they leave when its hand ends included. */
  const hasAnySeat = (userId) => allTables().some((t) => t.seatOf(userId) !== null);
  /**
   * The chips a user has. Seated: their seat's. Otherwise their saved balance, less what they put into hands
   * still being played at seats they are leaving: those hands aren't saved yet. (Chips move on from seat to
   * seat, so a leaving seat's own chips can be out of date.)
   */
  const liveChips = (u) => {
    const t = registry.seatedTableOf(u.id);
    if (t) return t.seats[t.seatOf(u.id)].chips;
    let chips = u.chips;
    for (const lt of allTables()) {
      const idx = lt.seatOf(u.id);
      if (idx !== null && lt.phase === 'playing') chips -= lt.hand.players[idx]?.contributed ?? 0;
    }
    return chips;
  };
  const meFor = (id) => {
    const u = db.getUser(id);
    const vipUntil = db.vipUntil(id);
    return u && {
      ...publicUser(u), chips: liveChips(u), tableId: registry.seatedTableOf(id)?.id ?? null,
      look: db.getLook(id), owned: db.owned(id), vip: (vipUntil ?? 0) > now(), vipUntil,
    };
  };
  // ---------- looks: what others see of a player (card back, badge, VIP star); never read by the game ----------
  const lookCache = new Map(); // userId -> { cardBack, avatar, vip, vipUntil }
  const seatLook = (userId) => {
    let l = lookCache.get(userId);
    if (!l) {
      const { cardBack, avatar } = db.getLook(userId);
      l = { cardBack, avatar, vipUntil: db.vipUntil(userId) ?? 0 };
      lookCache.set(userId, l);
    }
    return { cardBack: l.cardBack, badge: l.avatar ? CATALOG[itemOf('avatar', l.avatar)]?.name ?? null : null, vip: l.vipUntil > now() };
  };
  /** The table as this viewer may see it, with each seated player's look. */
  const stateFor = (table, viewerId) => {
    const v = viewFor(table, viewerId);
    return { ...v, seats: v.seats.map((s) => (s ? { ...s, look: seatLook(s.userId) } : s)) };
  };
  const lobbyRowsFor = (rows, userId) => rows.filter((r) => !r.private || r.createdBy === userId);
  const sendMe = (userId) => {
    if (online.has(userId)) io.to(`user:${userId}`).emit('me', meFor(userId));
  };
  /** An empty account gets its daily refill; a seat they hold gets it too (as a top-up, like the admin's). */
  const maybeRefill = (userId) => {
    if (hasUnsavedHand(userId)) return;
    const added = db.refill(userId);
    if (!added) return;
    registry.seatedTableOf(userId)?.addChips(userId, added);
    io.to(`user:${userId}`).emit('toast', { text: 'Out of chips — here\'s 10,000. Next refill in 24 hours.' });
    sendMe(userId);
    broadcastLeaderboard();
  };
  const dealersPayload = (table) => {
    const { desk } = table;
    const next = desk.nextDealer;
    return {
      dealers: db.listDealers(),
      shift: {
        currentId: desk.current.id, currentName: desk.current.name, handsThisShift: desk.handsThisShift,
        shiftHands: db.getSettings().dealerShiftHands, nextId: next.id, nextName: next.name,
      },
    };
  };
  const leaderboard = () => db.leaderboard().map((r) => ({ ...r, online: online.has(r.id) }));
  function broadcastLeaderboard() { io.emit('leaderboard', leaderboard()); }

  const tipTimers = new Set();
  const pendingState = new Set(); // table ids with a state push queued for the end of this tick
  const lastSeated = new Map(); // tableId -> user ids seated at its last push: they get one more `me` after standing
  const awayPrompts = new Map(); // tableId -> Map(userId -> { key, kind }) of the alerts last sent
  /** Who is being waited on at this table: the target of a side-show request, else the player whose turn it is. */
  const promptsFor = (table) => {
    const out = new Map();
    if (table.phase !== 'playing') return out;
    const h = table.hand;
    const now = table.clock.now();
    if (h.sideshow) {
      const to = h.players[h.sideshow.to]?.userId;
      if (to != null) {
        out.set(to, {
          kind: 'sideshow', fromName: table.seats[h.sideshow.from]?.name,
          endsIn: Math.max(0, h.sideshow.endsAt - now), key: `sideshow:${h.sideshow.from}:${h.sideshow.endsAt}`,
        });
      }
    } else if (h.turnEndsAt != null) {
      const uid = h.players[h.turn]?.userId;
      if (uid != null) out.set(uid, { kind: 'turn', endsIn: Math.max(0, h.turnEndsAt - now), key: `turn:${h.turnId}` });
    }
    return out;
  };
  /** Tell players who are waited on, and no longer waited on, at this table; only changes are sent. */
  const pushAway = (table) => {
    const next = promptsFor(table);
    const prev = awayPrompts.get(table.id) ?? new Map();
    for (const [uid, p] of next) {
      if (prev.get(uid)?.key === p.key) continue;
      const { key, ...rest } = p;
      io.to(`user:${uid}`).emit('away', { tableId: table.id, tableName: table.name, ...rest });
    }
    for (const uid of prev.keys()) if (!next.has(uid)) io.to(`user:${uid}`).emit('away:clear', { tableId: table.id });
    if (next.size) awayPrompts.set(table.id, next);
    else awayPrompts.delete(table.id);
  };
  /** Each watcher gets the table as they may see it; everyone seated there (or just gone) gets their `me`. */
  const pushState = (tableId) => {
    const table = registry.get(tableId);
    if (!table) return;
    const views = new Map(); // userId -> view: two tabs of one player share it
    for (const s of watchers.get(tableId) ?? []) {
      const uid = s.data.userId;
      if (!views.has(uid)) views.set(uid, stateFor(table, uid));
      s.emit('state', views.get(uid));
    }
    const seated = table.seatedUserIds();
    for (const uid of new Set([...seated, ...(lastSeated.get(tableId) ?? [])])) sendMe(uid);
    lastSeated.set(tableId, seated);
    pushAway(table);
  };
  const broadcastState = (tableId) => {
    if (pendingState.has(tableId)) return;
    pendingState.add(tableId);
    queueMicrotask(() => {
      pendingState.delete(tableId);
      pushState(tableId);
    });
  };

  registry.on('table:change', broadcastState);
  registry.on('table:event', (tableId, e) => {
    const room = `table:${tableId}`;
    if (e.type === 'sessionEnd') {
      // The player may be watching another table by now.
      io.to(`user:${e.userId}`).emit('event', e);
      io.to(room).except(`user:${e.userId}`).emit('event', e);
    } else if (e.type === 'sideBetResult') {
      // A bettor may have gone to the lobby or another table: theirs says which table it is from.
      const bettors = e.bets.map((b) => `user:${b.userId}`);
      io.to(bettors).emit('event', { ...e, tableId, tableName: registry.name(tableId) });
      io.to(room).except(bettors).emit('event', e);
    } else io.to(room).emit('event', e);
  });
  registry.on('closed', (tableId) => {
    rtc.closeTable(tableId);
    watchlist.clear('unsaved', String(tableId));
    io.to(`table:${tableId}`).emit('tableClosed', { tableId });
    for (const s of watchers.get(tableId) ?? []) {
      s.leave(`table:${tableId}`);
      s.data.tableId = null;
    }
    watchers.delete(tableId);
    for (const uid of lastSeated.get(tableId) ?? []) sendMe(uid); // stood up as it closed
    lastSeated.delete(tableId);
    for (const uid of awayPrompts.get(tableId)?.keys() ?? []) io.to(`user:${uid}`).emit('away:clear', { tableId });
    awayPrompts.delete(tableId);
  });
  // The lobby list goes out at most once a second, and only when it changed; a change inside the window is sent at its end.
  const LOBBY_GAP_MS = 1000;
  let lobbyJson = null;
  let lobbySentAt = 0;
  let lobbyTimer = null;
  registry.on('changed', () => {
    if (lobbyTimer) return;
    lobbyTimer = setTimeout(() => {
      lobbyTimer = null;
      const rows = registry.list();
      const json = JSON.stringify(rows);
      if (json === lobbyJson) return;
      lobbyJson = json;
      lobbySentAt = Date.now();
      if (!rows.some((r) => r.private)) return io.to('lobby').emit('lobby', rows);
      for (const s of io.sockets.adapter.rooms.get('lobby') ?? []) { // a private table shows only to its creator
        const sock = io.sockets.sockets.get(s);
        if (sock) sock.emit('lobby', lobbyRowsFor(rows, sock.data.userId));
      }
    }, Math.max(0, lobbySentAt + LOBBY_GAP_MS - Date.now()));
  });
  // Hands whose result couldn't be written: each such table stays paused until an admin's Resume saves it.
  const pendingSaves = new Map(); // tableId -> hand result
  const save = (r, tableId) => {
    try {
      db.applyHandResult(r, tableId);
    } catch {
      db.applyHandResult(r, tableId); // one retry; a second failure throws
    }
  };
  /** A hand of theirs (or a side-bet) that failed to save: their saved balance doesn't include it yet. */
  const hasUnsavedHand = (userId) => [...pendingSaves.values()].some((r) => userId in r.deltas || userId in (r.sideDeltas ?? {}));
  const UNSAVED_PAUSE = 'The table is paused — you can sit down once the admin resumes it';
  /** Side-bettors aren't seated, so no table push carries their new balance. */
  const sendMeToBettors = (r) => Object.keys(r.sideDeltas ?? {}).forEach((uid) => sendMe(Number(uid)));
  registry.on('table:handEnd', (tableId, r) => {
    const table = registry.get(tableId);
    liveStats.handEnded(now());
    if (r.pot >= BIG_WIN_POT) {
      watchlist.upsert({
        kind: 'bigWin', subject: `${tableId}:${r.handNumber}`, tableId, userIds: r.winnerIds ?? [], ttlMs: FIRE_TTL_MS,
        text: `Pot of ${fmtNum(r.pot)} at ${table.name}`,
      });
    }
    try {
      save(r, tableId);
      sendMeToBettors(r);
      for (const uid of [...Object.keys(r.deltas), ...Object.keys(r.sideDeltas ?? {})]) maybeRefill(Number(uid));
    } catch (e) {
      pendingSaves.set(tableId, r);
      table.unsaved = new Set([...Object.keys(r.deltas), ...Object.keys(r.sideDeltas ?? {})].map(Number));
      console.error(`[teen-patti] failed to save hand at table ${tableId}`, e, JSON.stringify(r));
      table.setPaused('saveFailed');
      watchlist.upsert({ kind: 'unsaved', subject: String(tableId), tableId, text: `Hand at ${table.name} not saved — Resume in Settings` });
      for (const id of online.keys()) {
        if (db.getUser(id)?.isAdmin) {
          io.to(`user:${id}`).emit('toast', {
            text: `Couldn't save hand #${r.handNumber} at ${table.name}: ${e.message}. Fix it, then press Resume in the admin panel.`,
          });
        }
      }
    }
    broadcastLeaderboard();
  });

  io.use((socket, next) => {
    const user = db.getSessionUser(socket.handshake.auth?.token);
    if (!user || user.bannedAt) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    next();
  });

  const requireAdmin = (socket) => {
    if (!db.getUser(socket.data.userId)?.isAdmin) throw new Error('Admins only');
  };
  const intIn = (v, lo, hi, label) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${label} must be a whole number from ${lo} to ${hi}`);
    return n;
  };
  /** The given keys of `partial` that are set, each checked against its range. */
  const cleanSettings = (partial, keys) => {
    const clean = {};
    for (const k of keys) {
      const [lo, hi] = SETTING_RANGES[k];
      if (partial[k] !== undefined && partial[k] !== '') clean[k] = intIn(partial[k], lo, hi, k);
    }
    return clean;
  };
  /** A checked mode list, in the usual order; classic is always in it. */
  const modeList = (enabled) => {
    if (!Array.isArray(enabled) || !enabled.every((m) => typeof m === 'string')) throw new Error('Modes must be a list of mode ids');
    const known = MODES.map((m) => m.id);
    if (!enabled.every((m) => known.includes(m))) throw new Error('Unknown mode');
    return known.filter((m) => m === 'classic' || enabled.includes(m));
  };
  /** The table an admin event names; the main table when it names none. */
  const adminTable = (tableId) => registry.mustGet(Number(tableId ?? MAIN_TABLE_ID));

  io.on('connection', (socket) => {
    const id = socket.data.userId;
    socket.join(`user:${id}`);
    online.set(id, (online.get(id) ?? 0) + 1);
    liveStats.observeOnline(online.size);
    socket.data.tableId = null; // the table this socket watches; null: none (the lobby, or not opened yet)
    db.touch(id);
    for (const t of allTables()) t.setConnected(id, true); // a no-op where they have no seat
    maybeRefill(id);
    socket.emit('me', meFor(id));
    // Alerts already open for this player: a new tab, or one back from a dropped connection, gets them too.
    for (const [tid, prompts] of awayPrompts) {
      const table = registry.get(tid);
      const p = prompts.has(id) && table && promptsFor(table).get(id);
      if (!p) continue;
      const { key, ...rest } = p;
      socket.emit('away', { tableId: tid, tableName: table.name, ...rest });
    }
    broadcastLeaderboard();

    const eventLimit = createRateLimit({ limit: 100, windowMs: 5000 }); // this socket's events: 20 a second on average, bursts allowed
    rtc.attach(socket);
    const on = (ev, fn) => socket.on(ev, (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!eventLimit.hit('all')) return reply({ ok: false, error: 'Slow down' });
      try {
        const r = fn(payload ?? {});
        if (r && typeof r.then === 'function') { // the shop's handlers wait on Razorpay
          r.then((v) => reply({ ok: true, ...(v ?? {}) }), (e) => reply({ ok: false, error: e.message }));
          return;
        }
        reply({ ok: true, ...(r ?? {}) });
      } catch (e) {
        reply({ ok: false, error: e.message });
      }
    });

    const unwatch = () => {
      const tid = socket.data.tableId;
      if (tid === null) return;
      rtc.leave(socket);
      socket.leave(`table:${tid}`);
      const set = watchers.get(tid);
      set?.delete(socket);
      if (set?.size === 0) watchers.delete(tid);
      socket.data.tableId = null;
    };
    /**
     * The table this socket watches: where `sit` and `sideBet` go. `tableId` is the table on the client's screen:
     * a tap on a screen that is being replaced must not land at the table opened since (none given: not checked).
     */
    const watched = (tableId) => {
      if (socket.data.tableId === null) throw new Error('Open a table first');
      if (tableId != null && Number(tableId) !== socket.data.tableId) throw new Error('That table has changed — try again');
      const t = registry.get(socket.data.tableId);
      if (!t) throw new Error('That table has closed');
      return t;
    };
    /** The table where this user has a seat they are not leaving, wherever they are looking. */
    const seatedAt = (error = 'You are not seated') => {
      const t = registry.seatedTableOf(id);
      if (!t) throw new Error(error);
      return t;
    };

    on('table:open', ({ tableId, invite }) => {
      const tid = Number(tableId);
      const table = registry.get(tid);
      if (!table) throw new Error('That table has closed');
      // A private table: the same answer as a closed one, so ids can't be probed.
      const priv = registry.privacyOf(tid);
      const mine = priv?.createdBy === id;
      if (priv && !mine && invite !== priv.invite && registry.seatedTableOf(id) !== table && !db.getUser(id)?.isAdmin) {
        throw new Error('That table has closed');
      }
      unwatch();
      socket.leave('lobby');
      socket.join(`table:${tid}`);
      socket.data.tableId = tid;
      if (!watchers.has(tid)) watchers.set(tid, new Set());
      watchers.get(tid).add(socket);
      socket.emit('state', stateFor(table, id));
      if (mine) return { invite: priv.invite };
    });
    on('lobby:open', () => {
      unwatch();
      socket.join('lobby');
      const modes = db.getEnabledModes().map((mid) => ({ id: mid, name: modeById(mid).name }));
      return { tables: lobbyRowsFor(registry.list(), id), modes };
    });
    on('table:create', ({ game, name, modeId, boot, private: priv }) => {
      // It would deal hands while every other table is paused for the restart.
      if (draining) throw new Error('Server restarting — try again in a minute');
      const vip = isVip(id);
      if (priv && !vip) throw new Error('Private tables are for VIP members');
      const invite = priv ? randomBytes(INVITE_BYTES).toString('base64url') : null;
      return { tableId: registry.create({ game, name, modeId, boot, createdBy: id, invite, maxOwn: vip ? 2 : 1 }) };
    });

    on('sit', ({ seat, tableId }) => {
      const table = watched(tableId);
      if (table.paused === 'closing') throw new Error('This table is closing');
      const from = registry.seatedTableOf(id);
      if (from === table) throw new Error('You are already seated');
      // Their saved balance doesn't include the unsaved hand yet: seating them now would make it diverge.
      if (hasUnsavedHand(id)) throw new Error(UNSAVED_PAUSE);
      const betAt = registry.sideBetTableOf(id);
      if (betAt && betAt !== table) throw new Error(`You have a side-bet at ${betAt.name} — sit down once it ends`);
      // One seat at a time: sitting here moves them, chips and all. A live hand elsewhere is never packed for them.
      if (from?.inLiveHand(id)) throw new Error(`Finish or ${isPoker(from) ? 'fold' : 'pack'} your hand at ${from.name} first`);
      // A poker hand they played at a seat they are leaving is still on — all-in, the board running out, or folded
      // with chips nobody matched yet (they come back at the end): its result isn't in their chips yet, so a new
      // seat would start short of it. A Teen Patti leaver is packed and gets nothing back, so they may move on.
      const stillOwed = (t) => {
        const idx = t.seatOf(id);
        return isPoker(t) && t.phase === 'playing' && idx !== null && t.hand.players[idx]?.userId === id;
      };
      const playing = allTables().find((t) => t.inLiveHand(id) || stillOwed(t));
      if (playing) throw new Error(`Your hand at ${playing.name} is still being played — sit down once it ends`);
      const u = db.getUser(id);
      table.sit(id, u.username, liveChips(u), seat ?? undefined); // throws before changing anything
      from?.stand(id);
    });
    on('stand', () => seatedAt().stand(id));
    on('sitOut', ({ value }) => seatedAt().setSittingOut(id, value));
    on('act', ({ type, seq, accept, amount }) => seatedAt().act(id, { type, seq, accept, amount }));
    on('friendlyShow', ({ seat }) => teenPattiOnly(seatedAt()).friendlyShow(id, seat));
    on('friendlyReply', ({ accept }) => teenPattiOnly(seatedAt()).friendlyReply(id, accept));
    on('leaderboard', ({ since } = {}) => {
      if (since == null) return { leaderboard: leaderboard() };
      const from = intIn(since, 0, Date.now() + 86_400_000, 'since');
      return { leaderboard: db.leaderboardSince(from).map((r) => ({ ...r, online: online.has(r.id) })) };
    });
    on('stats', ({ userId }) => {
      const stats = db.userStats(Number(userId));
      if (!stats) throw new Error('No such player');
      const u = db.getUser(stats.id);
      return { stats: { ...stats, chips: liveChips(u) } }; // a seated player's chips include the hand in play
    });
    on('sideBet', ({ seat, amount, tableId }) => {
      const table = teenPattiOnly(watched(tableId));
      // A seat anywhere, one they are leaving included: the bet is settled from the saved balance, which
      // doesn't hold their seat's chips.
      if (hasAnySeat(id)) throw new Error('Only people watching can place side-bets');
      const betAt = registry.sideBetTableOf(id);
      if (betAt && betAt !== table) throw new Error(`You already have a side-bet at ${betAt.name}`);
      if (hasUnsavedHand(id)) throw new Error(UNSAVED_PAUSE); // the bet is checked against that stale saved balance
      const u = db.getUser(id);
      table.placeSideBet(id, u.username, u.chips, seat, amount); // not seated, so the saved balance is theirs to bet
    });
    on('react', ({ emoji }) => {
      if (!REACTIONS.includes(emoji) && !(PACK_REACTIONS.includes(emoji) && db.owned(id).includes(PACK_ITEM))) throw new Error('Unknown reaction');
      const table = teenPattiOnly(seatedAt());
      const seat = table.seatOf(id);
      const now = Date.now();
      if (now - (lastReaction.get(id) ?? 0) < REACT_GAP_MS) return { skipped: true }; // too fast: dropped quietly
      lastReaction.set(id, now);
      io.to(`table:${table.id}`).emit('event', { type: 'reaction', seat, emoji });
    });
    on('soundboard:play', ({ soundId }) => {
      const item = SOUNDBOARD_BY_ID.get(String(soundId ?? ''));
      if (!item) throw new Error('Unknown sound');
      const table = seatedAt('Sit down to use the soundboard');
      const seat = table.seatOf(id);
      const t = Date.now();
      const userWait = SOUNDBOARD_COOLDOWN_MS - (t - (lastSoundboard.get(id) ?? 0));
      const tableWait = SOUNDBOARD_TABLE_COOLDOWN_MS - (t - (lastTableSoundboard.get(table.id) ?? 0));
      const waitMs = Math.max(userWait, tableWait);
      if (waitMs > 0) return { skipped: true, retryAfterMs: waitMs };
      lastSoundboard.set(id, t);
      lastTableSoundboard.set(table.id, t);
      io.to(`table:${table.id}`).emit('event', {
        type: 'soundboard',
        seat,
        userId: id,
        soundId: item.id,
        label: item.label,
        emoji: item.emoji,
        file: item.file,
      });
      return { cooldownMs: SOUNDBOARD_COOLDOWN_MS };
    });

    on('mode:propose', ({ modeId }) => teenPattiOnly(seatedAt()).proposeMode(id, modeId));
    on('mode:vote', ({ yes }) => teenPattiOnly(seatedAt()).voteMode(id, !!yes));

    on('admin:users', ({ tableId }) => {
      requireAdmin(socket);
      const table = adminTable(tableId); // the table picked in the panel
      const settings = db.getSettings();
      const global = db.getEnabledModes();
      const own = registry.ownModes(table.id);
      const poker = isPoker(table);
      return {
        users: db.listUsers().map((u) => {
          const at = registry.seatedTableOf(u.id)?.id ?? null;
          return {
            id: u.id, username: u.username, chips: liveChips(u), isAdmin: u.isAdmin, online: online.has(u.id),
            lastSeen: u.lastSeen, seated: at !== null, tableId: at, handsPlayed: u.handsPlayed, handsWon: u.handsWon, banned: !!u.bannedAt,
          };
        }),
        settings,
        defaults: Object.fromEntries(DEFAULT_KEYS.map((k) => [k, settings[k]])),
        tables: registry.list(),
        table: poker
          ? { id: table.id, game: table.game, settings: table.settings, paused: table.paused }
          : { id: table.id, settings: table.settings, paused: table.paused },
        paused: table.paused,
        // A poker table has no modes of its own, but the panel's global list still comes with it.
        modes: MODES.map((m) => ({ id: m.id, name: m.name, global: global.includes(m.id), enabled: !poker && own.includes(m.id) })),
      };
    });
    on('admin:resume', ({ tableId }) => {
      requireAdmin(socket);
      const table = adminTable(tableId);
      const tid = table.id;
      const r = pendingSaves.get(tid);
      if (r) {
        db.applyHandResult(r, tid); // still failing → throws, reply carries the error, table stays paused
        pendingSaves.delete(tid);
        table.unsaved = new Set();
        sendMeToBettors(r);
        broadcastLeaderboard();
      }
      // During a restart the table stays paused like every other: no new hand.
      if (!pendingSaves.has(tid)) watchlist.clear('unsaved', String(tid));
      if (table.paused === 'saveFailed') table.setPaused(draining ? 'restarting' : null);
    });
    on('admin:closeTable', ({ tableId }) => {
      requireAdmin(socket);
      const table = adminTable(tableId);
      registry.requestClose(table.id);
      return { waitsForResume: table.paused === 'saveFailed' }; // it closes once Resume saves its hand
    });
    on('admin:addChips', ({ userId, amount }) => {
      requireAdmin(socket);
      const n = intIn(amount, 1, 100000000, 'Amount');
      if (!db.getUser(userId)) throw new Error('No such player');
      db.addChips(userId, n, 'admin_add');
      const table = registry.seatedTableOf(userId);
      table?.addChips(userId, n);
      io.to(`user:${userId}`).emit('me', meFor(userId));
      io.to(`user:${userId}`).emit('toast', { text: `+${n.toLocaleString()} chips from the admin` });
      broadcastLeaderboard();
      if (table) broadcastState(table.id);
    });
    on('admin:dealers', ({ tableId }) => {
      requireAdmin(socket);
      return dealersPayload(teenPattiOnly(adminTable(tableId)));
    });
    on('admin:dealer', ({ op, id: did, name, dir, tableId }) => {
      requireAdmin(socket);
      const table = adminTable(tableId); // whose shift the reply shows, and where pickNext / changeNow act
      // A poker table has no dealer desk: its shift ops are refused, the roster ops still work (no shift in the reply).
      const reply = () => (isPoker(table) ? { dealers: db.listDealers(), shift: null } : dealersPayload(table));
      const dealerId = () => {
        const d = Number.isSafeInteger(did) && db.listDealers().find((x) => x.id === did);
        if (!d) throw new Error('No such dealer');
        return d;
      };
      const nameOk = () => {
        if (typeof name !== 'string') throw new Error('Dealer name must be 1–20 characters');
        return name;
      };
      switch (op) {
        case 'create': db.createDealer(nameOk()); break;
        case 'rename': dealerId(); db.renameDealer(did, nameOk()); break;
        case 'move':
          if (dir !== -1 && dir !== 1) throw new Error('Direction must be -1 or 1');
          dealerId();
          db.moveDealer(did, dir);
          break;
        case 'deleteLevel': {
          const d = dealerId();
          if (d.levels > 0) {
            images.removeLevel(did, d.levels - 1); // the file first: a failure here leaves the row, and a retry works
            db.deleteLastDealerLevel(did);
          }
          break;
        }
        case 'delete': dealerId(); images.removeDealer(did); db.deleteDealer(did); break;
        case 'pickNext': teenPattiOnly(table); dealerId(); table.desk.pickNext(did); return dealersPayload(table);
        case 'changeNow': teenPattiOnly(table); table.desk.changeNow({ handInPlay: table.handInPlay() }); return dealersPayload(table);
        default: throw new Error('Unknown dealer action');
      }
      onDealersChanged();
      return reply();
    });
    on('dealer:tip', ({ amount }) => {
      const table = teenPattiOnly(seatedAt('Sit down to tip')); // the copy the tip button shows
      const { desk } = table;
      const idx = table.seatOf(id);
      if (desk.current.id === NO_DEALER.id) throw new Error(NO_DEALER_TIP);
      if (table.inLiveHand(id)) throw new Error('Tip between hands, or after you pack');
      if (table.unsaved.has(id)) throw new Error('Your last hand is still being saved — try again in a moment');
      if (!TIP_AMOUNTS.includes(amount)) throw new Error('Pick 10, 50 or 100');
      if (desk.tipWait(id) > 0) throw new Error('Wait a moment before tipping again');
      if (amount > table.seats[idx].chips) throw new Error('Not enough chips');
      const u = db.getUser(id);
      db.addChips(id, -amount, 'tip');
      table.addChips(id, -amount, { topUp: false });
      desk.tip({ userId: id, name: u.username, amount });
      maybeRefill(id);
      // Nothing else may re-render when the gap ends, so push one fresh state then.
      const t = setTimeout(() => { tipTimers.delete(t); if (!closed) broadcastState(table.id); }, TIP_GAP_MS + 20);
      t.unref();
      tipTimers.add(t);
      io.to(`user:${id}`).emit('me', meFor(id));
      broadcastLeaderboard();
    });
    on('admin:kick', ({ userId }) => {
      requireAdmin(socket);
      const table = registry.seatedTableOf(userId);
      if (!table) throw new Error('That player is not seated');
      table.stand(userId); // mid-hand: out of the hand now (a poker player with no decision left stays in to the showdown); the seat frees when it ends
      io.to(`user:${userId}`).emit('toast', { text: 'The admin removed you from the table' });
      broadcastLeaderboard();
    });
    /** Every session of the player ends and every tab of theirs is cut off. */
    const signOutEverywhere = (userId) => {
      db.deleteSessionsForUser(userId);
      io.in(`user:${userId}`).disconnectSockets(true);
    };
    on('admin:ban', ({ userId, value }) => {
      requireAdmin(socket);
      const u = db.getUser(userId);
      if (!u) throw new Error('No such player');
      if (u.isAdmin) throw new Error('Can\'t ban an admin');
      db.setBanned(u.id, !!value);
      if (value) {
        registry.seatedTableOf(u.id)?.stand(u.id); // mid-hand: out of the hand now; the seat frees when it ends
        signOutEverywhere(u.id);
        watchlist.dropUser(u.id);
      }
      broadcastLeaderboard();
    });
    on('account:logoutAll', () => {
      setImmediate(() => signOutEverywhere(id)); // after the ack goes out
    });
    on('account:delete', async ({ confirm }) => {
      const u = db.getUser(id);
      if (String(confirm ?? '').trim().toLowerCase() !== u.username.toLowerCase()) throw new Error('Type your username to confirm');
      if (registry.seatedTableOf(id)) throw new Error('Stand up first');
      // Stood up mid-hand, or a side-bet still open: that hand would still move their chips.
      if (hasAnySeat(id) || registry.sideBetTableOf(id)) throw new Error('Wait for your hand to finish');
      if (hasUnsavedHand(id)) throw new Error('Your last hand is still being saved — try again in a moment');
      // A VIP subscription would keep charging a deleted account: end it first.
      const subId = db.vipSubOf(id);
      if (razorpay && subId && (isVip(id) || db.vipPending(id))) {
        try {
          await razorpay.cancelSubscription(subId);
        } catch {
          throw new Error('Couldn\'t cancel your VIP — try again in a minute');
        }
      }
      if (registry.seatedTableOf(id) || hasAnySeat(id)) throw new Error('Stand up first'); // they sat down while we waited on Razorpay
      db.deleteAccount(id);
      broadcastLeaderboard();
      setImmediate(() => io.in(`user:${id}`).disconnectSockets(true));
    });
    on('admin:resetPin', ({ userId, pin }) => {
      requireAdmin(socket);
      if (!db.getUser(userId)) throw new Error('No such player');
      const { hash, salt } = hashPin(validatePin(pin));
      db.setPin(userId, hash, salt);
      db.deleteSessionsForUser(userId); // the old PIN's logins end everywhere
      io.in(`user:${userId}`).disconnectSockets(true);
    });
    /** Global: starting chips, the dealer keys (every table) and the new-table defaults (open tables keep theirs). */
    on('admin:settings', (partial) => {
      requireAdmin(socket);
      const settings = db.setSettings(cleanSettings(partial, GLOBAL_SETTINGS));
      registry.updateDealerSettings(settings);
      return { settings };
    });
    on('admin:tableSettings', (partial) => {
      requireAdmin(socket);
      const table = adminTable(partial.tableId);
      registry.updateTableSettings(table.id, cleanSettings(partial, isPoker(table) ? POKER_TABLE_SETTINGS : TABLE_SETTINGS));
      return { settings: table.settings };
    });
    /** Global: what can be picked when creating a table; every table's modes in effect are its own list within it. */
    on('admin:modes', ({ enabled }) => {
      requireAdmin(socket);
      const ids = modeList(enabled);
      registry.setGlobalModes(ids);
      return { enabled: ids };
    });
    on('admin:tableModes', ({ tableId, enabled }) => {
      requireAdmin(socket);
      const table = teenPattiOnly(adminTable(tableId));
      registry.setTableModes(table.id, modeList(enabled));
      return { enabled: registry.ownModes(table.id) };
    });
    on('admin:setAdmin', ({ userId, value }) => {
      requireAdmin(socket);
      const u = db.getUser(userId);
      if (!u) throw new Error('No such player');
      if (!value && u.isAdmin && db.countAdmins() <= 1) throw new Error('Can\'t remove the last admin');
      db.setAdmin(userId, !!value);
      if (!value) {
        io.in(`user:${userId}`).socketsLeave('dash'); // no more owner numbers for a former admin
        dashStopIfEmpty();
      }
      io.to(`user:${userId}`).emit('me', meFor(userId));
    });
    on('admin:dash:watch', () => {
      requireAdmin(socket);
      socket.join('dash');
      dashStart();
      setImmediate(() => {
        socket.emit('admin:dash:live', liveNow());
        try { socket.emit('admin:dash:trends', trendsNow()); } catch (e) { console.error('[teen-patti] dashboard trends failed', e); }
      });
    });
    on('admin:dash:unwatch', () => {
      socket.leave('dash');
      dashStopIfEmpty();
    });
    // ---------- shop ----------
    on('shop:catalog', () => ({
      open: !!razorpay, vip: !!(razorpay && vipPlanId), vipPrice: VIP.price, items: Object.values(CATALOG),
      owned: db.owned(id), look: db.getLook(id), vipUntil: db.vipUntil(id),
    }));
    on('shop:buy', async ({ item }) => {
      shopOpen();
      const entry = CATALOG[item];
      if (!entry) throw new Error('No such item');
      if (db.owned(id).includes(item)) throw new Error('You already have that');
      const open = db.openPaymentFor(id, item); // a link from a minute ago (another tab, a back button): the same one
      if (open) return { url: open };
      if (!buyLimit.hit(id)) throw new Error('Slow down');
      const paymentId = db.createPayment({ userId: id, kind: 'item', item, amount: entry.price });
      const link = await razorpay.paymentLink({
        amount: entry.price, description: entry.name, referenceId: paymentId, userId: id, callbackUrl: `${backTo(socket)}/shop?paid=${paymentId}`,
      });
      db.setPaymentRef(paymentId, link.id, link.shortUrl);
      return { url: link.shortUrl };
    });
    on('shop:vip', async () => {
      shopOpen();
      if (!vipPlanId) throw new Error('VIP is not available');
      if (isVip(id)) throw new Error('You are already VIP');
      const pending = db.vipPending(id); // not paid yet: the same link, never a second subscription
      if (pending) return { url: pending.url };
      if (!buyLimit.hit(id)) throw new Error('Slow down');
      const sub = await razorpay.subscription({ planId: vipPlanId, userId: id });
      db.setVipPending(id, sub.id, sub.shortUrl);
      return { url: sub.shortUrl };
    });
    on('shop:vip:cancel', async () => {
      shopOpen();
      const subId = db.vipSubOf(id);
      if (!subId || !isVip(id)) throw new Error('You are not VIP');
      await razorpay.cancelSubscription(subId, { atCycleEnd: true }); // the month already paid for stays
      return { until: db.vipUntil(id) };
    });
    on('shop:equip', ({ kind, value }) => {
      if (!LOOK_SLOTS.includes(kind)) throw new Error('You don\'t have that');
      const v = value ?? DEFAULT_LOOK[kind];
      if (v !== DEFAULT_LOOK[kind] && !db.owned(id).includes(itemOf(kind, v))) throw new Error('You don\'t have that');
      db.setLook(id, { ...db.getLook(id), [kind]: v });
      lookChanged(id);
    });
    on('admin:payments', () => {
      requireAdmin(socket);
      return { payments: db.recentPayments(50) };
    });
    on('admin:grant', ({ userId, item }) => {
      requireAdmin(socket);
      if (!db.grant(Number(userId), item, 'gift')) throw new Error('Can\'t give that');
      lookChanged(Number(userId));
    });
    on('admin:revoke', ({ userId, item }) => {
      requireAdmin(socket);
      db.revoke(Number(userId), item);
      lookChanged(Number(userId));
    });
    on('admin:dash:dismiss', ({ id: alertId }) => {
      requireAdmin(socket);
      watchlist.dismiss(String(alertId ?? ''));
      pushLive();
    });

    socket.on('disconnect', () => {
      rtc.leave(socket);
      unwatch();
      dashStopIfEmpty();
      const n = (online.get(id) ?? 1) - 1;
      if (n <= 0) {
        online.delete(id);
        for (const t of allTables()) t.setConnected(id, false); // a no-op where they have no seat
        db.touch(id);
        broadcastLeaderboard();
      } else online.set(id, n);
    });
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  let closed = false;

  return {
    server, io, db,
    dash: { watchlist },
    rtc,
    /** The main table. */
    get table() { return registry.get(MAIN_TABLE_ID); },
    tables: registry,
    port: server.address().port,
    /**
     * Before a restart: deal no new hand at any table and let the hands in play finish, for up to maxMs.
     * Resolves {cancelled} — true when a hand was still in play (it is voided: chips are only saved at hand end).
     */
    drain({ maxMs }) {
      draining = true;
      // A failed save keeps its pause: the registry never idle-closes such a table.
      for (const t of allTables()) if (t.paused !== 'saveFailed') t.setPaused('restarting');
      io.emit('toast', { text: 'Server restarting after this hand' });
      return new Promise((resolve) => {
        const finish = (cancelled) => {
          registry.off('table:change', check);
          clearTimeout(timer);
          if (cancelled) io.emit('toast', { text: 'Server restarting — the hand in progress is cancelled, chips are back to where they were' });
          for (const [tid, r] of pendingSaves) console.error(`[teen-patti] UNSAVED HAND at table ${tid}`, JSON.stringify(r));
          resolve({ cancelled });
        };
        const check = () => { if (!allTables().some((t) => t.phase === 'playing')) finish(false); };
        const timer = setTimeout(() => finish(true), maxMs);
        registry.on('table:change', check);
        check();
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      clearTimeout(lobbyTimer);
      for (const t of Object.values(dashTimers)) { clearInterval(t); clearTimeout(t); }
      for (const t of tipTimers) clearTimeout(t);
      tipTimers.clear();
      registry.destroy();
      io.disconnectSockets(true);
      const done = new Promise((resolve) => io.close(() => resolve()));
      server.closeAllConnections();
      await done;
      db.close();
    },
  };
}
