import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { HAND_NAMES } from './game/evaluate.js';
import { MODES } from './game/modes.js';
import { CATALOG, DEFAULT_LOOK, LOOK_SLOTS } from './shop/catalog.js';

export const DEFAULT_SETTINGS = { boot: 10, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30, startingChips: 10000, dealerShiftHands: 10, dealerLevelTips: 100 };

export const MAIN_TABLE_ID = 1;
const TABLE_KEYS = ['boot', 'chaalLimitX', 'potLimitX', 'turnSeconds'];
const ALL_MODES = MODES.map((m) => m.id);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  username_lc TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  chips INTEGER NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  hands_played INTEGER NOT NULL DEFAULT 0,
  hands_won INTEGER NOT NULL DEFAULT 0,
  biggest_pot INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  hand_id INTEGER,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ended_at INTEGER NOT NULL,
  pot INTEGER NOT NULL,
  winner_ids TEXT NOT NULL,
  summary_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dealers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  images_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  game TEXT NOT NULL DEFAULT 'teenpatti',
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  settings_json TEXT NOT NULL,
  mode TEXT NOT NULL,
  enabled_modes_json TEXT NOT NULL,
  dealer_shift_json TEXT
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_at ON ledger(at);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id);
`;

/** True when the ledger row's user is among its hand's winners. */
const WON = 'EXISTS (SELECT 1 FROM json_each(h.winner_ids) j WHERE j.value = l.user_id)';
const CHART_POINTS = 120;

const IMAGE_TYPES = ['jpeg', 'png', 'webp'];

const dealerName = (name) => {
  const n = String(name ?? '').trim();
  if (n.length < 1 || n.length > 20) throw new Error('Dealer name must be 1–20 characters');
  return n;
};

const parseImages = (json) => {
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

const toDealer = (row) => {
  const images = parseImages(row.images_json);
  return { id: row.id, name: row.name, position: row.position, images, levels: images.length, versions: images.map((i) => i.version) };
};

const toUser = (row) => row && {
  id: row.id,
  username: row.username,
  chips: row.chips,
  isAdmin: !!row.is_admin,
  handsPlayed: row.hands_played,
  handsWon: row.hands_won,
  biggestPot: row.biggest_pot,
  lastSeen: row.last_seen,
  pinHash: row.pin_hash,
  pinSalt: row.pin_salt,
  googleSub: row.google_sub ?? null,
  email: row.email ?? null,
  bannedAt: row.banned_at ?? null,
  lastRefillAt: row.last_refill_at ?? null,
  deletedAt: row.deleted_at ?? null,
};

export const REFILL_BELOW = 10; // fewer chips than this counts as empty
export const REFILL_TO = 10000;
const REFILL_GAP_MS = 24 * 60 * 60_000;
/** Deleted Google accounts are remembered only as this hash, so signing up again can't mint fresh chips. */
const subHash = (sub) => createHash('sha256').update(`teen-patti:${sub}`).digest('hex');
const SESSION_IDLE_MS = 30 * 24 * 60 * 60_000; // a session unused this long ends
const SESSION_TOUCH_MS = 60 * 60_000; // last_used is written at most this often

const parseJson = (json, fallback) => {
  try {
    return JSON.parse(json) ?? fallback;
  } catch {
    return fallback;
  }
};

const toTable = (row) => {
  const modes = parseJson(row.enabled_modes_json, null);
  const shift = parseJson(row.dealer_shift_json, null);
  return {
    id: row.id,
    name: row.name,
    game: row.game,
    createdBy: row.created_by,
    createdAt: row.created_at,
    settings: parseJson(row.settings_json, {}),
    modeId: row.mode,
    enabledModes: Array.isArray(modes) ? modes : ALL_MODES,
    dealerShift: shift && typeof shift === 'object' ? shift : null,
    invite: row.invite ?? null,
  };
};

export function openDb(path = 'data/teenpatti.db', { now: clock = Date.now } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const sql = new DatabaseSync(path);
  sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  sql.exec(SCHEMA);
  const now = () => clock();
  const q = (s) => sql.prepare(s);
  const hasColumn = (table, col) => q(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);

  let txDepth = 0; // nested tx() runs inside the outer one: all of it commits or rolls back together
  const tx = (fn) => {
    if (txDepth > 0) {
      txDepth++;
      try { return fn(); } finally { txDepth--; }
    }
    sql.exec('BEGIN');
    txDepth = 1;
    try {
      const r = fn();
      sql.exec('COMMIT');
      return r;
    } catch (e) {
      sql.exec('ROLLBACK');
      throw e;
    } finally {
      txDepth = 0;
    }
  };

  // Migration: Google sign-in, bans, refills, sessions that expire. Before any query below uses these columns.
  tx(() => {
    for (const [col, type] of [['google_sub', 'TEXT'], ['email', 'TEXT'], ['banned_at', 'INTEGER'], ['last_refill_at', 'INTEGER'], ['deleted_at', 'INTEGER'],
      ['look_json', 'TEXT'], ['vip_until', 'INTEGER'], ['vip_sub_id', 'TEXT']]) {
      if (!hasColumn('users', col)) sql.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
    }
    sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users(google_sub)');
    sql.exec('CREATE TABLE IF NOT EXISTS deleted_subs (sub_hash TEXT PRIMARY KEY, last_refill_at INTEGER NOT NULL)');
    // Owner dashboard: online counts every 5 minutes, and indexes for the trends queries.
    sql.exec('CREATE TABLE IF NOT EXISTS online_samples (at INTEGER PRIMARY KEY, online INTEGER NOT NULL, seated INTEGER NOT NULL, tables INTEGER NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS hands_ended ON hands(ended_at)');
    sql.exec('CREATE INDEX IF NOT EXISTS users_created ON users(created_at)');
    sql.exec('CREATE INDEX IF NOT EXISTS ledger_user_at ON ledger(user_id, at)');
    sql.exec('CREATE INDEX IF NOT EXISTS ledger_hand ON ledger(hand_id)');
    // Shop: money has its own tables; the chip ledger never sees a payment.
    sql.exec(`CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, item TEXT,
      amount INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'INR', provider_ref TEXT UNIQUE, provider_payment_id TEXT,
      status TEXT NOT NULL DEFAULT 'created', created_at INTEGER NOT NULL, paid_at INTEGER)`);
    sql.exec('CREATE INDEX IF NOT EXISTS payments_paid ON payments(paid_at)');
    sql.exec('CREATE INDEX IF NOT EXISTS payments_provider_payment ON payments(provider_payment_id)');
    sql.exec(`CREATE TABLE IF NOT EXISTS entitlements (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, item TEXT NOT NULL, source TEXT NOT NULL,
      payment_id INTEGER, granted_at INTEGER NOT NULL, revoked_at INTEGER)`);
    sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS entitlements_live ON entitlements(user_id, item) WHERE revoked_at IS NULL');
    sql.exec('CREATE TABLE IF NOT EXISTS webhook_events (event_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL)');
    // A refund Razorpay reported before the payment it refunds (webhooks can arrive out of order).
    sql.exec('CREATE TABLE IF NOT EXISTS early_refunds (provider_payment_id TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    if (!hasColumn('payments', 'provider_url')) sql.exec('ALTER TABLE payments ADD COLUMN provider_url TEXT');
    if (!hasColumn('users', 'vip_sub_url')) sql.exec('ALTER TABLE users ADD COLUMN vip_sub_url TEXT'); // a VIP link not paid yet
    sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_vip_sub ON users(vip_sub_id)');
    if (!hasColumn('tables', 'invite')) sql.exec('ALTER TABLE tables ADD COLUMN invite TEXT'); // VIP private tables: null = public
    if (!hasColumn('sessions', 'last_used')) {
      sql.exec('ALTER TABLE sessions ADD COLUMN last_used INTEGER');
      sql.exec('UPDATE sessions SET last_used = created_at');
    }
  });

  const put = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

  const readLook = (json) => {
    try { return { ...DEFAULT_LOOK, ...JSON.parse(json ?? '{}') }; } catch { return { ...DEFAULT_LOOK }; }
  };
  /** Take an item off: its slot goes back to the free default. */
  const unequip = (userId, item) => {
    const entry = CATALOG[item];
    if (!entry || !LOOK_SLOTS.includes(entry.kind)) return;
    const look = readLook(q('SELECT look_json FROM users WHERE id = ?').get(userId)?.look_json);
    if (look[entry.kind] === entry.value) {
      look[entry.kind] = DEFAULT_LOOK[entry.kind];
      q('UPDATE users SET look_json = ? WHERE id = ?').run(JSON.stringify(look), userId);
    }
  };
  const toPayment = (r) => ({
    id: r.id, userId: r.user_id, kind: r.kind, item: r.item, amount: r.amount, status: r.status, createdAt: r.created_at, paidAt: r.paid_at,
  });

  const db = {
    raw: sql,

    // ---------- shop (never touches chips or the ledger) ----------
    createPayment: ({ userId, kind, item = null, amount }) => Number(q(
      'INSERT INTO payments (user_id, kind, item, amount, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(userId, kind, item, amount, now()).lastInsertRowid),
    setPaymentRef: (id, providerRef, url = null) => q('UPDATE payments SET provider_ref = ?, provider_url = ? WHERE id = ?').run(providerRef, url, id),
    /** A payment link for this item made in the last day and not paid yet: buying again reuses it, so nobody pays twice. */
    openPaymentFor: (userId, item) => q(`SELECT provider_url AS url FROM payments WHERE user_id = ? AND item = ? AND status = 'created'
      AND provider_url IS NOT NULL AND created_at > ? ORDER BY id DESC LIMIT 1`).get(userId, item, now() - 24 * 60 * 60_000)?.url ?? null,
    atomically: (fn) => tx(fn),
    /** Paid at the provider. fresh: false when this payment was already marked (a repeated webhook). null: unknown reference. */
    markPaid: (providerRef, providerPaymentId) => tx(() => {
      const r = q('SELECT * FROM payments WHERE provider_ref = ?').get(providerRef);
      if (!r) return null;
      if (r.status !== 'created') return { payment: toPayment(r), fresh: false };
      if (providerPaymentId && q('DELETE FROM early_refunds WHERE provider_payment_id = ?').run(providerPaymentId).changes) {
        q("UPDATE payments SET status = 'refunded', paid_at = ?, provider_payment_id = ? WHERE id = ?").run(now(), providerPaymentId, r.id);
        return { payment: toPayment(q('SELECT * FROM payments WHERE id = ?').get(r.id)), fresh: false }; // refunded already: no item
      }
      q("UPDATE payments SET status = 'paid', paid_at = ?, provider_payment_id = ? WHERE id = ?").run(now(), providerPaymentId, r.id);
      return { payment: toPayment(q('SELECT * FROM payments WHERE id = ?').get(r.id)), fresh: true };
    }),
    /** Refunded at the provider: the payment's item goes away. null if no paid payment has that id. */
    markRefunded: (providerPaymentId) => tx(() => {
      const r = q("SELECT * FROM payments WHERE provider_payment_id = ? AND status = 'paid'").get(providerPaymentId);
      if (!r) {
        // Not paid here (yet): remember it, so the payment's late webhook doesn't hand out the item.
        if (providerPaymentId && !q('SELECT 1 FROM payments WHERE provider_payment_id = ?').get(providerPaymentId)) {
          q('INSERT OR IGNORE INTO early_refunds (provider_payment_id, at) VALUES (?, ?)').run(providerPaymentId, now());
        }
        return null;
      }
      q("UPDATE payments SET status = 'refunded' WHERE id = ?").run(r.id);
      if (r.item) {
        q('UPDATE entitlements SET revoked_at = ? WHERE user_id = ? AND item = ? AND payment_id = ? AND revoked_at IS NULL').run(now(), r.user_id, r.item, r.id);
        unequip(r.user_id, r.item);
      }
      return toPayment(q('SELECT * FROM payments WHERE id = ?').get(r.id));
    }),
    /** Give an item. false if the account is deleted, the item unknown, or already owned. */
    grant: (userId, item, source, paymentId = null) => {
      const u = q('SELECT deleted_at FROM users WHERE id = ?').get(userId);
      if (!u || u.deleted_at != null || !CATALOG[item]) return false;
      const r = q('INSERT OR IGNORE INTO entitlements (user_id, item, source, payment_id, granted_at) VALUES (?, ?, ?, ?, ?)')
        .run(userId, item, source, paymentId, now());
      return r.changes > 0;
    },
    revoke: (userId, item) => tx(() => {
      q('UPDATE entitlements SET revoked_at = ? WHERE user_id = ? AND item = ? AND revoked_at IS NULL').run(now(), userId, item);
      unequip(userId, item);
    }),
    owned: (userId) => q('SELECT item FROM entitlements WHERE user_id = ? AND revoked_at IS NULL ORDER BY id').all(userId).map((r) => r.item),
    getLook: (userId) => readLook(q('SELECT look_json FROM users WHERE id = ?').get(userId)?.look_json),
    setLook: (userId, look) => q('UPDATE users SET look_json = ? WHERE id = ?').run(JSON.stringify(look), userId),
    setVip: (userId, until, subId) => q('UPDATE users SET vip_until = ?, vip_sub_id = ? WHERE id = ?').run(until, subId, userId),
    /** A VIP subscription link made but not paid: shown again instead of a second subscription. */
    setVipPending: (userId, subId, url) => q('UPDATE users SET vip_sub_id = ?, vip_sub_url = ? WHERE id = ?').run(subId, url, userId),
    vipPending: (userId) => {
      const r = q('SELECT vip_sub_id, vip_sub_url FROM users WHERE id = ?').get(userId);
      return r?.vip_sub_url ? { subId: r.vip_sub_id, url: r.vip_sub_url } : null;
    },
    clearVipPending: (subId) => q('UPDATE users SET vip_sub_url = NULL WHERE vip_sub_id = ?').run(subId),
    vipSubOf: (userId) => q('SELECT vip_sub_id FROM users WHERE id = ?').get(userId)?.vip_sub_id ?? null,
    vipUntil: (userId) => q('SELECT vip_until FROM users WHERE id = ?').get(userId)?.vip_until ?? null,
    getUserByVipSub: (subId) => {
      const r = q('SELECT id FROM users WHERE vip_sub_id = ?').get(subId);
      return r ? db.getUser(r.id) : null;
    },
    /** true if this webhook event was already handled; records it otherwise. */
    seenEvent: (eventId) => q('INSERT OR IGNORE INTO webhook_events (event_id, received_at) VALUES (?, ?)').run(eventId, now()).changes === 0,
    recentPayments: (limit) => q(`SELECT p.*, u.username FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT ?`)
      .all(limit).map((r) => ({ ...toPayment(r), username: r.username })),
    /** A VIP renewal Razorpay charged: revenue only (VIP itself is vip_until). Once per provider payment. */
    recordVipCharge: (userId, amount, providerPaymentId) => {
      if (q('SELECT 1 FROM payments WHERE provider_payment_id = ?').get(providerPaymentId)) return;
      q("INSERT INTO payments (user_id, kind, amount, provider_payment_id, status, created_at, paid_at) VALUES (?, 'vip', ?, ?, 'paid', ?, ?)")
        .run(userId, amount, providerPaymentId, now(), now());
    },
    revenueSince: (t) => q("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE status = 'paid' AND paid_at >= ?").get(t).n,

    countUsers: () => q('SELECT COUNT(*) AS n FROM users').get().n,
    createUser(username, pinHash, pinSalt, chips, isAdmin) {
      return tx(() => {
        const r = q(`INSERT INTO users (username, username_lc, pin_hash, pin_salt, chips, is_admin, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(username, username.toLowerCase(), pinHash, pinSalt, chips, isAdmin ? 1 : 0, now());
        const id = Number(r.lastInsertRowid);
        q('INSERT INTO ledger (user_id, delta, reason, at) VALUES (?, ?, ?, ?)').run(id, chips, 'signup', now());
        return db.getUser(id);
      });
    },
    /** A Google account that deleted an account before starts with 0 chips and that account's refill clock. */
    createGoogleUser(username, sub, email, startingChips, isAdmin) {
      return tx(() => {
        const prior = q('SELECT last_refill_at FROM deleted_subs WHERE sub_hash = ?').get(subHash(sub));
        const chips = prior ? 0 : startingChips;
        const r = q(`INSERT INTO users (username, username_lc, pin_hash, pin_salt, chips, is_admin, created_at, google_sub, email, last_refill_at)
          VALUES (?, ?, '', '', ?, ?, ?, ?, ?, ?)`).run(username, username.toLowerCase(), chips, isAdmin ? 1 : 0, now(), sub, email, prior?.last_refill_at ?? null);
        const id = Number(r.lastInsertRowid);
        q('INSERT INTO ledger (user_id, delta, reason, at) VALUES (?, ?, ?, ?)').run(id, chips, 'signup', now());
        return db.getUser(id);
      });
    },
    getUserByGoogleSub: (sub) => toUser(q('SELECT * FROM users WHERE google_sub = ?').get(String(sub))) ?? null,
    linkGoogle: (userId, sub, email) => q('UPDATE users SET google_sub = ?, email = ? WHERE id = ?').run(sub, email, userId),
    /** Tops an empty account back up to REFILL_TO, at most once every 24 h. Returns the chips added (0: not due). */
    refill(userId) {
      return tx(() => {
        const u = db.getUser(userId);
        if (!u || u.bannedAt || u.deletedAt || u.chips >= REFILL_BELOW) return 0;
        if (u.lastRefillAt != null && now() - u.lastRefillAt < REFILL_GAP_MS) return 0;
        const add = REFILL_TO - u.chips;
        q('UPDATE users SET chips = chips + ?, last_refill_at = ? WHERE id = ?').run(add, now(), userId);
        q('INSERT INTO ledger (user_id, delta, reason, at) VALUES (?, ?, ?, ?)').run(userId, add, 'refill', now());
        return add;
      });
    },
    setBanned: (userId, value) => q('UPDATE users SET banned_at = ? WHERE id = ?').run(value ? now() : null, userId),
    /** The row stays for the hand history and ledger; everything that identifies the player goes. */
    deleteAccount(userId) {
      tx(() => {
        const u = db.getUser(userId);
        if (!u) throw new Error('No such player');
        const name = `deleted-${u.id}`;
        // Deleting counts as the day's refill: a new account from this Google account waits 24 h for chips.
        if (u.googleSub) {
          q(`INSERT INTO deleted_subs (sub_hash, last_refill_at) VALUES (?, ?)
            ON CONFLICT(sub_hash) DO UPDATE SET last_refill_at = excluded.last_refill_at`).run(subHash(u.googleSub), now());
        }
        q(`UPDATE users SET username = ?, username_lc = ?, google_sub = NULL, email = NULL, chips = 0, is_admin = 0, pin_hash = '', pin_salt = '',
          deleted_at = ? WHERE id = ?`).run(name, name, now(), u.id);
        if (u.chips) q('INSERT INTO ledger (user_id, delta, reason, at) VALUES (?, ?, ?, ?)').run(u.id, -u.chips, 'deleted', now());
        q('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      });
    },
    getUser: (id) => toUser(q('SELECT * FROM users WHERE id = ?').get(id)) ?? null,
    getUserByName: (name) => toUser(q('SELECT * FROM users WHERE username_lc = ?').get(String(name).toLowerCase())) ?? null,
    listUsers: () => q('SELECT * FROM users ORDER BY username_lc').all().map(toUser),
    touch: (id) => q('UPDATE users SET last_seen = ? WHERE id = ?').run(now(), id),
    addChips(userId, amount, reason, handId = null) {
      tx(() => {
        q('UPDATE users SET chips = chips + ? WHERE id = ?').run(amount, userId);
        q('INSERT INTO ledger (user_id, delta, reason, hand_id, at) VALUES (?, ?, ?, ?, ?)').run(userId, amount, reason, handId, now());
      });
      return db.getUser(userId);
    },
    /**
     * deltas: {userId: net}, stats: {userId: {won: bool}}; sideDeltas: spectators' side-bet results.
     * Each must sum to zero. Returns hand id.
     */
    applyHandResult({ pot, winnerIds, summary, deltas, stats, sideDeltas = {} }, tableId = MAIN_TABLE_ID) {
      const sum = Object.values(deltas).reduce((a, b) => a + b, 0);
      if (sum !== 0) throw new Error(`hand deltas must sum to zero, got ${sum}`);
      const sideSum = Object.values(sideDeltas).reduce((a, b) => a + b, 0);
      if (sideSum !== 0) throw new Error(`side-bet deltas must sum to zero, got ${sideSum}`);
      return tx(() => {
        const r = q('INSERT INTO hands (ended_at, pot, winner_ids, summary_json, table_id) VALUES (?, ?, ?, ?, ?)')
          .run(now(), pot, JSON.stringify(winnerIds), JSON.stringify(summary), tableId);
        const handId = Number(r.lastInsertRowid);
        for (const [uid, delta] of Object.entries(deltas)) {
          const won = stats[uid]?.won ? 1 : 0;
          q(`UPDATE users SET chips = chips + ?, hands_played = hands_played + 1, hands_won = hands_won + ?,
             biggest_pot = CASE WHEN ? = 1 AND ? > biggest_pot THEN ? ELSE biggest_pot END WHERE id = ?`)
            .run(delta, won, won, pot, pot, Number(uid));
          q('INSERT INTO ledger (user_id, delta, reason, hand_id, at) VALUES (?, ?, ?, ?, ?)').run(Number(uid), delta, 'hand', handId, now());
        }
        for (const [uid, delta] of Object.entries(sideDeltas)) {
          q('UPDATE users SET chips = chips + ? WHERE id = ?').run(delta, Number(uid));
          q('INSERT INTO ledger (user_id, delta, reason, hand_id, at) VALUES (?, ?, ?, ?, ?)').run(Number(uid), delta, 'sidebet', handId, now());
        }
        return handId;
      });
    },
    maxHandId: () => q('SELECT COALESCE(MAX(id), 0) AS m FROM hands').get().m,
    leaderboard: () => q(`SELECT id, username, chips, hands_won, hands_played, biggest_pot FROM users
      WHERE banned_at IS NULL AND deleted_at IS NULL ORDER BY chips DESC, username_lc`).all().map((r) => ({
        id: r.id, username: r.username, chips: r.chips, handsWon: r.hands_won, handsPlayed: r.hands_played, biggestPot: r.biggest_pot,
      })),
    /** Leaderboard for hands since `since` (ms): net chips won at the table, from side-bets and after tips, hands, wins, best pot won. */
    leaderboardSince(since) {
      return q(`SELECT u.id, u.username, u.chips,
          SUM(l.delta) AS net,
          SUM(l.reason = 'hand') AS played,
          SUM(l.reason = 'hand' AND ${WON}) AS won,
          COALESCE(MAX(CASE WHEN l.reason = 'hand' AND ${WON} THEN h.pot END), 0) AS best
        FROM ledger l JOIN users u ON u.id = l.user_id LEFT JOIN hands h ON h.id = l.hand_id
        WHERE l.at >= ? AND l.reason IN ('hand', 'sidebet', 'tip') AND u.banned_at IS NULL AND u.deleted_at IS NULL
        GROUP BY u.id`).all(since).map((r) => ({
        id: r.id, username: r.username, chips: r.chips, net: r.net, handsPlayed: r.played, handsWon: r.won, biggestPot: r.best,
      }));
    },
    /** One player's record: hands, wins, streaks, best winning hand, biggest win, and chips over time. */
    userStats(userId) {
      const u = db.getUser(userId);
      if (!u) return null;
      const hands = q(`SELECT l.delta, l.at, h.pot, ${WON} AS won, json_extract(h.summary_json, '$.handName') AS handName,
          json_extract(h.summary_json, '$.mode') AS mode
        FROM ledger l JOIN hands h ON h.id = l.hand_id
        WHERE l.user_id = ? AND l.reason = 'hand' ORDER BY l.id`).all(userId);
      let longestWin = 0;
      let run = 0;
      let biggestWin = 0;
      let biggestLoss = 0;
      let best = -1;
      for (const x of hands) {
        run = x.won ? run + 1 : 0;
        longestWin = Math.max(longestWin, run);
        if (x.won) biggestWin = Math.max(biggestWin, x.delta);
        else biggestLoss = Math.min(biggestLoss, x.delta);
        if (x.won && x.handName && (x.mode == null || x.mode === 'classic')) best = Math.max(best, HAND_NAMES.indexOf(x.handName));
      }
      let streak = null; // the current run: wins or losses, from the latest hand back
      if (hands.length) {
        const won = !!hands[hands.length - 1].won;
        let n = 0;
        for (let i = hands.length - 1; i >= 0 && !!hands[i].won === won; i--) n += 1;
        streak = { won, count: n };
      }
      const sums = q(`SELECT reason, SUM(delta) AS total FROM ledger WHERE user_id = ? GROUP BY reason`).all(userId);
      const total = (reason) => sums.find((r) => r.reason === reason)?.total ?? 0;
      // Balance after every ledger row, thinned to at most CHART_POINTS points (the last one always kept).
      const rows = q('SELECT delta, at FROM ledger WHERE user_id = ? ORDER BY id').all(userId);
      let bal = 0;
      const all = rows.map((r) => ({ at: r.at, chips: (bal += r.delta) }));
      const step = Math.max(1, Math.ceil(all.length / CHART_POINTS));
      const chart = all.filter((_, i) => i % step === 0 || i === all.length - 1);
      return {
        id: u.id,
        username: u.username,
        chips: u.chips,
        handsPlayed: hands.length,
        handsWon: hands.filter((x) => x.won).length,
        biggestWin,
        biggestLoss,
        biggestPot: u.biggestPot,
        bestHand: best >= 0 ? HAND_NAMES[best] : null,
        streak,
        longestWinStreak: longestWin,
        netFromHands: total('hand'),
        sideBetNet: total('sidebet'),
        tips: -total('tip'),
        topUps: total('admin_add') + total('refill'), // rebuys, not winnings
        startingChips: total('signup'),
        chart,
      };
    },
    listTables: () => q('SELECT * FROM tables WHERE closed_at IS NULL ORDER BY id').all().map(toTable),
    createTable({ game = 'teenpatti', name, createdBy, settings, modeId, enabledModes, invite = null }) {
      const r = q(`INSERT INTO tables (name, game, created_by, created_at, settings_json, mode, enabled_modes_json, invite)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(name, game, createdBy ?? null, now(), JSON.stringify(settings), modeId, JSON.stringify(enabledModes), invite);
      return toTable(q('SELECT * FROM tables WHERE id = ?').get(Number(r.lastInsertRowid)));
    },
    /** Only the keys given change. */
    updateTable(id, { settings, modeId, enabledModes, dealerShift }) {
      tx(() => {
        if (settings !== undefined) q('UPDATE tables SET settings_json = ? WHERE id = ?').run(JSON.stringify(settings), id);
        if (modeId !== undefined) q('UPDATE tables SET mode = ? WHERE id = ?').run(modeId, id);
        if (enabledModes !== undefined) q('UPDATE tables SET enabled_modes_json = ? WHERE id = ?').run(JSON.stringify(enabledModes), id);
        if (dealerShift !== undefined) q('UPDATE tables SET dealer_shift_json = ? WHERE id = ?').run(dealerShift === null ? null : JSON.stringify(dealerShift), id);
      });
    },
    closeTable: (id) => q('UPDATE tables SET closed_at = ? WHERE id = ?').run(now(), id),
    getSettings() {
      const out = { ...DEFAULT_SETTINGS };
      for (const { key, value } of q('SELECT key, value FROM settings').all()) {
        if (key in out) out[key] = Number(value);
      }
      return out;
    },
    setSettings(partial) {
      tx(() => {
        for (const [k, v] of Object.entries(partial)) {
          if (!(k in DEFAULT_SETTINGS)) continue;
          q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
        }
      });
      return db.getSettings();
    },
    getTableMode() {
      const row = q("SELECT value FROM settings WHERE key = 'mode'").get();
      return MODES.some((m) => m.id === row?.value) ? row.value : 'classic';
    },
    setTableMode: (id) => put('mode', String(id)),
    /** Known mode ids only, classic always on; all four when never set or unreadable. */
    getEnabledModes() {
      const all = MODES.map((m) => m.id);
      const row = q("SELECT value FROM settings WHERE key = 'enabledModes'").get();
      if (!row) return all;
      let list;
      try {
        list = JSON.parse(row.value);
      } catch {
        return all;
      }
      if (!Array.isArray(list)) return all;
      return all.filter((id) => id === 'classic' || list.includes(id));
    },
    setEnabledModes: (ids) => put('enabledModes', JSON.stringify(ids)),
    listDealers: () => q('SELECT * FROM dealers ORDER BY position, id').all().map(toDealer),
    createDealer(name) {
      const n = dealerName(name);
      return tx(() => {
        const last = q('SELECT COALESCE(MAX(position), 0) AS p FROM dealers').get().p;
        return Number(q('INSERT INTO dealers (name, position) VALUES (?, ?)').run(n, last + 1).lastInsertRowid);
      });
    },
    renameDealer(id, name) {
      const n = dealerName(name);
      if (q('UPDATE dealers SET name = ? WHERE id = ?').run(n, id).changes === 0) throw new Error('No such dealer');
    },
    moveDealer(id, dir) {
      tx(() => {
        const me = q('SELECT id, position FROM dealers WHERE id = ?').get(id);
        if (!me) throw new Error('No such dealer');
        const other = dir < 0
          ? q('SELECT id, position FROM dealers WHERE position < ? ORDER BY position DESC LIMIT 1').get(me.position)
          : q('SELECT id, position FROM dealers WHERE position > ? ORDER BY position LIMIT 1').get(me.position);
        if (!other) return;
        q('UPDATE dealers SET position = ? WHERE id = ?').run(other.position, me.id);
        q('UPDATE dealers SET position = ? WHERE id = ?').run(me.position, other.id);
      });
    },
    deleteDealer(id) {
      tx(() => {
        q("DELETE FROM settings WHERE key LIKE ?").run(`dealerVer:${id}:%`);
        q('DELETE FROM dealers WHERE id = ?').run(id);
      });
    },
    /** Replace level `level`'s image (version + 1) or append the next level (version 1). Returns the new version. */
    setDealerImage(id, level, type) {
      return tx(() => {
        const row = q('SELECT images_json FROM dealers WHERE id = ?').get(id);
        if (!row) throw new Error('No such dealer');
        if (!IMAGE_TYPES.includes(type)) throw new Error('Bad image type');
        const images = parseImages(row.images_json);
        if (!Number.isInteger(level) || level < 0 || level > images.length) throw new Error(`Upload level ${images.length} first`);
        // Versions only go up per dealer+level, even across remove-then-reupload (the floor remembers removed levels).
        const floor = Number(q('SELECT value FROM settings WHERE key = ?').get(`dealerVer:${id}:${level}`)?.value) || 0;
        const cur = level < images.length ? Number(images[level].version) || 0 : 0;
        const version = Math.max(floor, cur) + 1;
        images[level] = { type, version };
        q('UPDATE dealers SET images_json = ? WHERE id = ?').run(JSON.stringify(images), id);
        return version;
      });
    },
    deleteLastDealerLevel(id) {
      tx(() => {
        const row = q('SELECT images_json FROM dealers WHERE id = ?').get(id);
        if (!row) throw new Error('No such dealer');
        const images = parseImages(row.images_json);
        if (!images.length) return;
        const gone = images.pop();
        q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .run(`dealerVer:${id}:${images.length}`, String(Number(gone.version) || 0));
        q('UPDATE dealers SET images_json = ? WHERE id = ?').run(JSON.stringify(images), id);
      });
    },
    getDealerShift() {
      const row = q("SELECT value FROM settings WHERE key = 'dealerShift'").get();
      if (!row) return null;
      try {
        const v = JSON.parse(row.value);
        return v && typeof v === 'object' ? v : null;
      } catch {
        return null;
      }
    },
    setDealerShift: (snapshot) => put('dealerShift', JSON.stringify(snapshot)),
    createSession(userId) {
      const token = randomBytes(24).toString('hex');
      const t = now();
      q('INSERT INTO sessions (token, user_id, created_at, last_used) VALUES (?, ?, ?, ?)').run(token, userId, t, t);
      return token;
    },
    /** The session's user; null for an unknown token or one unused for 30 days (that one is deleted). */
    getSessionUser(token) {
      if (typeof token !== 'string' || !token) return null;
      const s = q('SELECT user_id, last_used FROM sessions WHERE token = ?').get(token);
      if (!s) return null;
      const t = now();
      if (t - s.last_used > SESSION_IDLE_MS) {
        q('DELETE FROM sessions WHERE token = ?').run(token);
        return null;
      }
      if (t - s.last_used > SESSION_TOUCH_MS) q('UPDATE sessions SET last_used = ? WHERE token = ?').run(t, token);
      return db.getUser(s.user_id);
    },
    deleteSession: (token) => q('DELETE FROM sessions WHERE token = ?').run(token),
    setPin: (userId, hash, salt) => q('UPDATE users SET pin_hash = ?, pin_salt = ? WHERE id = ?').run(hash, salt, userId),
    deleteSessionsForUser: (userId) => q('DELETE FROM sessions WHERE user_id = ?').run(userId),
    setAdmin: (userId, value) => q('UPDATE users SET is_admin = ? WHERE id = ?').run(value ? 1 : 0, userId),
    countAdmins: () => q('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get().n,
    close: () => sql.close(),
  };
  // Migration: hands belong to a table; the main table is built from the global settings rows.
  tx(() => {
    if (!q('PRAGMA table_info(hands)').all().some((c) => c.name === 'table_id')) {
      sql.exec(`ALTER TABLE hands ADD COLUMN table_id INTEGER NOT NULL DEFAULT ${MAIN_TABLE_ID}`);
    }
    if (!q('SELECT 1 FROM tables WHERE id = ?').get(MAIN_TABLE_ID)) {
      const g = db.getSettings();
      const settings = Object.fromEntries(TABLE_KEYS.map((k) => [k, g[k]]));
      const shift = db.getDealerShift();
      q(`INSERT INTO tables (id, name, created_at, settings_json, mode, enabled_modes_json, dealer_shift_json)
        VALUES (?, 'Main table', ?, ?, ?, ?, ?)`).run(MAIN_TABLE_ID, now(), JSON.stringify(settings), db.getTableMode(),
        JSON.stringify(db.getEnabledModes()), shift ? JSON.stringify(shift) : null);
    }
  });
  return db;
}
