import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { start, call, until } from './server-helpers.js';

function world() {
  const db = openDb(':memory:');
  const a = db.createUser('Ana', 'h', 's', 1000, true).id;
  const b = db.createUser('Ben', 'h', 's', 1000, false).id;
  const c = db.createUser('Cy', 'h', 's', 1000, false).id;
  /** One hand between a and b: winner takes `amt` from the loser. */
  const hand = (winner, loser, amt, handName = null) => db.applyHandResult({
    pot: 2 * amt, winnerIds: [winner], summary: { handName },
    deltas: { [winner]: amt, [loser]: -amt }, stats: { [winner]: { won: true }, [loser]: { won: false } },
  });
  return { db, a, b, c, hand };
}

test('best hand counts classic hands only', () => {
  const { db, a, b } = world();
  const win = (summary) => db.applyHandResult({
    pot: 20, winnerIds: [a], summary, deltas: { [a]: 10, [b]: -10 }, stats: { [a]: { won: true }, [b]: { won: false } },
  });
  win({ mode: 'muflis', handName: 'Trail' });
  win({ mode: 'joker', handName: 'Trail (wild)' });
  win({ handName: 'Pair' });
  assert.equal(db.userStats(a).bestHand, 'Pair');
});

test('stats: wins, streaks, biggest win, best hand, and chips over time', () => {
  const { db, a, b, hand } = world();
  hand(a, b, 50, 'Pair');
  hand(a, b, 200, 'Trail');
  hand(b, a, 30, 'High Card');
  hand(a, b, 20, null); // everyone else packed: no hand name
  hand(a, b, 10, 'Sequence');
  db.addChips(a, 500, 'admin_add');
  const s = db.userStats(a);
  assert.equal(s.handsPlayed, 5);
  assert.equal(s.handsWon, 4);
  assert.equal(s.biggestWin, 200);
  assert.equal(s.biggestLoss, -30);
  assert.equal(s.bestHand, 'Trail');
  assert.deepEqual(s.streak, { won: true, count: 2 });
  assert.equal(s.longestWinStreak, 2);
  assert.equal(s.netFromHands, 250);
  assert.equal(s.topUps, 500);
  assert.equal(s.startingChips, 1000);
  assert.equal(s.chart.length, 7, 'signup, 5 hands, 1 top-up');
  assert.equal(s.chart.at(-1).chips, db.getUser(a).chips, 'the line ends at the balance');

  const sb = db.userStats(b);
  assert.deepEqual(sb.streak, { won: false, count: 2 });
  assert.equal(sb.bestHand, 'High Card');
  assert.equal(db.userStats(9999), null);
});

test('stats: a long history is thinned to at most 120 points, ending at the balance', () => {
  const { db, a, b, hand } = world();
  for (let i = 0; i < 400; i++) hand(i % 3 ? a : b, i % 3 ? b : a, 5);
  const s = db.userStats(a);
  assert.ok(s.chart.length <= 121 && s.chart.length > 60, `${s.chart.length} points`);
  assert.equal(s.chart.at(-1).chips, db.getUser(a).chips);
});

test('period leaderboard: only hands since the cut-off, with net, wins and best pot', () => {
  const { db, a, b, c, hand } = world();
  const old = hand(a, b, 400);
  db.raw.prepare('UPDATE ledger SET at = 1000 WHERE hand_id = ?').run(old); // an old hand, before the period
  hand(b, a, 30);
  hand(b, a, 70);
  hand(a, b, 10);
  db.applyHandResult({ // a side-bet counts in the net, not as a hand
    pot: 20, winnerIds: [a], summary: {}, deltas: { [a]: 10, [b]: -10 }, stats: { [a]: { won: true }, [b]: { won: false } },
    sideDeltas: { [c]: 25, [b]: -25 },
  });
  const rows = Object.fromEntries(db.leaderboardSince(5000).map((r) => [r.username, r]));
  assert.deepEqual(
    [rows.Ana.net, rows.Ana.handsPlayed, rows.Ana.handsWon, rows.Ana.biggestPot],
    [-100 + 10 + 10, 4, 2, 20],
  );
  assert.deepEqual([rows.Ben.net, rows.Ben.handsPlayed, rows.Ben.handsWon, rows.Ben.biggestPot], [100 - 20 - 25, 4, 2, 140]);
  assert.deepEqual([rows.Cy.net, rows.Cy.handsPlayed, rows.Cy.handsWon], [25, 0, 0]);
  assert.equal(db.leaderboardSince(Date.now() + 60_000).length, 0, 'nobody played in the future');
  assert.equal(db.leaderboardSince(0).find((r) => r.username === 'Ana').handsPlayed, 5);
});

test('stats and period leaderboard over sockets', async () => {
  const { users } = await start();
  const [a] = await users('Ana');
  await until(() => a.me);
  const r = await call(a, 'stats', { userId: a.me.id });
  assert.equal(r.ok, true);
  assert.equal(r.stats.username, 'Ana');
  assert.equal(r.stats.chips, 10000);
  assert.match((await call(a, 'stats', { userId: 424242 })).error, /No such player/);
  assert.equal((await call(a, 'leaderboard', { since: 0 })).ok, true);
  assert.match((await call(a, 'leaderboard', { since: 'yesterday' })).error, /since/);
  assert.equal((await call(a, 'leaderboard', {})).leaderboard.length, 1, 'no period: all-time board as before');
});

test('tips count in the period leaderboard net and in userStats, not as hands', () => {
  const { db, a } = world();
  db.addChips(a, -10, 'tip');
  const row = db.leaderboardSince(0).find((r) => r.username === 'Ana');
  assert.deepEqual([row.net, row.handsPlayed, row.handsWon, row.biggestPot], [-10, 0, 0, 0]);
  db.addChips(a, -10, 'tip');
  assert.equal(db.userStats(a).tips, 20);
  assert.equal(db.userStats(a).netFromHands, 0);
});
