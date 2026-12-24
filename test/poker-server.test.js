import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start as startApp, call, until, FAST } from './server-helpers.js';
import { openDb } from '../server/db.js';
import { TableRegistry, IDLE_CLOSE_MS } from '../server/game/registry.js';
import { PokerTable } from '../server/game/poker/table.js';
import { fakeClock } from './helpers.js';
import { stackPokerDeck } from './poker-helpers.js';

const TIMING = { ...FAST, runout: 20 };
const start = (opts = {}) => startApp({ timing: TIMING, ...opts });
const NOT_HERE = 'Not available at a poker table';

/** A poker table nobody created (the test owns it). */
const pokerTable = (app, { name = 'Hold', boot = 10 } = {}) => app.tables.create({ game: 'poker', name, boot, createdBy: null });

/** Open table `tid` on each socket, seat them in seats 0..n-1 and wait for a hand. */
async function seatAndDealAt(tid, socks) {
  for (const s of socks) assert.equal((await call(s, 'table:open', { tableId: tid })).ok, true);
  for (let i = 0; i < socks.length; i++) assert.equal((await call(socks[i], 'sit', { seat: i, tableId: tid })).ok, true);
  await until(() => socks[0].latest?.phase === 'playing');
}

/** The socket whose turn it is (socks[i] sits in seat i). */
const turnSock = (socks, table) => socks[table.hand.turn];
const fold = (socks, table) => call(turnSock(socks, table), 'act', { type: 'fold', seq: table.hand.seq });

test('create a poker table: it is listed with game, blinds and 9 seats', async () => {
  const { app, users } = await start();
  const [a] = await users('Ana');
  const r = await call(a, 'table:create', { game: 'poker', name: 'Hold', boot: 100 });
  assert.equal(r.ok, true, r.error);
  const lobby = await call(a, 'lobby:open', {});
  const row = lobby.tables.find((t) => t.id === r.tableId);
  assert.deepEqual(row, {
    id: r.tableId, name: 'Hold', game: 'poker', modeId: 'holdem', modeName: "Hold'em", seated: 0, maxSeats: 9,
    smallBlind: 50, bigBlind: 100, createdBy: a.me.id, main: false, private: false,
  });
  assert.equal(lobby.tables.find((t) => t.id === 1).game, 'teenpatti');
  assert.ok(app.tables.get(r.tableId) instanceof PokerTable);
  assert.equal((await call(a, 'table:create', { game: 'chess', name: 'X' })).error, 'Unknown game');
});

test('GET /poker/<id> serves the page', async () => {
  const { base } = await start();
  const page = await (await fetch(`${base}/`)).text();
  const r = await fetch(`${base}/poker/2`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.equal(await r.text(), page);
  assert.equal((await fetch(`${base}/poker/x`)).status, 404);
});

test('two players play a poker hand over sockets and the result is saved', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben');
  const tid = pokerTable(app);
  const table = app.tables.get(tid);
  await seatAndDealAt(tid, socks);
  assert.equal(socks[0].latest.game, 'poker');
  // Heads-up the button (seat 0) posts the small blind and acts first.
  const first = turnSock(socks, table);
  assert.equal(first, socks[0]);
  assert.deepEqual(await call(first, 'act', { type: 'raise', amount: 30, seq: table.hand.seq - 1 }), {
    ok: false, error: 'That action is stale — the table moved on',
  });
  assert.equal((await call(first, 'act', { type: 'raise', amount: 30, seq: table.hand.seq })).ok, true);
  assert.equal(table.hand.currentBet, 30, 'the raise amount reached the table');
  assert.equal((await fold(socks, table)).ok, true);
  await until(() => app.db.maxHandId() === 1);
  const [ana, ben] = socks.map((s) => s.me.id);
  assert.equal(app.db.getUser(ana).chips, 10010);
  assert.equal(app.db.getUser(ben).chips, 9990);
  await until(() => socks[0].me.chips === 10010 && socks[1].me.chips === 9990);
  const summary = JSON.parse(app.db.raw.prepare('SELECT summary_json FROM hands').get().summary_json);
  assert.equal(summary.mode, 'poker');
  assert.equal(app.db.raw.prepare('SELECT table_id FROM hands').get().table_id, tid);
});

