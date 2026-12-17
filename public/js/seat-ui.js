import { fmt } from './cards.js';
import { speed } from './fx.js';

/** Seat and session pieces shared by the Teen Patti and poker table screens. */
const $ = (id) => document.getElementById(id);

export const hueOf = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const initials = (name) => {
  const parts = String(name).trim().split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : String(name).slice(0, 2)).toUpperCase();
};

/** Balance text that counts up when someone wins chips. */
export function setChips(el, value, animate) {
  const prev = Number(el.dataset.v);
  el.dataset.v = value;
  cancelAnimationFrame(el.raf);
  clearTimeout(el.wait);
  if (!animate || !(value > prev)) { el.textContent = fmt(value); return; }
  el.textContent = fmt(prev);
  el.wait = setTimeout(() => { // start once the chips have landed
    const t0 = performance.now();
    const dur = speed(900);
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = fmt(Math.round(prev + (value - prev) * k));
      if (k < 1) el.raf = requestAnimationFrame(step);
    };
    el.raf = requestAnimationFrame(step);
  }, speed(1500));
}

let sessionWired = false;
/** The card you get when you leave your seat: how the time at the table went. */
export function showSession(e) {
  if (!sessionWired) { // the Close button, wired once for both table screens
    sessionWired = true;
    $('session-close').addEventListener('click', () => { $('session-modal').hidden = true; });
  }
  const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n))}`;
  const net = $('session-net');
  net.textContent = e.net > 0 ? `You left ${fmt(e.net)} up` : e.net < 0 ? `You left ${fmt(-e.net)} down` : 'You left even';
  net.className = `session-net ${e.net > 0 ? 'up' : e.net < 0 ? 'down' : ''}`;
  const rows = [
    ['Chips when you sat down', fmt(e.startChips)],
    ['Rebuys (admin top-ups)', e.topUps ? `+${fmt(e.topUps)}` : 'none'],
    ['Chips when you left', fmt(e.endChips)],
    ['Won or lost at the table', signed(e.net)],
    ['Hands played', `${e.hands}`],
    ['Hands won', e.hands ? `${e.wins} (${Math.round((100 * e.wins) / e.hands)}%)` : '0'],
    ['Time at the table', e.minutes < 1 ? 'under a minute' : `${e.minutes} min`],
  ];
  const list = $('session-list');
  list.innerHTML = '';
  for (const [k, val] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = val;
    list.append(dt, dd);
  }
  $('session-modal').hidden = false;
}
