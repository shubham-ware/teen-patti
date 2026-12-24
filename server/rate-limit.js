const SWEEP_AT = 10_000;

/** Fixed-window counter per key: hit() is true while the key has made at most `limit` hits in its current window. */
export function createRateLimit({ limit, windowMs, now = Date.now }) {
  const windows = new Map(); // key -> { start, count }
  return {
    hit(key) {
      const t = now();
      if (windows.size > SWEEP_AT) for (const [k, w] of windows) if (t - w.start >= windowMs) windows.delete(k);
      let w = windows.get(key);
      if (!w || t - w.start >= windowMs) {
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      return w.count <= limit;
    },
  };
}

/** The caller's IP: behind a proxy we trust (Railway), the first X-Forwarded-For entry; else the socket's address. */
export function clientIp(req, trustProxy) {
  const fwd = trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
}
