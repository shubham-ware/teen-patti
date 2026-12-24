// What the shop sells. Prices in paise (₹1 = 100). Nothing here touches chips or play: looks and perks only.

const DAY_MS = 24 * 60 * 60_000;

const items = [
  ['cardBack', 'royal', 'Royal blue', 4900],
  ['cardBack', 'emerald', 'Emerald', 4900], // the free card back is already crimson
  ['cardBack', 'midnight', 'Midnight', 4900],
  ['cardBack', 'gold', 'Gold leaf', 4900],
  ['felt', 'royal', 'Royal blue felt', 4900],
  ['felt', 'burgundy', 'Burgundy felt', 4900],
  ['felt', 'charcoal', 'Charcoal felt', 4900],
  ['felt', 'purple', 'Purple felt', 4900],
  ['avatar', 'lion', '🦁', 2900],
  ['avatar', 'tiger', '🐯', 2900],
  ['avatar', 'eagle', '🦅', 2900],
  ['avatar', 'crown', '👑', 2900],
  ['avatar', 'diamond', '💎', 2900],
  ['avatar', 'hat', '🎩', 2900],
  ['reactions', 'party', 'Party reactions 🎉 😎 🙏 💸', 2900],
];

export const itemOf = (kind, value) => `${kind}:${value}`;

/** id ("cardBack:royal") → { id, kind, value, name, price } */
export const CATALOG = Object.fromEntries(items.map(([kind, value, name, price]) => [itemOf(kind, value), { id: itemOf(kind, value), kind, value, name, price }]));

/** The look everyone has for free. Each slot holds a catalog value of its kind. */
export const DEFAULT_LOOK = Object.freeze({ cardBack: 'classic', felt: 'green', avatar: null });
export const LOOK_SLOTS = ['cardBack', 'felt', 'avatar'];

/** The reactions the party pack unlocks. */
export const PACK_REACTIONS = ['🎉', '😎', '🙏', '💸'];
export const PACK_ITEM = 'reactions:party';

export const VIP = Object.freeze({ price: 14900, graceMs: 3 * DAY_MS });
