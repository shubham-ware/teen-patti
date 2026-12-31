/**
 * Adaptive bitrate / resolution / framerate controller for table WebRTC video+audio.
 * Pure module (no DOM APIs) so it runs identically in browsers and Node unit tests.
 */

export const TIER_ORDER = ['audio', 'low', 'medium', 'high'];

export const TIERS = {
  high:   { id: 'high',   label: 'HD',     maxBitrate: 450_000, maxFramerate: 24, scaleResolutionDownBy: 1,   videoActive: true },
  medium: { id: 'medium', label: 'Balanced', maxBitrate: 220_000, maxFramerate: 15, scaleResolutionDownBy: 1.5, videoActive: true },
  low:    { id: 'low',    label: 'Low',    maxBitrate: 95_000,  maxFramerate: 10, scaleResolutionDownBy: 2,   videoActive: true },
  audio:  { id: 'audio',  label: 'Audio',  maxBitrate: 0,       maxFramerate: 0,  scaleResolutionDownBy: 4,   videoActive: false },
};

export const AUDIO_MAX_BITRATE = 24_000;

/** Initial tier based on browser Network Information API hint when available. */
export function initialTierFromConnection(conn) {
  if (!conn) return 'high';
  if (conn.saveData) return 'audio';
  const eff = String(conn.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g') return 'audio';
  if (eff === '3g') return 'low';
  if (typeof conn.downlink === 'number' && conn.downlink > 0) {
    if (conn.downlink < 0.4) return 'audio';
    if (conn.downlink < 1.0) return 'low';
    if (conn.downlink < 2.5) return 'medium';
  }
  return 'high';
}

/**
 * Fair-share per-peer video encoding parameters for a P2P mesh.
 * As more remote players join the same table, each outgoing video stream scales its bitrate
 * cap so the user's uplink doesn't saturate while preserving voice quality.
 */
export function encodingParamsFor(tierId, peerCount = 1) {
  const tier = TIERS[tierId] ?? TIERS.medium;
  const n = Math.max(1, Number(peerCount) || 1);
  if (!tier.videoActive) {
    return { active: false, maxBitrate: 0, maxFramerate: 0, scaleResolutionDownBy: tier.scaleResolutionDownBy };
  }
  // Gentle mesh sharing: total outgoing video stays well under ~1.4 Mbps even at a full table.
  const share = n <= 1 ? 1 : n <= 3 ? 0.8 : n <= 5 ? 0.6 : 0.45;
  const maxBitrate = Math.max(55_000, Math.round(tier.maxBitrate * share));
  const maxFramerate = n >= 6 ? Math.min(tier.maxFramerate, 12) : tier.maxFramerate;
  return {
    active: true,
    maxBitrate,
    maxFramerate,
    scaleResolutionDownBy: tier.scaleResolutionDownBy,
  };
}

/**
 * Compute aggregate RTT (ms) and packet loss ratio (0..1) from an RTCStatsReport.
 * Works across Chrome, Safari, and Firefox stats shapes.
 */
export function summarizeStats(report, prev = null) {
  let rttSum = 0;
  let rttCount = 0;
  let packetsSent = 0;
  let packetsLost = 0;
  let packetsReceived = 0;
  let jitterSum = 0;
  let jitterCount = 0;
  let availableOutgoingBitrate = null;

  for (const s of report.values()) {
    if (s.type === 'candidate-pair' && (s.state === 'succeeded' || s.nominated)) {
      if (typeof s.currentRoundTripTime === 'number' && s.currentRoundTripTime >= 0) {
        rttSum += s.currentRoundTripTime * 1000;
        rttCount++;
      }
      if (typeof s.availableOutgoingBitrate === 'number' && s.availableOutgoingBitrate > 0) {
        availableOutgoingBitrate = s.availableOutgoingBitrate;
      }
    } else if (s.type === 'outbound-rtp' && !s.isRemote) {
      if (typeof s.packetsSent === 'number') packetsSent += s.packetsSent;
    } else if (s.type === 'remote-inbound-rtp') {
      if (typeof s.packetsLost === 'number' && s.packetsLost > 0) packetsLost += s.packetsLost;
      if (typeof s.roundTripTime === 'number' && s.roundTripTime >= 0 && rttCount === 0) {
        rttSum += s.roundTripTime * 1000;
        rttCount++;
      }
      if (typeof s.jitter === 'number' && s.jitter >= 0) {
        jitterSum += s.jitter * 1000;
        jitterCount++;
      }
    } else if (s.type === 'inbound-rtp' && !s.isRemote) {
      if (typeof s.packetsReceived === 'number') packetsReceived += s.packetsReceived;
      if (typeof s.packetsLost === 'number' && s.packetsLost > 0) packetsLost += s.packetsLost;
    }
  }

  let lossRatio = 0;
  if (prev) {
    const dLost = Math.max(0, packetsLost - prev.packetsLost);
    const dTotal = dLost + Math.max(0, (packetsSent - prev.packetsSent) + (packetsReceived - prev.packetsReceived));
    lossRatio = dTotal > 0 ? Math.min(1, dLost / dTotal) : 0;
  }

  return {
    rttMs: rttCount > 0 ? Math.round(rttSum / rttCount) : null,
    jitterMs: jitterCount > 0 ? Math.round(jitterSum / jitterCount) : null,
    lossRatio,
    availableOutgoingBitrate,
    packetsSent,
    packetsLost,
    packetsReceived,
  };
}

/**
 * Create a stateful tier selector with hysteresis so video quality drops quickly under
 * congestion (protecting audio) and climbs back up smoothly without flapping.
 */
export function createTierController({ initialTier = 'high', now = Date.now, cooldownMs = 3500 } = {}) {
  let tier = TIERS[initialTier] ? initialTier : 'high';
  let badStreak = 0;
  let goodStreak = 0;
  let lastChange = 0;

  const stepDown = (steps = 1) => {
    const idx = TIER_ORDER.indexOf(tier);
    return TIER_ORDER[Math.max(0, idx - steps)];
  };
  const stepUp = () => {
    const idx = TIER_ORDER.indexOf(tier);
    return TIER_ORDER[Math.min(TIER_ORDER.length - 1, idx + 1)];
  };

  return {
    get tier() { return tier; },
    setTier(next) {
      if (TIERS[next]) {
        tier = next;
        badStreak = 0;
        goodStreak = 0;
        lastChange = now();
      }
      return tier;
    },
    update(sample, conn = null) {
      const t = now();
      const rtt = sample?.rttMs ?? 0;
      const loss = sample?.lossRatio ?? 0;
      const saveData = Boolean(conn?.saveData);
      const eff = String(conn?.effectiveType || '').toLowerCase();

      const severe = saveData || eff === 'slow-2g' || eff === '2g' || loss >= 0.18 || rtt >= 600;
      const bad = loss >= 0.07 || rtt >= 320 || eff === '3g';
      const good = !saveData && eff !== '3g' && loss < 0.025 && (sample?.rttMs == null || rtt < 140);

      let next = tier;
      if (severe) {
        next = 'audio';
        badStreak = 0;
        goodStreak = 0;
      } else if (bad) {
        badStreak++;
        goodStreak = 0;
        if (badStreak >= 2 || loss >= 0.12 || rtt >= 450) {
          next = stepDown(1);
          badStreak = 0;
        }
      } else if (good) {
        badStreak = 0;
        goodStreak++;
        if (goodStreak >= 3 && t - lastChange >= cooldownMs) {
          next = stepUp();
          goodStreak = 0;
        }
      } else {
        badStreak = 0;
        goodStreak = 0;
      }

      if (next !== tier) {
        tier = next;
        lastChange = t;
        return { tier, changed: true };
      }
      return { tier, changed: false };
    },
  };
}

/**
 * Tune Opus SDP fmtp line for low-latency voice:
 * - usedtx=1 sends zero packets during silence
 * - useinbandfec=1 recovers from light packet loss smoothly
 * - maxaveragebitrate=24000 keeps voice crisp at tiny bandwidth
 */
export function tuneOpusSdp(sdp) {
  if (typeof sdp !== 'string' || !sdp.includes('opus/48000')) return sdp;
  const match = /a=rtpmap:(\d+)\s+opus\/48000/i.exec(sdp);
  if (!match) return sdp;
  const pt = match[1];
  const params = `maxaveragebitrate=${AUDIO_MAX_BITRATE};usedtx=1;useinbandfec=1;stereo=0`;
  const fmtpRe = new RegExp(`(a=fmtp:${pt}\\s+)([^\\r\\n]+)`, 'i');
  if (fmtpRe.test(sdp)) {
    return sdp.replace(fmtpRe, (_, prefix, existing) => {
      const merged = existing
        .replace(/;?maxaveragebitrate=\d+/gi, '')
        .replace(/;?usedtx=\d+/gi, '')
        .replace(/;?useinbandfec=\d+/gi, '')
        .replace(/;?stereo=\d+/gi, '')
        .replace(/^;/, '');
      return `${prefix}${merged ? `${merged};` : ''}${params}`;
    });
  }
  return sdp.replace(new RegExp(`(a=rtpmap:${pt}[^\\r\\n]+\\r?\\n)`, 'i'), `$1a=fmtp:${pt} ${params}\r\n`);
}