test('the poker view never carries another player\'s cards', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben');
  const tid = pokerTable(app);
  const table = app.tables.get(tid);
  await seatAndDealAt(tid, socks);
  const [a, b] = socks;
  await until(() => a.latest.me.cards?.length === 2 && b.latest.me.cards?.length === 2);
  assert.equal(a.latest.seats[1].cards, null);
  assert.equal(b.latest.seats[0].cards, null);
  const seenByA = JSON.stringify(a.states);
  for (const card of table.hand.players[1].cards) assert.equal(seenByA.includes(JSON.stringify(card)), false);
  const seenByB = JSON.stringify(b.states);
  for (const card of table.hand.players[0].cards) assert.equal(seenByB.includes(JSON.stringify(card)), false);
});

test('moving from a poker seat to a Teen Patti seat carries the chips', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben');
  const [a, b] = socks;
  const aId = a.me.id;
  const tid = pokerTable(app);
  const poker = app.tables.get(tid);
  await seatAndDealAt(tid, socks);
  // Mid-hand: refused, and the hand is untouched.
  await call(a, 'table:open', { tableId: 1 });
  assert.deepEqual(await call(a, 'sit', { seat: 0 }), { ok: false, error: 'Finish or fold your hand at Hold first' });
  assert.equal(poker.phase, 'playing');
  assert.equal(app.table.seatOf(aId), null);
  assert.equal((await fold(socks, poker)).ok, true);
  assert.equal((await call(b, 'stand', {})).ok, true); // no next hand
  await until(() => app.db.maxHandId() === 1);
  const pokerChips = poker.seats[poker.seatOf(aId)].chips;
  assert.notEqual(pokerChips, 10000);
  assert.equal((await call(a, 'sit', { seat: 0 })).ok, true);
  assert.equal(app.table.seats[0].chips, pokerChips);
  assert.equal(poker.seatOf(aId), null);
  await until(() => a.me.tableId === 1);
  // And back again.
  await call(a, 'table:open', { tableId: tid });
  assert.equal((await call(a, 'sit', { seat: 4 })).ok, true);
  assert.equal(poker.seats[4].chips, pokerChips);
  assert.equal(app.table.seatOf(aId), null);
  await until(() => a.me.tableId === tid && a.me.chips === pokerChips);
});

test('a player still in a hand at a seat they are leaving cannot sit anywhere until it ends', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben');
  const [a, b] = socks;
  const aId = a.me.id;
  const tid = pokerTable(app);
  const poker = app.tables.get(tid);
  // Heads-up, deal order Ben then Ana (the button): Ana gets aces, Ben 2-7.
  poker.deckFn = () => stackPokerDeck({ 0: 'AS AH', 1: '2H 7S' }, [1, 0], 'KC 8D 9H 4S 3D');
  await seatAndDealAt(tid, socks);
  assert.equal(turnSock(socks, poker), a);
  assert.equal((await call(a, 'act', { type: 'raise', amount: 10000, seq: poker.hand.seq })).ok, true); // all-in
  assert.equal((await call(a, 'stand', {})).ok, true); // all-in: still in the hand; the seat frees after it
  assert.equal(poker.inLiveHand(aId), true);
  const refusal = { ok: false, error: 'Your hand at Hold is still being played — sit down once it ends' };
  await call(a, 'table:open', { tableId: 1 });
  assert.deepEqual(await call(a, 'sit', { seat: 0 }), refusal);
  assert.equal(app.table.seatOf(aId), null);
  // Ben calls: both all-in, the board runs out and Ana's aces win.
  assert.equal((await call(b, 'act', { type: 'call', seq: poker.hand.seq })).ok, true);
  await until(() => app.db.maxHandId() === 1);
  assert.equal(app.db.getUser(aId).chips, 20000);
  assert.equal((await call(a, 'sit', { seat: 0 })).ok, true);
  assert.equal(app.table.seats[0].chips, 20000); // the winnings came along
  await until(() => a.me.tableId === 1 && a.me.chips === 20000);
});

