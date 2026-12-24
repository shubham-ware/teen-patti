// Owner dashboard watchlist: what the owner should look at, kept in memory.

export const CHIP_FLOW_MIN = 20000;
export const CHIP_FLOW_HANDS = 5;
export const BIG_WIN_POT = 50000;
export const SIGNIN_BURST = 50;
export const SIGNIN_WINDOW_MS = 10 * 60_000;
export const DUMP_SHARE = 0.9;
export const DUMP_TO_ONE = 0.8;
export const FIRE_TTL_MS = 60 * 60_000;
export const MAX_LISTED = 20;

const H = 60 * 60_000;

/**
 * Alerts by id (`kind:subject`). An alert clears when its situation is over (clear / replaceKind / ttl).
 * Dismiss is shared by every admin: a dismissed alert stays hidden, even while it updates, until it clears.
 */
export function createWatchlist({ now = Date.now } = {}) {
  const alerts = new Map();
  const expired = (a) => a.ttlMs != null && now() - a.firedAt > a.ttlMs;
  const api = {
    upsert({ kind, subject, text, tableId = null, userIds = [], users = [], ttlMs = null }) {
      const id = `${kind}:${subject}`;
      const old = alerts.get(id);
      if (old && expired(old)) alerts.delete(id);
      const prev = alerts.get(id);
      alerts.set(id, {
        id, kind, text, tableId, userIds, users, ttlMs,
        at: now(), firedAt: prev?.firedAt ?? now(), dismissed: prev?.dismissed ?? false,
      });
    },
    clear(kind, subject) { alerts.delete(`${kind}:${subject}`); },
    /** The alerts of a kind that are true right now: those stay or appear, the rest of that kind clear. */
    replaceKind(kind, list) {
      const keep = new Set(list.map((a) => `${kind}:${a.subject}`));
      for (const [id, a] of alerts) if (a.kind === kind && !keep.has(id)) alerts.delete(id);
      for (const a of list) api.upsert({ ...a, kind });
    },
    dismiss(id) {
      const a = alerts.get(id);
      if (a) a.dismissed = true;
    },
    /** After a ban: every alert naming that player is dealt with. */
    dropUser(userId) {
      for (const [id, a] of alerts) if (a.userIds.includes(userId)) alerts.delete(id);
    },
    list() {
      for (const [id, a] of alerts) if (expired(a)) alerts.delete(id);
      return [...alerts.values()].filter((a) => !a.dismissed).sort((x, y) => y.at - x.at).slice(0, MAX_LISTED)
        .map(({ id, kind, at, text, tableId, userIds, users }) => ({ id, kind, at, text, tableId, userIds, users }));
    },
  };
  return api;
}

/** Each hand's losses, split among its winners by their share of the winnings: [{ handId, loserId, winnerId, amount }]. */
function lossesSince(db, since, until = Number.MAX_SAFE_INTEGER) {
  return splitLosses(db.raw.prepare(`SELECT hand_id, user_id, delta FROM ledger
    WHERE reason = 'hand' AND hand_id IS NOT NULL AND at >= ? AND at < ? ORDER BY hand_id`).all(since, until));
}

/** The losses in the hands one player was in, in a time window: only their hands are read. */
function lossesOf(db, userId, since, until) {
  return splitLosses(db.raw.prepare(`SELECT hand_id, user_id, delta FROM ledger WHERE reason = 'hand' AND hand_id IN
    (SELECT hand_id FROM ledger WHERE user_id = ? AND reason = 'hand' AND hand_id IS NOT NULL AND at >= ? AND at < ?)
    ORDER BY hand_id`).all(userId, since, until));
}

function splitLosses(rows) {
  const byHand = new Map();
  for (const r of rows) {
    if (!byHand.has(r.hand_id)) byHand.set(r.hand_id, []);
    byHand.get(r.hand_id).push(r);
  }
  const out = [];
  for (const [handId, list] of byHand) {
    const winners = list.filter((r) => r.delta > 0);
    const won = winners.reduce((a, r) => a + r.delta, 0);
    if (!won) continue;
    for (const l of list.filter((r) => r.delta < 0)) {
      for (const w of winners) out.push({ handId, loserId: l.user_id, winnerId: w.user_id, amount: (-l.delta * w.delta) / won });
    }
  }
  return out;
}

