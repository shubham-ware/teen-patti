import { createDeck } from '../server/game/deck.js';
import { Table } from '../server/game/table.js';

const R = { A: 14, K: 13, Q: 12, J: 11, T: 10 };
export const h = (str) => str.split(' ').map((c) => ({ r: R[c[0]] ?? Number(c[0]), s: c[1] }));

export function fakeClock() {
  let t = 1_000_000;
  let id = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const i = ++id; timers.set(i, { at: t + ms, fn }); return i; },
    clearTimeout(i) { timers.delete(i); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [i, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [i, x];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = end;
    },
  };
}

/**
 * Build a deck that deals `bySeat` hands, given the dealer seat and the seats that will be dealt.
 * Deal order is round-robin starting left of dealer.
 */
export function stackDeck(bySeat, dealer, seats, extra = []) {
  const sorted = [...seats].sort((a, b) => ((a - dealer - 1 + 10) % 10) - ((b - dealer - 1 + 10) % 10));
  const out = [];
  for (let r = 0; r < 3; r++) for (const s of sorted) out.push(h(bySeat[s])[r]);
  const used = new Set(out.map((c) => `${c.r}${c.s}`));
  for (const c of extra) used.add(`${c.r}${c.s}`);
  return [...out, ...extra, ...createDeck().filter((c) => !used.has(`${c.r}${c.s}`))];
}

export const SETTINGS = { boot: 10, chaalLimitX: 128, potLimitX: 1024, turnSeconds: 30, startingChips: 10000 };

/**
 * Seat n players (user ids 'u0'..'u{n-1}') in seats 0..n-1 and start a hand (dealer = seat 0).
 * hands: {seat: 'AS KH QD'} — unspecified seats get filler hands.
 */
export function setup(n, { hands = {}, chips = 10000, settings = {}, modeId, enabledModes, extra = [] } = {}) {
  const clock = fakeClock();
  const seats = [...Array(n).keys()];
  const filler = ['2S 7H 9D', '3S 8H TD', '4S 9H JD', '5C 7C 9S', '2D 6C 8S', '3D 6H TS', '4H 8C QS', '5D 8D JC', '2C 6S QH', '3C 7D KC'];
  const all = Object.fromEntries(seats.map((s) => [s, hands[s] ?? filler[s]]));
  const decks = [stackDeck(all, 0, seats, extra)];
  const table = new Table({ settings: { ...SETTINGS, ...settings }, clock, deckFn: () => decks.shift() ?? createDeck(), ...(modeId && { modeId }), ...(enabledModes && { enabledModes }) });
  const events = [];
  const ends = [];
  table.on('event', (e) => events.push(e));
  table.on('handEnd', (e) => ends.push(e));
  seats.forEach((s) => table.sit(`u${s}`, `User${s}`, Array.isArray(chips) ? chips[s] : chips, s));
  clock.advance(5000);
  const seq = () => table.hand.seq;
  const act = (seat, type, extra = {}) => table.act(`u${seat}`, { type, seq: seq(), ...extra });
  return { table, clock, events, ends, act, seq };
}

export const sumDeltas = (d) => Object.values(d).reduce((a, b) => a + b, 0);
