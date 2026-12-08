import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownLevel, imageKey, createDealerImages } from '../public/js/dealer-img.js';

const riya = { id: 'riya', name: 'Riya', builtin: true, level: 0, levels: 1, versions: [0] };
const meera = { id: 3, name: 'Meera', builtin: false, level: 2, levels: 3, versions: [5, 6, 7] };

test('shownLevel: off keeps level 0, on follows the dealer level', () => {
  assert.equal(shownLevel({ dealer: meera }, false), 0);
  assert.equal(shownLevel({ dealer: meera }, true), 2);
});

test('imageKey', () => {
  assert.equal(imageKey(riya, 0), 'builtin');
  assert.equal(imageKey(meera, 1), '3/1/6');
});

function fake() {
  const calls = [];
  const revoked = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, blob: async () => ({ url }) }; };
  const urls = { create: (b) => `blob:${b.url}`, revoke: (u) => revoked.push(u) };
  return { calls, revoked, fetchFn, urls };
}

test('Riya is the public image, no fetch', async () => {
  const f = fake();
  const imgs = createDealerImages({ getToken: () => 't', fetchFn: f.fetchFn, urls: f.urls });
  assert.equal(await imgs.url(riya, 0), '/img/dealer.jpg');
  assert.equal(f.calls.length, 0);
});

test('fetches with the Bearer header, caches by key, revokes a replaced version', async () => {
  const f = fake();
  const imgs = createDealerImages({ getToken: () => 'tok', fetchFn: f.fetchFn, urls: f.urls });
  const a = await imgs.url(meera, 1);
  assert.equal(a, 'blob:/dealer-img/3/1?v=6');
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer tok');
  assert.equal(await imgs.url(meera, 1), a);
  assert.equal(f.calls.length, 1);
  await imgs.url({ ...meera, versions: [5, 9, 7] }, 1);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.revoked, [a]);
});

test('a failed fetch falls back to Riya without throwing and is not cached', async () => {
  let ok = false;
  const fetchFn = async () => (ok ? { ok: true, blob: async () => ({}) } : { ok: false });
  const imgs = createDealerImages({ getToken: () => 't', fetchFn, urls: { create: () => 'blob:x', revoke() {} } });
  assert.equal(await imgs.url(meera, 0), '/img/dealer.jpg');
  ok = true;
  assert.equal(await imgs.url(meera, 0), 'blob:x');
});

test('default urls use the real URL.createObjectURL (a blob: URL, not the Riya fallback)', async () => {
  const fetchFn = async () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
  const imgs = createDealerImages({ getToken: () => 't', fetchFn });
  const u = await imgs.url(meera, 0);
  assert.match(u, /^blob:/);
  URL.revokeObjectURL(u);
});

test('tipSheetShouldClose: dealt in or my turn begins', async () => {
  const { tipSheetShouldClose } = await import('../public/js/dealer-img.js');
  const idle = { turnSeat: null, me: { seat: 1, inHand: false } };
  const dealt = { turnSeat: 0, me: { seat: 1, inHand: true } };
  const mine = { turnSeat: 1, me: { seat: 1, inHand: true } };
  assert.equal(tipSheetShouldClose(idle, idle), false);
  assert.equal(tipSheetShouldClose(idle, dealt), true);
  assert.equal(tipSheetShouldClose(dealt, dealt), false);
  assert.equal(tipSheetShouldClose(dealt, mine), true);
  assert.equal(tipSheetShouldClose(mine, mine), false);
  assert.equal(tipSheetShouldClose(null, idle), false);
});

test('tip sheet blocked in a live hand; admin helpers', async () => {
  const { tipSheetBlocked, readyDealers, changeNowMessage } = await import('../public/js/dealer-img.js');
  assert.equal(tipSheetBlocked({ me: { tip: { reason: 'Tip between hands, or after you pack' } } }), true);
  assert.equal(tipSheetBlocked({ me: { tip: { reason: 'Wait a moment before tipping again' } } }), false);
  assert.equal(tipSheetBlocked({ me: { tip: { reason: null } } }), false);
  assert.deepEqual(readyDealers([{ id: 1, levels: 0 }, { id: 2, levels: 2 }]), [{ id: 2, levels: 2 }]);
  assert.equal(changeNowMessage({ handsThisShift: 0 }), 'Changed');
  assert.equal(changeNowMessage({ handsThisShift: 2 }), 'Dealer changes at the next deal');
});
