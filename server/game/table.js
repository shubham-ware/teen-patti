import { EventEmitter } from 'node:events';
import { createDeck, shuffle } from './deck.js';
import { MODES, modeById } from './modes.js';
import { DealerDesk } from './dealers.js';

export const MAX_SEATS = 10;
export const COUNTDOWN_MS = 5000;
export const RESULT_MS = 6000;
export const SIDESHOW_MS = 15000;
export const FRIENDLY_MS = 15000;
export const VOTE_MS = 10000;
export const VOTE_COOLDOWN_MS = 120000;
const MISSES_TO_SIT_OUT = 2;

export const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

const dealerSettings = (s = {}) => Object.fromEntries(
  ['dealerShiftHands', 'dealerLevelTips'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]]),
);

/**
 * Authoritative Teen Patti table. Pure game logic: no sockets, no DB.
 * Emits 'event' (animation cues), 'change' (state changed), 'handEnd' (persist deltas).
 */
export class Table extends EventEmitter {
  constructor({ settings, clock = realClock, deckFn = () => shuffle(createDeck()), handNumber = 0, nextHandNumber = null, timing = {}, modeId = 'classic', enabledModes = MODES.map((m) => m.id), desk }) {
    super();
    this.game = 'teenpatti';
    this.enabledModes = [...new Set([...enabledModes, 'classic'])];
    if (!this.enabledModes.includes(modeId)) modeId = 'classic';
    this.vote = null; // live vote to change the mode, see proposeMode
    this.voteTimer = null;
    this.voteCooldowns = new Map(); // userId -> when they may ask again
    this.modeId = modeId; // mode for the next deal; a hand in play keeps its own
    this.timing = { countdown: COUNTDOWN_MS, result: RESULT_MS, sideshow: SIDESHOW_MS, friendly: FRIENDLY_MS, vote: VOTE_MS, ...timing };
    this.settings = { ...settings };
    this.clock = clock;
    this.deckFn = deckFn;
    this.handNumber = handNumber;
    this.nextHandNumber = nextHandNumber; // shared counter across tables (the registry's); else this table counts on its own
    this.dealtHere = false; // has this table dealt a hand? Until then handNumber is another table's
    this.seats = Array(MAX_SEATS).fill(null);
    this.phase = 'waiting'; // waiting | countdown | playing | result
    this.hand = null;
    this.lastResult = null;
    this.lastDealer = null;
    this.countdownEndsAt = null;
    this.resultEndsAt = null;
    this.timer = null; // countdown / result timer
    this.turnTimer = null;
    this.paused = null; // null | 'saveFailed' | 'restarting' | 'closing': no new hand is dealt while set
    this.unsaved = new Set(); // userIds with a hand result that failed to save (set by the app)
    this.desk = desk ?? new DealerDesk({ roster: [], settings: dealerSettings(settings) });
    this.desk.on('event', (e) => this._emit(e));
    this.desk.on('state', () => this._changed());
  }

  /** The dealer's shift is between hands unless a hand is being played. */
  handInPlay() { return this.phase === 'playing'; }
  /** Chips in the pot of the hand in play; 0 between hands. */
  currentPot() { return this.phase === 'playing' ? this.hand?.pot ?? 0 : 0; }

  /** Seated, in the hand being played, and not packed. */
  inLiveHand(userId) {
    const idx = this.seatOf(userId);
    if (idx === null || this.phase !== 'playing' || !this.hand) return false;
    const p = this.hand.players[idx];
    return !!p && p.userId === userId && !p.packed;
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
    // A side-bet is settled from the bettor's saved balance when the hand ends; sitting before then would
    // put that balance on the table.
    if (this.phase === 'playing' && this.hand.sideBets[userId]) fail('You have a side-bet on this hand — sit down once it ends');
    let idx = seatIndex;
    if (idx === undefined || idx === null) idx = this.seats.findIndex((s) => s === null);
    if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_SEATS) fail('No free seat');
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
    this._voterStands(userId);
    const p = this.hand?.players[idx];
    if (this.phase === 'playing' && p) {
      this.seats[idx].leaving = true;
      this._cancelFriendlyFrom(idx);
      if (!p.packed) this._forcePack(idx, 'left');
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

  /** Admin top-up for a seated player. Affects balance only, never the pot. */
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
    this.desk.updateSettings(dealerSettings(settings));
    this._maybeCountdown();
    this._changed();
  }

