import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createWatchlist, findChipFlows, findNewAccountDumps, createBurstCounter, MAX_LISTED, FIRE_TTL_MS } from '../server/dashboard/alerts.js';

const H = 60 * 60_000;
const T0 = 1_800_000_000_000;

function world(at = T0) {
  const clock = { t: at };
  const db = openDb(':memory:', { now: () => clock.t });
  let n = 0;
  const user = (name, chips = 10000) => db.createGoogleUser(name, `sub-${++n}`, `${name}@x.co`, chips, false);
  /** One hand: each loser pays the given amount; winners split the pot by `shares`. */
  const hand = (winners, losers) => {
    const deltas = {};
    for (const [u, amt] of losers) deltas[u.id] = -amt;
    for (const [u, amt] of winners) deltas[u.id] = amt;
    return db.applyHandResult({ pot: 1, winnerIds: winners.map(([u]) => u.id), summary: {}, deltas, stats: {} });
  };
  return { db, clock, user, hand };
}

test('upsert dedupes by kind and subject, and updates the text', () => {
  const w = createWatchlist({ now: () => T0 });
  w.upsert({ kind: 'chipFlow', subject: '1-2', text: 'a' });
  w.upsert({ kind: 'chipFlow', subject: '1-2', text: 'b', userIds: [1, 2], users: [{ id: 1, name: 'Ana' }, { id: 2, name: 'Ben' }] });
  assert.deepEqual(w.list().map((a) => [a.id, a.text]), [['chipFlow:1-2', 'b']]);
  assert.deepEqual(w.list()[0].users, [{ id: 1, name: 'Ana' }, { id: 2, name: 'Ben' }], 'names ride along for the Ban buttons');
});

test('dismiss hides until cleared; growing while dismissed stays hidden; re-firing after a clear shows again', () => {
  const w = createWatchlist({ now: () => T0 });
  w.upsert({ kind: 'chipFlow', subject: 'x', text: '41k' });
  w.dismiss('chipFlow:x');
  assert.equal(w.list().length, 0);
  w.upsert({ kind: 'chipFlow', subject: 'x', text: '60k' });
  assert.equal(w.list().length, 0);
  w.clear('chipFlow', 'x');
  w.upsert({ kind: 'chipFlow', subject: 'x', text: '70k' });
  assert.equal(w.list()[0].text, '70k');
});

test('ttl alerts expire after an hour; the list caps at 20 newest first', () => {
  let t = T0;
  const w = createWatchlist({ now: () => t });
  w.upsert({ kind: 'bigWin', subject: 'h1', text: 'big', ttlMs: FIRE_TTL_MS });
  for (let i = 0; i < 25; i++) { t += 1; w.upsert({ kind: 'unsaved', subject: String(i), text: `u${i}` }); }
  assert.equal(w.list().length, MAX_LISTED);
  assert.equal(w.list()[0].text, 'u24');
  t = T0 + FIRE_TTL_MS + 1;
  assert.ok(!w.list().some((a) => a.kind === 'bigWin'));
});

test('replaceKind clears alerts no longer true; dropUser removes alerts naming that user', () => {
  const w = createWatchlist({ now: () => T0 });
  w.replaceKind('chipFlow', [{ subject: 'a', text: 'A', userIds: [1, 2] }, { subject: 'b', text: 'B', userIds: [3, 4] }]);
  w.replaceKind('chipFlow', [{ subject: 'b', text: 'B2', userIds: [3, 4] }]);
  assert.deepEqual(w.list().map((a) => a.text), ['B2']);
  w.upsert({ kind: 'newAccountDump', subject: '5', text: 'dump', userIds: [5] });
  w.dropUser(5);
  assert.deepEqual(w.list().map((a) => a.text), ['B2']);
  w.dropUser(3);
  assert.deepEqual(w.list(), [], 'one of two named users banned: the owner has acted');
});

