import { MAX_SEATS } from './table.js';
import { modeById, MODES } from './modes.js';
import { TIP_AMOUNTS, NO_DEALER, NO_DEALER_TIP } from './dealers.js';

const remaining = (at, now) => (at ? Math.max(0, at - now) : null);

/** Per-user projection of the table. Other players' cards only appear when the rules allow it. */
export function buildView(table, userId) {
  const now = table.clock.now();
  const h = table.hand;
  const inResult = table.phase === 'result';
  const mySeat = userId == null ? null : table.seatOf(userId);
  const privateFor = (h && userId != null && h.privateReveals[userId]) || {};
  const publicReveals = (inResult && table.lastResult?.reveals) || {};

  // The hand's record for seat i, only if the person sitting there now is the one who played it.
  const playerAt = (i) => {
    const p = h?.players[i];
    return p && table.seats[i] && p.userId === table.seats[i].userId ? p : null;
  };

  const visibleCards = (i) => {
    const p = playerAt(i);
    if (!p) return null;
    if (publicReveals[i]) return publicReveals[i];
    if (i === mySeat && p.seen) return p.cards;
    if (privateFor[i]) return privateFor[i];
    return null;
  };

  const inPlay = !!h && (table.phase === 'playing' || inResult);
  const handMode = modeById(h ? h.modeId : table.modeId);
  const ctx = { joker: inPlay ? h.joker : null };
  // A hand name is derived from cards, so it is only sent when the cards themselves are visible.
  const describe = (cards) => (cards ? handMode.describe(cards, ctx) : null);

  const seats = [];
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = table.seats[i];
    if (!s) { seats.push(null); continue; }
    const p = playerAt(i);
    seats.push({
      index: i,
      userId: s.userId,
      name: s.name,
      chips: s.chips,
      sittingOut: s.sittingOut,
      connected: s.connected,
      leaving: s.leaving,
      inHand: !!p,
      packed: !!p?.packed,
      seen: !!p?.seen,
      contributed: p?.contributed ?? 0,
      cardCount: p ? p.cards.length : 0,
      cards: visibleCards(i),
      hand: describe(visibleCards(i)),
      isDealer: h ? h.dealer === i : table.lastDealer === i,
    });
  }

  const myCards = mySeat !== null ? visibleCards(mySeat) : null;
  const myPlayer = mySeat !== null ? playerAt(mySeat) : null;
  const ss = h?.sideshow;
  const friendlyTo = mySeat !== null ? h?.friendly?.[mySeat] : null;
  const friendlyFromEntry = mySeat !== null && h?.friendly ? Object.entries(h.friendly).find(([, r]) => r.from === mySeat) : null;
  const friendlyFrom = friendlyFromEntry ? { to: Number(friendlyFromEntry[0]), endsAt: friendlyFromEntry[1].endsAt } : null;
  const handModeId = h ? h.modeId : table.modeId;
  const modeInfo = (id) => { const m = modeById(id); return { id: m.id, name: m.name, blurb: m.blurb }; };
  const v = table.vote;
  const mySeatEntry = mySeat !== null ? table.seats[mySeat] : null;
  const cooldown = userId == null ? 0 : table.cooldownLeft(userId);
  const modeRequest = {
    allowed: !!mySeatEntry && !mySeatEntry.sittingOut && !mySeatEntry.leaving && !v && cooldown === 0,
    cooldownEndsIn: cooldown > 0 ? cooldown : null,
  };
  const myVote = !v ? null : {
    canVote: userId != null && v.eligible.includes(userId) && !v.yes.has(userId) && !v.no.has(userId),
    mine: v.yes.has(userId) ? 'yes' : v.no.has(userId) ? 'no' : null,
  };
  const desk = table.desk;
  const dl = desk.current;
  const noDealer = dl.id === NO_DEALER.id;
  const tipReason = mySeat === null ? 'Sit down to tip'
    : noDealer ? NO_DEALER_TIP
    : table.inLiveHand(userId) ? 'Tip between hands, or after you pack'
      : table.unsaved.has(userId) ? 'Your last hand is still being saved — try again in a moment'
        : desk.tipWait(userId) > 0 ? 'Wait a moment before tipping again'
          : table.seats[mySeat].chips < TIP_AMOUNTS[0] ? 'Not enough chips' : null;
  return {
    tableId: table.id ?? null,
    tableName: table.name ?? null,
    phase: table.phase,
    dealer: noDealer ? null : { id: dl.id, name: dl.name, builtin: false, level: desk.level, levels: dl.levels, versions: dl.versions },
    dealerShift: { hand: desk.handsThisShift, of: table.settings.dealerShiftHands ?? null },
    mode: modeInfo(handModeId),
    joker: ctx.joker,
    wildRanks: handMode.wildRanks(ctx),
    nextMode: table.modeId !== handModeId ? table.modeId : null,
    modes: MODES.map((m) => ({ id: m.id, name: m.name, blurb: m.blurb, enabled: table.enabledModes.includes(m.id) })),
    vote: v ? {
      byName: v.byName, modeId: v.modeId, modeName: modeById(v.modeId).name,
      eligible: v.eligible.length, yes: v.yes.size, no: v.no.size, endsIn: remaining(v.endsAt, now),
    } : null,
    paused: table.paused,
    // The last hand this table dealt; none before its first (the shared counter would show another table's).
    handNumber: h?.number ?? (table.dealtHere ? table.handNumber : null),
    countdownEndsIn: remaining(table.countdownEndsAt, now),
    resultEndsIn: remaining(table.resultEndsAt, now),
    settings: { ...table.settings },
    pot: h?.pot ?? 0,
    stake: h?.stake ?? table.settings.boot,
    stakeCap: h?.stakeCap ?? null,
    potLimit: h?.potLimit ?? null,
    turnSeat: table.phase === 'playing' ? h.turn : null,
    turnEndsIn: table.phase === 'playing' ? remaining(h.turnEndsAt, now) : null,
    turnMs: h?.turnMs ?? table.settings.turnSeconds * 1000,
    seq: h?.seq ?? 0,
    // Side-bets are public: who backed whom with how much, and the pool.
    sideBets: h ? {
      open: table.phase === 'playing' && h.betsOpen,
      pool: Object.values(h.sideBets).reduce((a, b) => a + b.amount, 0),
      bets: Object.values(h.sideBets).map(({ name, seat, amount }) => ({ name, seat, amount })),
      min: h.boot,
    } : null,
    sideshow: ss ? { from: ss.from, to: ss.to, endsIn: remaining(ss.endsAt, now) } : null,
    seats,
    lastResult: inResult ? table.lastResult : null,
    me: {
      userId,
      tip: { amounts: TIP_AMOUNTS, allowed: tipReason === null, reason: tipReason, waitMs: userId == null ? 0 : desk.tipWait(userId) },
      vote: myVote,
      modeRequest,
      seat: mySeat,
      inHand: !!myPlayer,
      seen: !!myPlayer?.seen,
      packed: !!myPlayer?.packed,
      cards: myCards,
      hand: describe(myCards),
      sideBet: (userId != null && h?.sideBets[userId]) ? { seat: h.sideBets[userId].seat, amount: h.sideBets[userId].amount } : null,
      actions: table.actionsFor(userId),
      sideshowPrompt: ss && ss.to === mySeat && mySeat !== null
        ? { fromSeat: ss.from, fromName: table.seats[ss.from]?.name, endsIn: remaining(ss.endsAt, now) }
        : null,
      // A packed player asked me to show them my cards (friendly show).
      friendlyPrompt: friendlyTo && table.phase === 'playing'
        ? { fromSeat: friendlyTo.from, fromName: table.seats[friendlyTo.from]?.name, endsIn: remaining(friendlyTo.endsAt, now) }
        : null,
      // My own open friendly-show request, while I wait for the answer.
      friendlyWaiting: friendlyFrom && table.phase === 'playing'
        ? { toSeat: friendlyFrom.to, toName: table.seats[friendlyFrom.to]?.name, endsIn: remaining(friendlyFrom.endsAt, now) }
        : null,
    },
  };
}
