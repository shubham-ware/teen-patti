// Owner dashboard: pure formatting helpers (also unit-tested in Node).

const trim = (x) => (Math.abs(x) >= 10 ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, ''));

/** 999 → "999", 1,234 → "1.2k", 8,400,000 → "8.4M". */
export function fmtChips(n) {
  const sign = n < 0 ? '−' : '';
  const a = Math.abs(n);
  if (a < 1000) return sign + String(Math.round(a));
  if (a < 1_000_000) return `${sign}${trim(a / 1000)}k`;
  return `${sign}${trim(a / 1_000_000)}M`;
}

export const pct = (n) => (n == null ? '—' : `${Number.isInteger(n) ? n : n.toFixed(1)}%`);

/** An SVG path through the values, left to right, highest at the top. */
export function sparkPath(values, w, h) {
  if (!values.length) return '';
  const vals = values.length === 1 ? [values[0], values[0]] : values;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const y = (v) => (hi === lo ? h / 2 : h - ((v - lo) / (hi - lo)) * h);
  const x = (i) => (i / (vals.length - 1)) * w;
  const r = (v) => Math.round(v * 10) / 10;
  return vals.map((v, i) => `${i ? 'L' : 'M'}${r(x(i))} ${r(y(v))}`).join(' ');
}

const hour12 = (h) => ({ n: h % 12 === 0 ? 12 : h % 12, half: h % 24 < 12 ? 'am' : 'pm' });

/** {startHour: 21, endHour: 23} → "9–11 pm". */
export function hourRange(r) {
  if (!r) return '—';
  const a = hour12(r.startHour);
  const b = hour12(r.endHour);
  return a.half === b.half ? `${a.n}–${b.n} ${b.half}` : `${a.n} ${a.half}–${b.n} ${b.half}`;
}

export function ago(ms) {
  if (ms < 60_000) return 'just now';
  if (ms < 60 * 60_000) return `${Math.floor(ms / 60_000)} min ago`;
  return `${Math.floor(ms / (60 * 60_000))} h ago`;
}
