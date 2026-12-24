import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { CATALOG, DEFAULT_LOOK, PACK_REACTIONS, VIP, itemOf } from '../server/shop/catalog.js';

const T0 = 1_800_000_000_000;
function world() {
  const clock = { t: T0 };
  const db = openDb(':memory:', { now: () => clock.t });
  let n = 0;
  const user = (name) => db.createGoogleUser(name, `s${++n}`, `${name}@x.co`, 10000, false);
  return { db, clock, user };
}
/** A paid purchase of `item` for `u`, as the webhook would record it. */
function buy(db, u, item, ref = `plink_${item}_${u.id}`) {
  const id = db.createPayment({ userId: u.id, kind: 'item', item, amount: CATALOG[item].price });
  db.setPaymentRef(id, ref);
  const r = db.markPaid(ref, `pay_${ref}`);
  if (r.fresh) db.grant(u.id, item, 'purchase', id);
  return r;
}

test('catalog: prices in paise, kinds, defaults stay free', () => {
  assert.equal(CATALOG['cardBack:royal'].price, 4900);
  assert.equal(CATALOG['avatar:lion'].kind, 'avatar');
  assert.deepEqual(DEFAULT_LOOK, { cardBack: 'classic', felt: 'green', avatar: null });
  assert.deepEqual(PACK_REACTIONS, ['🎉', '😎', '🙏', '💸']);
  assert.equal(VIP.price, 14900);
  assert.equal(VIP.graceMs, 3 * 24 * 60 * 60_000);
  assert.equal(itemOf('felt', 'burgundy'), 'felt:burgundy');
  assert.ok(Object.values(CATALOG).every((i) => Number.isInteger(i.price) && i.price > 0));
});

test('markPaid twice: the second is not fresh and there is one entitlement', () => {
  const { db, user } = world();
  const a = user('Ana');
  assert.equal(buy(db, a, 'cardBack:royal').fresh, true);
  const again = db.markPaid('plink_cardBack:royal_' + a.id, 'pay_x');
  assert.equal(again.fresh, false);
  assert.deepEqual(db.owned(a.id), ['cardBack:royal']);
  assert.equal(db.markPaid('plink_nope', 'pay_y'), null, 'unknown reference');
});

test('equip and refund: a refund revokes the item and resets that look slot', () => {
  const { db, user } = world();
  const a = user('Ana');
  buy(db, a, 'felt:burgundy');
  buy(db, a, 'avatar:lion');
  db.setLook(a.id, { ...DEFAULT_LOOK, felt: 'burgundy', avatar: 'lion' });
  const p = db.markRefunded('pay_plink_felt:burgundy_' + a.id);
  assert.equal(p.status, 'refunded');
  assert.deepEqual(db.owned(a.id), ['avatar:lion']);
  assert.deepEqual(db.getLook(a.id), { cardBack: 'classic', felt: 'green', avatar: 'lion' });
  assert.equal(db.markRefunded('pay_unknown'), null);
});

test('grant is refused for a deleted account; revoke then grant again works', () => {
  const { db, user } = world();
  const a = user('Ana');
  const b = user('Ben');
  db.deleteAccount(b.id);
  assert.equal(db.grant(b.id, 'cardBack:royal', 'gift'), false);
  assert.deepEqual(db.owned(b.id), []);
  assert.equal(db.grant(a.id, 'cardBack:royal', 'gift'), true);
  assert.equal(db.grant(a.id, 'cardBack:royal', 'gift'), false, 'already owned');
  db.revoke(a.id, 'cardBack:royal');
  assert.deepEqual(db.owned(a.id), []);
  assert.equal(db.grant(a.id, 'cardBack:royal', 'gift'), true);
});

test('seenEvent dedupes webhook deliveries', () => {
  const { db } = world();
  assert.equal(db.seenEvent('evt_1'), false);
  assert.equal(db.seenEvent('evt_1'), true);
  assert.equal(db.seenEvent('evt_2'), false);
});

test('VIP: setVip and vipUntil', () => {
  const { db, user } = world();
  const a = user('Ana');
  assert.equal(db.vipUntil(a.id), null);
  db.setVip(a.id, T0 + 1000, 'sub_1');
  assert.equal(db.vipUntil(a.id), T0 + 1000);
  assert.equal(db.getUserByVipSub('sub_1').id, a.id);
});

test('revenue and recent payments count only paid, not refunded', () => {
  const { db, user } = world();
  const a = user('Ana');
  buy(db, a, 'cardBack:royal');
  buy(db, a, 'avatar:lion');
  db.createPayment({ userId: a.id, kind: 'item', item: 'felt:purple', amount: 4900 }); // never paid
  db.markRefunded('pay_plink_avatar:lion_' + a.id);
  assert.equal(db.revenueSince(T0 - 1), 4900);
  const recent = db.recentPayments(10);
  assert.equal(recent.length, 3);
  assert.deepEqual(Object.keys(recent[0]).sort(), ['amount', 'createdAt', 'id', 'item', 'kind', 'paidAt', 'status', 'userId', 'username']);
});

test('invariant: nothing paid changes chips or the chip ledger', () => {
  const { db, user } = world();
  const a = user('Ana');
  const b = user('Ben');
  const chips = () => [db.getUser(a.id).chips, db.getUser(b.id).chips];
  const ledgerRows = () => db.raw.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  const before = { chips: chips(), rows: ledgerRows() };
  buy(db, a, 'cardBack:royal');
  db.grant(b.id, 'felt:purple', 'gift');
  db.setLook(a.id, { ...DEFAULT_LOOK, cardBack: 'royal' });
  db.markRefunded('pay_plink_cardBack:royal_' + a.id);
  db.setVip(b.id, T0 + 1e9, 'sub_9');
  db.revoke(b.id, 'felt:purple');
  assert.deepEqual({ chips: chips(), rows: ledgerRows() }, before);
});

test('a refund that arrives before its payment: the late payment is marked refunded and grants nothing', () => {
  const { db, user } = world();
  const a = user('Ana');
  const id = db.createPayment({ userId: a.id, kind: 'item', item: 'cardBack:gold', amount: 4900 });
  db.setPaymentRef(id, 'plink_early');
  assert.equal(db.markRefunded('pay_early'), null);
  const r = db.markPaid('plink_early', 'pay_early');
  assert.equal(r.fresh, false);
  assert.equal(r.payment.status, 'refunded');
  assert.equal(db.revenueSince(0), 0);
});

test('atomically: nested work commits or rolls back as one', () => {
  const { db } = world();
  assert.throws(() => db.atomically(() => {
    db.seenEvent('evt_a');
    db.atomically(() => db.seenEvent('evt_b'));
    throw new Error('boom');
  }), /boom/);
  assert.equal(db.seenEvent('evt_a'), false, 'rolled back with the outer work');
  assert.equal(db.seenEvent('evt_b'), false);
});