const names = (db) => {
  const stmt = db.raw.prepare('SELECT username FROM users WHERE id = ?');
  return (id) => stmt.get(id)?.username ?? `#${id}`;
};

/** Banned or deleted: the owner has already acted, so alerts about them are done. */
const handled = (db) => {
  const stmt = db.raw.prepare('SELECT banned_at IS NOT NULL OR deleted_at IS NOT NULL AS done FROM users WHERE id = ?');
  const cache = new Map();
  return (id) => {
    if (!cache.has(id)) cache.set(id, !!stmt.get(id)?.done);
    return cache.get(id);
  };
};

/** One player losing to the same other player, hand after hand, in the last 24 h: the alt-account pattern. */
export function findChipFlows(db, now) {
  const pairs = new Map();
  for (const x of lossesSince(db, now - 24 * H)) {
    const key = `${x.loserId}>${x.winnerId}`;
    const p = pairs.get(key) ?? { loserId: x.loserId, winnerId: x.winnerId, hands: new Set(), amount: 0 };
    p.hands.add(x.handId);
    p.amount += x.amount;
    pairs.set(key, p);
  }
  const name = names(db);
  const done = handled(db);
  return [...pairs.values()]
    .map((p) => ({ ...p, hands: p.hands.size, amount: Math.round(p.amount) }))
    .filter((p) => p.hands >= CHIP_FLOW_HANDS && p.amount >= CHIP_FLOW_MIN && !done(p.loserId) && !done(p.winnerId))
    .sort((a, b) => b.amount - a.amount)
    .map((p) => ({ ...p, loserName: name(p.loserId), winnerName: name(p.winnerId) }));
}

/** Accounts up to 48 h old that lost most of their starting chips in their first 24 h, mostly to one player. */
export function findNewAccountDumps(db, now) {
  const fresh = db.raw.prepare(`SELECT u.id, u.username, u.created_at,
      (SELECT COALESCE(SUM(delta), 0) FROM ledger WHERE user_id = u.id AND reason = 'signup') AS start
    FROM users u WHERE u.created_at >= ? AND u.deleted_at IS NULL AND u.banned_at IS NULL`).all(now - 48 * H);
  const net = db.raw.prepare(`SELECT COALESCE(SUM(delta), 0) AS n FROM ledger
    WHERE user_id = ? AND reason IN ('hand', 'sidebet') AND at >= ? AND at < ?`);
  const name = names(db);
  const done = handled(db);
  const out = [];
  for (const u of fresh) {
    if (u.start <= 0) continue;
    const end = u.created_at + 24 * H;
    const lost = -net.get(u.id, u.created_at, end).n;
    if (lost < DUMP_SHARE * u.start) continue;
    const to = new Map();
    for (const x of lossesOf(db, u.id, u.created_at, end)) if (x.loserId === u.id) to.set(x.winnerId, (to.get(x.winnerId) ?? 0) + x.amount);
    const [toId, amount] = [...to.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (toId == null || amount < DUMP_TO_ONE * lost || done(toId)) continue;
    out.push({ userId: u.id, name: u.username, lost, toId, toName: name(toId) });
  }
  return out;
}

/** Refused sign-ins in the last 10 minutes, in one-second buckets: constant cost however many arrive (they come unauthenticated). */
export function createBurstCounter({ now = Date.now } = {}) {
  const n = SIGNIN_WINDOW_MS / 1000;
  const counts = new Float64Array(n);
  const seconds = new Float64Array(n).fill(-1);
  const sec = () => Math.floor(now() / 1000);
  return {
    hit() {
      const s = sec();
      const i = s % n;
      if (seconds[i] !== s) { seconds[i] = s; counts[i] = 0; }
      counts[i]++;
    },
    count() {
      const s = sec();
      let total = 0;
      for (let i = 0; i < n; i++) if (seconds[i] > s - n) total += counts[i];
      return total;
    },
  };
}
