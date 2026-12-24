import { EventEmitter } from 'node:events';
import { createDeck, shuffle } from '../deck.js';
import { realClock, COUNTDOWN_MS, RESULT_MS, GameError } from '../table.js';
import { rank7, compareRanks } from './hand-rank.js';
import { buildPots, awardPots } from './pots.js';

export const POKER_SEATS = 9;
export const RUNOUT_MS = 1000;
const MISSES_TO_SIT_OUT = 2;
const NEXT_STREET = { preflop: 'flop', flop: 'turn', turn: 'river' };
const STREET_CARDS = { flop: 3, turn: 1, river: 1 };

const fail = (msg) => { throw new GameError(msg); };
// Teen Patti moves: refused here as not available rather than unknown.
const TEEN_PATTI_ACTIONS = new Set(['see', 'pack', 'chaal', 'show', 'sideshow', 'sideshowReply']);

/**
 * Authoritative No-Limit Texas Hold'em table. Pure game logic: no sockets, no DB.
 * Same outer shape as the Teen Patti `Table`: emits 'event' (animation cues), 'change' (state changed),
 * 'handEnd' (persist deltas).
 */
export class PokerTable extends EventEmitter {
  constructor({ settings, clock = realClock, deckFn = () => shuffle(createDeck()), handNumber = 0, nextHandNumber = null, timing = {} }) {
    super();
    this.game = 'poker';
    this.id = null; // set by the registry
    this.name = null; // set by the registry
    this.timing = { countdown: COUNTDOWN_MS, result: RESULT_MS, runout: RUNOUT_MS, ...timing };
    this.settings = { ...settings };
    this.clock = clock;
    this.deckFn = deckFn;
    this.handNumber = handNumber;
    this.nextHandNumber = nextHandNumber; // shared counter across tables (the registry's); else this table counts on its own
    this.dealtHere = false; // has this table dealt a hand? Until then handNumber is another table's
    this.seats = Array(POKER_SEATS).fill(null);
    this.phase = 'waiting'; // waiting | countdown | playing | result
    this.hand = null;
    this._deck = null; // the undealt cards: never on `hand`, so no view can reach them
    this.lastResult = null;
    this.lastButton = null;
    this.countdownEndsAt = null;
    this.resultEndsAt = null;
    this.timer = null; // countdown / result timer
    this.turnTimer = null;
    this.runoutTimer = null; // the pause before each street of a runout
    this.paused = null; // null | 'saveFailed' | 'restarting' | 'closing': no new hand is dealt while set
    this.unsaved = new Set(); // userIds with a hand result that failed to save (set by the app)
  }

  handInPlay() { return this.phase === 'playing'; }
  /** Chips put in by everyone in the hand in play (every pot together); 0 between hands. */
  currentPot() {
    if (this.phase !== 'playing' || !this.hand) return 0;
    return Object.values(this._contributed()).reduce((a, b) => a + b, 0);
  }

  /** Seated, in the hand being played, and not folded. */
  inLiveHand(userId) {
    const idx = this.seatOf(userId);
    if (idx === null || this.phase !== 'playing' || !this.hand) return false;
    const p = this.hand.players[idx];
    return !!p && p.userId === userId && !p.folded;
  }

  // ---------- seating ----------

  seatOf(userId) {
    const i = this.seats.findIndex((s) => s && s.userId === userId);
    return i === -1 ? null : i;
  }

  /** Everyone with a seat, those leaving at the end of the hand included. */
  seatedUserIds() {
    return this.seats.filter(Boolean).map((s) => s.userId);
  }

  sit(userId, name, chips, seatIndex) {
    if (this.seatOf(userId) !== null) fail('You are already seated');
    let idx = seatIndex;
    if (idx === undefined || idx === null) idx = this.seats.findIndex((s) => s === null);
    if (!Number.isInteger(idx) || idx < 0 || idx >= POKER_SEATS) fail('No free seat');
    if (this.seats[idx]) fail('That seat is taken');
    this.seats[idx] = {
      userId, name, chips, sittingOut: false, connected: true, missed: 0, leaving: false,
      // From sitting down to leaving: the "leave with profit" summary.
      session: { startChips: chips, startedAt: this.clock.now(), topUps: 0, hands: 0, wins: 0 },
    };
    this._maybeCountdown();
    this._changed();
    return idx;
  }