  // ---------- mode vote ----------

  setEnabledModes(ids) {
    this.enabledModes = [...new Set([...ids, 'classic'])].filter((id) => MODES.some((m) => m.id === id));
    if (this.vote && !this.enabledModes.includes(this.vote.modeId)) this._endVote('cancelled');
    if (!this.enabledModes.includes(this.modeId)) {
      this.modeId = 'classic';
      this._emit({ type: 'modeChanged', modeId: 'classic', modeName: modeById('classic').name, reason: 'disabled' });
      this._changed();
      this.emit('modeId', 'classic'); // persistence last: a throwing listener must not leave clients stale
      return;
    }
    this._changed();
  }

  cooldownLeft(userId) {
    return Math.max(0, (this.voteCooldowns.get(userId) ?? 0) - this.clock.now());
  }

  proposeMode(userId, modeId) {
    const idx = this.seatOf(userId);
    if (idx === null || this.seats[idx].sittingOut || this.seats[idx].leaving) fail('Sit in to ask for a mode change');
    if (!this.enabledModes.includes(modeId)) fail('That mode is not available');
    if (modeId === this.modeId) fail('That mode is already next');
    if (this.vote) fail('A vote is already running');
    const wait = this.cooldownLeft(userId);
    if (wait > 0) fail(`Wait ${Math.ceil(wait / 1000)} seconds before asking again`);
    const eligible = this.seats.filter((s) => s && !s.sittingOut && !s.leaving).map((s) => s.userId);
    this.vote = {
      by: userId, byName: this.seats[idx].name, modeId, eligible,
      yes: new Set([userId]), no: new Set(), endsAt: this.clock.now() + this.timing.vote,
    };
    this.voteTimer = this.clock.setTimeout(() => this._resolveVote(true), this.timing.vote);
    this._emit({ type: 'modeVote', byName: this.vote.byName, modeId, modeName: modeById(modeId).name });
    this._resolveVote(false);
    this._changed();
  }

  voteMode(userId, yes) {
    const v = this.vote;
    if (!v) fail('No vote is running');
    if (!v.eligible.includes(userId)) fail('You cannot vote on this one');
    if (v.yes.has(userId) || v.no.has(userId)) fail('You already voted');
    (yes ? v.yes : v.no).add(userId);
    this._resolveVote(false);
    this._changed();
  }

  /** An eligible voter who stands counts as no; the requester standing cancels the vote. */
  _voterStands(userId) {
    const v = this.vote;
    if (!v) return;
    if (v.by === userId) { this._endVote('cancelled'); return; }
    if (!v.eligible.includes(userId)) return;
    v.yes.delete(userId);
    v.no.add(userId);
    this._resolveVote(false);
  }

  _resolveVote(timeUp) {
    const v = this.vote;
    if (!v) return;
    if (v.yes.size > v.eligible.length / 2) this._endVote('passed');
    else if (timeUp || v.no.size >= v.eligible.length / 2) this._endVote('failed');
  }

  _endVote(outcome) {
    const v = this.vote;
    this.clock.clearTimeout(this.voteTimer);
    this.voteTimer = null;
    this.vote = null;
    if (outcome === 'passed') {
      this.modeId = v.modeId;
    } else if (outcome === 'failed') {
      this.voteCooldowns.set(v.by, this.clock.now() + VOTE_COOLDOWN_MS);
    }
    this._emit({
      type: 'modeVoteResult', outcome, modeId: v.modeId, modeName: modeById(v.modeId).name,
      stayName: modeById(this.modeId).name, yes: v.yes.size, no: v.no.size,
    });
    this._changed();
    if (outcome === 'passed') this.emit('modeId', v.modeId); // persistence last
  }

  // ---------- hand lifecycle ----------

