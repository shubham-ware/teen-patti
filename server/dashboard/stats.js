// Owner dashboard: online samples and the once-a-minute trends, from SQLite. Days are server-local (TZ).
import { modeById } from '../game/modes.js';

const DAY_MS = 24 * 60 * 60_000;
const KEEP_MS = 30 * DAY_MS;
const PLAY = "('hand', 'sidebet')";
/** Today's players who had played before: today's rows first (by time), then one indexed look back each. Never a scan of the whole ledger. */
export const RETURNING_SQL = `SELECT COUNT(*) AS n FROM (SELECT DISTINCT user_id FROM ledger INDEXED BY ledger_at
    WHERE at >= ? AND reason IN ${PLAY}) t
  WHERE EXISTS (SELECT 1 FROM ledger p WHERE p.user_id = t.user_id AND p.at < ? AND p.reason IN ${PLAY})`;

/** Local midnight of the day `t` falls in. */
export function startOfDay(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function recordSample(db, { online, seated, tables }, now) {
  db.raw.prepare('INSERT OR REPLACE INTO online_samples (at, online, seated, tables) VALUES (?, ?, ?, ?)').run(now, online, seated, tables);
  db.raw.prepare('DELETE FROM online_samples WHERE at < ?').run(now - KEEP_MS);
}

export const samplesSince = (db, since) => db.raw.prepare('SELECT at, online, seated, tables FROM online_samples WHERE at >= ? ORDER BY at')
  .all(since).map((r) => ({ ...r }));

const modeName = (mode) => {
  if (mode === 'poker') return 'Poker';
  try { return modeById(mode).name; } catch { return 'Other'; }
};

/** The 2-hour window (start hour 0–22) with the highest mean online count; null without samples. */
function busiest(samples) {
  const byHour = Array.from({ length: 24 }, () => []);
  for (const s of samples) byHour[new Date(s.at).getHours()].push(s.online);
  let best = null;
  for (let h = 0; h <= 22; h++) {
    const vals = [...byHour[h], ...byHour[h + 1]];
    if (!vals.length) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    if (!best || mean > best.mean) best = { mean, startHour: h, endHour: h + 2 };
  }
  return best && { startHour: best.startHour, endHour: best.endHour };
}

/** Samples as one point per local hour (the mean), oldest first: at most 168 points for a week. */
function hourly(samples) {
  const hours = new Map();
  for (const s of samples) {
    const d = new Date(s.at);
    d.setMinutes(0, 0, 0);
    const h = hours.get(d.getTime()) ?? { sum: 0, n: 0 };
    h.sum += s.online;
    h.n++;
    hours.set(d.getTime(), h);
  }
  return [...hours].map(([at, h]) => ({ at, online: Math.round(h.sum / h.n) }));
}

export function computeTrends(db, now) {
  const q = (sql) => db.raw.prepare(sql);
  const today = startOfDay(now);
  const weekStart = startOfDay(today - 6 * DAY_MS + DAY_MS / 2);

  const signupsToday = q('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?').get(today).n;
  const signups7d = q('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?').get(weekStart).n;
  const activeOn = q(`SELECT COUNT(DISTINCT user_id) AS n FROM ledger WHERE at >= ? AND at < ? AND reason IN ${PLAY}`);
  const active7d = [];
  for (let i = 6; i >= 0; i--) {
    const start = startOfDay(today - i * DAY_MS + DAY_MS / 2); // DST-safe: aim at the middle of that day
    const end = i === 0 ? now + 1 : startOfDay(start + DAY_MS + DAY_MS / 2);
    active7d.push(activeOn.get(start, end).n);
  }
  const returning = q(RETURNING_SQL).get(today, today).n;
  const activeToday = active7d[6];

  const samples = samplesSince(db, now - 7 * DAY_MS);

  const sums = q(`SELECT
      COALESCE(SUM(CASE WHEN reason IN ('signup', 'refill', 'admin_add') AND delta > 0 THEN delta END), 0) AS created,
      COALESCE(-SUM(CASE WHEN reason IN ('tip', 'deleted') THEN delta END), 0) AS removed
    FROM ledger WHERE at >= ?`).get(today);
  const circulation = q('SELECT COALESCE(SUM(chips), 0) AS n FROM users WHERE deleted_at IS NULL').get().n;
  const startOfDayCirculation = circulation - sums.created + sums.removed;

  const modes = q(`SELECT json_extract(summary_json, '$.mode') AS mode, COUNT(*) AS n, MIN(id) AS first
    FROM hands WHERE ended_at >= ? GROUP BY mode ORDER BY n DESC, first`).all(today);
  const handsToday = modes.reduce((a, m) => a + m.n, 0);
  const topWinners = q(`SELECT u.id, u.username, SUM(l.delta) AS net FROM ledger l JOIN users u ON u.id = l.user_id
    WHERE l.at >= ? AND l.reason IN ${PLAY} AND u.banned_at IS NULL AND u.deleted_at IS NULL
    GROUP BY u.id HAVING net > 0 ORDER BY net DESC, u.username_lc LIMIT 5`).all(today).map((r) => ({ ...r }));

  return {
    growth: { signupsToday, signups7d, active7d, returningPct: activeToday ? Math.round((returning / activeToday) * 100) : null },
    online7d: hourly(samples),
    busiestHours: busiest(samples),
    economy: {
      created: sums.created,
      removed: sums.removed,
      circulation,
      changePct: startOfDayCirculation > 0 ? Math.round(((sums.created - sums.removed) / startOfDayCirculation) * 1000) / 10 : null,
    },
    popular: {
      byMode: modes.map((m) => ({ mode: m.mode, name: modeName(m.mode), share: Math.round((m.n / handsToday) * 100) })),
      topWinners,
    },
  };
}