test('a folded leaver owed a refund cannot sit anywhere until the hand ends', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben', 'Cy');
  const [a, b] = socks;
  const aId = a.me.id;
  const tid = pokerTable(app);
  const poker = app.tables.get(tid);
  await seatAndDealAt(tid, socks); // button Ana (seat 0), SB Ben, BB Cy: Ana acts first
  assert.equal(turnSock(socks, poker), a);
  assert.equal((await call(a, 'act', { type: 'raise', amount: 5000, seq: poker.hand.seq })).ok, true);
  assert.equal((await call(a, 'stand', {})).ok, true); // not all-in: folded now, but nobody has matched her 5,000 yet
  assert.equal(poker.hand.players[0].folded, true);
  assert.equal(poker.inLiveHand(aId), false);
  await call(a, 'table:open', { tableId: 1 });
  assert.deepEqual(await call(a, 'sit', { seat: 0 }), { ok: false, error: 'Your hand at Hold is still being played — sit down once it ends' });
  assert.equal(app.table.seatOf(aId), null);
  // Ben folds: Cy wins by fold, taking only what each player matched; Ana's unmatched 4,990 goes back to her.
  assert.equal(turnSock(socks, poker), b);
  assert.equal((await fold(socks, poker)).ok, true);
  await until(() => app.db.maxHandId() === 1);
  assert.equal(app.db.getUser(aId).chips, 9990);
  assert.equal((await call(a, 'sit', { seat: 0 })).ok, true);
  assert.equal(app.table.seats[0].chips, 9990); // the refund came along
  await until(() => a.me.tableId === 1 && a.me.chips === 9990);
});

test('Teen Patti actions at a poker table are refused', async () => {
  const { app, users } = await start();
  const [admin, b, c] = await users('Ana', 'Ben', 'Cy'); // Ana registered first: the admin
  const tid = pokerTable(app);
  for (const s of [admin, b, c]) await call(s, 'table:open', { tableId: tid });
  assert.equal((await call(admin, 'sit', { seat: 0 })).ok, true);
  const refused = async (s, ev, payload) => assert.deepEqual(await call(s, ev, payload), { ok: false, error: NOT_HERE }, ev);
  await refused(c, 'sideBet', { seat: 0, amount: 50, tableId: tid });
  await refused(admin, 'react', { emoji: '👍' });
  await refused(admin, 'dealer:tip', { amount: 10 });
  await refused(admin, 'mode:propose', { modeId: 'muflis' });
  await refused(admin, 'mode:vote', { yes: true });
  await refused(admin, 'friendlyShow', { seat: 1 });
  await refused(admin, 'friendlyReply', { accept: true });
  for (const type of ['see', 'chaal', 'show', 'sideshow', 'sideshowReply']) await refused(admin, 'act', { type, seq: 0 });
  assert.deepEqual(await call(admin, 'act', { type: 'dance', seq: 0 }), { ok: false, error: 'No hand in progress' });
  await refused(admin, 'admin:tableModes', { tableId: tid });
  await refused(admin, 'admin:dealers', { tableId: tid });
  await refused(admin, 'admin:dealer', { op: 'changeNow', tableId: tid });
  await refused(admin, 'admin:dealer', { op: 'pickNext', id: 1, tableId: tid });
  // The global roster ops still work whichever table the panel has picked.
  const made = await call(admin, 'admin:dealer', { op: 'create', name: 'Asha', tableId: tid });
  assert.equal(made.ok, true, made.error);
  assert.equal(made.shift, null);
  assert.deepEqual(made.dealers.map((d) => d.name), ['Asha']);
  const list = await call(admin, 'admin:users', { tableId: tid });
  assert.equal(list.ok, true, list.error);
  assert.deepEqual(list.table, { id: tid, game: 'poker', settings: { bigBlind: 10, turnSeconds: 30 }, paused: null });
  // The global modes list is still sent (the panel's "Modes on offer"); none is on for the poker table itself.
  assert.ok(list.modes.length > 0);
  assert.ok(list.modes.some((m) => m.id === 'classic' && m.global === true));
  assert.ok(list.modes.every((m) => typeof m.global === 'boolean' && m.enabled === false));
  // Admin global changes leave the poker table alone.
  assert.equal((await call(admin, 'admin:settings', { dealerShiftHands: 3 })).ok, true);
  assert.equal((await call(admin, 'admin:modes', { enabled: ['muflis'] })).ok, true);
  assert.deepEqual(app.tables.get(tid).settings, { bigBlind: 10, turnSeconds: 30 });
});

