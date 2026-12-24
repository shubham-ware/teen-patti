import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createApp } from '../server/app.js';
import { fakeGoogle, signUp } from './server-helpers.js';
import { buildView } from '../server/game/view.js';
import { setup, sumDeltas } from './helpers.js';

// 4 players, dealer seat 0, so seat 1 acts first. Seat 1 packs, then asks others.
// Only a player who has seen their cards can be asked, so the others see theirs (unless blind: true).
function packedSetup({ blind = false, ...opts } = {}) {
  const s = setup(4, opts);
  s.act(1, 'pack');
  if (!blind) for (const u of ['u0', 'u2', 'u3']) s.table.act(u, { type: 'see' });
  return s;
}

test('friendly show: the packed asker sees the cards; nobody else does; no chips or turn change', () => {
  const { table, events } = packedSetup({ hands: { 3: 'AS AH AD' } });
  const before = { pot: table.hand.pot, seq: table.hand.seq, turn: table.hand.turn, chips: table.seats.map((x) => x?.chips) };

  assert.deepEqual(table.actionsFor('u1').friendly, [2, 3, 0]); // clockwise from the asker
  table.friendlyShow('u1', 3);
  assert.equal(buildView(table, 'u3').me.friendlyPrompt.fromSeat, 1);
  assert.equal(table.actionsFor('u3').friendlyReply, true);
  assert.equal(buildView(table, 'u1').me.friendlyWaiting.toSeat, 3);
  assert.equal(buildView(table, 'u1').seats[3].cards, null, 'nothing shown before the answer');

  table.friendlyReply('u3', true);
  assert.deepEqual(buildView(table, 'u1').seats[3].cards.map((c) => c.r), [14, 14, 14]);
  for (const viewer of ['u0', 'u2', 'u3', null]) {
    if (viewer === 'u3') continue; // their own cards follow the normal seen/blind rule
    assert.equal(buildView(table, viewer).seats[3].cards, null, `hidden from ${viewer}`);
  }
  assert.equal(buildView(table, 'u3').me.cards.length, 3, 'the asked player sees their own cards as before');
  assert.equal(buildView(table, 'u3').me.friendlyPrompt, null);

  assert.deepEqual(
    { pot: table.hand.pot, seq: table.hand.seq, turn: table.hand.turn, chips: table.seats.map((x) => x?.chips) },
    before,
  );
  const evs = events.filter((e) => e.type.startsWith('friendly'));
  assert.deepEqual(evs, [{ type: 'friendlyRequest', from: 1, to: 3 }, { type: 'friendlyResult', from: 1, to: 3, outcome: 'accepted' }]);
  for (const e of evs) assert.equal('cards' in e, false, 'events carry no cards');
});

test('friendly show: deny and timeout reveal nothing; one ask per player per hand', () => {
  const { table, clock } = packedSetup();
  table.friendlyShow('u1', 2);
  table.friendlyReply('u2', false);
  assert.equal(buildView(table, 'u1').seats[2].cards, null);
  assert.throws(() => table.friendlyShow('u1', 2), /already asked/);
  assert.deepEqual(table.actionsFor('u1').friendly, [3, 0]);

  table.friendlyShow('u1', 3);
  clock.advance(15000);
  assert.equal(table.hand.friendly[3], undefined);
  assert.equal(buildView(table, 'u1').seats[3].cards, null);
  assert.equal(table.phase, 'playing', 'the timeout did not touch the hand');
});

test('friendly show: a blind player cannot be asked until they see their cards', () => {
  const { table, events } = packedSetup({ blind: true });
  assert.deepEqual(table.actionsFor('u1').friendly, [], 'nobody has seen yet');
  assert.throws(() => table.friendlyShow('u1', 2), /has not seen their cards/);
  assert.equal(table.hand.friendly[2], undefined);
  assert.equal(events.some((e) => e.type === 'friendlyRequest'), false);

  table.act('u3', { type: 'see' });
  assert.deepEqual(table.actionsFor('u1').friendly, [3], 'only the player who has seen');
  assert.throws(() => table.friendlyShow('u1', 0), /has not seen their cards/);
  table.friendlyShow('u1', 3);
  assert.equal(table.hand.friendly[3].from, 1);
});

test('friendly show: who may ask whom', () => {
  const { table, act } = packedSetup();
  assert.throws(() => table.friendlyShow('u2', 3), /packed player/, 'a player still in cannot ask');
  assert.throws(() => table.friendlyShow('u1', 1), /not in the hand/, 'nor ask themselves');
  assert.throws(() => table.friendlyShow('u1', 9), /not in the hand/);
  assert.throws(() => table.friendlyShow('u1', 'x'), /not in the hand/);
  act(2, 'pack');
  assert.throws(() => table.friendlyShow('u1', 2), /not in the hand/, 'nor a packed player');

  table.friendlyShow('u1', 0);
  assert.throws(() => table.friendlyShow('u1', 3), /first request/, 'one open ask at a time');
  assert.deepEqual(table.actionsFor('u1').friendly, []);
  assert.throws(() => table.friendlyShow('u2', 0), /answering another request/, 'one ask per target at a time');
  assert.throws(() => table.friendlyReply('u3', true), /No friendly show request/);
});

