import { CATEGORY, compareHands, evaluate } from './evaluate.js';

const classicDescribe = (cards) => {
  const { name, cat } = evaluate(cards);
  return { name, cat, big: cat >= CATEGORY.PURE_SEQ };
};

const classic = {
  id: 'classic',
  name: 'Classic',
  blurb: 'Classic rules',
  joker: false,
  wildRanks: () => [],
  compare: (a, b) => compareHands(a, b),
  describe: classicDescribe,
};

const muflis = {
  id: 'muflis',
  name: 'Muflis',
  blurb: 'Lowest hand wins',
  joker: false,
  wildRanks: () => [],
  compare: (a, b) => -compareHands(a, b) || 0,
  describe: (cards) => {
    const { name, cat, key } = evaluate(cards);
    return { name, cat, big: cat === CATEGORY.HIGH && key[0] <= 7 };
  },
};

const SUITS = ['S', 'H', 'D', 'C'];
const DECK = SUITS.flatMap((s) => Array.from({ length: 13 }, (_, i) => ({ r: i + 2, s })));

function compareEvals(ea, eb) {
  if (ea.cat !== eb.cat) return ea.cat > eb.cat ? 1 : -1;
  for (let i = 0; i < ea.key.length; i++) {
    if (ea.key[i] !== eb.key[i]) return ea.key[i] > eb.key[i] ? 1 : -1;
  }
  return 0;
}

/**
 * Best Classic hand reachable when `isWild` cards may stand in for any of the
 * 52 cards except those held by the hand's natural cards (a wild may stand for itself).
 */
export function bestWithWilds(cards, isWild) {
  const wilds = cards.filter(isWild);
  const naturals = cards.filter((c) => !isWild(c));
  const wild = wilds.length > 0;
  let best;
  if (!wild) {
    best = evaluate(cards);
  } else if (wilds.length === 3) {
    best = evaluate(SUITS.slice(0, 3).map((s) => ({ r: 14, s })));
  } else if (wilds.length === 2) {
    const r = naturals[0].r;
    best = evaluate(SUITS.slice(0, 3).map((s) => ({ r, s })));
  } else {
    for (const sub of DECK) {
      if (naturals.some((c) => c.r === sub.r && c.s === sub.s)) continue;
      const cand = evaluate([...naturals, sub]);
      if (!best || compareEvals(cand, best) > 0) best = cand;
    }
  }
  return { cat: best.cat, key: best.key, name: best.name, wild };
}

function wildMode(id, name, blurb, joker, wildRanks) {
  const isWildFor = (ctx) => {
    const ranks = wildRanks(ctx);
    return (c) => ranks.includes(c.r);
  };
  return {
    id,
    name,
    blurb,
    joker,
    wildRanks,
    compare: (a, b, ctx) => {
      const isWild = isWildFor(ctx);
      return compareEvals(bestWithWilds(a, isWild), bestWithWilds(b, isWild));
    },
    describe: (cards, ctx) => {
      const { name: n, cat, wild } = bestWithWilds(cards, isWildFor(ctx));
      return { name: wild ? `${n} (wild)` : n, cat, big: cat >= CATEGORY.PURE_SEQ };
    },
  };
}

const ak47 = wildMode('ak47', 'AK47', 'A, K, 4 and 7 are wild', false, () => [14, 13, 4, 7]);
const joker = wildMode('joker', 'Joker', 'Face-up joker rank is wild', true, (ctx) =>
  ctx?.joker ? [ctx.joker.r] : [],
);

export const MODES = [classic, muflis, ak47, joker];

/** Look up a mode by id; unknown ids fall back to Classic. */
export function modeById(id) {
  return MODES.find((m) => m.id === id) ?? classic;
}