  _eligibleSeats() {
    const out = [];
    for (let i = 0; i < MAX_SEATS; i++) {
      const s = this.seats[i];
      if (s && !s.sittingOut && !s.leaving && s.chips >= this.settings.boot) out.push(i);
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

  /** Next seat clockwise after `from` among `seats` (sorted ascending). */
  _nextIn(seats, from) {
    for (let k = 1; k <= MAX_SEATS; k++) {
      const i = (from + k) % MAX_SEATS;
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
    this.desk.beforeDeal();
    const { boot, chaalLimitX, potLimitX, turnSeconds } = this.settings;
    const dealer = this.lastDealer === null ? eligible[0] : this._nextIn(eligible, this.lastDealer);
    this.lastDealer = dealer;
    this.handNumber = this.nextHandNumber ? this.nextHandNumber() : this.handNumber + 1;
    this.dealtHere = true;
    const deck = this.deckFn();
    const order = [];
    for (let i = this._nextIn(eligible, dealer); order.length < eligible.length; i = this._nextIn(eligible, i)) order.push(i);
    const players = {};
    for (const i of order) {
      this.seats[i].chips -= boot;
      players[i] = { userId: this.seats[i].userId, cards: [], seen: false, packed: false, contributed: boot };
    }
    for (let r = 0; r < 3; r++) for (const i of order) players[i].cards.push(deck.shift());
    const modeId = this.modeId;
    const joker = modeById(modeId).joker ? deck.shift() : null;
    this.hand = {
      modeId,
      joker,
      number: this.handNumber,
      dealer,
      boot,
      stake: boot,
      stakeCap: boot * chaalLimitX,
      potLimit: boot * potLimitX,
      turnMs: turnSeconds * 1000,
      pot: boot * order.length,
      order,
      players,
      turn: order[0],
      seq: 1,
      turnEndsAt: null,
      sideshow: null,
      privateReveals: {},
      friendly: {}, // target seat -> pending friendly-show request {from, endsAt, timer}
      friendlyAsked: [], // "from:to" pairs already asked this hand (one ask per pair)
      sideBets: {}, // spectator userId -> {userId, name, seat, amount}
      betsOpen: true, // side-bets: open until everyone has acted once or someone packs
      acted: [], // seats that have made a betting move this hand
      log: [],
    };
    this.phase = 'playing';
    this._emit({ type: 'handStart', number: this.handNumber, dealer, boot, mode: { id: modeId, name: modeById(modeId).name } });
    this._emit({ type: 'deal', order });
    this._startTurnTimer();
    this._changed();
  }

  _startTurnTimer() {
    const h = this.hand;
    if (this.turnTimer) this.clock.clearTimeout(this.turnTimer);
    h.turnEndsAt = this.clock.now() + h.turnMs;
    const turnId = (h.turnId = (h.turnId ?? 0) + 1); // seq also changes on "see", so it can't identify the turn
    this.turnTimer = this.clock.setTimeout(() => {
      if (this.hand === h && h.turnId === turnId && !h.sideshow && this.phase === 'playing') {
        this.seats[h.turn].missed += 1;
        this._forcePack(h.turn, 'timeout');
        this._changed();
      }
    }, h.turnMs);
  }

  _clearTurnTimer() {
    if (this.turnTimer) this.clock.clearTimeout(this.turnTimer);
    this.turnTimer = null;
    if (this.hand) this.hand.turnEndsAt = null;
  }

  _active() {
    return this.hand.order.filter((i) => !this.hand.players[i].packed);
  }

  _advanceTurn(fromSeat) {
    const h = this.hand;
    h.turn = this._nextIn(this._active(), fromSeat);
    h.seq += 1;
    this._emit({ type: 'turn', seat: h.turn });
    this._startTurnTimer();
  }

  _pack(seat, why) {
    const h = this.hand;
    h.players[seat].packed = true;
    if (h.friendly[seat]) this._resolveFriendly(seat, false, 'cancelled'); // only players still in can show
    this._closeSideBets();
    h.log.push({ seat, action: 'pack', why });
    this._emit({ type: 'pack', seat, why });
  }

  /** Pack outside the normal action path (timeout, leaving). */
  _forcePack(seat, why) {
    const h = this.hand;
    if (h.sideshow?.to === seat) this._resolveSideshow(false, 'denied'); // target gone: treat as deny, turn moves on
    else if (h.sideshow?.from === seat) this._resolveSideshow(false, 'cancelled'); // requester gone: their pack advances
    if (this.phase !== 'playing') return;
    const wasTurn = h.turn === seat;
    this._pack(seat, why);
    if (this._checkLastStanding()) return;
    if (wasTurn) this._advanceTurn(seat);
  }

  _checkLastStanding() {
    const active = this._active();
    if (active.length === 1) {
      this._finish([active[0]], 'fold', null);
      return true;
    }
    return false;
  }

  _bet(seat, amount, kind) {
    const h = this.hand;
    this.seats[seat].chips -= amount;
    h.players[seat].contributed += amount;
    h.pot += amount;
    h.log.push({ seat, action: kind, amount });
    this._emit({ type: 'bet', seat, amount, kind, pot: h.pot, stake: h.stake });
  }

  _mode() { return modeById(this.hand.modeId); }

  _ctx() { return { joker: this.hand.joker }; }

  /** Winners: seats; pot split evenly, remainder to first winner clockwise from dealer. */
  _finish(winnerSeats, reason, showdown, reveals = {}) {
    if (this.phase !== 'playing') return; // a hand settles exactly once
    const h = this.hand;
    const best = showdown ? this._mode().describe(h.players[winnerSeats[0]].cards, this._ctx()) : null;
    const handName = best ? best.name : null;
    const handCat = best?.cat;
    const handBig = best?.big;
    this._clearTurnTimer();
    if (h.sideshowTimer) this.clock.clearTimeout(h.sideshowTimer);
    this._clearFriendly(h);
    h.betsOpen = false;
    const ordered = [...winnerSeats].sort((a, b) => ((a - h.dealer - 1 + MAX_SEATS) % MAX_SEATS) - ((b - h.dealer - 1 + MAX_SEATS) % MAX_SEATS));
    const share = Math.floor(h.pot / ordered.length);
    let rem = h.pot - share * ordered.length;
    const winners = ordered.map((seat) => {
      const amount = share + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
      this.seats[seat].chips += amount;
      return { seat, userId: h.players[seat].userId, name: this.seats[seat].name, amount };
    });
    const won = Object.fromEntries(winners.map((w) => [w.seat, w.amount]));
    const deltas = {};
    const stats = {};
    for (const i of h.order) {
      const p = h.players[i];
      deltas[p.userId] = (won[i] ?? 0) - p.contributed;
      stats[p.userId] = { won: i in won };
      const s = this.seats[i];
      if (s && s.userId === p.userId) {
        s.session.hands += 1;
        if (i in won) s.session.wins += 1;
      }
    }
    const side = this._settleSideBets(winners.map((w) => w.seat));
    this.lastResult = { handNumber: h.number, reason, handName, handCat, handBig, winners, reveals, pot: h.pot, sideBets: side.summary };
    this.phase = 'result';
    this.resultEndsAt = this.clock.now() + this.timing.result;
    this._emit({ type: 'win', winners, reason, handName, handCat, handBig, reveals, pot: h.pot });
    if (side.summary) this._emit({ type: 'sideBetResult', ...side.summary });
    this.emit('handEnd', {
      handNumber: h.number,
      deltas,
      stats,
      pot: h.pot,
      winnerIds: winners.map((w) => w.userId),
      sideDeltas: side.deltas,
      summary: {
        reason, handName, mode: h.modeId, log: h.log, winners: winners.map(({ userId, amount }) => ({ userId, amount })), sideBets: side.summary,
      },
    });
    this.timer = this.clock.setTimeout(() => this._afterResult(), this.timing.result);
  }

  _afterResult() {
    this.timer = null;
    this.resultEndsAt = null;
    for (let i = 0; i < MAX_SEATS; i++) {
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

  _showdown(seats, reason) {
    const h = this.hand;
    const reveals = Object.fromEntries(seats.map((s) => [s, h.players[s].cards]));
    let best = [seats[0]];
    for (const s of seats.slice(1)) {
      const c = this._mode().compare(h.players[s].cards, h.players[best[0]].cards, this._ctx());
      if (c > 0) best = [s];
      else if (c === 0) best.push(s);
    }
    return { best, reveals };
  }

  _checkPotLimit() {
    const h = this.hand;
    if (h.pot < h.potLimit) return false;
    const { best, reveals } = this._showdown(this._active(), 'potlimit');
    this._finish(best, 'potlimit', true, reveals);
    return true;
  }

  // ---------- actions ----------

  _chaalAmount(seat) {
    const h = this.hand;
    return h.players[seat].seen ? 2 * h.stake : h.stake;
  }

  _prevActive(seat) {
    const active = this._active();
    for (let k = 1; k <= MAX_SEATS; k++) {
      const i = (seat - k + MAX_SEATS) % MAX_SEATS;
      if (active.includes(i)) return i;
    }
    return null;
  }

  /** What this user may do right now (amounts or null). */
  actionsFor(userId) {
    const none = {
      see: false, pack: false, chaal: null, raise: null, sideshow: null, show: null, sideshowReply: false, friendly: [], friendlyReply: false,
    };
    const h = this.hand;
    const seat = this.seatOf(userId);
    if (this.phase !== 'playing' || seat === null || !h.players[seat]) return none;
    if (h.players[seat].packed) return { ...none, friendly: this._friendlyTargets(seat) };
    const p = h.players[seat];
    const chips = this.seats[seat].chips;
    const out = { ...none, see: !p.seen, friendlyReply: !!h.friendly[seat] };
    if (h.sideshow) {
      out.sideshowReply = h.sideshow.to === seat;
      return out;
    }
    if (h.turn !== seat) return out;
    const activeCount = this._active().length;
    const chaal = this._chaalAmount(seat);
    out.pack = true;
    if (chips >= chaal) out.chaal = chaal;
    if (h.stake * 2 <= h.stakeCap && chips >= chaal * 2) out.raise = chaal * 2;
    if (activeCount === 2 && chips >= 2 * h.stake) out.show = 2 * h.stake; // show costs 2x stake, blind or seen
    if (activeCount >= 3 && p.seen && chips >= chaal && h.players[this._prevActive(seat)].seen) out.sideshow = chaal;
    return out;
  }

  act(userId, { type, seq, accept } = {}) {
    if (this.phase !== 'playing') fail('No hand in progress');
    const h = this.hand;
    const seat = this.seatOf(userId);
    const p = seat === null ? null : h.players[seat];
    if (!p) fail('You are not in this hand');
    if (p.packed) fail('You have packed');

    if (type === 'see') {
      if (p.seen) return;
      p.seen = true;
      if (h.turn === seat && !h.sideshow) h.seq += 1;
      this._emit({ type: 'see', seat });
      this._changed();
      return;
    }

    if (type === 'sideshowReply') {
      if (!h.sideshow || h.sideshow.to !== seat) fail('No side-show request for you');
      this.seats[seat].missed = 0;
      this._resolveSideshow(!!accept, accept ? 'accepted' : 'denied');
      this._changed();
      return;
    }

    if (h.turn !== seat) fail('Not your turn');
    if (h.sideshow) fail('Waiting for the side-show reply');
    if (seq !== h.seq) fail('That action is stale — the table moved on');

    const activeCount = this._active().length;
    const chips = this.seats[seat].chips;
    const chaal = this._chaalAmount(seat);

    switch (type) {
      case 'pack':
        this._pack(seat, 'pack');
        break;
      case 'chaal':
        if (chips < chaal) fail('Not enough chips');
        this._bet(seat, chaal, 'chaal');
        break;
      case 'raise': {
        if (h.stake * 2 > h.stakeCap) fail('Chaal limit reached — cannot raise');
        if (chips < chaal * 2) fail('Not enough chips');
        h.stake *= 2;
        this._bet(seat, chaal * 2, 'raise');
        break;
      }
      case 'show': {
        if (activeCount !== 2) fail('Show is only allowed when two players remain');
        if (chips < 2 * h.stake) fail('Not enough chips');
        this._bet(seat, 2 * h.stake, 'show');
        this.seats[seat].missed = 0;
        const other = this._active().find((i) => i !== seat);
        const c = this._mode().compare(h.players[seat].cards, h.players[other].cards, this._ctx());
        const winner = c > 0 ? seat : other; // tie → requester loses
        const reveals = { [seat]: h.players[seat].cards, [other]: h.players[other].cards };
        this._emit({ type: 'show', from: seat, to: other });
        this._finish([winner], 'show', true, reveals);
        this._changed();
        return;
      }
      case 'sideshow': {
        if (activeCount < 3) fail('Side-show needs 3 or more players in the hand');
        const target = this._prevActive(seat);
        if (!p.seen || !h.players[target].seen) fail('Side-show needs both players to have seen their cards');
        if (chips < chaal) fail('Not enough chips');
        this._bet(seat, chaal, 'sideshow');
        this.seats[seat].missed = 0;
        this._noteActed(seat);
        if (this._checkPotLimit()) { // the bet itself hit the pot limit: showdown instead of a side-show
          this._changed();
          return;
        }
        this._clearTurnTimer();
        const endsAt = this.clock.now() + this.timing.sideshow;
        h.sideshow = { from: seat, to: target, endsAt };
        h.seq += 1;
        h.sideshowTimer = this.clock.setTimeout(() => {
          if (this.hand === h && h.sideshow) {
            this._resolveSideshow(false, 'timeout');
            this._changed();
          }
        }, this.timing.sideshow);
        this._emit({ type: 'sideshowRequest', from: seat, to: target });
        this._changed();
        return;
      }
      default:
        fail('Unknown action');
    }

    this.seats[seat].missed = 0;
    if (type !== 'pack') this._noteActed(seat);
    if (this._checkLastStanding() || this._checkPotLimit()) {
      this._changed();
      return;
    }
    this._advanceTurn(seat);
    this._changed();
  }

  _resolveSideshow(accepted, outcome) {
    const h = this.hand;
    const { from, to } = h.sideshow;
    if (h.sideshowTimer) this.clock.clearTimeout(h.sideshowTimer);
    h.sideshowTimer = null;
    h.sideshow = null;
    let loser = null;
    if (accepted) {
      const fromUser = h.players[from].userId;
      const toUser = h.players[to].userId;
      (h.privateReveals[fromUser] ??= {})[to] = h.players[to].cards;
      (h.privateReveals[toUser] ??= {})[from] = h.players[from].cards;
      loser = this._mode().compare(h.players[from].cards, h.players[to].cards, this._ctx()) > 0 ? to : from; // tie → requester
      this._emit({ type: 'sideshowResult', from, to, outcome, loser });
      this._pack(loser, 'sideshow');
    } else {
      this._emit({ type: 'sideshowResult', from, to, outcome, loser: null });
    }
    if (outcome === 'cancelled') return;
    if (this._checkLastStanding() || this._checkPotLimit()) return;
    h.turn = from;
    this._advanceTurn(from);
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

  // ---------- spectator side-bets ----------
  // People watching (not seated) back one player in the hand. All side-bets on a hand form one pool;
  // those who backed the winner share it in proportion to their bets, so chips are never created.
  // Nobody backed the winner: every bet is returned. Bets are open in the first round only: until
  // every player has made a move or someone packs, so later bets can't follow the play.

  placeSideBet(userId, name, balance, target, amount) {
    if (this.phase !== 'playing') fail('No hand in progress');
    const h = this.hand;
    if (this.seatOf(userId) !== null) fail('Only people watching can place side-bets');
    if (!h.betsOpen) fail('Side-bets are closed for this hand');
    if (h.sideBets[userId]) fail('You already have a side-bet on this hand');
    const t = Number(target);
    if (!Number.isInteger(t) || !h.players[t] || h.players[t].packed) fail('That player is not in the hand');
    const n = Number(amount);
    if (!Number.isInteger(n) || n < h.boot) fail(`A side-bet is at least ${h.boot}`);
    if (n > balance) fail('Not enough chips');
    h.sideBets[userId] = { userId, name, seat: t, amount: n };
    this._emit({ type: 'sideBet', name, seat: t, amount: n, pool: this._sidePool() });
    this._changed();
  }

  _sidePool() {
    return Object.values(this.hand.sideBets).reduce((a, b) => a + b.amount, 0);
  }

  _noteActed(seat) {
    const h = this.hand;
    if (!h.acted.includes(seat)) h.acted.push(seat);
    if (h.acted.length >= h.order.length) this._closeSideBets();
  }

  _closeSideBets() {
    const h = this.hand;
    if (!h.betsOpen) return;
    h.betsOpen = false;
    this._emit({ type: 'sideBetsClosed', pool: this._sidePool() });
  }

  /** Share the side pool among the bets on the winners. Returns per-user deltas (summing to 0) and a summary. */
  _settleSideBets(winnerSeats) {
    const bets = Object.values(this.hand.sideBets);
    if (!bets.length) return { deltas: {}, summary: null };
    const pool = bets.reduce((a, b) => a + b.amount, 0);
    const winning = bets.filter((b) => winnerSeats.includes(b.seat));
    const backed = winning.reduce((a, b) => a + b.amount, 0);
    const payout = new Map();
    if (!backed) {
      for (const b of bets) payout.set(b, b.amount); // nobody backed the winner: all bets returned
    } else {
      let left = pool;
      for (const b of winning) {
        const share = Math.floor((pool * b.amount) / backed);
        payout.set(b, share);
        left -= share;
      }
      for (let k = 0; left > 0; k = (k + 1) % winning.length, left -= 1) payout.set(winning[k], payout.get(winning[k]) + 1);
    }
    const deltas = {};
    const results = bets.map((b) => {
      const got = payout.get(b) ?? 0;
      deltas[b.userId] = got - b.amount;
      return { userId: b.userId, name: b.name, seat: b.seat, seatName: this.seats[b.seat]?.name ?? null, amount: b.amount, payout: got, net: got - b.amount };
    });
    return { deltas, summary: { pool, refunded: !backed, bets: results } };
  }

  // ---------- friendly show ----------
  // A packed player asks a player still in the hand to show them their cards. Only a player who has
  // seen their own cards can be asked: a blind player would be showing cards they haven't looked at.
  // The asked player accepts or denies (no answer in FRIENDLY_MS = deny). Free, and it never pauses the hand or
  // touches the turn. Only the asker gets the cards; the table only hears who asked whom.

  /** Seats a packed player may ask right now: still in, seen, not asked by them yet, not busy with another ask. */
  _friendlyTargets(seat) {
    const h = this.hand;
    if (Object.values(h.friendly).some((r) => r.from === seat)) return []; // one open ask at a time
    return this._active().filter((t) => h.players[t].seen && !h.friendly[t] && !h.friendlyAsked.includes(`${seat}:${t}`));
  }

  friendlyShow(userId, target) {
    if (this.phase !== 'playing') fail('No hand in progress');
    const h = this.hand;
    const seat = this.seatOf(userId);
    const p = seat === null ? null : h.players[seat];
    if (!p) fail('You are not in this hand');
    if (!p.packed) fail('Only a packed player can ask for a friendly show');
    if (this.seats[seat].leaving) fail('You are leaving the table');
    const t = Number(target);
    if (!Number.isInteger(t) || !h.players[t] || h.players[t].packed) fail('That player is not in the hand');
    if (!h.players[t].seen) fail(`${this.seats[t].name} has not seen their cards yet`);
    if (h.friendlyAsked.includes(`${seat}:${t}`)) fail('You already asked that player this hand');
    if (Object.values(h.friendly).some((r) => r.from === seat)) fail('Wait for your first request to be answered');
    if (h.friendly[t]) fail(`${this.seats[t].name} is answering another request — try again in a moment`);
    h.friendlyAsked.push(`${seat}:${t}`);
    const timer = this.clock.setTimeout(() => {
      if (this.hand === h && h.friendly[t]?.timer === timer) {
        this._resolveFriendly(t, false, 'timeout');
        this._changed();
      }
    }, this.timing.friendly);
    h.friendly[t] = { from: seat, endsAt: this.clock.now() + this.timing.friendly, timer };
    this._emit({ type: 'friendlyRequest', from: seat, to: t });
    this._changed();
  }

  friendlyReply(userId, accept) {
    if (this.phase !== 'playing') fail('No hand in progress');
    const seat = this.seatOf(userId);
    if (seat === null || !this.hand.friendly[seat]) fail('No friendly show request for you');
    this.seats[seat].missed = 0;
    this._resolveFriendly(seat, !!accept, accept ? 'accepted' : 'denied');
    this._changed();
  }

  _resolveFriendly(to, accepted, outcome) {
    const h = this.hand;
    const r = h.friendly[to];
    if (!r) return;
    this.clock.clearTimeout(r.timer);
    delete h.friendly[to];
    if (accepted) (h.privateReveals[h.players[r.from].userId] ??= {})[to] = h.players[to].cards;
    h.log.push({ seat: r.from, action: 'friendlyShow', to, outcome });
    this._emit({ type: 'friendlyResult', from: r.from, to, outcome });
  }

  _cancelFriendlyFrom(seat) {
    const h = this.hand;
    for (const [to, r] of Object.entries(h.friendly)) if (r.from === seat) this._resolveFriendly(Number(to), false, 'cancelled');
  }

  _clearFriendly(h) {
    for (const r of Object.values(h.friendly)) this.clock.clearTimeout(r.timer);
    h.friendly = {};
  }

  // ---------- plumbing ----------

  _emit(e) { this.emit('event', e); }

  _changed() { this.emit('change'); }

  destroy() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this._clearTurnTimer();
    if (this.voteTimer) this.clock.clearTimeout(this.voteTimer);
    if (this.hand?.sideshowTimer) this.clock.clearTimeout(this.hand.sideshowTimer);
    if (this.hand) this._clearFriendly(this.hand);
    this.removeAllListeners();
  }
}

export { GameError };
