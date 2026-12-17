import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPots, awardPots } from '../server/game/poker/pots.js';

test('no all-in: one pot', () => {
  assert.deepEqual(buildPots({ 0: 100, 1: 100, 2: 40 }, [0, 1]), [{ amount: 240, eligible: [0, 1] }]);
});
test('a short all-in makes a side pot', () => {
  assert.deepEqual(buildPots({ 0: 50, 1: 200, 2: 200 }, [0, 1, 2], [0]),
    [{ amount: 150, eligible: [0, 1, 2] }, { amount: 300, eligible: [1, 2] }]);
});
test('three all-in levels, a folded player funds the pots they reached', () => {
  assert.deepEqual(buildPots({ 0: 30, 1: 80, 2: 200, 3: 60 }, [0, 1, 2], [0, 1]), [
    { amount: 120, eligible: [0, 1, 2] }, // 30 x 4
    { amount: 130, eligible: [1, 2] },    // 50 + 50 + 30 (seat 3 up to 60)
    { amount: 120, eligible: [2] },       // uncalled: back to seat 2
  ]);
});
test('uncalled bet goes back; split with the odd chip clockwise from the button', () => {
  const pots = [{ amount: 101, eligible: [2, 5] }, { amount: 40, eligible: [5] }];
  const tie = () => 0;
  assert.deepEqual(awardPots(pots, tie, [5, 7, 2]), { 5: 51 + 40, 2: 50 });
});
test('each pot goes to its own best hand', () => {
  const strength = { 0: 3, 1: 1, 2: 2 };
  const cmp = (a, b) => Math.sign(strength[a] - strength[b]);
  const pots = buildPots({ 0: 50, 1: 200, 2: 200 }, [0, 1, 2], [0]);
  assert.deepEqual(awardPots(pots, cmp, [0, 1, 2]), { 0: 150, 2: 300 });
});
test('merges consecutive bands with the same eligible set; drops empty pots', () => {
  // two all-ins at the same level share a band; a zero contribution adds nothing
  assert.deepEqual(buildPots({ 0: 50, 1: 50, 2: 200, 3: 0 }, [0, 1, 2], [0, 1]),
    [{ amount: 150, eligible: [0, 1, 2] }, { amount: 150, eligible: [2] }]);
  // an all-in whose band is covered by nobody else's extra still merges when eligibility matches
  assert.deepEqual(buildPots({ 0: 100, 1: 100 }, [0, 1], [0, 1]), [{ amount: 200, eligible: [0, 1] }]);
});
test('chips nobody live can win go back to whoever put them in, not to the pot below', () => {
  // A folded raise of 5,000 over two all-ins for 100 and 200: the 4,800 above both all-ins is the folder's own.
  assert.deepEqual(buildPots({ 0: 5000, 1: 100, 2: 200 }, [1, 2], [1, 2]), [
    { amount: 300, eligible: [1, 2] },
    { amount: 200, eligible: [2] },        // seat 0's 100 between the all-ins: seat 2 matched it
    { amount: 4800, eligible: [0] },       // back to seat 0
  ]);
  // Two folders above every all-in: each gets back its own chips above it.
  assert.deepEqual(buildPots({ 0: 5000, 1: 100, 2: 200, 3: 1000 }, [1, 2], [1, 2]), [
    { amount: 400, eligible: [1, 2] },
    { amount: 300, eligible: [2] },
    { amount: 4800, eligible: [0] },
    { amount: 800, eligible: [3] },
  ]);
  // A fold win capped at the winner's own contribution: everything above it goes back.
  assert.deepEqual(buildPots({ 0: 5000, 1: 10 }, [1], [1]), [{ amount: 20, eligible: [1] }, { amount: 4990, eligible: [0] }]);
  assert.deepEqual(buildPots({ 0: 5000, 1: 100, 2: 10 }, [1], [1]),
    [{ amount: 210, eligible: [1] }, { amount: 4900, eligible: [0] }]);
});
test('a live player who has not yet put chips in is eligible for every pot', () => {
  assert.deepEqual(buildPots({ 0: 50, 1: 200, 2: 0 }, [0, 1, 2], [0]),
    [{ amount: 100, eligible: [0, 1, 2] }, { amount: 150, eligible: [1, 2] }]);
});

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('awards always add up to what was put in', () => {
  const rnd = mulberry32(20261216);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  for (let i = 0; i < 500; i++) {
    const n = int(2, 9);
    const seats = [...Array(9).keys()].sort(() => rnd() - 0.5).slice(0, n);
    const contributed = {};
    for (const s of seats) contributed[s] = int(0, 1000);
    let live = seats.filter(() => rnd() < 0.7);
    if (!live.length) live = [seats[0]];
    const allIn = live.filter(() => rnd() < 0.4);
    const strength = {};
    for (const s of seats) strength[s] = int(0, 5);
    const cmp = (a, b) => Math.sign(strength[a] - strength[b]);
    const order = [...seats].sort((a, b) => a - b);
    const ctx = `case ${i}: ${JSON.stringify({ contributed, live, allIn })}`;

    const pots = buildPots(contributed, live, allIn);
    const awards = awardPots(pots, cmp, order);
    const total = Object.values(contributed).reduce((a, b) => a + b, 0);
    assert.equal(Object.values(awards).reduce((a, b) => a + b, 0), total, ctx);
    const eligibleAny = new Set(pots.flatMap((p) => p.eligible));
    const topLive = Math.max(...live.map((s) => contributed[s]));
    const everyLiveAllIn = live.every((s) => allIn.includes(s));
    for (const s of Object.keys(awards).map(Number)) {
      assert.ok(eligibleAny.has(s), `${ctx} seat ${s} not eligible`);
      assert.ok(awards[s] > 0, ctx);
      // A folded seat only ever gets its own chips back: those above every live (all-in) player.
      if (!live.includes(s)) assert.equal(awards[s], everyLiveAllIn ? contributed[s] - topLive : -1, `${ctx} seat ${s} not live`);
    }
    // An all-in player wins at most what each other player matched.
    for (const s of allIn) {
      const matched = seats.reduce((a, t) => a + Math.min(contributed[t], contributed[s]), 0);
      assert.ok((awards[s] ?? 0) <= matched, `${ctx} seat ${s} won more than it matched`);
    }
  }
});
