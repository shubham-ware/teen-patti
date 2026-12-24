import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DealerDesk, TIP_AMOUNTS, TIP_GAP_MS, NO_DEALER } from '../server/game/dealers.js';

const A = { id: 1, name: 'A', levels: 3, versions: [0, 1, 2] };
const B = { id: 2, name: 'B', levels: 1, versions: [0] };
const C = { id: 3, name: 'C', levels: 0, versions: [] };
const settings = { dealerShiftHands: 3, dealerLevelTips: 100 };

function make(roster, extra = {}) {
  const clock = { t: 0 };
  const desk = new DealerDesk({ roster, settings, now: () => clock.t, ...extra });
  const events = [];
  desk.on('event', (e) => events.push(e));
  return { desk, clock, events };
}
const deals = (desk, n) => { for (let i = 0; i < n; i++) desk.beforeDeal(); };

test('constants', () => {
  assert.deepEqual(TIP_AMOUNTS, [10, 50, 100]);
  assert.equal(TIP_GAP_MS, 3000);
  assert.deepEqual(NO_DEALER, { id: 'none', name: '', builtin: true, levels: 0, versions: [] });
});

test('nobody deals when no dealer is ready', () => {
  const { desk } = make([C]);
  assert.equal(desk.current.id, 'none');
  assert.equal(desk.level, 0);
  assert.equal(desk.nextDealer.id, 'none');
});

test('shift changes right before the deal after N hands, in roster order, skipping not-ready', () => {
  const { desk, events } = make([A, B, C]);
  deals(desk, 3);
  assert.equal(desk.current.id, 1);
  assert.equal(desk.handsThisShift, 3);
  assert.equal(events.length, 0);
  desk.beforeDeal();
  assert.equal(desk.current.id, 2);
  assert.equal(desk.handsThisShift, 1);
  assert.deepEqual(events.filter((e) => e.type === 'dealerShift'), [{ type: 'dealerShift', dealerName: 'B', sameDealer: false }]);
  deals(desk, 3);
  assert.equal(desk.current.id, 1);
});

test('same dealer still starts a new shift when only one is ready', () => {
  const { desk, events } = make([A, C]);
  deals(desk, 3);
  desk.tip({ userId: 'u', name: 'U', amount: 100 });
  events.length = 0;
  desk.beforeDeal();
  assert.equal(desk.current.id, 1);
  assert.equal(desk.handsThisShift, 1);
  assert.equal(desk.shiftTips, 0);
  assert.deepEqual(events, [{ type: 'dealerShift', dealerName: 'A', sameDealer: true }]);
});

test('tips add up, level = min(floor(tips/100), levels-1), and reset on a new shift', () => {
  const { desk, clock, events } = make([A, B]);
  desk.beforeDeal();
  desk.tip({ userId: 'u1', name: 'Uma', amount: 100 });
  assert.equal(desk.shiftTips, 100);
  assert.equal(desk.level, 1);
  assert.deepEqual(events.filter((e) => e.type === 'dealerLevel'), [{ type: 'dealerLevel', dealerName: 'A', level: 1 }]);
  for (let i = 0; i < 3; i++) { clock.t += TIP_GAP_MS; desk.tip({ userId: 'u1', name: 'Uma', amount: 100 }); }
  assert.equal(desk.shiftTips, 400);
  assert.equal(desk.level, 2);
  assert.equal(events.filter((e) => e.type === 'dealerLevel').length, 2);
  deals(desk, 3); // hands 2,3 then change
  assert.equal(desk.current.id, 2);
  assert.equal(desk.level, 0);
  assert.equal(desk.shiftTips, 0);
});

test('tip event carries a friendly line with the name', () => {
  const { desk, events } = make([A], { random: () => 0 });
  desk.tip({ userId: 'u', name: 'Uma', amount: 10 });
  const e = events.find((x) => x.type === 'tip');
  assert.equal(e.name, 'Uma');
  assert.equal(e.dealerName, 'A');
  assert.equal(e.amount, 10);
  assert.ok(e.text.includes('Uma'));
});

test('Riya has level 0 even with tips', () => {
  const { desk, events } = make([C]);
  desk.tip({ userId: 'u', name: 'Uma', amount: 100 });
  assert.equal(desk.shiftTips, 100);
  assert.equal(desk.level, 0);
  assert.equal(events.filter((e) => e.type === 'tip').length, 1);
  assert.equal(events.filter((e) => e.type === 'dealerLevel').length, 0);
});

