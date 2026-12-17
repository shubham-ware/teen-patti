/**
 * Split everything put in into a main pot and one side pot per all-in level.
 * `contributed` covers every player dealt in (folded included); `live` is the seats
 * not folded; `allIn` the live seats that are all-in.
 * Chips nobody live can win (a folded stack above every all-in) go back to whoever put them in:
 * one pot per such seat, only that seat eligible, after the others. Nobody wins more than they matched.
 */
export function buildPots(contributed, live, allIn = []) {
  const entries = Object.entries(contributed).map(([s, c]) => [Number(s), c]);
  const caps = [...new Set(allIn.map((s) => contributed[s]))].sort((a, b) => a - b);
  caps.push(Infinity);
  const pots = [];
  const refunds = {};
  let prev = 0;
  for (const cap of caps) {
    const eligible = live
      .filter((s) => !allIn.includes(s) || contributed[s] >= cap)
      .sort((a, b) => a - b);
    let amount = 0;
    for (const [s, c] of entries) {
      const chunk = Math.max(0, Math.min(c, cap) - prev);
      amount += chunk;
      if (!eligible.length && chunk > 0) refunds[s] = (refunds[s] ?? 0) + chunk;
    }
    prev = cap;
    if (amount === 0 || !eligible.length) continue;
    const last = pots[pots.length - 1];
    // Same eligible set as the pot before it: one pot.
    if (last && last.eligible.join() === eligible.join()) last.amount += amount;
    else pots.push({ amount, eligible });
  }
  for (const [s, amount] of Object.entries(refunds)) pots.push({ amount, eligible: [Number(s)] });
  return pots;
}

/**
 * Give each pot to its best eligible hand(s). `compare(a, b)` is 1 when seat a's hand
 * is better. A tie splits evenly; the odd chips go one by one to tied winners in `order`.
 */
export function awardPots(pots, compare, order) {
  const awards = {};
  const give = (seat, n) => { awards[seat] = (awards[seat] || 0) + n; };
  const pos = (s) => { const i = order.indexOf(s); return i < 0 ? order.length : i; };
  for (const pot of pots) {
    if (pot.eligible.length === 1) { give(pot.eligible[0], pot.amount); continue; }
    let winners = [];
    for (const s of pot.eligible) {
      if (!winners.length) { winners = [s]; continue; }
      const c = compare(s, winners[0]);
      if (c > 0) winners = [s];
      else if (c === 0) winners.push(s);
    }
    winners.sort((a, b) => pos(a) - pos(b));
    const share = Math.floor(pot.amount / winners.length);
    const extra = pot.amount - share * winners.length;
    winners.forEach((s, i) => give(s, share + (i < extra ? 1 : 0)));
  }
  return awards;
}
