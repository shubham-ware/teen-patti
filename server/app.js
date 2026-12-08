import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { openDb } from './db.js';
import { register, login, hashPin, validatePin, publicUser } from './auth.js';
import { Table } from './game/table.js';
import { MODES } from './game/modes.js';
import { buildView } from './game/view.js';
import { DealerDesk, TIP_AMOUNTS, TIP_GAP_MS } from './game/dealers.js';
import { MAX_IMAGE_BYTES, sniffImage, createImageStore } from './dealer-images.js';
import { createLockout, formatWait } from './lockout.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
// Server modules that the browser also uses (no Node APIs inside).
const SHARED = { '/js/evaluate.js': fileURLToPath(new URL('./game/evaluate.js', import.meta.url)) };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
};
const SETTING_RANGES = {
  boot: [1, 100000], chaalLimitX: [2, 4096], potLimitX: [4, 1000000], turnSeconds: [10, 120], startingChips: [0, 1000000000],
  dealerShiftHands: [1, 100], dealerLevelTips: [10, 1000000],
};
export const REACTIONS = ['👍', '😂', '😱', '🔥'];
const REACT_GAP_MS = 1000; // per user: at most one reaction a second

export async function createApp({ dbPath = 'data/teenpatti.db', port = 3000, host = '0.0.0.0', timing, dealersDir = 'data/dealers' } = {}) {
  const db = openDb(dbPath);
  const images = createImageStore(dealersDir);
  const settings0 = db.getSettings();
  const desk = new DealerDesk({ roster: db.listDealers(), state: db.getDealerShift(), settings: settings0 });
  desk.on('state', () => {
    try { db.setDealerShift(desk.snapshot()); } catch (err) { console.error('could not save the dealer shift', err); }
  });
  const table = new Table({ desk, settings: settings0, handNumber: db.maxHandId(), timing, modeId: db.getTableMode(), enabledModes: db.getEnabledModes() });
  table.on('modeId', (id) => {
    try { db.setTableMode(id); } catch (err) { console.error('could not save the table mode', err); }
  });
  /** The roster changed (or a dealer's pictures did): the desk re-reads it. A change waits for the next deal while a hand is on. */
  const onDealersChanged = () => desk.setRoster(db.listDealers(), { handInPlay: table.handInPlay() });
  const lockout = createLockout(); // wrong PINs, per username
  const lastReaction = new Map(); // userId -> time of their last reaction

  // ---------- HTTP ----------
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const readBody = (req) => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2048) { reject(new Error('Body too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('Bad JSON')); } });
  });

  async function api(req, res, path) {
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    if (path === '/api/logout') {
      if (typeof body.token === 'string') db.deleteSession(body.token);
      return json(res, 200, { ok: true });
    }
    const isLogin = path === '/api/login';
    const wait = isLogin ? lockout.waitMs(body.username) : 0;
    if (wait > 0) return json(res, 429, { error: `Too many attempts — wait ${formatWait(wait)}` });
    try {
      const out = isLogin ? login(db, body.username, body.pin) : register(db, body.username, body.pin);
      if (isLogin) lockout.succeed(body.username);
      broadcastLeaderboard();
      return json(res, 200, out);
    } catch (e) {
      if (isLogin) {
        // Only real accounts have a PIN to guess; tracking made-up names would let anyone grow this list.
        if (db.getUserByName(String(body.username ?? '').trim())) lockout.fail(body.username);
        return json(res, 401, { error: e.message });
      }
      return json(res, 400, { error: e.message });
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

  async function serveStatic(req, res, path) {
    let rel;
    try { rel = decodeURIComponent(path); } catch { rel = '/'; }
    if (rel === '/' || rel === '/admin') rel = '/index.html';
    const file = SHARED[rel] ?? normalize(join(PUBLIC_DIR, rel));
    if (!SHARED[rel] && (!file.startsWith(PUBLIC_DIR) || file.includes(`${sep}..`))) { res.writeHead(404); return res.end('Not found'); }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  }

  let draining = false; // set once a restart is on its way: health check turns 503
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/healthz') {
      res.writeHead(draining ? 503 : 200, { 'content-type': 'text/plain' });
      return res.end(draining ? 'draining' : 'ok');
    }
    if (req.method === 'POST' && ['/api/register', '/api/login', '/api/logout'].includes(path)) return api(req, res, path);
    const up = req.method === 'POST' && /^\/api\/admin\/dealers\/(\d+)\/levels\/(\d+)$/.exec(path);
    if (up) return uploadDealerImage(req, res, up);
    if (path.startsWith('/dealer-img/')) {
      const img = (req.method === 'GET' || req.method === 'HEAD') && /^\/dealer-img\/(\d+)\/(\d+)$/.exec(path);
      if (img) return serveDealerImage(req, res, img);
      res.writeHead(req.method === 'GET' || req.method === 'HEAD' ? 404 : 405);
      return res.end();
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, path);
    res.writeHead(405);
    res.end();
  });

  // ---------- Socket.IO ----------
  const io = new Server(server, { serveClient: true });
  const online = new Map(); // userId -> connected socket count

  const liveChips = (u) => {
    const idx = table.seatOf(u.id);
    return idx === null ? u.chips : table.seats[idx].chips;
  };
  const meFor = (id) => {
    const u = db.getUser(id);
    return u && { ...publicUser(u), chips: liveChips(u) };
  };
  const dealersPayload = () => {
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
  let pending = false;
  const broadcastState = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      for (const id of online.keys()) {
        io.to(`user:${id}`).emit('state', buildView(table, id));
        io.to(`user:${id}`).emit('me', meFor(id));
      }
    });
  };

  table.on('change', broadcastState);
  table.on('event', (e) => io.emit('event', e));
  // A hand whose result couldn't be written: the table stays paused until an admin's Resume saves it.
  let pendingSave = null;
  const save = (r) => {
    try {
      db.applyHandResult(r);
    } catch {
      db.applyHandResult(r); // one retry; a second failure throws
    }
  };
  table.on('handEnd', (r) => {
    try {
      save(r);
    } catch (e) {
      pendingSave = r;
      table.unsaved = new Set([...Object.keys(r.deltas), ...Object.keys(r.sideDeltas ?? {})].map(Number));
      console.error('[teen-patti] failed to save hand', e, JSON.stringify(r));
      table.setPaused('saveFailed');
      for (const id of online.keys()) {
        if (db.getUser(id)?.isAdmin) {
          io.to(`user:${id}`).emit('toast', {
            text: `Couldn't save hand #${r.handNumber}: ${e.message}. Fix it, then press Resume in the admin panel.`,
          });
        }
      }
    }
    broadcastLeaderboard();
  });

  io.use((socket, next) => {
    const user = db.getSessionUser(socket.handshake.auth?.token);
    if (!user) return next(new Error('unauthorized'));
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

  io.on('connection', (socket) => {
    const id = socket.data.userId;
    socket.join(`user:${id}`);
    online.set(id, (online.get(id) ?? 0) + 1);
    db.touch(id);
    table.setConnected(id, true);
    socket.emit('me', meFor(id));
    socket.emit('state', buildView(table, id));
    broadcastLeaderboard();

    const on = (ev, fn) => socket.on(ev, (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        reply({ ok: true, ...(fn(payload ?? {}) ?? {}) });
      } catch (e) {
        reply({ ok: false, error: e.message });
      }
    });

    on('sit', ({ seat }) => {
      // Their saved balance doesn't include the unsaved hand yet: seating them now would make it diverge.
      if (pendingSave && (id in pendingSave.deltas || id in (pendingSave.sideDeltas ?? {}))) {
        throw new Error('The table is paused — you can sit down once the admin resumes it');
      }
      const u = db.getUser(id);
      table.sit(id, u.username, u.chips, seat ?? undefined);
    });
    on('stand', () => table.stand(id));
    on('sitOut', ({ value }) => table.setSittingOut(id, value));
    on('act', ({ type, seq, accept }) => table.act(id, { type, seq, accept }));
    on('friendlyShow', ({ seat }) => table.friendlyShow(id, seat));
    on('friendlyReply', ({ accept }) => table.friendlyReply(id, accept));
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
    on('sideBet', ({ seat, amount }) => {
      const u = db.getUser(id);
      table.placeSideBet(id, u.username, u.chips, seat, amount); // not seated, so the saved balance is theirs to bet
    });
    on('react', ({ emoji }) => {
      if (!REACTIONS.includes(emoji)) throw new Error('Unknown reaction');
      const seat = table.seatOf(id);
      if (seat === null) throw new Error('Take a seat to react');
      const now = Date.now();
      if (now - (lastReaction.get(id) ?? 0) < REACT_GAP_MS) return { skipped: true }; // too fast: dropped quietly
      lastReaction.set(id, now);
      io.emit('event', { type: 'reaction', seat, emoji });
    });

    on('mode:propose', ({ modeId }) => table.proposeMode(id, modeId));
    on('mode:vote', ({ yes }) => table.voteMode(id, !!yes));

    on('admin:users', () => {
      requireAdmin(socket);
      return {
        users: db.listUsers().map((u) => ({
          id: u.id, username: u.username, chips: liveChips(u), isAdmin: u.isAdmin, online: online.has(u.id),
          lastSeen: u.lastSeen, seated: table.seatOf(u.id) !== null, handsPlayed: u.handsPlayed, handsWon: u.handsWon,
        })),
        settings: db.getSettings(),
        paused: table.paused,
        modes: MODES.map((m) => ({ id: m.id, name: m.name, enabled: table.enabledModes.includes(m.id) })),
      };
    });
    on('admin:resume', () => {
      requireAdmin(socket);
      if (pendingSave) {
        db.applyHandResult(pendingSave); // still failing → throws, reply carries the error, table stays paused
        pendingSave = null;
        table.unsaved = new Set();
        broadcastLeaderboard();
      }
      if (table.paused === 'saveFailed') table.setPaused(null);
    });
    on('admin:addChips', ({ userId, amount }) => {
      requireAdmin(socket);
      const n = intIn(amount, 1, 100000000, 'Amount');
      if (!db.getUser(userId)) throw new Error('No such player');
      db.addChips(userId, n, 'admin_add');
      table.addChips(userId, n);
      io.to(`user:${userId}`).emit('me', meFor(userId));
      io.to(`user:${userId}`).emit('toast', { text: `+${n.toLocaleString()} chips from the admin` });
      broadcastLeaderboard();
      broadcastState();
    });
    on('admin:dealers', () => {
      requireAdmin(socket);
      return dealersPayload();
    });
    on('admin:dealer', ({ op, id: did, name, dir }) => {
      requireAdmin(socket);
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
        case 'pickNext': dealerId(); desk.pickNext(did); return dealersPayload();
        case 'changeNow': desk.changeNow({ handInPlay: table.handInPlay() }); return dealersPayload();
        default: throw new Error('Unknown dealer action');
      }
      onDealersChanged();
      return dealersPayload();
    });
    on('dealer:tip', ({ amount }) => {
      const idx = table.seatOf(id);
      if (idx === null) throw new Error('Sit down to tip');
      if (table.inLiveHand(id)) throw new Error('Tip between hands, or after you pack');
      if (table.unsaved.has(id)) throw new Error('Your last hand is still being saved — try again in a moment');
      if (!TIP_AMOUNTS.includes(amount)) throw new Error('Pick 10, 50 or 100');
      if (desk.tipWait(id) > 0) throw new Error('Wait a moment before tipping again');
      if (amount > table.seats[idx].chips) throw new Error('Not enough chips');
      const u = db.getUser(id);
      db.addChips(id, -amount, 'tip');
      table.addChips(id, -amount, { topUp: false });
      desk.tip({ userId: id, name: u.username, amount });
      // Nothing else may re-render when the gap ends, so push one fresh state then.
      const t = setTimeout(() => { tipTimers.delete(t); if (!closed) broadcastState(); }, TIP_GAP_MS + 20);
      t.unref();
      tipTimers.add(t);
      io.to(`user:${id}`).emit('me', meFor(id));
      broadcastLeaderboard();
    });
    on('admin:kick', ({ userId }) => {
      requireAdmin(socket);
      if (table.seatOf(userId) === null) throw new Error('That player is not seated');
      table.stand(userId); // mid-hand: packs them now, frees the seat when the hand ends
      io.to(`user:${userId}`).emit('toast', { text: 'The admin removed you from the table' });
      broadcastLeaderboard();
    });
    on('admin:resetPin', ({ userId, pin }) => {
      requireAdmin(socket);
      if (!db.getUser(userId)) throw new Error('No such player');
      const { hash, salt } = hashPin(validatePin(pin));
      db.setPin(userId, hash, salt);
      db.deleteSessionsForUser(userId); // the old PIN's logins end everywhere
      io.in(`user:${userId}`).disconnectSockets(true);
    });
    on('admin:settings', (partial) => {
      requireAdmin(socket);
      const clean = {};
      for (const [k, [lo, hi]] of Object.entries(SETTING_RANGES)) {
        if (partial[k] !== undefined && partial[k] !== '') clean[k] = intIn(partial[k], lo, hi, k);
      }
      const settings = db.setSettings(clean);
      table.updateSettings(settings);
      return { settings };
    });
    on('admin:modes', ({ enabled }) => {
      requireAdmin(socket);
      if (!Array.isArray(enabled) || !enabled.every((m) => typeof m === 'string')) throw new Error('Modes must be a list of mode ids');
      const known = MODES.map((m) => m.id);
      if (!enabled.every((m) => known.includes(m))) throw new Error('Unknown mode');
      const ids = known.filter((m) => m === 'classic' || enabled.includes(m));
      db.setEnabledModes(ids);
      table.setEnabledModes(ids); // a fallback to Classic is persisted by the 'modeId' listener
      return { enabled: ids };
    });
    on('admin:setAdmin', ({ userId, value }) => {
      requireAdmin(socket);
      const u = db.getUser(userId);
      if (!u) throw new Error('No such player');
      if (!value && u.isAdmin && db.countAdmins() <= 1) throw new Error('Can\'t remove the last admin');
      db.setAdmin(userId, !!value);
      io.to(`user:${userId}`).emit('me', meFor(userId));
    });

    socket.on('disconnect', () => {
      const n = (online.get(id) ?? 1) - 1;
      if (n <= 0) {
        online.delete(id);
        table.setConnected(id, false);
        db.touch(id);
        broadcastLeaderboard();
      } else online.set(id, n);
    });
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  let closed = false;

  return {
    server, io, db, table,
    port: server.address().port,
    /**
     * Before a restart: deal no new hand and let the one in play finish, for up to maxMs.
     * Resolves {cancelled} — true when a hand was still in play (it is voided: chips are only saved at hand end).
     */
    drain({ maxMs }) {
      draining = true;
      table.setPaused('restarting');
      io.emit('toast', { text: 'Server restarting after this hand' });
      return new Promise((resolve) => {
        const finish = (cancelled) => {
          table.off('change', check);
          clearTimeout(timer);
          if (cancelled) io.emit('toast', { text: 'Server restarting — the hand in progress is cancelled, chips are back to where they were' });
          if (pendingSave) console.error('[teen-patti] UNSAVED HAND', JSON.stringify(pendingSave));
          resolve({ cancelled });
        };
        const check = () => { if (table.phase !== 'playing') finish(false); };
        const timer = setTimeout(() => finish(true), maxMs);
        table.on('change', check);
        check();
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const t of tipTimers) clearTimeout(t);
      tipTimers.clear();
      table.destroy();
      io.disconnectSockets(true);
      const done = new Promise((resolve) => io.close(() => resolve()));
      server.closeAllConnections();
      await done;
      db.close();
    },
  };
}
