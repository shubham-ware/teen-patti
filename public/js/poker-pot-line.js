import { fmt } from './cards.js';

/**
 * The pot breakdown under the pot total, e.g. "Pot 1,200 · Side 400", or '' when there is only one pot to
 * win. A pot only one player is eligible for is an uncalled bet going back to them, not a side pot.
 */
export function potLine(pots) {
  const contested = pots.filter((p) => p.eligible.length > 1);
  if (contested.length < 2) return '';
  return contested.map((p, k) => `${k ? 'Side' : 'Pot'} ${fmt(p.amount)}`).join(' · ');
}
