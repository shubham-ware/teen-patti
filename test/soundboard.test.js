import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { start, call, until } from './server-helpers.js';
import { SOUNDBOARD_ITEMS } from '../public/js/soundboard-list.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

test('all 14 soundboard MP3 assets exist on disk', () => {
  assert.equal(SOUNDBOARD_ITEMS.length, 14);
  for (const item of SOUNDBOARD_ITEMS) {
    const filePath = join(PUBLIC_DIR, item.file.replace(/^\//, ''));
    assert.ok(existsSync(filePath), `Missing audio file: ${filePath}`);
  }
});

test('soundboard:play validates id, requires seat, broadcasts to table, and rate limits', async () => {
  const { users } = await start();
  const [a, b] = await users('Alice', 'Bob');

  // Must be seated
  const unseated = await call(a, 'soundboard:play', { soundId: 'windows-error' });
  assert.equal(unseated.ok, false);

  await call(a, 'sit', { seat: 0 });
  await call(b, 'sit', { seat: 1 });

  // Rejects unknown sound id
  const bad = await call(a, 'soundboard:play', { soundId: 'does-not-exist' });
  assert.equal(bad.ok, false);

  // Valid clip broadcasts to both players at the table
  const seen = [];
  b.on('event', (e) => { if (e.type === 'soundboard') seen.push(e); });
  const ok = await call(a, 'soundboard:play', { soundId: 'paisa-hi-paisa' });
  assert.equal(ok.ok, true);
  await until(() => seen.length === 1);
  assert.equal(seen[0].soundId, 'paisa-hi-paisa');
  assert.equal(seen[0].file, '/sounds/board/paisa-hi-paisa.mp3');
  assert.equal(seen[0].seat, 0);

  // Rapid second play by same player is throttled cleanly with retryAfterMs
  const spam = await call(a, 'soundboard:play', { soundId: 'yeah-boy' });
  assert.equal(spam.ok, true);
  assert.equal(spam.skipped, true);
  assert.ok(spam.retryAfterMs > 0);

  // Table-wide cooldown also blocks immediate chaining by another player
  const chain = await call(b, 'soundboard:play', { soundId: 'windows-error' });
  assert.equal(chain.ok, true);
  assert.equal(chain.skipped, true);
  assert.ok(chain.retryAfterMs > 0);
});