test('admin sets blinds and turn time on a poker table; a failed save pauses it until Resume', async (t) => {
  t.mock.method(console, 'error', () => {}); // the failed save is logged; expected here
  const { app, users } = await start();
  const [admin, c, d] = await users('Ana', 'Cy', 'Di');
  const toasts = [];
  admin.on('toast', (m) => toasts.push(m.text));
  const tid = pokerTable(app);
  const poker = app.tables.get(tid);
  const r = await call(admin, 'admin:tableSettings', { tableId: tid, bigBlind: 50, turnSeconds: 20, boot: 500 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.settings, { bigBlind: 50, turnSeconds: 20 });
  assert.deepEqual(app.db.listTables().find((x) => x.id === tid).settings, { bigBlind: 50, turnSeconds: 20 });
  assert.match((await call(admin, 'admin:tableSettings', { tableId: tid, bigBlind: 1 })).error, /bigBlind must be a whole number from 2 to 100000/);
  assert.match((await call(admin, 'admin:tableSettings', { tableId: tid, turnSeconds: 5 })).error, /turnSeconds must be a whole number from 10 to 120/);
  assert.equal((await call(c, 'admin:tableSettings', { tableId: tid, bigBlind: 100 })).error, 'Admins only');
  const lobby = await call(admin, 'lobby:open', {});
  assert.deepEqual(lobby.tables.find((x) => x.id === tid).bigBlind, 50);

  const real = app.db.applyHandResult;
  app.db.applyHandResult = () => { throw new Error('disk full'); };
  await seatAndDealAt(tid, [c, d]);
  assert.equal(poker.hand.bigBlind, 50);
  const hand = poker.handNumber;
  assert.equal((await fold([c, d], poker)).ok, true);
  await until(() => poker.paused === 'saveFailed');
  await until(() => toasts.length);
  assert.equal(toasts[0], `Couldn't save hand #${hand} at Hold: disk full. Fix it, then press Resume in the admin panel.`);
  await new Promise((res) => setTimeout(res, 150)); // past result and countdown: still no new hand
  assert.equal(poker.phase, 'waiting');
  assert.equal(c.latest.paused, 'saveFailed');
  app.db.applyHandResult = real;
  assert.equal((await call(admin, 'admin:resume', { tableId: tid })).ok, true);
  assert.equal(app.db.maxHandId(), hand);
  assert.equal(poker.paused, null);
  await until(() => poker.phase === 'playing'); // dealing again
});

test('away alert for your turn at a poker table', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben');
  for (const s of socks) {
    s.aways = [];
    s.clears = [];
    s.on('away', (m) => s.aways.push(m));
    s.on('away:clear', (m) => s.clears.push(m));
  }
  const tid = pokerTable(app);
  const poker = app.tables.get(tid);
  await seatAndDealAt(tid, socks);
  const turn = turnSock(socks, poker);
  await call(turn, 'lobby:open', {});
  await until(() => turn.aways.length === 1);
  const m = turn.aways[0];
  assert.deepEqual([m.tableId, m.tableName, m.kind], [tid, 'Hold', 'turn']);
  assert.ok(m.endsIn > 0);
  assert.equal((await call(turn, 'act', { type: 'call', seq: poker.hand.seq })).ok, true);
  await until(() => turn.clears.length === 1);
  assert.deepEqual(turn.clears[0], { tableId: tid });
});

test('an idle poker table closes like any created table', () => {
  const db = openDb(':memory:');
  const clock = fakeClock();
  const reg = new TableRegistry({ db, clock });
  try {
    const closed = [];
    reg.on('closed', (id) => closed.push(id));
    const owner = db.createUser('a', 'h', 's', 10000, false).id;
    const id = reg.create({ game: 'poker', name: 'Hold', boot: 50, createdBy: owner });
    reg.get(id).sit(owner, 'a', 10000);
    reg.get(id).setSittingOut(owner, true);
    clock.advance(9 * 60_000);
    assert.ok(reg.get(id));
    clock.advance(IDLE_CLOSE_MS);
    assert.equal(reg.get(id), null);
    assert.deepEqual(closed, [id]);
    assert.equal(db.listTables().some((t) => t.id === id), false);
  } finally {
    reg.destroy();
    db.close();
  }
});

test('drain waits for a poker hand in play', async () => {
  const { app, users } = await start();
  const socks = await users('Ana', 'Ben');
  const tid = pokerTable(app);
  const poker = app.tables.get(tid);
  await seatAndDealAt(tid, socks);
  let settled = false;
  const done = app.drain({ maxMs: 5000 }).then((r) => { settled = true; return r; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, 'still waiting for the poker hand');
  assert.equal(poker.paused, 'restarting');
  assert.equal((await fold(socks, poker)).ok, true);
  assert.deepEqual(await done, { cancelled: false });
  assert.equal(app.db.maxHandId(), 1);
  await new Promise((r) => setTimeout(r, 200)); // past result and countdown: no new hand
  assert.equal(poker.phase, 'waiting');
});
