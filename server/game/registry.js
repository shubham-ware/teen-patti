// TableRegistry: every open table, its dealer desk and its row in the database. No sockets.
import { EventEmitter } from 'node:events';
import { Table, realClock, MAX_SEATS } from './table.js';
import { PokerTable, POKER_SEATS } from './poker/table.js';
import { DealerDesk } from './dealers.js';
import { MODES, modeById } from './modes.js';
import { MAIN_TABLE_ID } from '../db.js';

export const BOOTS = [10, 50, 100, 500, 1000];
export const MAX_TABLES = 20; // the main table included
export const IDLE_CLOSE_MS = 600_000;
export const NAME_MAX = 24;
const IDLE_CHECK_MS = 60_000;
const TABLE_KEYS = ['boot', 'chaalLimitX', 'potLimitX', 'turnSeconds'];
const POKER_KEYS = ['bigBlind', 'turnSeconds'];
const GAMES = ['teenpatti', 'poker'];
export const NOT_AT_POKER = 'Not available at a poker table';
const DEALER_KEYS = ['dealerShiftHands', 'dealerLevelTips'];

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));
/** Modes in effect: the table's own list ∩ the global one, in the usual order. */
const inEffect = (own, global) => MODES.map((m) => m.id).filter((id) => own.includes(id) && global.includes(id));
const isPoker = (table) => table.game === 'poker';
/** The settings the admin sets per table, by game. */
const keysOf = (table) => (isPoker(table) ? POKER_KEYS : TABLE_KEYS);

export class TableRegistry extends EventEmitter {
  constructor({ db, clock = realClock, timing, random }) {
    super();
    this.db = db;
    this.clock = clock;
    this.timing = timing;
    this.random = random;
    this.handCounter = db.maxHandId(); // hand numbers are shared, so two tables never deal the same one
    this.entries = new Map(); // id -> { table, desk (null: poker), own (enabled modes; [] for poker), createdBy, idleSince, closing, closed }
    for (const row of db.listTables()) this._load(row);
    this.idleTimer = null;
    this._armIdleCheck();
  }

  // ---------- lookups ----------

  get(id) { return this.entries.get(id)?.table ?? null; }

  name(id) { return this.entries.get(id)?.table.name ?? null; }

  /** The open table with this id; throws `That table has closed` when there is none. */
  mustGet(id) { return this._entry(id).table; }

  /** The table's own mode list, before the global list limits it. */
  ownModes(id) { return [...this._entry(id).own]; }

  ids() { return [...this.entries.keys()]; }
  /** A private table's invite code and creator; null for a public or missing table. */
  privacyOf(id) {
    const e = this.entries.get(id);
    return e?.invite ? { invite: e.invite, createdBy: e.createdBy } : null;
  }

  list() {
    return [...this.entries.values()].map(({ table, createdBy, invite }) => {
      const row = {
        id: table.id, name: table.name, seated: table.seats.filter((s) => s && !s.leaving).length, createdBy, main: table.id === MAIN_TABLE_ID, private: !!invite,
      };
      if (isPoker(table)) {
        const { bigBlind } = table.settings;
        return { ...row, game: 'poker', modeId: 'holdem', modeName: "Hold'em", maxSeats: POKER_SEATS, smallBlind: Math.floor(bigBlind / 2), bigBlind };
      }
      return { ...row, game: 'teenpatti', modeId: table.modeId, modeName: modeById(table.modeId).name, maxSeats: MAX_SEATS, boot: table.settings.boot };
    });
  }

  /**
   * The owner dashboard's floor: every open table with what is happening at it (never cards).
   * Main table first, then the busiest. closesInMs: when an idle created table will close by itself.
   */
  floor(now) {
    const rows = this.list().map((row) => {
      const e = this.entries.get(row.id);
      const { table } = e;
      return {
        ...row,
        phase: table.phase,
        handNumber: table.dealtHere ? table.handNumber : 0,
        pot: table.currentPot(),
        paused: table.paused ?? null,
        closesInMs: row.main || e.idleSince == null ? null : Math.max(0, e.idleSince + IDLE_CLOSE_MS - now),
        players: table.seats.filter((st) => st && !st.leaving).map((st) => ({ userId: st.userId, name: st.name })),
      };
    });
    return rows.sort((a, b) => (b.main - a.main) || (b.seated - a.seated) || (a.id - b.id));
  }

  /** The table where the user has a seat they are not leaving. */
  seatedTableOf(userId) {
    for (const { table } of this.entries.values()) {
      const idx = table.seatOf(userId);
      if (idx !== null && !table.seats[idx].leaving) return table;
    }
    return null;
  }