  stand(userId) {
    const idx = this.seatOf(userId);
    if (idx === null) return;
    const p = this.hand?.players[idx];
    if (this.phase === 'playing' && p) {
      this.seats[idx].leaving = true;
      // No decision left (all-in, or the board is running out): they stay in for the showdown and are paid;
      // the seat frees after the result. Anyone else is folded now.
      if (!p.folded && !p.allIn && !this.hand.runout) this._forceFold(idx, 'left');
      this._changed();
      return;
    }
    this._endSession(idx);
    this.seats[idx] = null;
    this._changed();
  }

  setSittingOut(userId, value) {
    const idx = this.seatOf(userId);
    if (idx === null) fail('You are not seated');
    this.seats[idx].sittingOut = !!value;
    if (!value) this.seats[idx].missed = 0;
    this._maybeCountdown();
    this._changed();
  }

  setConnected(userId, value) {
    const idx = this.seatOf(userId);
    if (idx === null) return;
    this.seats[idx].connected = !!value;
    this._changed();
  }

  setName(userId, name) {
    const idx = this.seatOf(userId);
    if (idx !== null) this.seats[idx].name = name;
  }

  /** Admin top-up for a seated player. Affects their stack only, never a pot. */
  addChips(userId, amount, { topUp = true } = {}) {
    const idx = this.seatOf(userId);
    if (idx === null) return false;
    this.seats[idx].chips += amount;
    if (topUp) this.seats[idx].session.topUps += amount; // admin top-ups count as rebuys, not winnings
    this._maybeCountdown();
    this._changed();
    return true;
  }

  updateSettings(settings) {
    this.settings = { ...this.settings, ...settings };
    this._maybeCountdown();
    this._changed();
  }

  // ---------- hand lifecycle ----------

  /** Dealt in: seated, not sitting out, not leaving, with at least the big blind. */
  _eligibleSeats() {
    const out = [];
    for (let i = 0; i < POKER_SEATS; i++) {
      const s = this.seats[i];
      if (s && !s.sittingOut && !s.leaving && s.chips >= this.settings.bigBlind) out.push(i);
    }
    return out;
  }

  /** Stop (reason) or allow (null) new hands. A countdown is cancelled; a hand in play is left to finish. */
  setPaused(reason) {
    this.paused = reason ?? null;
    if (this.paused && this.phase === 'countdown') {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
      this.countdownEndsAt = null;
      this.phase = 'waiting';
    }
    this._maybeCountdown();
    this._changed();
  }

  _maybeCountdown() {
    if (this.paused) return;
    if (this.phase === 'waiting' && this._eligibleSeats().length >= 2) {
      this.phase = 'countdown';
      this.countdownEndsAt = this.clock.now() + this.timing.countdown;
      this.timer = this.clock.setTimeout(() => this._startHand(), this.timing.countdown);
    }
  }

  /** Next seat clockwise after `from` among `seats`. */
  _nextIn(seats, from) {
    for (let k = 1; k <= POKER_SEATS; k++) {
      const i = (from + k) % POKER_SEATS;
      if (seats.includes(i)) return i;
    }
    return null;
  }

