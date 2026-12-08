import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { start } from './server-helpers.js';
import { MAX_IMAGE_BYTES, sniffImage, createImageStore } from '../server/dealer-images.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jfif')]);
const upload = (base, id, level, body, token) => fetch(`${base}/api/admin/dealers/${id}/levels/${level}`, {
  method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body,
});
const get = (base, path, token) => fetch(`${base}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

async function setup() {
  const dealersDir = mkdtempSync(join(tmpdir(), 'dealers-'));
  const s = await start({ dealersDir });
  const admin = (await s.register('admin')).token;
  const player = (await s.register('player')).token;
  const id = s.app.db.createDealer('Asha');
  return { ...s, dealersDir, admin, player, id };
}

test('admin uploads level 0 then 1; signed-in players can read; signed-out cannot', async () => {
  const { base, admin, player, id, app } = await setup();
  let r = await upload(base, id, 0, PNG, admin);
  assert.equal(r.status, 200);
  const { ok, version } = await r.json();
  assert.equal(ok, true);
  assert.ok(version);
  r = await get(base, `/dealer-img/${id}/0?v=${version}`, player);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('cache-control'), 'private, max-age=86400');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
  assert.equal((await get(base, `/dealer-img/${id}/0`)).status, 401);
  assert.equal((await get(base, `/dealer-img/${id}/0`, 'nope')).status, 401);
  // level 1 as JPEG, then replace level 0 with JPEG: one file remains
  assert.equal((await upload(base, id, 1, JPG, admin)).status, 200);
  assert.equal((await upload(base, id, 0, JPG, admin)).status, 200);
  r = await get(base, `/dealer-img/${id}/0`, player);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(app.db.listDealers()[0].levels, 2);
});

test('refused uploads write nothing', async () => {
  const { base, admin, player, id, dealersDir, app } = await setup();
  assert.equal((await upload(base, id, 0, PNG)).status, 401);
  assert.equal((await upload(base, id, 0, PNG, 'bogus')).status, 401);
  let r = await upload(base, id, 0, PNG, player);
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: 'Admins only' });
  r = await upload(base, id, 0, Buffer.from('hello world'), admin);
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'Upload a JPEG, PNG or WebP image' });
  assert.equal((await upload(base, id, 0, Buffer.alloc(0), admin)).status, 400);
  r = await upload(base, id, 0, Buffer.alloc(MAX_IMAGE_BYTES + 1, 1), admin);
  assert.equal(r.status, 413);
  assert.deepEqual(await r.json(), { error: 'Images must be 2 MB or less' });
  r = await upload(base, id, 0, PNG, admin); // unknown dealer / gap
  assert.equal((await upload(base, 999, 0, PNG, admin)).status, 404);
  const before = app.db.listDealers();
  r = await upload(base, id, 2, PNG, admin);
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'Upload level 1 first' });
  assert.deepEqual(app.db.listDealers(), before);
  assert.deepEqual(readdirSync(join(dealersDir, String(id))), ['0.png']);
});

test('an oversized body streamed without content-length gets 413, not a dropped socket', async () => {
  const { base, admin, id } = await setup();
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/admin/dealers/${id}/levels/0`, {
      method: 'POST', headers: { authorization: `Bearer ${admin}`, 'transfer-encoding': 'chunked' },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    const chunk = Buffer.alloc(256 * 1024, 1);
    for (let i = 0; i < 12; i++) req.write(chunk);
    req.end();
  });
  assert.equal(status, 413);
});

test('bad paths are 404', async () => {
  const { base, player, id } = await setup();
  for (const p of [`/dealer-img/${id}/x`, '/dealer-img/../1', '/dealer-img/%2e%2e/1', '/dealer-img/99/0', `/dealer-img/${id}/0`,
    `/dealer-img/${id}/0/extra`, '/dealer-img/', `/dealer-img/${id}/-1`, `/dealer-img/%2e%2e%2f%2e%2e/etc`]) {
    assert.equal((await get(base, p, player)).status, 404, p);
  }
});

test('store write replaces other extensions and validates ids', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'));
  const s = createImageStore(join(dir, 'nested'));
  s.write(1, 0, 'png', PNG);
  s.write(1, 0, 'jpeg', JPG);
  assert.deepEqual(readdirSync(join(dir, 'nested', '1')), ['0.jpg']);
  assert.equal(s.read(1, 0, 'png'), null);
  assert.deepEqual(s.read(1, 0, 'jpeg'), JPG);
  for (const bad of [-1, 1.5, '../x', NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => s.write(bad, 0, 'png', PNG));
    assert.throws(() => s.write(1, bad, 'png', PNG));
    assert.throws(() => s.read(bad, 0, 'png'));
  }
  assert.throws(() => s.write(1, 0, 'gif', PNG), /Bad image type/);
  s.removeDealer(1);
  assert.equal(existsSync(join(dir, 'nested', '1')), false);
});

test('sniffImage', () => {
  assert.equal(sniffImage(JPG), 'jpeg');
  assert.equal(sniffImage(PNG), 'png');
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'webp');
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WAVEfmt ')), null);
  assert.equal(sniffImage(Buffer.from('hello')), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
});