  tableIdOf(table) {
    for (const [id, e] of this.entries) if (e.table === table) return id;
    return null;
  }

  /** The table whose live hand has a side-bet by the user. */
  sideBetTableOf(userId) {
    for (const { table } of this.entries.values()) {
      if (!isPoker(table) && table.phase === 'playing' && table.hand?.sideBets[userId]) return table;
    }
    return null;
  }

  // ---------- create / close ----------

  /** `boot` is the big blind for poker; poker has no modes, so `modeId` is ignored there. */
  /** invite: a private table's code (null: public). maxOwn: how many open tables the creator may have (VIPs: 2). */
  create({ game = 'teenpatti', name, modeId = 'classic', boot = 10, createdBy, invite = null, maxOwn = 1 }) {
    if (!GAMES.includes(game)) throw new Error('Unknown game');
    const poker = game === 'poker';
    const n = typeof name === 'string' ? name.trim() : '';
    if (n.length < 1 || n.length > NAME_MAX) throw new Error(`Table name must be 1–${NAME_MAX} characters`);
    if (!BOOTS.includes(boot)) throw new Error(`Pick a ${poker ? 'big blind' : 'boot'} of 10, 50, 100, 500 or 1000`);
    const global = this.db.getEnabledModes();
    if (!poker && !global.includes(modeId)) throw new Error('That mode is not available');
    if (createdBy != null) {
      const mine = [...this.entries.values()].filter((e) => e.createdBy === createdBy);
      if (mine.length >= maxOwn) {
        throw new Error(maxOwn === 1 ? `You already have a table open: ${mine[0].table.name}` : `You already have ${mine.length} tables open`);
      }
    }
    if (this.entries.size >= MAX_TABLES) throw new Error('There are too many tables open — join one of them');
    const defaults = this.db.getSettings();
    const row = this.db.createTable(poker ? {
      game,
      name: n,
      createdBy: createdBy ?? null,
      settings: { bigBlind: boot, turnSeconds: defaults.turnSeconds },
      modeId: 'holdem',
      enabledModes: [],
      invite,
    } : {
      game,
      name: n,
      createdBy: createdBy ?? null,
      settings: { ...pick(defaults, TABLE_KEYS), boot },
      modeId,
      enabledModes: global, // a new table starts with the whole global list
      invite,
    });
    this._load(row);
    this.emit('created', row.id);
    this.emit('changed');
    return row.id;
  }

  /** Admin close: no new hand; once none is in play (and its result has shown), everyone stands and the table closes. */
  requestClose(id) {
    if (id === MAIN_TABLE_ID) throw new Error("The main table can't be closed");
    const e = this._entry(id);
    e.closing = true;
    // A failed save keeps its pause, so the admin's Resume can still save the hand; the close follows the Resume.
    if (e.table.paused === 'saveFailed') return;
    e.table.setPaused('closing'); // its change runs _maybeClose
    this._maybeClose(id);
  }

  // ---------- admin changes ----------

  setGlobalModes(ids) {
    this.db.setEnabledModes(ids);
    const global = this.db.getEnabledModes();
    for (const { table, own } of this.entries.values()) if (!isPoker(table)) table.setEnabledModes(inEffect(own, global));
  }

  setTableModes(id, ids) {
    const e = this._entry(id);
    if (isPoker(e.table)) throw new Error(NOT_AT_POKER);
    e.own = inEffect(['classic', ...ids], MODES.map((m) => m.id));
    this.db.updateTable(id, { enabledModes: e.own });
    e.table.setEnabledModes(inEffect(e.own, this.db.getEnabledModes()));
  }

  setRoster(roster) {
    for (const { table, desk } of this.entries.values()) desk?.setRoster(roster, { handInPlay: table.handInPlay() });
  }

  updateDealerSettings(partial) {
    const s = pick(partial, DEALER_KEYS);
    for (const { table } of this.entries.values()) if (!isPoker(table)) table.updateSettings(s);
  }

  updateTableSettings(id, partial) {
    const { table } = this._entry(id);
    const keys = keysOf(table);
    table.updateSettings(pick(partial, keys));
    this.db.updateTable(id, { settings: pick(table.settings, keys) });
  }

