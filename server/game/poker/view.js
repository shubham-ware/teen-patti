import { POKER_SEATS } from './table.js';
import { rank7 } from './hand-rank.js';
import { buildPots } from './pots.js';

const remaining = (at, now) => (at ? Math.max(0, at - now) : null);

/**
 * Per-user projection of a poker table. Hole cards other than the viewer's only appear in the result
 * phase, for seats in `lastResult.reveals`; the deck is never read.
 */
export function buildPokerView(table, userId) {
  const now = table.clock.now();
  const h = table.hand;
  const inResult = table.phase === 'result';
  const mySeat = userId == null ? null : table.seatOf(userId);
  const reveals = (inResult && table.lastResult?.reveals) || {};

  // The hand's record for seat i, only if the person sitting there now is the one who played it.
  const playerAt = (i) => {
    const p = h?.players[i];
    return p && table.seats[i] && p.userId === table.seats[i].userId ? p : null;
  };

  const visibleCards = (i) => {
    const p = playerAt(i);
    if (!p) return null;
    if (i === mySeat) return p.cards;
    return reveals[i] ?? null;
  };

  const board = h ? [...h.board] : [];
  // A hand name is derived from cards, so it is only sent when the cards themselves are visible.
  const describe = (cards) => (cards && board.length >= 3 ? rank7([...cards, ...board]).name : null);

  const seats = [];
  for (let i = 0; i < POKER_SEATS; i++) {
    const s = table.seats[i];
    if (!s) { seats.push(null); continue; }
    const p = playerAt(i);
    const cards = visibleCards(i);
    seats.push({
      index: i,
      userId: s.userId,
      name: s.name,
      chips: s.chips,
      sittingOut: s.sittingOut,
      connected: s.connected,
      leaving: s.leaving,
      inHand: !!p,
      folded: !!p?.folded,
      allIn: !!p?.allIn,
      bet: p?.bet ?? 0,
      contributed: p?.contributed ?? 0,
      cardCount: p ? p.cards.length : 0,
      cards,
      hand: describe(cards),
      isButton: h ? h.button === i : table.lastButton === i,
      isSmallBlind: !!h && h.sbSeat === i,
      isBigBlind: !!h && h.bbSeat === i,
    });
  }

  let pots = [];
  if (h) {
    const live = h.order.filter((i) => !h.players[i].folded);
    const contributed = Object.fromEntries(h.order.map((i) => [i, h.players[i].contributed]));
    pots = buildPots(contributed, live, live.filter((i) => h.players[i].allIn));
  }

  const myCards = mySeat !== null ? visibleCards(mySeat) : null;
  const myPlayer = mySeat !== null ? playerAt(mySeat) : null;
  const playing = table.phase === 'playing';

  return {
    game: 'poker',
    tableId: table.id ?? null,
    tableName: table.name ?? null,
    phase: table.phase,
    paused: table.paused,
    // The last hand this table dealt; none before its first (the shared counter would show another table's).
    handNumber: h?.number ?? (table.dealtHere ? table.handNumber : null),
    countdownEndsIn: remaining(table.countdownEndsAt, now),
    resultEndsIn: remaining(table.resultEndsAt, now),
    settings: {
      smallBlind: Math.floor(table.settings.bigBlind / 2),
      bigBlind: table.settings.bigBlind,
      turnSeconds: table.settings.turnSeconds,
    },
    board,
    street: h?.street ?? null,
    pot: h ? h.order.reduce((a, i) => a + h.players[i].contributed, 0) : 0,
    pots,
    currentBet: h?.currentBet ?? 0,
    turnSeat: playing ? h.turn : null,
    turnEndsIn: playing ? remaining(h.turnEndsAt, now) : null,
    turnMs: h?.turnMs ?? table.settings.turnSeconds * 1000,
    seq: h?.seq ?? 0,
    seats,
    lastResult: inResult ? table.lastResult : null,
    me: {
      userId,
      seat: mySeat,
      inHand: !!myPlayer,
      folded: !!myPlayer?.folded,
      cards: myCards,
      hand: describe(myCards),
      actions: table.actionsFor(userId),
    },
  };
}
