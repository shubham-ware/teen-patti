// Razorpay: hosted payment links and subscriptions, and webhook signatures. No card data ever reaches us.
import { createHmac, timingSafeEqual } from 'node:crypto';

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;
const unavailable = () => Object.assign(new Error('Payments are unavailable — try again'), { status: 502 });

export function createRazorpay({ keyId, keySecret, webhookSecret, fetchImpl = fetch }) {
  const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  async function post(path, body) {
    let res;
    try {
      res = await fetchImpl(`${API}${path}`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      console.error('[teen-patti] Razorpay request failed', e.message);
      throw unavailable();
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id) {
      console.error(`[teen-patti] Razorpay ${path} → ${res.status}`, data?.error?.description ?? '');
      throw unavailable();
    }
    return data;
  }
  /** A hosted page the player is sent to. */
  const page = async (path, body) => {
    const data = await post(path, body);
    if (!data.short_url) { console.error(`[teen-patti] Razorpay ${path}: no short_url`); throw unavailable(); }
    return { id: data.id, shortUrl: data.short_url };
  };
  return {
    paymentLink: ({ amount, description, referenceId, userId, callbackUrl }) => page('/payment_links', {
      amount, currency: 'INR', description, reference_id: String(referenceId), notes: { userId: String(userId) },
      callback_url: callbackUrl, callback_method: 'get',
    }),
    /** Monthly until cancelled: total_count is the most renewals Razorpay allows us to ask for, in practice "forever". */
    subscription: ({ planId, userId }) => page('/subscriptions', { plan_id: planId, total_count: 120, customer_notify: 1, notes: { userId: String(userId) } }),
    /** atCycleEnd: stop renewing but keep the month paid for; otherwise end it now. */
    cancelSubscription: async (subId, { atCycleEnd = false } = {}) => {
      await post(`/subscriptions/${encodeURIComponent(subId)}/cancel`, { cancel_at_cycle_end: atCycleEnd ? 1 : 0 });
    },
    /** HMAC-SHA256 of the raw body with the webhook secret, compared in constant time. */
    verify(rawBody, signature) {
      if (typeof signature !== 'string') return false;
      const want = Buffer.from(createHmac('sha256', webhookSecret).update(rawBody).digest('hex'));
      const got = Buffer.from(signature);
      return got.length === want.length && timingSafeEqual(got, want);
    },
  };
}
