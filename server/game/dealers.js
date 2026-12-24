// DealerDesk: who deals, shifts, tips and levels. Pure: no IO, no table knowledge.
import { EventEmitter } from 'node:events';

export const TIP_AMOUNTS = [10, 50, 100];
export const TIP_GAP_MS = 3000;
/** Stands in when no uploaded dealer has a level-0 image: the table shows no dealer and takes no tips. */
export const NO_DEALER_TIP = 'There is no dealer at this table';
export const NO_DEALER = { id: 'none', name: '', builtin: true, levels: 0, versions: [] };

const ready = (d) => !!d && d.levels > 0;

const THANKS = [
  (n) => `Thank you, ${n} — good luck!`,
  (n) => `Much appreciated, ${n}!`,
  (n) => `You're too kind, ${n}.`,
  (n) => `Cheers, ${n} — may the cards be kind!`,
];

export class DealerDesk extends EventEmitter {
  constructor({ roster = [], state = null, settings, now = Date.now, random = Math.random } = {}) {
    super();
    this._now = now;
    this._random = random;
    this._settings = { dealerShiftHands: 1, dealerLevelTips: 1, ...settings };
    this._roster = roster.slice();
    this._order = this._roster.map((d) => d.id);
    this._lastTip = new Map();
    this._override = null;
    this._changePending = false;
    this._handsThisShift = 0;
    this._shiftTips = 0;
    this._levelFloor = 0;
    this._current = null;

    if (state) {
      const found = state.currentId === NO_DEALER.id ? NO_DEALER : this._roster.find((d) => d.id === state.currentId);
      this._current = found || NO_DEALER;
      this._handsThisShift = state.handsThisShift || 0;
      this._shiftTips = state.shiftTips || 0;
      this._levelFloor = state.levelFloor || 0;
      this._changePending = !!state.changePending || !found || this._needsChange();
      if (state.nextId != null && state.nextId !== NO_DEALER.id && this._rosterReady(state.nextId)
        && state.nextId !== this.nextDealer.id) this._override = state.nextId;
    } else {
      this._current = this._roster.find(ready) || NO_DEALER;
    }
    this._last = JSON.stringify([this.snapshot(), this.level]);
  }

  get current() { return this._current; }
  get handsThisShift() { return this._handsThisShift; }
  get shiftTips() { return this._shiftTips; }

  get level() {
    if (this._current.id === NO_DEALER.id) return 0;
    // high-water mark: raising dealerLevelTips mid-shift never lowers the level
    const raw = Math.max(this._levelFloor, this._rawLevel());
    return Math.max(0, Math.min(raw, this._current.levels - 1));
  }

  get nextDealer() {
    if (this._override != null) {
      const o = this._roster.find((d) => d.id === this._override);
      if (ready(o)) return o;
    }
    const byId = new Map(this._roster.map((d) => [d.id, d]));
    const i = this._order.indexOf(this._current.id);
    const n = this._order.length;
    for (let k = 1; k <= n; k++) {
      const d = byId.get(this._order[(i + k + n) % n]);
      if (ready(d)) return d;
    }
    return this._roster.find(ready) || NO_DEALER;
  }

  _rawLevel() { return Math.floor(this._shiftTips / Math.max(1, this._settings.dealerLevelTips)); }

  snapshot() {
    return {
      currentId: this._current.id,
      handsThisShift: this._handsThisShift,
      shiftTips: this._shiftTips,
      nextId: this.nextDealer.id,
      changePending: this._changePending,
      levelFloor: this._levelFloor,
    };
  }

  beforeDeal() {
    if (this._changePending || this._handsThisShift >= this._settings.dealerShiftHands) this._change();
    this._handsThisShift += 1;
    this._commit();
  }

  setRoster(roster, { handInPlay = false } = {}) {
    const old = this._order;
    this._roster = roster.slice();
    const cur = this._current;
    const fresh = cur.id === NO_DEALER.id ? NO_DEALER : this._roster.find((d) => d.id === cur.id);
    if (fresh) {
      this._current = fresh; // levels may have shrunk; level getter clamps silently
      this._order = this._roster.map((d) => d.id);
    } else {
      // keep the old order so "next after her" still works while she finishes the hand
      const ids = new Set(this._roster.map((d) => d.id));
      this._order = old.filter((id) => id === cur.id || ids.has(id));
      for (const d of this._roster) if (!this._order.includes(d.id)) this._order.push(d.id);
    }
    if (this._override != null && !this._rosterReady(this._override)) this._override = null;
    if (this._needsChange()) this._changePending = true;
    if (this._changePending && !handInPlay) this._change();
    this._commit();
  }

  updateSettings(settings) {
    this._settings = { ...this._settings, ...settings };
    this._levelFloor = Math.max(this._levelFloor, this._rawLevel());
    this._commit();
  }

  pickNext(id) {
    if (!this._rosterReady(id)) throw new Error('That dealer is not ready');
    this._override = id;
    this._commit();
  }

  changeNow({ handInPlay = false } = {}) {
    this._changePending = true;
    if (!handInPlay) this._change();
    this._commit();
  }

  tipWait(userId) {
    const last = this._lastTip.get(userId);
    if (last === undefined) return 0;
    return Math.max(0, last + TIP_GAP_MS - this._now());
  }

  tip({ userId, name, amount }) {
    if (!TIP_AMOUNTS.includes(amount)) throw new Error('Pick 10, 50 or 100');
    if (this.tipWait(userId) > 0) throw new Error('Wait a moment before tipping again');
    const before = this.level;
    this._lastTip.set(userId, this._now());
    this._shiftTips += amount;
    this._levelFloor = Math.max(this._levelFloor, this._rawLevel());
    const line = THANKS[Math.min(THANKS.length - 1, Math.floor(this._random() * THANKS.length))];
    this.emit('event', { type: 'tip', name, dealerName: this._current.name, amount, text: line(name) });
    if (this.level > before) this.emit('event', { type: 'dealerLevel', dealerName: this._current.name, level: this.level });
    this._commit();
  }

  _rosterReady(id) { return ready(this._roster.find((d) => d.id === id)); }

  _needsChange() {
    if (this._current.id === NO_DEALER.id) return this._roster.some(ready);
    const d = this._roster.find((x) => x.id === this._current.id);
    return !ready(d);
  }

  _change() {
    const next = this.nextDealer;
    const same = next.id === this._current.id;
    this._current = next;
    this._order = this._roster.map((d) => d.id);
    this._handsThisShift = 0;
    this._shiftTips = 0;
    this._levelFloor = 0;
    this._override = null;
    this._changePending = false;
    if (next.id === NO_DEALER.id) return; // nobody takes over: nothing to announce
    this.emit('event', { type: 'dealerShift', dealerName: next.name, sameDealer: same });
  }

  _commit() {
    const s = JSON.stringify([this.snapshot(), this.level]); // level can move with settings
    if (s === this._last) return;
    this._last = s;
    this.emit('state');
  }
}