test('chip flow fires at 5 hands and 20,000, not at 4 hands or 19,999', () => {
  const { db, user, hand } = world();
  const a = user('Ana');
  const b = user('Ben');
  for (let i = 0; i < 4; i++) hand([[b, 5000]], [[a, 5000]]);
  assert.deepEqual(findChipFlows(db, T0), [], '4 hands');
  hand([[b, 1]], [[a, 1]]);
  assert.deepEqual(findChipFlows(db, T0).map((f) => [f.loserName, f.winnerName, f.hands, f.amount]), [['Ana', 'Ben', 5, 20001]]);
  const { db: db2, user: u2, hand: h2 } = world();
  const c = u2('Cy');
  const d = u2('Di');
  for (let i = 0; i < 5; i++) h2([[d, i === 0 ? 3999 : 4000]], [[c, i === 0 ? 3999 : 4000]]);
  assert.deepEqual(findChipFlows(db2, T0), [], '19,999');
});

test('chip flow only looks at the last 24 hours', () => {
  const { db, clock, user, hand } = world(T0 - 25 * H);
  const a = user('Ana');
  const b = user('Ben');
  for (let i = 0; i < 5; i++) hand([[b, 5000]], [[a, 5000]]);
  clock.t = T0;
  assert.deepEqual(findChipFlows(db, T0), []);
});

test('chip flow splits a loss between two winners by their share', () => {
  const { db, user, hand } = world();
  const a = user('Ana', 1_000_000);
  const b = user('Ben');
  const c = user('Cy');
  for (let i = 0; i < 5; i++) hand([[b, 6000], [c, 4000]], [[a, 10000]]);
  const flows = findChipFlows(db, T0).map((f) => [f.winnerName, f.amount]).sort();
  assert.deepEqual(flows, [['Ben', 30000], ['Cy', 20000]]);
});

test('new account dump: a fresh account that lost 9,500 of 10,000 mostly to one player; not a 3-day-old one', () => {
  const { db, clock, user, hand } = world(T0 - 3 * 24 * H);
  const old = user('Old');
  const main = user('Main');
  clock.t = T0 - 2 * H;
  const alt = user('Alt');
  hand([[main, 9000]], [[alt, 9000]]);
  hand([[old, 500]], [[alt, 500]]);
  hand([[main, 9500]], [[old, 9500]]);
  clock.t = T0;
  assert.deepEqual(findNewAccountDumps(db, T0).map((d) => [d.name, d.lost, d.toName]), [['Alt', 9500, 'Main']]);
});

test('burst counter counts the last 10 minutes only', () => {
  let t = T0;
  const b = createBurstCounter({ now: () => t });
  for (let i = 0; i < 3; i++) b.hit();
  t += 11 * 60_000;
  b.hit();
  assert.equal(b.count(), 1);
});

test('a banned party ends chip-flow and new-account alerts, and they do not come back', () => {
  const { db, clock, user, hand } = world(T0 - 2 * H);
  const a = user('Ana');
  const b = user('Ben');
  for (let i = 0; i < 5; i++) hand([[b, 5000]], [[a, 5000]]);
  const alt = user('Alt');
  hand([[b, 9500]], [[alt, 9500]]);
  clock.t = T0;
  assert.equal(findChipFlows(db, T0).length, 1);
  assert.deepEqual(findNewAccountDumps(db, T0).map((d) => d.name).sort(), ['Alt', 'Ana'], 'both fresh accounts went broke to Ben');
  db.setBanned(b.id, true);
  assert.deepEqual(findChipFlows(db, T0), [], 'winner banned');
  assert.deepEqual(findNewAccountDumps(db, T0), [], 'receiver banned');
  const w = createWatchlist({ now: () => T0 });
  w.upsert({ kind: 'chipFlow', subject: 'x', text: 'A → B', userIds: [a.id, b.id] });
  w.dropUser(b.id);
  assert.equal(w.list().length, 0, 'an alert naming the banned player is done');
});
