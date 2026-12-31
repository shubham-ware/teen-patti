import { createRateLimit } from './rate-limit.js';

export const DEFAULT_ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

export const VALID_TIERS = new Set(['high', 'medium', 'low', 'audio']);
export const MAX_SDP_BYTES = 64 * 1024;
export const MAX_ICE_BYTES = 4 * 1024;

/**
 * Parse ICE servers (STUN/TURN) from env vars without requiring any extra config.
 * Supports RTC_ICE_SERVERS (JSON array) or TURN_URL (+ optional TURN_USERNAME / TURN_CREDENTIAL).
 */
export function iceServersFromEnv(env = process.env) {
  if (env.RTC_ICE_SERVERS) {
    try {
      const parsed = JSON.parse(env.RTC_ICE_SERVERS);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      console.warn('[teen-patti] Invalid RTC_ICE_SERVERS JSON — falling back to default STUN');
    }
  }
  const servers = DEFAULT_ICE_SERVERS.map((s) => ({ urls: [...s.urls] }));
  if (env.TURN_URL) {
    const turn = { urls: String(env.TURN_URL).split(',').map((u) => u.trim()).filter(Boolean) };
    if (env.TURN_USERNAME) turn.username = env.TURN_USERNAME;
    if (env.TURN_CREDENTIAL) turn.credential = env.TURN_CREDENTIAL;
    if (turn.urls.length) servers.push(turn);
  }
  return servers;
}

const cleanTier = (t) => (VALID_TIERS.has(t) ? t : 'high');

function jsonSizeOk(obj, maxBytes) {
  if (!obj || typeof obj !== 'object') return false;
  try {
    return Buffer.byteLength(JSON.stringify(obj), 'utf8') <= maxBytes;
  } catch {
    return false;
  }
}

/**
 * Lightweight, zero-relay WebRTC signaling hub scoped strictly to open table rooms.
 * Media flows peer-to-peer (DTLS-SRTP); this server only relays tiny SDP/ICE/state messages.
 */
