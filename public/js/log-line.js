import { fmt, rankLabel } from './cards.js';

const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const cardText = (c) => `${rankLabel(c.r)}${SUIT[c.s]}`;
const STREET = { flop: ['Flop', 0], turn: ['Turn', 3], river: ['River', 4] }; // label, where its new cards start

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The hand-log line for a table event (HTML, names escaped), or null if it isn't logged. name(seat) gives a seat's name. */
export function logLine(e, name) {
  const n = (seat) => esc(name(seat));
  switch (e.type) {
    case 'win': {
      const who = e.winners.map((w) => `<b>${esc(w.name)}</b>`).join(' & ');
      if (Array.isArray(e.pots)) { // poker: what the winners took (an uncalled bet handed back is not a win)
        const won = e.winners.reduce((a, w) => a + w.amount, 0);
        return `${who} won <b>${fmt(won)}</b>${e.reason === 'fold' ? ' (everyone else folded)' : e.handName ? ` with ${esc(e.handName)}` : ''}`;
      }
      return `${who} won <b>${fmt(e.pot)}</b>${e.handName ? ` with ${esc(e.handName)}` : ' (everyone else packed)'}`;
    }
    case 'sideshowResult':
      return e.outcome === 'accepted' ? `Side-show ${n(e.from)} vs ${n(e.to)}: <b>${n(e.loser)}</b> packed` : null;
    case 'friendlyRequest':
      return `Friendly show: ${n(e.from)} asked <b>${n(e.to)}</b> to show their cards`;
    case 'friendlyResult':
      if (e.outcome === 'accepted') return `Friendly show: <b>${n(e.to)}</b> showed ${n(e.from)} their cards`;
      if (e.outcome === 'denied') return `Friendly show: <b>${n(e.to)}</b> declined ${n(e.from)}`;
      if (e.outcome === 'timeout') return `Friendly show: <b>${n(e.to)}</b> didn't answer ${n(e.from)}`;
      return null; // cancelled: the asker or the asked left the hand
    case 'sideBetResult': {
      const won = e.bets.filter((b) => b.net > 0).map((b) => `${esc(b.name)} +${fmt(b.net)}`);
      return e.refunded
        ? `Side pool ${fmt(e.pool)}: nobody backed the winner, all bets returned`
        : `Side pool <b>${fmt(e.pool)}</b>: ${won.length ? won.join(', ') : 'no winners'}`;
    }
    case 'sessionEnd': {
      const net = e.net >= 0 ? `${fmt(e.net)} up` : `${fmt(-e.net)} down`;
      return `<b>${esc(e.name)}</b> left the table ${net} after ${e.hands} hand${e.hands === 1 ? '' : 's'}`;
    }
    case 'street': {
      const [label, from] = STREET[e.street] ?? [];
      return label ? `${label}: ${e.board.slice(from).map(cardText).join(' ')}` : null;
    }
    case 'action': // poker: only an all-in makes the log
      return e.kind === 'allin' ? `<b>${n(e.seat)}</b> is all-in for ${fmt(e.to)}` : null;
    case 'handStart':
      if (e.bigBlind != null) return `Hand #${e.number} — blinds ${fmt(e.smallBlind)}/${fmt(e.bigBlind)}`;
      return `Hand #${e.number} — ${e.mode ? `${esc(e.mode.name)} — ` : ''}boot ${fmt(e.boot)}`;
    case 'modeVote':
      return `${esc(e.byName)} asks to play <b>${esc(e.modeName)}</b>`;
    case 'modeVoteResult':
      if (e.outcome === 'passed') return `Vote passed (${e.yes}–${e.no}): <b>${esc(e.modeName)}</b> from the next hand`;
      if (e.outcome === 'failed') return `Vote failed (${e.yes}–${e.no}): mode stays <b>${esc(e.stayName)}</b>`;
      return 'Vote cancelled';
    case 'modeChanged':
      return `The admin turned that mode off: <b>${esc(e.modeName ?? e.modeId)}</b> from the next hand`;
    case 'tip':
      return `${esc(e.name)} tipped ${esc(e.dealerName)} ${fmt(e.amount)}`;
    case 'dealerShift':
      return e.sameDealer ? `${esc(e.dealerName)} starts a new shift` : `${esc(e.dealerName)} takes over the table`;
    case 'dealerLevel':
      return `${esc(e.dealerName)} reached level ${e.level}`;
    default:
      return null;
  }
}