test('tip rules: amounts and 3 s gap per player', () => {
  const { desk, clock } = make([A]);
  assert.throws(() => desk.tip({ userId: 'u1', name: 'U1', amount: 20 }), { message: 'Pick 10, 50 or 100' });
  desk.tip({ userId: 'u1', name: 'U1', amount: 10 });
  clock.t = 1000;
  assert.equal(desk.tipWait('u1'), 2000);
  assert.equal(desk.tipWait('u1'), 2000); // pure query
  assert.throws(() => desk.tip({ userId: 'u1', name: 'U1', amount: 10 }), { message: 'Wait a moment before tipping again' });
  desk.tip({ userId: 'u2', name: 'U2', amount: 10 });
  clock.t = 3000;
  assert.equal(desk.tipWait('u1'), 0);
  desk.tip({ userId: 'u1', name: 'U1', amount: 10 });
  assert.equal(desk.shiftTips, 30);
});

test('pickNext overrides once; changeNow waits for the hand, or changes at once when idle', () => {
  const { desk } = make([A, B, C]);
  assert.throws(() => desk.pickNext(3), { message: 'That dealer is not ready' });
  assert.throws(() => desk.pickNext(99), { message: 'That dealer is not ready' });
  desk.pickNext(2);
  assert.equal(desk.nextDealer.id, 2);
  desk.changeNow({ handInPlay: true });
  assert.equal(desk.current.id, 1);
  desk.beforeDeal();
  assert.equal(desk.current.id, 2);
  assert.equal(desk.handsThisShift, 1);
  assert.equal(desk.nextDealer.id, 1); // override used up
  desk.changeNow({ handInPlay: false });
  assert.equal(desk.current.id, 1);
  assert.equal(desk.handsThisShift, 0);
  desk.beforeDeal();
  assert.equal(desk.handsThisShift, 1);
  assert.equal(desk.current.id, 1);
});

test('deleting the dealer on shift mid-hand: she finishes the hand, next deal has the next ready dealer, else Riya', () => {
  const { desk } = make([A, B, C]);
  desk.beforeDeal();
  desk.setRoster([B, C], { handInPlay: true });
  assert.equal(desk.current.id, 1);
  assert.equal(desk.nextDealer.id, 2);
  desk.beforeDeal();
  assert.equal(desk.current.id, 2);

  const d2 = make([A, B, C]).desk;
  d2.beforeDeal();
  const shifts = [];
  d2.on('event', (e) => { if (e.type === 'dealerShift') shifts.push(e); });
  d2.setRoster([C], { handInPlay: false });
  assert.equal(d2.current.id, 'none');
  assert.deepEqual(shifts, [], 'no "takes over" banner for nobody');
});

test('the first ready dealer takes over at the next deal', () => {
  const { desk, events } = make([C]);
  desk.beforeDeal();
  desk.setRoster([A, C], { handInPlay: true });
  assert.equal(desk.current.id, 'none');
  desk.beforeDeal();
  assert.equal(desk.current.id, 1);
  assert.equal(desk.handsThisShift, 1);
  assert.equal(events.at(-1).dealerName, 'A');
});

test('deleting her current level image clamps the level', () => {
  const { desk, clock, events } = make([A]);
  for (let i = 0; i < 2; i++) { desk.tip({ userId: 'u', name: 'U', amount: 100 }); clock.t += TIP_GAP_MS; desk.tip({ userId: 'u', name: 'U', amount: 100 }); clock.t += TIP_GAP_MS; }
  assert.equal(desk.level, 2);
  events.length = 0;
  desk.setRoster([{ ...A, levels: 2, versions: [0, 1] }], { handInPlay: true });
  assert.equal(desk.level, 1);
  assert.equal(desk.current.id, 1);
  assert.equal(events.length, 0);
});

test('snapshot round-trips into a new desk', () => {
  const { desk } = make([A, B, C]);
  deals(desk, 2);
  desk.tip({ userId: 'u', name: 'U', amount: 50 });
  desk.pickNext(2);
  const snap = desk.snapshot();
  assert.deepEqual(snap, { currentId: 1, handsThisShift: 2, shiftTips: 50, nextId: 2, changePending: false, levelFloor: 0 });
  const copy = new DealerDesk({ roster: [A, B, C], state: snap, settings });
  assert.equal(copy.current.id, 1);
  assert.equal(copy.handsThisShift, 2);
  assert.equal(copy.shiftTips, 50);
  assert.equal(copy.nextDealer.id, 2);
  assert.deepEqual(copy.snapshot(), snap);
  // unknown current -> change at first deal
  const odd = new DealerDesk({ roster: [A, B], state: { ...snap, currentId: 77 }, settings });
  odd.beforeDeal();
  assert.equal(odd.handsThisShift, 1);
  assert.ok([1, 2].includes(odd.current.id));
  assert.equal(odd.shiftTips, 0);
});

