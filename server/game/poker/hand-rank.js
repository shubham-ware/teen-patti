/** Hand names, index = category (weakest first). Category 8 covers the royal flush too. */
export const HAND_NAMES = [
  'High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight',
  'Flush', 'Full house', 'Four of a kind', 'Straight flush',
];

/** High card of a five-card straight (wheel = 5), or 0 if the ranks are not one. */
function straightHigh(desc) {
  if (desc.every((r, i) => i === 0 || desc[i - 1] - 1 === r)) return desc[0];
  if (desc.join() === '14,5,4,3,2') return 5;
  return 0;
}

/** Evaluate exactly five cards -> { cat, key }. key orders the ranks that decide ties. */
function eval5(cards) {
  const desc = cards.map((c) => c.r).sort((a, b) => b - a);
  const flush = cards.every((c) => c.s === cards[0].s);
  const high = straightHigh(desc);
  if (flush && high) return { cat: 8, key: [high] };
  // Groups ordered by count, then rank, both descending.
  const counts = new Map();
  for (const r of desc) counts.set(r, (counts.get(r) ?? 0) + 1);
  const groups = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const shape = groups.map((g) => g[1]).join('');
  const ranks = groups.map((g) => g[0]);
  if (shape === '41') return { cat: 7, key: ranks };
  if (shape === '32') return { cat: 6, key: ranks };
  if (flush) return { cat: 5, key: desc };
  if (high) return { cat: 4, key: [high] };
  if (shape === '311') return { cat: 3, key: ranks };
  if (shape === '221') return { cat: 2, key: ranks };
  if (shape === '2111') return { cat: 1, key: ranks };
  return { cat: 0, key: desc };
}

/** -1 | 0 | 1 by category, then key lexicographically. */
export function compareRanks(a, b) {
  if (a.cat !== b.cat) return a.cat < b.cat ? -1 : 1;
  for (let i = 0; i < Math.max(a.key.length, b.key.length); i++) {
    const x = a.key[i] ?? 0;
    const y = b.key[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Best five-card hand from 5..7 cards: { cat, key, name, best }. */
export function rank7(cards) {
  let top = null;
  const pick = (start, chosen) => {
    if (chosen.length === 5) {
      const e = eval5(chosen);
      if (!top || compareRanks(e, top) > 0) top = { ...e, best: [...chosen] };
      return;
    }
    for (let i = start; i < cards.length; i++) {
      if (cards.length - i < 5 - chosen.length) break;
      chosen.push(cards[i]);
      pick(i + 1, chosen);
      chosen.pop();
    }
  };
  pick(0, []);
  const name = top.cat === 8 && top.key[0] === 14 ? 'Royal flush' : HAND_NAMES[top.cat];
  return { cat: top.cat, key: top.key, name, best: top.best };
}