  _startHand() {
    this.timer = null;
    this.countdownEndsAt = null;
    const eligible = this._eligibleSeats();
    if (eligible.length < 2) {
      this.phase = 'waiting';
      this._changed();
      return;
    }
    const { bigBlind, turnSeconds } = this.settings;
    const smallBlind = Math.floor(bigBlind / 2);
    const button = this.lastButton === null ? eligible[0] : this._nextIn(eligible, this.lastButton);
    this.lastButton = button;
    this.handNumber = this.nextHandNumber ? this.nextHandNumber() : this.handNumber + 1;
    this.dealtHere = true;
    const order = [];
    for (let i = this._nextIn(eligible, button); order.length < eligible.length; i = this._nextIn(eligible, i)) order.push(i);
    // Heads-up the button posts the small blind.
    const sbSeat = order.length === 2 ? button : order[0];
    const bbSeat = this._nextIn(eligible, sbSeat);
    this._deck = this.deckFn();
    const players = {};
    for (const i of order) {
      players[i] = { userId: this.seats[i].userId, cards: [], folded: false, allIn: false, bet: 0, contributed: 0, acted: false };
    }
    for (let r = 0; r < 2; r++) for (const i of order) players[i].cards.push(this._deck.shift());
    this.hand = {
      number: this.handNumber,
      button,
      sbSeat,
      bbSeat,
      smallBlind,
      bigBlind,
      order,
      players,
      board: [],
      street: 'preflop',
      currentBet: bigBlind,
      minRaise: bigBlind,
      turn: null,
      seq: 1,
      turnId: 0,
      turnEndsAt: null,
      turnMs: turnSeconds * 1000,
      runout: false, // the rest of the board is being dealt with nobody left to bet
      log: [],
    };
    this.phase = 'playing';
    this._emit({ type: 'handStart', number: this.handNumber, button, sbSeat, bbSeat, smallBlind, bigBlind });
    this._emit({ type: 'deal', order });
    this._postBlind(sbSeat, smallBlind);
    this._postBlind(bbSeat, bigBlind);
    if (this._roundDone()) this._endRound(); // blinds put everyone but one all-in: nobody can bet
    else this._setTurn(this._nextToAct(bbSeat));
    this._changed();
  }

  _postBlind(seat, amount) {
    const h = this.hand;
    const n = Math.min(amount, this.seats[seat].chips);
    this._take(seat, n);
    h.log.push({ street: h.street, seat, action: 'blind', amount: n });
    this._emit({ type: 'blind', seat, amount: n });
  }

  /** Move `n` chips from a seat's stack to its bet. Out of chips = all-in. */
  _take(seat, n) {
    const p = this.hand.players[seat];
    this.seats[seat].chips -= n;
    p.bet += n;
    p.contributed += n;
    if (this.seats[seat].chips === 0) p.allIn = true;
  }

  // ---------- turn ----------

  _setTurn(seat) {
    const h = this.hand;
    h.turn = seat;
    h.seq += 1;
    this._emit({ type: 'turn', seat });
    this._startTurnTimer();
  }

  _startTurnTimer() {
    const h = this.hand;
    if (this.turnTimer) this.clock.clearTimeout(this.turnTimer);
    h.turnEndsAt = this.clock.now() + h.turnMs;
    const turnId = (h.turnId += 1);
    this.turnTimer = this.clock.setTimeout(() => {
      if (this.hand === h && h.turnId === turnId && this.phase === 'playing') this._timeout(h.turn);
    }, h.turnMs);
  }

  _clearTurnTimer() {
    if (this.turnTimer) this.clock.clearTimeout(this.turnTimer);
    this.turnTimer = null;
    if (this.hand) this.hand.turnEndsAt = null;
  }

  /** Out of time: check if that's free, else fold. */
  _timeout(seat) {
    const h = this.hand;
    this.seats[seat].missed += 1;
    const free = h.players[seat].bet === h.currentBet;
    this._move(seat, free ? 'check' : 'fold', undefined, 'timeout');
    this._afterMove(seat);
    this._changed();
  }

  // ---------- who is in ----------

  /** Not folded: still able to win a pot. */
  _live() {
    return this.hand.order.filter((i) => !this.hand.players[i].folded);
  }

  /** Live and not all-in: can still put chips in. */
  _canAct(seat) {
    const p = this.hand.players[seat];
    return !!p && !p.folded && !p.allIn;
  }

  _actors() {
    return this.hand.order.filter((i) => this._canAct(i));
  }

