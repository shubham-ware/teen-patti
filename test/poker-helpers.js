import { createDeck } from '../server/game/deck.js';
import { PokerTable } from '../server/game/poker/table.js';
import { fakeClock, h } from './helpers.js';

const key = (c) => `${c.r}${c.s}`;

/**
 * A deck that deals `holes[seat]` to each seat of `order` (one card at a time, two rounds) and then
 * `board` as flop/turn/river. Unlisted seats and board cards get unused cards.
 */
export function stackPokerDeck(holes, order, board = '') {
  const given = [...Object.values(holes).flatMap(h), ...(board ? h(board) : [])];
  const used = new Set(given.map(key));
  const spare = createDeck().filter((c) => !used.has(key(c)));
  const out = [];
  for (let r = 0; r < 2; r++) for (const s of order) out.push(holes[s] ? h(holes[s])[r] : spare.shift());
  const b = board ? h(board) : [];
  for (let i = 0; i < 5; i++) out.push(b[i] ?? spare.shift());
  return [...out, ...spare];
}

/**
 * Seat n players ('p0'..'p{n-1}', named 'P0'..) in seats 0..n-1 and start a hand. The button is seat 0
 * (the first dealt-in seat), so with n >= 3: SB = 1, BB = 2, first to act = 3 % n.
 * `chips` is a number or one per seat; a seat short of the big blind is not dealt in.
 */
export function pokerSetup(n, { chips = 10000, holes = {}, board = '', bigBlind = 10, turnSeconds = 30 } = {}) {
  const clock = fakeClock();
  const stack = (s) => (Array.isArray(chips) ? chips[s] : chips);
  const dealt = [...Array(n).keys()].filter((s) => stack(s) >= bigBlind);
  const order = [...dealt.slice(1), dealt[0]]; // clockwise from left of the button (seat dealt[0])
  const decks = [stackPokerDeck(holes, order, board)];
  const table = new PokerTable({ settings: { bigBlind, turnSeconds }, clock, deckFn: () => decks.shift() ?? createDeck() });
  const events = [];
  const ends = [];
  table.on('event', (e) => events.push(e));
  table.on('handEnd', (e) => ends.push(e));
  for (let s = 0; s < n; s++) table.sit(`p${s}`, `P${s}`, stack(s), s);
  clock.advance(5000);
  const act = (seat, type, amount) => table.act(`p${seat}`, { type, amount, seq: table.hand.seq });
  return { table, clock, events, ends, act };
}
