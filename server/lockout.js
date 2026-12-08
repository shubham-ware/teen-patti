const MAX_FAILS = 5;
const FIRST_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;
const FORGET_MS = 60 * 60_000; // an entry is dropped an hour after its last failure
const SWEEP_AT = 1000;

/**
 * Wrong-PIN lockout per username (not per IP: behind a proxy, or in one office, everyone shares an IP).
 * Every 5th failure in a row locks the name; each further lockout doubles, up to 15 minutes.
 */
export function createLockout({ now = Date.now } = {}) {
  const entries = new Map(); // key -> { count, lockouts, until, last }
  const keyOf = (name) => String(name ?? '').trim().toLowerCase();

  const sweep = () => {
    const t = now();
    for (const [k, e] of entries) if (t - e.last > FORGET_MS && e.until <= t) entries.delete(k);
  };

  return {
    waitMs(name) {
      const e = entries.get(keyOf(name));
      return e ? Math.max(0, e.until - now()) : 0;
    },
    fail(name) {
      if (entries.size > SWEEP_AT) sweep();
      const k = keyOf(name);
      const e = entries.get(k) ?? { count: 0, lockouts: 0, until: 0, last: 0 };
      e.last = now();
      e.count += 1;
      if (e.count >= MAX_FAILS) {
        e.until = e.last + Math.min(FIRST_LOCK_MS * 2 ** e.lockouts, MAX_LOCK_MS);
        e.count = 0;
        e.lockouts += 1;
      }
      entries.set(k, e);
    },
    succeed(name) {
      entries.delete(keyOf(name));
    },
  };
}

export function formatWait(ms) {
  if (ms < 60_000) return `${Math.ceil(ms / 1000)} seconds`;
  const m = Math.ceil(ms / 60_000);
  return m === 1 ? '1 minute' : `${m} minutes`;
}