  destroy() {
    if (this.idleTimer) this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const { table, desk } of this.entries.values()) {
      table.destroy();
      desk?.removeAllListeners();
    }
    this.entries.clear();
    this.removeAllListeners();
  }

  // ---------- plumbing ----------

  _entry(id) {
    const e = this.entries.get(id);
    if (!e) throw new Error('That table has closed');
    return e;
  }

  _load(row) {
    if (row.game === 'poker') return this._loadPoker(row);
    const { id } = row;
    const global = this.db.getSettings();
    const settings = { ...pick(global, TABLE_KEYS), ...pick(row.settings, TABLE_KEYS), ...pick(global, DEALER_KEYS) };
    const desk = new DealerDesk({
      roster: this.db.listDealers(), state: row.dealerShift, settings: global, now: () => this.clock.now(), random: this.random,
    });
    const table = new Table({
      desk,
      settings,
      clock: this.clock,
      timing: this.timing,
      handNumber: this.handCounter,
      nextHandNumber: () => ++this.handCounter,
      modeId: row.modeId,
      enabledModes: inEffect(row.enabledModes, this.db.getEnabledModes()),
    });
    const e = this._add(row, table, desk, row.enabledModes);
    desk.on('state', () => this._save(id, { dealerShift: desk.snapshot() }, 'the dealer shift'));
    table.on('modeId', (modeId) => this._save(id, { modeId }, 'the table mode'));
    this._wire(e);
  }

  /** A poker table: no dealer desk and no modes; settings from its row, else the defaults. */
  _loadPoker(row) {
    const settings = { bigBlind: 10, turnSeconds: this.db.getSettings().turnSeconds, ...pick(row.settings, POKER_KEYS) };
    const table = new PokerTable({
      settings,
      clock: this.clock,
      timing: this.timing,
      handNumber: this.handCounter,
      nextHandNumber: () => ++this.handCounter,
    });
    this._wire(this._add(row, table, null, []));
  }

  _add(row, table, desk, own) {
    table.id = row.id;
    table.name = row.name;
    // idleSince: when the table was last left with nobody playing at it (null: in use). See _trackIdle.
    const e = { table, desk, own, createdBy: row.createdBy, invite: row.invite ?? null, idleSince: this.clock.now(), closing: false, closed: false };
    this.entries.set(row.id, e);
    return e;
  }

  /** Re-emit the table's events with its id; track idleness and a requested close. */
  _wire(e) {
    const { table } = e;
    const { id } = table;
    table.on('event', (ev) => this.emit('table:event', id, ev));
    table.on('handEnd', (r) => this.emit('table:handEnd', id, r));
    table.on('change', () => {
      if (e.closed) return;
      this._trackIdle(e); // a seat's connected or sitting-out flag changing comes here too
      this.emit('table:change', id);
      this.emit('changed');
      this._maybeClose(id);
    });
  }

  _save(id, fields, what) {
    try {
      this.db.updateTable(id, fields);
    } catch (err) {
      console.error(`could not save ${what} of table ${id}`, err);
    }
  }

  /** Idle: no hand in play, and no seat whose player is both connected and not sitting out. */
  _trackIdle(e) {
    const { table } = e;
    const idle = !table.handInPlay() && !table.seats.some((s) => s && s.connected && !s.sittingOut);
    if (!idle) e.idleSince = null;
    else if (e.idleSince === null) e.idleSince = this.clock.now();
  }

  _maybeClose(id) {
    const e = this.entries.get(id);
    if (!e?.closing || e.closed) return;
    // The hand plays out and its result shows; a failed save waits for the admin's Resume.
    if (e.table.phase === 'playing' || e.table.phase === 'result' || e.table.paused === 'saveFailed') return;
    this._close(id);
  }

  _close(id) {
    const e = this.entries.get(id);
    e.closed = true;
    for (const userId of e.table.seatedUserIds()) e.table.stand(userId); // each gets their session summary
    this.entries.delete(id);
    e.table.destroy();
    e.desk?.removeAllListeners();
    try {
      this.db.closeTable(id);
    } catch (err) {
      console.error(`could not save table ${id} as closed`, err);
    }
    this.emit('closed', id);
    this.emit('changed');
  }

  _armIdleCheck() {
    this.idleTimer = this.clock.setTimeout(() => {
      try {
        const now = this.clock.now();
        for (const [id, e] of [...this.entries]) {
          if (id === MAIN_TABLE_ID || e.idleSince === null || e.table.paused === 'saveFailed') continue;
          if (now - e.idleSince < IDLE_CLOSE_MS) continue;
          try {
            this._close(id); // stands everyone (between hands: their chips are saved) and ends their sessions
          } catch (err) {
            console.error(`[teen-patti] closing idle table ${id} failed`, err); // a listener threw; the table is closed
          }
        }
      } finally {
        this._armIdleCheck();
      }
    }, IDLE_CHECK_MS);
  }
}
