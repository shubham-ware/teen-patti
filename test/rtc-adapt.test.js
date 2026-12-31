import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialTierFromConnection,
  encodingParamsFor,
  createTierController,
  summarizeStats,
  tuneOpusSdp,
} from '../public/js/rtc-adapt.js';

test('initialTierFromConnection adapts to browser connection hints', () => {
  assert.equal(initialTierFromConnection(null), 'high');
  assert.equal(initialTierFromConnection({ saveData: true, effectiveType: '4g' }), 'audio');
  assert.equal(initialTierFromConnection({ effectiveType: '2g' }), 'audio');
  assert.equal(initialTierFromConnection({ effectiveType: 'slow-2g' }), 'audio');
  assert.equal(initialTierFromConnection({ effectiveType: '3g' }), 'low');
  assert.equal(initialTierFromConnection({ effectiveType: '4g', downlink: 1.5 }), 'medium');
  assert.equal(initialTierFromConnection({ effectiveType: '4g', downlink: 10 }), 'high');
});

test('encodingParamsFor scales bitrate fairly as mesh peer count grows', () => {
  const solo = encodingParamsFor('high', 1);
  const quad = encodingParamsFor('high', 4);
  const full = encodingParamsFor('high', 8);
  assert.equal(solo.active, true);
  assert.ok(quad.maxBitrate < solo.maxBitrate);
  assert.ok(full.maxBitrate < quad.maxBitrate);
  assert.ok(full.maxFramerate <= 12);

  const audio = encodingParamsFor('audio', 4);
  assert.equal(audio.active, false);
  assert.equal(audio.maxBitrate, 0);
});

test('createTierController drops fast on congestion and recovers with hysteresis', () => {
  let clock = 0;
  const ctrl = createTierController({ initialTier: 'high', now: () => clock, cooldownMs: 3000 });

  // Single mild bad sample does not flap yet
  assert.equal(ctrl.update({ rttMs: 340, lossRatio: 0.08 }).changed, false);
  // Second consecutive bad sample steps down
  let r = ctrl.update({ rttMs: 350, lossRatio: 0.09 });
  assert.deepEqual(r, { tier: 'medium', changed: true });

  // Severe spike drops straight to audio-only
  r = ctrl.update({ rttMs: 650, lossRatio: 0.22 });
  assert.deepEqual(r, { tier: 'audio', changed: true });

  // Recovery requires 3 consecutive good samples AND cooldown
  clock += 1000;
  assert.equal(ctrl.update({ rttMs: 40, lossRatio: 0 }).changed, false);
  assert.equal(ctrl.update({ rttMs: 40, lossRatio: 0 }).changed, false);
  assert.equal(ctrl.update({ rttMs: 40, lossRatio: 0 }).changed, false); // still inside cooldown

  clock += 4000;
  r = ctrl.update({ rttMs: 40, lossRatio: 0 });
  assert.deepEqual(r, { tier: 'low', changed: true });
});

test('summarizeStats calculates RTT and delta packet loss ratio', () => {
  const mk = (vals) => new Map(vals.map((v, i) => [String(i), v]));
  const r1 = mk([
    { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.08, availableOutgoingBitrate: 900_000 },
    { type: 'outbound-rtp', isRemote: false, packetsSent: 100 },
    { type: 'remote-inbound-rtp', packetsLost: 2, jitter: 0.015 },
  ]);
  const s1 = summarizeStats(r1);
  assert.equal(s1.rttMs, 80);
  assert.equal(s1.jitterMs, 15);
  assert.equal(s1.lossRatio, 0);

  const r2 = mk([
    { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.16 },
    { type: 'outbound-rtp', isRemote: false, packetsSent: 190 },
    { type: 'remote-inbound-rtp', packetsLost: 12, jitter: 0.025 },
  ]);
  const s2 = summarizeStats(r2, s1);
  assert.equal(s2.rttMs, 160);
  assert.equal(s2.lossRatio, 0.1); // 10 lost / (10 lost + 90 sent)
});

test('tuneOpusSdp enables DTX, in-band FEC, and 24kbps voice cap', () => {
  const sdp = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10;useinbandfec=0',
    '',
  ].join('\r\n');
  const tuned = tuneOpusSdp(sdp);
  assert.match(tuned, /a=fmtp:111 minptime=10;maxaveragebitrate=24000;usedtx=1;useinbandfec=1;stereo=0/);
});
