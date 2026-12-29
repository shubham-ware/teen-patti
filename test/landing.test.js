import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync('public/index.html', 'utf8');
const head = html.slice(0, html.indexOf('</head>'));
const TITLE = 'Teen Patti — Free online with friends, play chips only';

/** The section of the guide under a given <h2>, up to the next <h2>. */
function sectionOf(h2) {
  const at = html.indexOf(`<h2>${h2}</h2>`);
  assert.ok(at >= 0, `missing <h2>${h2}</h2>`);
  const next = html.indexOf('<h2', at + 4);
  return html.slice(at, next < 0 ? undefined : next);
}
const text = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

test('title and description', () => {
  assert.equal(/<title>([^<]*)<\/title>/.exec(head)?.[1], TITLE);
  const d = /<meta name="description" content="([^"]+)">/.exec(head)?.[1];
  assert.ok(d, 'no meta description');
  assert.ok(d.length >= 120 && d.length <= 160, `description is ${d.length} chars`);
});

test('canonical and share tags use the site base', () => {
  assert.ok(head.includes('<link rel="canonical" href="__SITE__/">'));
  assert.ok(head.includes('<meta property="og:url" content="__SITE__/">'));
  assert.ok(head.includes('<meta property="og:image" content="__SITE__/img/og.png">'));
  assert.ok(head.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(head.includes('<meta property="og:title"'));
  assert.ok(head.includes('<meta property="og:description"'));
});

test('landing is visible in the raw HTML', () => {
  const tag = /<section id="login-view"[^>]*>/.exec(html)?.[0];
  assert.ok(tag);
  assert.ok(!/\shidden\b/.test(tag), tag);
});

test('guide sections exist', () => {
  for (const h of ['What is this', 'How to play', 'Hand rankings', 'Game modes', 'FAQ']) sectionOf(h);
});

test('rankings are in order', () => {
  const s = text(sectionOf('Hand rankings'));
  const names = ['Trail', 'Pure sequence', 'Sequence', 'Colour', 'Pair', 'High card'];
  let from = 0;
  for (const n of names) {
    const i = s.indexOf(n, from);
    assert.ok(i >= 0, `${n} missing or out of order`);
    from = i + n.length;
  }
});

test('no copy suggests real money', () => {
  const t = text(html.slice(html.indexOf('<section id="login-view"'), html.indexOf('</section>', html.indexOf('id="guide"'))));
  for (const bad of [/win real/i, /cash prize/i, /withdraw/i, /earn money/i]) assert.ok(!bad.test(t), String(bad));
  assert.match(t, /play chips only/i);
});

test('structured data parses and matches the FAQ', () => {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const game = blocks.find((b) => b['@type'] === 'VideoGame');
  assert.ok(game, 'no VideoGame block');
  assert.equal(game.isAccessibleForFree, true);
  assert.equal(game.url, '__SITE__/');
  const faq = blocks.find((b) => b['@type'] === 'FAQPage');
  assert.ok(faq, 'no FAQPage block');
  const visible = [...sectionOf('FAQ').matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1].replaceAll('&amp;', '&'));
  assert.ok(visible.length >= 5 && visible.length <= 7, `${visible.length} FAQ questions`);
  assert.deepEqual(faq.mainEntity.map((q) => q.name), visible);
  for (const q of faq.mainEntity) assert.ok(q.acceptedAnswer?.text?.length > 20, q.name);
});

const runBoot = (storage) => {
  const classes = new Set();
  const ctx = { document: { documentElement: { classList: { add: (c) => classes.add(c) } } }, localStorage: storage };
  vm.runInNewContext(readFileSync('public/js/boot.js', 'utf8'), ctx);
  return classes;
};

test('boot.js sets has-session when a token exists', () => {
  assert.ok(runBoot({ getItem: (k) => (k === 'tp-token' ? 'abc' : null) }).has('has-session'));
});

test('boot.js leaves the landing alone without a token', () => {
  assert.equal(runBoot({ getItem: () => null }).size, 0);
});

test('boot.js survives a throwing localStorage', () => {
  assert.equal(runBoot({ getItem: () => { throw new Error('denied'); } }).size, 0);
});

test('boot.js loads before the stylesheets', () => {
  const tag = /<script src="\/js\/boot\.js"><\/script>/.exec(head);
  assert.ok(tag, 'boot.js must be a plain blocking script in <head>');
  assert.ok(tag.index < head.indexOf('<link rel="stylesheet"'));
});

test('showLogin clears has-session', () => {
  const src = readFileSync('public/js/app.js', 'utf8');
  const start = src.indexOf('function showLogin()');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.ok(body.includes("document.documentElement.classList.remove('has-session')"));
});

test('the landing hides under has-session', () => {
  assert.match(readFileSync('public/css/ui.css', 'utf8'), /\.has-session #login-view\s*\{\s*display:\s*none/);
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const size = (f) => { const b = readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

test('share images exist', () => {
  for (const f of ['public/img/og.png', 'public/img/icon-192.png', 'public/img/apple-touch-icon.png']) {
    assert.ok(existsSync(f), f);
    assert.deepEqual(readFileSync(f).subarray(0, 8), PNG, f);
  }
  assert.deepEqual(size('public/img/og.png'), [1200, 630]);
  assert.deepEqual(size('public/img/icon-192.png'), [192, 192]);
  assert.deepEqual(size('public/img/apple-touch-icon.png'), [180, 180]);
  assert.ok(head.includes('<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">'));
});

test('copy stays true while the shop sells looks and VIP', () => {
  const t = text(html.slice(html.indexOf('<div class="guide"'), html.indexOf('<footer class="guide-foot"')));
  for (const bad of [/completely free/i, /there's no real money/i]) assert.ok(!bad.test(t), String(bad));
  assert.match(t, /can't win money/i);
  assert.match(text(sectionOf('FAQ')), /optional shop/i);
  assert.ok(!/no real money/i.test(/<meta name="description" content="([^"]+)">/.exec(head)[1]));
});

test('side-show step says the other player can refuse', () => {
  const step = /<li><b>Side-show\.<\/b>([^<]*(?:<[^l][^<]*)*)<\/li>/.exec(sectionOf('How to play'))?.[1] ?? '';
  assert.match(step, /if they accept/i);
});
