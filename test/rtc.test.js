import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until } from './server-helpers.js';
import { iceServersFromEnv } from '../server/rtc.js';

test('iceServersFromEnv falls back to default STUN and supports TURN env vars', () => {
  const def = iceServersFromEnv({});
  assert.ok(Array.isArray(def) && def.length >= 1);
  assert.ok(def[0].urls.some((u) => u.startsWith('stun:')));

  const withTurn = iceServersFromEnv({
    TURN_URL: 'turn:turn.example.com:3478',
    TURN_USERNAME: 'u',
    TURN_CREDENTIAL: 'p',
  });
  const turn = withTurn.find((s) => s.username === 'u');
  assert.ok(turn);
  assert.deepEqual(turn.urls, ['turn:turn.example.com:3478']);
  assert.equal(turn.credential, 'p');

  const custom = iceServersFromEnv({
    RTC_ICE_SERVERS: JSON.stringify([{ urls: 'stun:custom.example.com:3478' }]),
  });
  assert.deepEqual(custom, [{ urls: 'stun:custom.example.com:3478' }]);
});

test('RTC signaling relays offer/answer/ice/state only inside same table and tracks telemetry', async () => {
  const { app, users } = await start();
  const [a, b, c] = await users('Alice', 'Bob', 'Carol');

  const aJoined = [];
  const aLeft = [];
  const bOffers = [];
  const aAnswers = [];
  const bIce = [];
  const aStates = [];
  a.on('rtc:peer-joined', (m) => aJoined.push(m));
  a.on('rtc:peer-left', (m) => aLeft.push(m));
  a.on('rtc:answer', (m) => aAnswers.push(m));
  a.on('rtc:peer-state', (m) => aStates.push(m));
  b.on('rtc:offer', (m) => bOffers.push(m));
  b.on('rtc:ice', (m) => bIce.push(m));

  // Carol opens a second table so we verify strict table isolation
  const created = await call(c, 'table:create', { game: 'poker', name: 'Holdem RTC', boot: 50 });
  assert.equal(created.ok, true, created.error);
  assert.equal((await call(c, 'table:open', { tableId: created.tableId })).ok, true);

  const rA = await call(a, 'rtc:join', { audio: true, video: true, netTier: 'high' });
  assert.equal(rA.ok, true);
  assert.deepEqual(rA.peers, []);
  assert.ok(Array.isArray(rA.iceServers) && rA.iceServers.length > 0);

  const rB = await call(b, 'rtc:join', { audio: true, video: false, netTier: 'medium' });
  assert.equal(rB.ok, true);
  assert.equal(rB.peers.length, 1);
  assert.equal(rB.peers[0].socketId, a.id);

  await until(() => aJoined.length === 1);
  assert.equal(aJoined[0].socketId, b.id);
  assert.equal(aJoined[0].video, false);

  const rC = await call(c, 'rtc:join', { audio: true, video: true, netTier: 'high' });
  assert.equal(rC.ok, true);
  assert.deepEqual(rC.peers, []); // isolated from table 1

  // Cross-table signaling MUST be rejected
  const bad = await call(a, 'rtc:offer', { to: c.id, sdp: { type: 'offer', sdp: 'v=0\r\n' } });
  assert.equal(bad.ok, false);

  // Same-table offer / answer / ice succeed
  assert.equal((await call(a, 'rtc:offer', { to: b.id, sdp: { type: 'offer', sdp: 'v=0\r\n' } })).ok, true);
  await until(() => bOffers.length === 1);
  assert.equal(bOffers[0].from, a.id);

  assert.equal((await call(b, 'rtc:answer', { to: a.id, sdp: { type: 'answer', sdp: 'v=0\r\n' } })).ok, true);
  await until(() => aAnswers.length === 1);
  assert.equal(aAnswers[0].from, b.id);

  assert.equal((await call(a, 'rtc:ice', { to: b.id, candidate: { candidate: 'candidate:1 1 UDP 1 127.0.0.1 9 typ host' } })).ok, true);
  await until(() => bIce.length === 1);

  assert.equal((await call(b, 'rtc:media-state', { audio: false, video: true, netTier: 'low' })).ok, true);
  await until(() => aStates.length === 1);
  assert.equal(aStates[0].audio, false);
  assert.equal(aStates[0].video, true);
  assert.equal(aStates[0].netTier, 'low');

  const st = app.rtc.stats();
  assert.equal(st.tables, 2);
  assert.equal(st.peers, 3);
  assert.equal(st.offersTotal, 1);
  assert.equal(st.answersTotal, 1);
  assert.equal(st.iceTotal, 1);
  assert.ok(st.bytesRelayed > 0);

  // Leaving cleans up peer map and notifies room
  await call(b, 'rtc:leave');
  await until(() => aLeft.length === 1);
  assert.equal(aLeft[0].socketId, b.id);
  assert.equal(app.rtc.stats().peers, 2);

  await call(a, 'rtc:leave');
  await call(c, 'rtc:leave');
  assert.equal(app.rtc.stats().peers, 0);
  assert.equal(app.rtc.stats().tables, 0);
});
