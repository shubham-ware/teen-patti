import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { createApp } from '../server/app.js';
import { fakeGoogle } from './server-helpers.js';
import { siteBase, isNoindex } from '../server/seo.js';

const apps = [];
after(async () => { for (const a of apps) await a.close(); });

async function start(opts = {}) {
  const app = await createApp({ dbPath: ':memory:', port: 0, host: '127.0.0.1', verifyGoogle: fakeGoogle, publicUrl: 'https://x.test', ...opts });
  apps.push(app);
  return app.port;
}

/** Raw GET (no auto-decompression), returning status, headers and body bytes. */
const get = (port, path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
    const parts = [];
    res.on('data', (c) => parts.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  });
  req.on('error', reject);
  req.end();
});

test('siteBase prefers PUBLIC_URL', () => {
  assert.equal(siteBase('https://x.test', { headers: { host: 'y' } }), 'https://x.test');
});

test('siteBase uses a clean host', () => {
  assert.equal(siteBase(null, { headers: { host: 'a.b:8080' } }), 'https://a.b:8080');
});

test('siteBase rejects a hostile host', () => {
  for (const host of ['a"><script>', 'a b', '']) assert.equal(siteBase(null, { headers: { host } }), '', host);
  assert.equal(siteBase(null, { headers: {} }), '');
});

test('isNoindex covers the app-only paths', () => {
  for (const p of ['/admin', '/shop', '/t/5', '/poker/3']) assert.equal(isNoindex(p), true, p);
  for (const p of ['/', '/terms', '/privacy', '/t/x', '/admin/x']) assert.equal(isNoindex(p), false, p);
});

test('robots.txt lists the sitemap and blocks app paths', async () => {
  const port = await start();
  const r = await get(port, '/robots.txt');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/plain/);
  const t = r.body.toString();
  for (const line of ['User-agent: *', 'Disallow: /admin', 'Disallow: /api/', 'Disallow: /socket.io/', 'Sitemap: https://x.test/sitemap.xml']) assert.ok(t.includes(line), line);
});

test('robots.txt without a site base has no Sitemap line', async () => {
  const port = await start({ publicUrl: null });
  const r = await get(port, '/robots.txt', { host: 'bad host' });
  assert.ok(!r.body.toString().includes('Sitemap:'));
});

test('sitemap.xml lists the public pages', async () => {
  const port = await start();
  const r = await get(port, '/sitemap.xml');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^application\/xml/);
  const locs = [...r.body.toString().matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, ['https://x.test/', 'https://x.test/terms', 'https://x.test/privacy']);
});

test('app routes are noindex', async () => {
  const port = await start();
  for (const p of ['/admin', '/shop', '/t/5', '/poker/3']) {
    const r = await get(port, p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers['content-type'], /^text\/html/, p);
    assert.equal(r.headers['x-robots-tag'], 'noindex', p);
  }
  for (const p of ['/', '/terms']) assert.equal((await get(port, p)).headers['x-robots-tag'], undefined, p);
});

test('index.html gets the site base', async () => {
  const port = await start();
  const body = (await get(port, '/')).body.toString();
  assert.ok(!body.includes('__SITE__'));
  assert.ok(body.includes('<link rel="canonical" href="https://x.test/">'));
});

test('a hostile host never reaches the page', async () => {
  const port = await start({ publicUrl: null });
  const body = (await get(port, '/', { host: 'evil"><b>x' })).body.toString();
  assert.ok(!body.includes('evil'));
  assert.ok(!body.includes('__SITE__'));
});

test('text is gzipped when accepted', async () => {
  const port = await start();
  const r = await get(port, '/js/app.js', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.match(r.headers.vary, /accept-encoding/i);
  assert.equal(gunzipSync(r.body).toString(), readFileSync('public/js/app.js', 'utf8'));
});

test('text is plain when gzip is not accepted', async () => {
  const port = await start();
  const r = await get(port, '/js/app.js');
  assert.equal(r.headers['content-encoding'], undefined);
  assert.equal(r.body.toString(), readFileSync('public/js/app.js', 'utf8'));
});

test('etag revalidates', async () => {
  const port = await start();
  const first = await get(port, '/css/ui.css');
  assert.ok(first.headers.etag);
  const again = await get(port, '/css/ui.css', { 'if-none-match': first.headers.etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal(first.headers['cache-control'], 'no-cache');
});

test('etag differs by encoding', async () => {
  const port = await start();
  const plain = await get(port, '/css/ui.css');
  const zipped = await get(port, '/css/ui.css', { 'accept-encoding': 'gzip' });
  assert.notEqual(plain.headers.etag, zipped.headers.etag);
  const cross = await get(port, '/css/ui.css', { 'if-none-match': zipped.headers.etag });
  assert.equal(cross.status, 200);
});

test('HEAD sends no body', async () => {
  const port = await start();
  const r = await get(port, '/', {}, 'HEAD');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 0);
});