test('changePending persists in snapshot and clears on change', () => {
  const { desk } = make([A, B]);
  desk.changeNow({ handInPlay: true });
  assert.equal(desk.snapshot().changePending, true);
  const copy = new DealerDesk({ roster: [A, B], state: desk.snapshot(), settings });
  copy.beforeDeal();
  assert.equal(copy.current.id, 2);
  assert.equal(copy.snapshot().changePending, false);
});

test('state event fires after changes', () => {
  const { desk } = make([A, B]);
  let n = 0;
  desk.on('state', () => n++);
  desk.beforeDeal();
  desk.tip({ userId: 'u', name: 'U', amount: 10 });
  desk.updateSettings({ dealerShiftHands: 5, dealerLevelTips: 10 });
  assert.equal(n, 3);
  assert.equal(desk.level, 1);
});

test('level never drops within a shift when dealerLevelTips is raised', () => {
  const { desk, events } = make([A, B]);
  desk.updateSettings({ dealerLevelTips: 10 });
  desk.tip({ userId: 'u', name: 'U', amount: 10 });
  assert.equal(desk.level, 1);
  desk.updateSettings({ dealerLevelTips: 100 });
  assert.equal(desk.level, 1);
  assert.equal(events.filter((e) => e.type === 'dealerLevel').length, 1);
  deals(desk, 4); // shift change resets
  assert.equal(desk.level, 0);
  assert.equal(desk.snapshot().levelFloor, 0);
});

test('levelFloor survives a snapshot round-trip', () => {
  const { desk } = make([A, B]);
  desk.updateSettings({ dealerLevelTips: 10 });
  desk.tip({ userId: 'u', name: 'U', amount: 10 });
  desk.updateSettings({ dealerLevelTips: 100 });
  const snap = desk.snapshot();
  assert.equal(snap.levelFloor, 1);
  const copy = new DealerDesk({ roster: [A, B], state: snap, settings });
  assert.equal(copy.level, 1);
  assert.deepEqual(copy.snapshot(), snap);
});

test('roster shrink still clamps a held level floor', () => {
  const { desk } = make([A]);
  desk.updateSettings({ dealerLevelTips: 10 });
  desk.tip({ userId: 'u', name: 'U', amount: 50 });
  assert.equal(desk.level, 2);
  desk.updateSettings({ dealerLevelTips: 1000 });
  desk.setRoster([{ ...A, levels: 2, versions: [0, 1] }], { handInPlay: true });
  assert.equal(desk.level, 1);
});

test('a stale pickNext override is cleared when its dealer is removed', () => {
  const { desk } = make([A, B]);
  desk.pickNext(2);
  desk.setRoster([A], { handInPlay: true });
  desk.setRoster([A, B], { handInPlay: true });
  assert.equal(desk.snapshot().nextId, 2); // natural next, not an override
  desk.beforeDeal();
  desk.setRoster([A, { ...B, id: 5, name: 'D' }, B], { handInPlay: true });
  assert.equal(desk.nextDealer.id, 5); // natural order, no leftover pick of B
});

test('lowering then raising dealerLevelTips does not drop the level', () => {
  const { desk } = make([A]);
  desk.tip({ userId: 'u', name: 'U', amount: 100 });
  desk.updateSettings({ dealerLevelTips: 50 });
  assert.equal(desk.level, 2);
  desk.updateSettings({ dealerLevelTips: 100 });
  assert.equal(desk.level, 2);
});

test('no dealer to no dealer resets the counters silently, no new-shift event', () => {
  const { desk, events } = make([C]);
  deals(desk, 3);
  desk.tip({ userId: 'u', name: 'U', amount: 100 });
  events.length = 0;
  desk.beforeDeal();
  assert.equal(desk.current.id, 'none');
  assert.equal(desk.handsThisShift, 1);
  assert.equal(desk.shiftTips, 0);
  assert.deepEqual(events.filter((e) => e.type === 'dealerShift'), []);
});
