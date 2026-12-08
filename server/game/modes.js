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

export const MODES = [classic, muflis];

/** Look up a mode by id; unknown ids fall back to Classic. */
export function modeById(id) {
  return MODES.find((m) => m.id === id) ?? classic;
}
