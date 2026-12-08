/**
 * What the action bar shows, as a string: the bar is rebuilt only when this changes, so its buttons don't
 * flicker or get swapped under a finger on every table update. Time-remaining fields are left out on purpose.
 * No DOM here, so it runs in node tests too.
 */
export function actionKey(v, extra = {}) {
  const me = v.me;
  const sb = v.sideBets;
  return JSON.stringify([
    v.phase, v.seq, v.turnSeat, !!v.sideshow, v.settings?.boot,
    // friendlyReply / friendlyPrompt are left out: that request lives in its own floating card, not the bar.
    me.seat, me.inHand, me.packed, me.seen, { ...me.actions, friendlyReply: undefined }, me.sideBet,
    me.friendlyWaiting?.toSeat ?? null,
    sb ? [sb.open, sb.pool, sb.min, sb.bets] : null,
    v.seats.map((s) => s && [s.name, s.chips, s.sittingOut, s.inHand, s.packed, s.seen]),
    extra,
  ]);
}