export function createRtcHub({ io, iceServers = DEFAULT_ICE_SERVERS } = {}) {
  /** tableId -> Map<socketId, { socketId, userId, audio, video, netTier }> */
  const tables = new Map();
  /** socketId -> tableId */
  const socketTable = new Map();
  let messagesTotal = 0;
  let bytesRelayed = 0;
  let offersTotal = 0;
  let answersTotal = 0;
  let iceTotal = 0;

  const trackRelay = (kind, payload) => {
    messagesTotal++;
    if (kind === 'offer') offersTotal++;
    else if (kind === 'answer') answersTotal++;
    else if (kind === 'ice') iceTotal++;
    if (payload) {
      try { bytesRelayed += Buffer.byteLength(JSON.stringify(payload), 'utf8'); } catch { /* ignore */ }
    }
  };

  const stats = () => {
    let peers = 0;
    let videoPeers = 0;
    let audioPeers = 0;
    for (const room of tables.values()) {
      for (const p of room.values()) {
        peers++;
        if (p.video) videoPeers++;
        if (p.audio) audioPeers++;
      }
    }
    return {
      tables: tables.size,
      peers,
      videoPeers,
      audioPeers,
      messagesTotal,
      bytesRelayed,
      offersTotal,
      answersTotal,
      iceTotal,
    };
  };

  const peerList = (tableId, excludeSocketId = null) => {
    const room = tables.get(tableId);
    if (!room) return [];
    const out = [];
    for (const p of room.values()) {
      if (p.socketId !== excludeSocketId) out.push({ ...p });
    }
    return out;
  };

  const leave = (socket) => {
    const tid = socketTable.get(socket.id);
    if (tid === undefined) return;
    socketTable.delete(socket.id);
    const room = tables.get(tid);
    if (!room) return;
    const peer = room.get(socket.id);
    room.delete(socket.id);
    if (room.size === 0) tables.delete(tid);
    if (peer) {
      for (const otherId of room.keys()) {
        io.to(otherId).emit('rtc:peer-left', { socketId: peer.socketId, userId: peer.userId, tableId: tid });
      }
    }
  };

  const closeTable = (tableId) => {
    const room = tables.get(tableId);
    if (!room) return;
    for (const sid of room.keys()) socketTable.delete(sid);
    tables.delete(tableId);
  };

  const requireSameTable = (sender, toSocketId) => {
    const tid = socketTable.get(sender.id);
    if (tid === undefined) throw new Error('Join live voice/video first');
    if (typeof toSocketId !== 'string' || !toSocketId || toSocketId === sender.id) throw new Error('Invalid peer');
    const room = tables.get(tid);
    if (!room?.has(toSocketId)) throw new Error('That player is not connected to live video');
    return tid;
  };

  const attach = (socket) => {
    const signalLimit = createRateLimit({ limit: 120, windowMs: 5000 }); // allows fast trickle-ICE bursts
    const onRtc = (ev, fn) => socket.on(ev, (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!signalLimit.hit('rtc')) return reply({ ok: false, error: 'Slow down' });
      try {
        const res = fn(payload ?? {});
        reply({ ok: true, ...(res ?? {}) });
      } catch (e) {
        reply({ ok: false, error: e.message });
      }
    });

    onRtc('rtc:join', ({ audio = false, video = false, netTier = 'high' }) => {
      const tid = socket.data.tableId;
      if (tid == null) throw new Error('Open a table first');
      if (socketTable.get(socket.id) !== tid) leave(socket);
      let room = tables.get(tid);
      if (!room) {
        room = new Map();
        tables.set(tid, room);
      }
      const peer = {
        socketId: socket.id,
        userId: socket.data.userId,
        audio: Boolean(audio),
        video: Boolean(video),
        netTier: cleanTier(netTier),
      };
      room.set(socket.id, peer);
      socketTable.set(socket.id, tid);
      for (const otherId of room.keys()) {
        if (otherId !== socket.id) io.to(otherId).emit('rtc:peer-joined', { ...peer, tableId: tid });
      }
      return { tableId: tid, iceServers, peers: peerList(tid, socket.id) };
    });

    onRtc('rtc:leave', () => {
      leave(socket);
    });

    onRtc('rtc:media-state', ({ audio, video, netTier }) => {
      const tid = socketTable.get(socket.id);
      const room = tid !== undefined ? tables.get(tid) : null;
      const peer = room?.get(socket.id);
      if (!peer) throw new Error('Join live voice/video first');
      if (audio !== undefined) peer.audio = Boolean(audio);
      if (video !== undefined) peer.video = Boolean(video);
      if (netTier !== undefined) peer.netTier = cleanTier(netTier);
      for (const otherId of room.keys()) {
        if (otherId !== socket.id) {
          io.to(otherId).emit('rtc:peer-state', { ...peer, tableId: tid });
        }
      }
    });

    onRtc('rtc:offer', ({ to, sdp }) => {
      const tid = requireSameTable(socket, to);
      if (!jsonSizeOk(sdp, MAX_SDP_BYTES) || typeof sdp.sdp !== 'string' || sdp.type !== 'offer') {
        throw new Error('Invalid offer');
      }
      io.to(to).emit('rtc:offer', { from: socket.id, fromUserId: socket.data.userId, tableId: tid, sdp });
      trackRelay('offer', sdp);
    });

    onRtc('rtc:answer', ({ to, sdp }) => {
      const tid = requireSameTable(socket, to);
      if (!jsonSizeOk(sdp, MAX_SDP_BYTES) || typeof sdp.sdp !== 'string' || sdp.type !== 'answer') {
        throw new Error('Invalid answer');
      }
      io.to(to).emit('rtc:answer', { from: socket.id, fromUserId: socket.data.userId, tableId: tid, sdp });
      trackRelay('answer', sdp);
    });

    onRtc('rtc:ice', ({ to, candidate }) => {
      const tid = requireSameTable(socket, to);
      if (candidate !== null && !jsonSizeOk(candidate, MAX_ICE_BYTES)) {
        throw new Error('Invalid ICE candidate');
      }
      io.to(to).emit('rtc:ice', { from: socket.id, fromUserId: socket.data.userId, tableId: tid, candidate });
      trackRelay('ice', candidate);
    });
  };

  return { attach, leave, closeTable, peerList, stats, iceServers };
}
