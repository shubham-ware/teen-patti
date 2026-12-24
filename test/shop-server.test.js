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
    if (url.endsWith('/cancel')) {
      if (state.failCancel) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ id: url.split('/').at(-2), status: 'cancelled' }) };
    }
    const id = url.endsWith('/subscriptions') ? `sub_${++n}` : `plink_${++n}`;
    return { ok: true, status: 200, json: async () => ({ id, short_url: `https://rzp.io/i/${id}` }) };
  };
  const state = { failCancel: false };
  return { calls, state, client: createRazorpay({ keyId: 'k', keySecret: 's', webhookSecret: SECRET, fetchImpl }) };
}
const begin = (opts = {}) => {
  const rp = fakeRazorpay();
  return start({ razorpay: rp.client, vipPlanId: 'plan_vip', publicUrl: 'https://tp.test', ...opts }).then((s) => ({ ...s, rp }));
};
let eventN = 0;
async function hook(base, event, payload, { sig, eventId = `evt_${++eventN}`, ip = '9.9.9.9' } = {}) {
  const raw = JSON.stringify({ event, payload });
  const r = await fetch(`${base}/api/razorpay/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-razorpay-event-id': eventId, 'x-forwarded-for': ip,
      'x-razorpay-signature': sig ?? createHmac('sha256', SECRET).update(raw).digest('hex'),
    },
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
  const sub = { subscription: { entity: { id: 'sub_1', plan_id: 'plan_vip', status: 'active', current_end: end, notes: { userId: String(b.me.id) } } } };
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

test('a webhook that fails is processed when Razorpay retries it; a body without an event is acknowledged', async () => {
  const { app, base, users } = await begin();
  const [, b] = await users('Boss', 'Ana');
  await call(b, 'shop:buy', { item: 'avatar:lion' });
  const real = app.db.grant;
  const err = console.error;
  console.error = () => {};
  app.db.grant = () => { app.db.grant = real; throw new Error('disk I/O error'); };
  try {
    assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_1'), { eventId: 'evt_retry' }), 500);
  } finally {
    app.db.grant = real;
    console.error = err;
  }
  assert.deepEqual(app.db.owned(b.me.id), []);
  assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_1'), { eventId: 'evt_retry' }), 200);
  assert.deepEqual(app.db.owned(b.me.id), ['avatar:lion'], 'the retry grants');
  assert.equal(await hook(base, undefined, {}), 200);
});

test('an unsigned flood from one address does not block Razorpay', async () => {
  const { app, base, users } = await begin({ trustProxy: true });
  const [, b] = await users('Boss', 'Ana');
  await call(b, 'shop:buy', { item: 'avatar:tiger' });
  for (let i = 0; i < 310; i++) await hook(base, 'payment_link.paid', {}, { sig: 'x', ip: '6.6.6.6' });
  assert.equal(await hook(base, ...linkPaid('plink_1', 'pay_1'), { ip: '52.66.1.1' }), 200);
  assert.deepEqual(app.db.owned(b.me.id), ['avatar:tiger']);
});

test('buying the same item twice before paying reuses the one link', async () => {
  const { users, rp } = await begin();
  const [, b] = await users('Boss', 'Ana');
  const one = await call(b, 'shop:buy', { item: 'felt:royal' });
  const two = await call(b, 'shop:buy', { item: 'felt:royal' });
  assert.equal(two.url, one.url);
  assert.equal(rp.calls.filter((c) => c.url.endsWith('/payment_links')).length, 1);
});

test('VIP: a second click before activation reuses the subscription; another plan grants nothing; cancel stops renewal', async () => {
  const { app, base, users, rp } = await begin();
  const [, b] = await users('Boss', 'Ana');
  const one = await call(b, 'shop:vip', {});
  assert.equal((await call(b, 'shop:vip', {})).url, one.url);
  assert.equal(rp.calls.filter((c) => c.url.endsWith('/subscriptions')).length, 1);
  const end = Math.floor(Date.now() / 1000) + 30 * 86400;
  const entity = { id: 'sub_other', plan_id: 'plan_something_else', status: 'active', current_end: end, notes: { userId: String(b.me.id) } };
  await hook(base, 'subscription.activated', { subscription: { entity } });
  assert.equal(app.db.vipUntil(b.me.id), null, 'not the VIP plan');
  await hook(base, 'subscription.activated', { subscription: { entity: { ...entity, id: 'sub_1', plan_id: 'plan_vip' } } });
  assert.ok(app.db.vipUntil(b.me.id) > Date.now());
  assert.equal((await call(b, 'shop:vip:cancel', {})).ok, true);
  const cancel = rp.calls.find((c) => c.url.endsWith('/sub_1/cancel'));
  assert.deepEqual(cancel.body, { cancel_at_cycle_end: 1 });
  await hook(base, 'subscription.cancelled', { subscription: { entity: { ...entity, id: 'sub_1', plan_id: 'plan_vip', status: 'cancelled' } } });
  app.db.setVip(b.me.id, Date.now() - 1, 'sub_1'); // the paid time ran out
  const again = await call(b, 'shop:vip', {});
  assert.notEqual(again.url, one.url, 'a cancelled subscription\'s link is not reused');
});

test('deleting a VIP account cancels the subscription first; a later charge is still recorded', async () => {
  const { app, base, users, rp } = await begin();
  const [, b] = await users('Boss', 'Ana');
  const id = b.me.id;
  app.db.setVip(id, Date.now() + 86400_000, 'sub_live');
  rp.state.failCancel = true;
  const err = console.error;
  console.error = () => {};
  try {
    assert.equal((await call(b, 'account:delete', { confirm: 'Ana' })).error, 'Couldn\'t cancel your VIP — try again in a minute');
  } finally {
    console.error = err;
  }
  rp.state.failCancel = false;
  assert.equal((await call(b, 'account:delete', { confirm: 'Ana' })).ok, true);
  assert.deepEqual(rp.calls.filter((c) => c.url.endsWith('/sub_live/cancel')).at(-1).body, { cancel_at_cycle_end: 0 });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await hook(base, 'subscription.charged', {
      subscription: { entity: { id: 'sub_live', plan_id: 'plan_vip', status: 'active', current_end: 1, notes: { userId: String(id) } } },
      payment: { entity: { id: 'pay_after', amount: 14900 } },
    });
  } finally {
    console.warn = warn;
  }
  assert.equal(app.db.recentPayments(1)[0].amount, 14900, 'recorded, so the owner can refund it');
});