  _needsToAct(seat) {
    const p = this.hand.players[seat];
    return this._canAct(seat) && (!p.acted || p.bet < this.hand.currentBet);
  }

  /** The next seat clockwise after `from` that still has to act this round. */
  _nextToAct(from) {
    return this._nextIn(this.hand.order.filter((i) => this._needsToAct(i)), from);
  }

  /**
   * The betting round is over when nobody who can act owes chips and every one of them has acted
   * (with at most one of them left, there is nobody to bet against).
   */
  _roundDone() {
    const h = this.hand;
    const actors = this._actors();
    if (actors.some((i) => h.players[i].bet < h.currentBet)) return false;
    return actors.length <= 1 || actors.every((i) => h.players[i].acted);
  }

  // ---------- actions ----------

  /** What this user may do right now: everything false/null unless it is their turn. */
  actionsFor(userId) {
    const none = { fold: false, check: false, call: null, raise: null };
    const h = this.hand;
    const seat = this.seatOf(userId);
    if (this.phase !== 'playing' || seat === null || !h.players[seat] || h.turn !== seat) return none;
    const p = h.players[seat];
    const chips = this.seats[seat].chips;
    const toCall = h.currentBet - p.bet;
    const max = p.bet + chips;
    return {
      fold: true,
      check: toCall === 0,
      call: toCall > 0 ? Math.min(toCall, chips) : null,
      // Acted since the last full raise: only a short all-in raised since, which does not reopen the betting.
      raise: !p.acted && max > h.currentBet ? { min: Math.min(h.currentBet + h.minRaise, max), max } : null,
    };
  }

  act(userId, { type, amount, seq } = {}) {
    if (TEEN_PATTI_ACTIONS.has(type)) fail('Not available at a poker table');
    if (this.phase !== 'playing') fail('No hand in progress');
    const h = this.hand;
    const seat = this.seatOf(userId);
    const p = seat === null ? null : h.players[seat];
    if (!p) fail('You are not in this hand');
    if (p.folded) fail('You have folded');
    if (h.turn !== seat) fail('Not your turn');
    if (seq !== h.seq) fail('That action is stale — the table moved on');
    this._move(seat, type, amount);
    this.seats[seat].missed = 0;
    this._afterMove(seat);
    this._changed();
  }

  /** Apply one betting move for `seat` (validated; throws before changing anything). */
  _move(seat, type, amount, why) {
    const h = this.hand;
    const p = h.players[seat];
    const chips = this.seats[seat].chips;
    const toCall = h.currentBet - p.bet;
    let kind;
    let put = 0;
    switch (type) {
      case 'fold':
        p.folded = true;
        kind = 'fold';
        break;
      case 'check':
        if (toCall > 0) fail('There is a bet to call — you cannot check');
        kind = 'check';
        break;
      case 'call':
        if (toCall <= 0) fail('Nothing to call — check instead');
        put = Math.min(toCall, chips);
        kind = 'call';
        break;
      case 'raise': {
        const to = Number(amount);
        const max = p.bet + chips;
        if (p.acted) fail('You can only call or fold');
        if (!Number.isInteger(to)) fail('Enter an amount to raise to');
        if (max <= h.currentBet) fail('Not enough chips to raise');
        if (to > max) fail('Not enough chips');
        const min = Math.min(h.currentBet + h.minRaise, max);
        if (to < min) fail(`Raise to at least ${min}`);
        kind = h.currentBet === 0 ? 'bet' : 'raise';
        put = to - p.bet;
        const by = to - h.currentBet;
        if (by >= h.minRaise) {
          // A full raise: it sets the next minimum and everyone else has to act again.
          h.minRaise = by;
          for (const i of h.order) if (i !== seat) h.players[i].acted = false;
        }
        h.currentBet = to;
        break;
      }
      default:
        fail('Unknown action');
    }
    if (type !== 'fold') p.acted = true;
    if (put > 0) this._take(seat, put);
    if (p.allIn && put > 0) kind = 'allin';
    h.log.push({ street: h.street, seat, action: kind, amount: put, to: p.bet, ...(why && { why }) });
    this._emit({ type: 'action', seat, kind, amount: put, to: p.bet });
  }