test('friendly show: the asked player packing, the asker leaving, or the hand ending clears the ask', () => {
  const a = packedSetup();
  a.table.friendlyShow('u1', 2);
  a.act(2, 'pack'); // seat 2 is next to act
  assert.equal(a.table.hand.friendly[2], undefined);
  assert.equal(buildView(a.table, 'u1').me.friendlyWaiting, null);
  assert.equal(a.events.find((e) => e.type === 'friendlyResult').outcome, 'cancelled');

  const b = packedSetup();
  b.table.friendlyShow('u1', 3);
  b.table.stand('u1');
  assert.equal(b.table.hand.friendly[3], undefined);
  assert.equal(buildView(b.table, 'u3').me.friendlyPrompt, null);

  const c = setup(3);
  c.act(1, 'pack');
  c.table.act('u0', { type: 'see' });
  c.table.friendlyShow('u1', 0);
  c.act(2, 'pack'); // seat 0 wins: hand over while the ask is open
  assert.equal(c.ends.length, 1);
  assert.equal(sumDeltas(c.ends[0].deltas), 0);
  assert.deepEqual(c.table.hand.friendly, {});
  assert.throws(() => c.table.friendlyReply('u0', true), /No hand/);
  c.clock.advance(20000); // the old timer must not fire into the next hand
  assert.equal(c.ends.length, 1);
});

test('friendly show: accepted reveal stays with the asker through the result, and is logged', () => {
  const { table, act, ends } = setup(3, { hands: { 0: 'KS KH KD' } });
  act(1, 'pack');
  table.act('u0', { type: 'see' });
  table.friendlyShow('u1', 0);
  table.friendlyReply('u0', true);
  act(2, 'pack');
  assert.equal(table.phase, 'result');
  assert.equal(buildView(table, 'u1').seats[0].cards.length, 3);
  assert.equal(buildView(table, 'u2').seats[0].cards, null);
  assert.deepEqual(ends[0].summary.log.find((l) => l.action === 'friendlyShow'), { seat: 1, action: 'friendlyShow', to: 0, outcome: 'accepted' });
});

// ---------- over sockets ----------
const apps = [];
const sockets = [];
after(async () => {
  sockets.forEach((s) => s.close());
  for (const x of apps) await x.close();
});

test('friendly show over sockets: only the asker receives the cards', async () => {
  const app = await createApp({ dbPath: ':memory:', port: 0, host: '127.0.0.1', timing: { countdown: 50, result: 50, sideshow: 500, friendly: 500 }, verifyGoogle: fakeGoogle });
  apps.push(app);
  const base = `http://127.0.0.1:${app.port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const reg = async (name) => (await signUp(app, post, name)).token;
  const sock = (token) => new Promise((resolve, reject) => {
    const s = connect(base, { auth: { token }, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.states = [];
    s.on('state', (st) => { s.latest = st; s.states.push(st); });
    s.on('connect', () => s.emit('table:open', { tableId: 1 }, () => resolve(s))); // watch the main table
    s.on('connect_error', reject);
  });
  const call = (s, ev, payload) => new Promise((resolve) => s.emit(ev, payload, resolve));
  const until = async (fn) => {
    for (let k = 0; k < 200; k++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error('timed out waiting');
  };

  const s = await Promise.all(['P0', 'P1', 'P2', 'Watcher'].map(async (n) => sock(await reg(n))));
  for (let i = 0; i < 3; i++) await call(s[i], 'sit', { seat: i });
  await until(() => s[0].latest?.phase === 'playing');
  const first = s[0].latest.turnSeat;
  const asker = s[first];
  assert.equal((await call(asker, 'act', { type: 'pack', seq: s[0].latest.seq })).ok, true);
  const target = [0, 1, 2].find((i) => i !== first && s[0].latest.seats[i] && !s[0].latest.seats[i].packed);
  assert.match((await call(asker, 'friendlyShow', { seat: target })).error, /has not seen their cards/);
  assert.equal((await call(s[target], 'act', { type: 'see' })).ok, true);
  await until(() => asker.latest.me.actions.friendly?.includes(target));

  assert.equal((await call(asker, 'friendlyShow', { seat: target })).ok, true);
  await until(() => s[target].latest.me.friendlyPrompt);
  const other = [0, 1, 2].find((i) => i !== first && i !== target);
  assert.equal((await call(s[other], 'friendlyReply', { accept: true })).ok, false, 'only the asked player can answer');
  assert.equal((await call(s[target], 'friendlyReply', { accept: true })).ok, true);
  await until(() => asker.latest.seats[target].cards);

  for (const who of [s[other], s[3]]) { // the asked player saw their own cards first, so only these two
    for (const st of who.states) {
      if (st.phase !== 'playing') continue;
      assert.equal(st.seats[target]?.cards ?? null, null, 'never sent to anyone but the asker');
    }
  }
});
