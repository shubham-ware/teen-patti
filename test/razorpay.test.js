import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRazorpay } from '../server/shop/razorpay.js';

function fake(reply = { status: 200, body: { id: 'plink_1', short_url: 'https://rzp.io/i/abc' } }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
  };
  return { calls, rp: createRazorpay({ keyId: 'rzp_test_k', keySecret: 'sek', webhookSecret: 'whsec', fetchImpl }) };
}

test('paymentLink posts amount, INR, reference, notes and a GET callback with Basic auth', async () => {
  const { calls, rp } = fake();
  const r = await rp.paymentLink({ amount: 4900, description: 'Royal blue', referenceId: '17', userId: 5, callbackUrl: 'https://x.test/shop?paid=17' });
  assert.deepEqual(r, { id: 'plink_1', shortUrl: 'https://rzp.io/i/abc' });
  const c = calls[0];
  assert.equal(c.url, 'https://api.razorpay.com/v1/payment_links');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.authorization, `Basic ${Buffer.from('rzp_test_k:sek').toString('base64')}`);
  assert.equal(c.init.headers['content-type'], 'application/json');
  assert.deepEqual(c.body, {
    amount: 4900, currency: 'INR', description: 'Royal blue', reference_id: '17', notes: { userId: '5' },
    callback_url: 'https://x.test/shop?paid=17', callback_method: 'get',
  });
  assert.ok(c.init.signal, 'requests can time out');
});

test('subscription posts the plan, a long total_count and notes', async () => {
  const { calls, rp } = fake({ status: 200, body: { id: 'sub_1', short_url: 'https://rzp.io/i/sub' } });
  assert.deepEqual(await rp.subscription({ planId: 'plan_9', userId: 5 }), { id: 'sub_1', shortUrl: 'https://rzp.io/i/sub' });
  assert.equal(calls[0].url, 'https://api.razorpay.com/v1/subscriptions');
  assert.deepEqual(calls[0].body, { plan_id: 'plan_9', total_count: 120, customer_notify: 1, notes: { userId: '5' } });
});

test('a provider error becomes a 502 with a plain message', async () => {
  const { rp } = fake({ status: 400, body: { error: { description: 'bad' } } });
  await assert.rejects(rp.paymentLink({ amount: 1, description: 'x', referenceId: '1', userId: 1, callbackUrl: 'https://x.test' }),
    (e) => e.status === 502 && e.message === 'Payments are unavailable — try again');
});

test('verify: right HMAC passes; wrong, wrong-length or missing fails without throwing', () => {
  const { rp } = fake();
  const body = Buffer.from('{"event":"payment_link.paid"}');
  const sig = createHmac('sha256', 'whsec').update(body).digest('hex');
  assert.equal(rp.verify(body, sig), true);
  assert.equal(rp.verify(body, sig.replace(/.$/, (c) => (c === '0' ? '1' : '0'))), false);
  assert.equal(rp.verify(body, 'abc'), false);
  assert.equal(rp.verify(body, undefined), false);
  assert.equal(rp.verify(Buffer.from('{"event":"payment_link.paid" }'), sig), false, 'the raw bytes count');
});

test('cancelSubscription posts cancel_at_cycle_end', async () => {
  const { calls, rp } = fake({ status: 200, body: { id: 'sub_1', status: 'active' } });
  await rp.cancelSubscription('sub_1', { atCycleEnd: true });
  assert.equal(calls[0].url, 'https://api.razorpay.com/v1/subscriptions/sub_1/cancel');
  assert.deepEqual(calls[0].body, { cancel_at_cycle_end: 1 });
  await rp.cancelSubscription('sub_1');
  assert.deepEqual(calls[1].body, { cancel_at_cycle_end: 0 });
});