  /** After a move (or a forced fold) by `seat`: end the hand, end the round, or pass the turn. */
  _afterMove(seat) {
    const h = this.hand;
    if (this._live().length === 1) { this._winByFold(); return; }
    if (h.runout) return; // the board is running out: nobody acts any more
    if (this._roundDone()) { this._endRound(); return; }
    if (h.turn === seat) this._setTurn(this._nextToAct(seat));
  }

  /** Fold outside the normal action path (leaving); their turn or not. */
  _forceFold(seat, why) {
    this._move(seat, 'fold', undefined, why);
    this._afterMove(seat);
  }

  /** Close the betting round: deal the next street(s) or go to showdown. */
  _endRound() {
    const h = this.hand;
    this._clearTurnTimer();
    h.turn = null;
    if (h.street === 'river') { this._showdown(); return; }
    if (this._actors().length <= 1) { this._runout(); return; }
    this._dealStreet();
    this._setTurn(this._nextToAct(h.button));
  }

  /** Nobody left to bet against: one street per `timing.runout` ms, no turn, then showdown. */
  _runout() {
    const h = this.hand;
    h.runout = true;
    this.runoutTimer = this.clock.setTimeout(() => {
      this.runoutTimer = null;
      if (this.hand !== h || this.phase !== 'playing') return;
      this._dealStreet();
      if (h.street === 'river') this._showdown();
      else this._runout();
      this._changed();
    }, this.timing.runout);
  }

  _clearRunoutTimer() {
    if (this.runoutTimer) this.clock.clearTimeout(this.runoutTimer);
    this.runoutTimer = null;
  }

  _dealStreet() {
    const h = this.hand;
    h.street = NEXT_STREET[h.street];
    for (let k = 0; k < STREET_CARDS[h.street]; k++) h.board.push(this._deck.shift());
    for (const i of h.order) {
      h.players[i].bet = 0;
      h.players[i].acted = false;
    }
    h.currentBet = 0;
    h.minRaise = h.bigBlind;
    h.seq += 1;
    this._emit({ type: 'street', street: h.street, board: [...h.board] });
  }

  // ---------- settling ----------

  _contributed() {
    return Object.fromEntries(this.hand.order.map((i) => [i, this.hand.players[i].contributed]));
  }

  /**
   * The last player standing takes the pot without showing: at most what each other player matched.
   * Chips above the winner's own contribution (a raise folded by standing) go back to whoever put them in.
   */
  _winByFold() {
    const [seat] = this._live();
    const pots = buildPots(this._contributed(), [seat], [seat]);
    this._finish({
      reason: 'fold',
      awards: awardPots(pots, () => 0, this.hand.order),
      won: { [seat]: pots.find((p) => p.eligible[0] === seat)?.amount ?? 0 },
      wonSeats: [seat],
      pots: pots.map((p) => ({ amount: p.amount, winners: p.eligible })),
      reveals: {},
      hands: {},
      handName: null,
      best: {},
    });
  }

  _showdown() {
    const h = this.hand;
    const live = this._live();
    const contributed = this._contributed();
    const allIn = live.filter((i) => h.players[i].allIn);
    const ranks = Object.fromEntries(live.map((i) => [i, rank7([...h.players[i].cards, ...h.board])]));
    const compare = (a, b) => compareRanks(ranks[a], ranks[b]);
    const awards = {};
    const won = {}; // chips won from contested pots, by seat
    const wonSeats = new Set();
    const pots = buildPots(contributed, live, allIn).map((pot) => {
      const got = awardPots([pot], compare, h.order);
      const winners = Object.keys(got).map(Number);
      for (const s of winners) awards[s] = (awards[s] ?? 0) + got[s];
      // A pot only one player could win is their own chips coming back (an uncalled bet): not a win.
      if (pot.eligible.length > 1) {
        for (const s of winners) {
          wonSeats.add(s);
          won[s] = (won[s] ?? 0) + got[s];
        }
      }
      return { amount: pot.amount, winners: h.order.filter((s) => winners.includes(s)) };
    });
    const top = [...wonSeats].reduce((a, s) => (a === null || compare(s, a) > 0 ? s : a), null);
    const winning = h.order.filter((s) => wonSeats.has(s));
    this._finish({
      reason: 'showdown',
      awards,
      won,
      wonSeats: winning,
      pots,
      reveals: Object.fromEntries(live.map((i) => [i, h.players[i].cards])),
      hands: Object.fromEntries(live.map((i) => [i, ranks[i].name])),
      handName: top === null ? null : ranks[top].name,
      best: Object.fromEntries(winning.map((s) => [s, ranks[s].best])), // each winner's five cards
    });
  }

