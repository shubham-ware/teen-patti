import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { start, call, until, FAST } from './server-helpers.js';

test('a passed vote survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-modes-'));
  const dbPath = join(dir, 't.db');
  try {
    const { users, app } = await start({ dbPath });
    const [a, b] = await users('Ana', 'Ben');
    await call(a, 'sit', { seat: 0 });
    await call(b, 'sit', { seat: 1 });
    const r = await call(a, 'mode:propose', { modeId: 'muflis' });
    assert.equal(r.ok, true, r.error);
    assert.equal((await call(b, 'mode:vote', { yes: true })).ok, true);
    await until(() => app.table.modeId === 'muflis');
    const again = await createApp({ dbPath, port: 0, host: '127.0.0.1', timing: FAST });
    try {
      assert.equal(again.table.modeId, 'muflis');
    } finally {
      await again.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admin turns modes on/off; non-admins cannot; classic stays on', async () => {
  const { users, app } = await start();
  const [admin, other] = await users('Ana', 'Ben'); // first user is admin
  assert.equal((await call(other, 'admin:modes', { enabled: ['classic'] })).ok, false);
  const list = await call(admin, 'admin:users', {});
  assert.deepEqual(list.modes.map((m) => [m.id, m.global, m.enabled]),
    [['classic', true, true], ['muflis', true, true], ['ak47', true, true], ['joker', true, true]]);
  assert.equal(list.modes[0].name, 'Classic');
  const r = await call(admin, 'admin:modes', { enabled: ['muflis'] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(app.table.enabledModes.sort(), ['classic', 'muflis']);
  const after = await call(admin, 'admin:users', {});
  // The global list changed; the main table's own list (enabled) did not.
  assert.deepEqual(after.modes.filter((m) => m.global).map((m) => m.id), ['classic', 'muflis']);
  assert.deepEqual(after.modes.filter((m) => m.enabled).map((m) => m.id), ['classic', 'muflis', 'ak47', 'joker']);
  assert.deepEqual(app.db.getEnabledModes(), ['classic', 'muflis']);
});

test('admin:modes refuses bad input and unknown ids', async () => {
  const { users, app } = await start();
  const [admin] = await users('Ana');
  for (const enabled of [undefined, null, 'muflis', 5, { 0: 'muflis' }, [1], ['muflis', null], ['nope'], ['classic', 'nope']]) {
    const r = await call(admin, 'admin:modes', { enabled });
    assert.equal(r.ok, false, JSON.stringify(enabled));
    assert.equal(typeof r.error, 'string');
    assert.notEqual(r.error, 'no ack');
  }
  assert.equal(app.table.enabledModes.length, 4, 'unchanged');
});

test('disabling the next mode falls back to classic and persists it', async () => {
  const { users, app } = await start();
  const [admin] = await users('Ana');
  app.table.modeId = 'joker';
  assert.equal((await call(admin, 'admin:modes', { enabled: ['classic'] })).ok, true);
  assert.equal(app.table.modeId, 'classic');
  assert.equal(app.db.getTableMode(), 'classic');
});

test('propose/vote over sockets reach everyone as events and state', async () => {
  const { users } = await start();
  const [a, b, c] = await users('Ana', 'Ben', 'Cy');
  await call(a, 'sit', { seat: 0 });
  await call(b, 'sit', { seat: 1 });
  assert.equal((await call(c, 'mode:propose', { modeId: 'muflis' })).ok, false, 'a spectator cannot propose');
  assert.equal((await call(a, 'mode:propose', { modeId: 'bogus' })).ok, false);
  assert.equal((await call(a, 'mode:propose', { modeId: 'muflis' })).ok, true);
  await until(() => c.events.some((e) => e.type === 'modeVote'));
  assert.ok(c.latest.vote, 'spectator sees the live vote');
  assert.equal((await call(b, 'mode:vote', { yes: true })).ok, true);
  await until(() => c.events.some((e) => e.type === 'modeVoteResult' && e.outcome === 'passed'));
  assert.equal(c.latest.vote, null);
  assert.equal((await call(b, 'mode:vote', { yes: true })).ok, false, 'no vote open');
});

test('db: stored mode settings are sanitised', () => {
  const db = openDb(':memory:');
  assert.equal(db.getTableMode(), 'classic');
  assert.deepEqual(db.getEnabledModes(), ['classic', 'muflis', 'ak47', 'joker']);
  db.setTableMode('muflis');
  assert.equal(db.getTableMode(), 'muflis');
  db.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('mode', 'bogus')").run();
  assert.equal(db.getTableMode(), 'classic');
  db.setEnabledModes(['joker']);
  assert.deepEqual(db.getEnabledModes(), ['classic', 'joker']);
  db.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('enabledModes', ?)").run('["muflis","zzz",7]');
  assert.deepEqual(db.getEnabledModes(), ['classic', 'muflis']);
  db.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('enabledModes', 'not json')").run();
  assert.deepEqual(db.getEnabledModes(), ['classic', 'muflis', 'ak47', 'joker']);
  assert.equal(db.getSettings().mode, undefined, 'getSettings stays numeric');
});
