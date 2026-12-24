import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { start, call, until, seatAndDeal } from './server-helpers.js';
import { createRazorpay } from '../server/shop/razorpay.js';

const SECRET = 'whsec_test';
/** A Razorpay client whose API calls are recorded and answered locally; signatures are real. */
function fakeRazorpay() {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const id = url.endsWith('/subscriptions') ? `sub_${++n}` : `plink_${++n}`;
    return { ok: true, status: 200, json: async () => ({ id, short_url: `https://rzp.io/i/${id}` }) };
  };
  return { calls, client: createRazorpay({ keyId: 'k', keySecret: 's', webhookSecret: SECRET, fetchImpl }) };
}
const begin = (opts = {}) => {
  const rp = fakeRazorpay();
  return start({ razorpay: rp.client, vipPlanId: 'plan_vip', publicUrl: 'https://tp.test', ...opts }).then((s) => ({ ...s, rp }));
};
let eventN = 0;
async function hook(base, event, payload, { sig, eventId = `evt_${++eventN}` } = {}) {
  const raw = JSON.stringify({ event, payload });
  const r = await fetch(`${base}/api/razorpay/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-event-id': eventId, 'x-razorpay-signature': sig ?? createHmac('sha256', SECRET).update(raw).digest('hex') },
    body: raw,
  });
  return r.status;
}
const linkPaid = (plinkId, payId) => ['payment_link.paid', { payment_link: { entity: { id: plinkId, status: 'paid' } }, payment: { entity: { id: payId, amount: 4900 } } }];
const chips = (app) => app.db.raw.prepare('SELECT SUM(chips) AS c, (SELECT COUNT(*) FROM ledger) AS l FROM users').get();

test('buy → link; a signed webhook grants the item and pushes me; a replay does nothing', async () => {
  const { app, base, users, rp } = await begin();
  const [, b] = await users('Boss', 'Ana');
  const before = { ...chips(app) };
  const r = await call(b, 'shop:buy', { item: 'cardBack:royal' });
  assert.equal(r.url, 'https://rzp.io/i/plink_1');
  assert.equal(rp.calls[0].body.amount, 4900);
  assert.match(rp.calls[0].body.callback_url, /^https:\/\/tp\.test\/shop\?paid=\d+$/);
  const mes = () => b.meCount;
  b.meCount = 0;
  b.on('me', () => { b.meCount++; });
  assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_1'), { eventId: 'evt_same' }), 200);
  await until(() => mes() >= 1);
  assert.deepEqual((await call(b, 'shop:catalog', {})).owned, ['cardBack:royal']);
  assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_1'), { eventId: 'evt_same' }), 200);
  assert.equal(app.db.raw.prepare('SELECT COUNT(*) AS n FROM entitlements').get().n, 1);
  assert.equal((await call(b, 'shop:buy', { item: 'cardBack:royal' })).error, 'You already have that');
  assert.deepEqual({ ...chips(app) }, before, 'chips and ledger untouched');
});

test('bad signature → 400 and nothing granted; unknown events are acknowledged', async () => {
  const { app, base, users } = await begin();
  const [, b] = await users('Boss', 'Ana');
  await call(b, 'shop:buy', { item: 'avatar:lion' });
  assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_1'), { sig: 'f'.repeat(64) }), 400);
  assert.equal(app.db.owned(b.me.id).length, 0);
  assert.equal(await hook(base, 'order.paid', {}), 200);
});

test('shop off: webhook 404, buy refused, catalog says closed', async () => {
  const { base, users } = await start();
  const [, b] = await users('Boss', 'Ana');
  assert.equal(await hook(base, 'payment_link.paid', {}), 404);
  assert.equal((await call(b, 'shop:buy', { item: 'avatar:lion' })).error, 'The shop is closed');
  assert.equal((await call(b, 'shop:vip', {})).error, 'The shop is closed');
  const c = await call(b, 'shop:catalog', {});
  assert.equal(c.open, false);
  assert.equal(c.vip, false);
});

test('equip only what you own; a refund webhook revokes and unequips', async () => {
  const { app, base, users } = await begin();
  const [, b] = await users('Boss', 'Ana');
  assert.equal((await call(b, 'shop:equip', { kind: 'felt', value: 'purple' })).error, 'You don\'t have that');
  await call(b, 'shop:buy', { item: 'felt:purple' });
  await hook(base, ...linkPaid('plink_1', 'pay_9'));
  assert.equal((await call(b, 'shop:equip', { kind: 'felt', value: 'purple' })).ok, true);
  assert.equal(app.db.getLook(b.me.id).felt, 'purple');
  assert.equal(await hook(base, 'refund.processed', { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_9' } } }), 200);
  assert.equal(app.db.getLook(b.me.id).felt, 'green');
  assert.deepEqual(app.db.owned(b.me.id), []);
  assert.equal((await call(b, 'shop:equip', { kind: 'felt', value: 'green' })).ok, true, 'defaults are always yours');
  assert.equal((await call(b, 'shop:equip', { kind: 'chips', value: 'x' })).error, 'You don\'t have that');
});

test('VIP: link, then subscription webhooks set vip_until with grace and record revenue', async () => {
  const { app, base, users } = await begin();
  const [a, b] = await users('Boss', 'Ana');
  const r = await call(b, 'shop:vip', {});
  assert.equal(r.url, 'https://rzp.io/i/sub_1');
  const end = Math.floor(Date.now() / 1000) + 30 * 86400;
  const sub = { subscription: { entity: { id: 'sub_1', status: 'active', current_end: end, notes: { userId: String(b.me.id) } } } };
  assert.equal(await hook(base, 'subscription.activated', sub), 200);
  assert.equal(app.db.vipUntil(b.me.id), end * 1000 + 3 * 86400_000);
  await hook(base, 'subscription.charged', { ...sub, payment: { entity: { id: 'pay_v1', amount: 14900 } } });
  await hook(base, 'subscription.cancelled', { subscription: { entity: { ...sub.subscription.entity, status: 'cancelled' } } });
  assert.equal(app.db.vipUntil(b.me.id), end * 1000 + 3 * 86400_000, 'paid time runs out by itself');
  assert.equal((await call(b, 'shop:vip', {})).error, 'You are already VIP');
  await call(a, 'admin:dash:watch', {});
  const live = await new Promise((res) => a.once('admin:dash:live', res));
  assert.equal(live.revenueToday, 14900);
});

test('pack reactions need the pack; admin can give, revoke and list payments; non-admins cannot', async () => {
  const { base, users } = await begin();
  const [a, b] = await users('Boss', 'Ana');
  await seatAndDeal([a, b]);
  assert.equal((await call(b, 'react', { emoji: '🎉' })).error, 'Unknown reaction');
  assert.equal((await call(b, 'admin:grant', { userId: b.me.id, item: 'reactions:party' })).error, 'Admins only');
  assert.equal((await call(a, 'admin:grant', { userId: b.me.id, item: 'reactions:party' })).ok, true);
  assert.equal((await call(b, 'react', { emoji: '🎉' })).ok, true);
  assert.equal((await call(a, 'admin:grant', { userId: b.me.id, item: 'nope' })).error, 'Can\'t give that');
  await call(a, 'admin:revoke', { userId: b.me.id, item: 'reactions:party' });
  await new Promise((r) => setTimeout(r, 1100)); // the reaction rate limit
  assert.equal((await call(b, 'react', { emoji: '🎉' })).error, 'Unknown reaction');
  await call(b, 'shop:buy', { item: 'avatar:hat' });
  await hook(base, ...linkPaid('plink_1', 'pay_2'));
  const p = await call(a, 'admin:payments', {});
  assert.deepEqual(p.payments.map((x) => [x.username, x.item, x.status]), [['Ana', 'avatar:hat', 'paid']]);
  assert.equal((await call(b, 'admin:payments', {})).error, 'Admins only');
});

test('a payment for a deleted account is recorded but grants nothing', async () => {
  const { app, base, users } = await begin();
  const [, b] = await users('Boss', 'Ana');
  await call(b, 'shop:buy', { item: 'avatar:hat' });
  const id = b.me.id;
  app.db.deleteAccount(id);
  assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_3')), 200);
  assert.deepEqual(app.db.owned(id), []);
  assert.equal(app.db.recentPayments(1)[0].status, 'paid');
});

test('GET /shop serves the page (Razorpay sends players back there)', async () => {
  const { base } = await start();
  const r = await fetch(`${base}/shop?paid=3`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /<!DOCTYPE html>/i);
});
