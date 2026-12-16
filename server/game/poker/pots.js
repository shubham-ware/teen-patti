/**
 * Split everything put in into a main pot and one side pot per all-in level.
 * `contributed` covers every player dealt in (folded included); `live` is the seats
 * not folded; `allIn` the live seats that are all-in.
 */
export function buildPots(contributed, live, allIn = []) {
  const entries = Object.entries(contributed).map(([s, c]) => [Number(s), c]);
  const caps = [...new Set(allIn.map((s) => contributed[s]))].sort((a, b) => a - b);
  caps.push(Infinity);
  const pots = [];
  let prev = 0;
  for (const cap of caps) {
    let amount = 0;
    for (const [, c] of entries) amount += Math.max(0, Math.min(c, cap) - prev);
    const eligible = live
      .filter((s) => !allIn.includes(s) || contributed[s] >= cap)
      .sort((a, b) => a - b);
    prev = cap;
    if (amount === 0) continue;
    const last = pots[pots.length - 1];
    // Same eligible set as the pot before it: one pot. Chips nobody live can win
    // (a folded stack above every all-in) stay with the pot below.
    if (last && (eligible.length === 0 || last.eligible.join() === eligible.join())) last.amount += amount;
    else pots.push({ amount, eligible });
  }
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