  /**
   * Pay out `awards` ({seat: chips back}), record the result and start the result timer. `won` ({seat: chips})
   * is what the winners took from contested pots: the pot reported is their sum, so chips handed back to
   * whoever put them in never count as won.
   */
  _finish({ reason, awards, won, wonSeats, pots, reveals, hands, handName, best }) {
    if (this.phase !== 'playing') return; // a hand settles exactly once
    const h = this.hand;
    this._clearTurnTimer();
    this._clearRunoutTimer();
    h.turn = null;
    this._deck = null;
    const pot = wonSeats.reduce((a, seat) => a + won[seat], 0);
    for (const [seat, amount] of Object.entries(awards)) this.seats[seat].chips += amount;
    const winners = wonSeats.map((seat) => ({ seat, userId: h.players[seat].userId, name: this.seats[seat].name, amount: won[seat] }));
    const deltas = {};
    const stats = {};
    for (const i of h.order) {
      const p = h.players[i];
      const won = wonSeats.includes(i);
      deltas[p.userId] = (awards[i] ?? 0) - p.contributed;
      stats[p.userId] = { won };
      const s = this.seats[i];
      if (s && s.userId === p.userId) {
        s.session.hands += 1;
        if (won) s.session.wins += 1;
      }
    }
    const board = [...h.board];
    this.lastResult = { handNumber: h.number, reason, pot, winners, pots, reveals, hands, board, best };
    this.phase = 'result';
    this.resultEndsAt = this.clock.now() + this.timing.result;
    this._emit({ type: 'win', reason, pot, winners, pots, reveals, hands, handName, best });
    this.emit('handEnd', {
      handNumber: h.number,
      deltas,
      stats,
      pot,
      winnerIds: winners.map((w) => w.userId),
      summary: {
        reason, handName, mode: 'poker', board, log: h.log, winners: winners.map(({ userId, amount }) => ({ userId, amount })),
      },
    });
    this.timer = this.clock.setTimeout(() => this._afterResult(), this.timing.result);
  }

  _afterResult() {
    this.timer = null;
    this.resultEndsAt = null;
    for (let i = 0; i < POKER_SEATS; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (s.leaving) { this._endSession(i); this.seats[i] = null; continue; }
      if (s.missed >= MISSES_TO_SIT_OUT) { s.sittingOut = true; s.missed = 0; }
    }
    this.hand = null;
    this.phase = 'waiting';
    this._maybeCountdown();
    this._changed();
  }

  /** Tell the table how a player's time at the table went, as they leave the seat. */
  _endSession(idx) {
    const s = this.seats[idx];
    const { startChips, startedAt, topUps, hands, wins } = s.session;
    this._emit({
      type: 'sessionEnd',
      userId: s.userId,
      name: s.name,
      startChips,
      topUps,
      endChips: s.chips,
      net: s.chips - startChips - topUps,
      hands,
      wins,
      minutes: Math.round((this.clock.now() - startedAt) / 60000),
    });
  }

  // ---------- plumbing ----------

  _emit(e) { this.emit('event', e); }

  _changed() { this.emit('change'); }

  destroy() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this._clearTurnTimer();
    this._clearRunoutTimer();
    this.removeAllListeners();
  }
}
