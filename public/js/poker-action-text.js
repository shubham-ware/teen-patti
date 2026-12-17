import { fmt } from './cards.js';

/** What a player just did at a poker table, as a short sentence for a toast; null for an unknown move. */
export function actionText(e, name) {
  switch (e.kind) {
    case 'fold': return `${name} folds`;
    case 'check': return `${name} checks`;
    case 'call': return `${name} calls ${fmt(e.amount)}`;
    case 'bet': return `${name} bets ${fmt(e.to)}`;
    case 'raise': return `${name} raises to ${fmt(e.to)}`;
    case 'allin': return `${name} is all-in for ${fmt(e.to)}`;
    default: return null;
  }
}
