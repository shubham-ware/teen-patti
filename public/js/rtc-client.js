import {
  AUDIO_MAX_BITRATE,
  createTierController,
  encodingParamsFor,
  initialTierFromConnection,
  summarizeStats,
  tuneOpusSdp,
} from './rtc-adapt.js';
import { toast } from './fx.js';

const STATS_INTERVAL_MS = 2000;
const SPEAKING_INTERVAL_MS = 120;
const SPEAKING_THRESHOLD = 0.032;

const VIDEO_CONSTRAINTS = {
  width: { ideal: 300, max: 360 },
  height: { ideal: 200, max: 240 },
  aspectRatio: { ideal: 1.5 }, // matches Option B landscape seat bezel with zero canvas copying
  frameRate: { ideal: 20, max: 24 },
  facingMode: 'user',
};

const AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true, // disabled automatically when RNNoise WASM AudioWorklet is active
  autoGainControl: true,
  channelCount: 1,
};

/**
 * Zero-relay WebRTC peer-to-peer mesh client for live table video & audio.
 * - Uses Socket.IO for lightweight SDP/ICE/state signaling only.
 * - Automatically adapts video bitrate/fps/resolution to real-time network stats.
 * - Gracefully drops to audio-only under heavy packet loss/latency while protecting voice.
 */
export function createRtcClient({ getSocket, getIceServers = () => [], onChange = () => {} }) {
  let tableId = null;
  let active = false;
  let joining = false;
  let micOn = false;
  let camOn = false;
  let noiseFilterOn = true;
  let noiseNode = null;
  let noiseDest = null;
  let rawAudioTrack = null;
  let wasmBinaryCache = null;
  let workletLoaded = false;
  let echoMuteCount = 0; // > 0 while soundboard audio plays locally, prevents mic feedback echo
  let localStream = null;
  let localSpeaking = false;

  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
  const tierCtrl = createTierController({ initialTier: initialTierFromConnection(conn) });

  /** socketId -> { socketId, userId, pc, stream, audio, video, netTier, speaking, connState, prevStats, videoSender, audioSender } */
  const peers = new Map();
  /** userId -> <audio> element playing remote audio (video renders inside seat boxes) */
  const audioEls = new Map();
  let audioCtx = null;
  let localAnalyser = null;
  const remoteAnalysers = new Map(); // socketId -> { analyser, data }

  let statsTimer = null;
  let speakTimer = null;
  let iceServers = [];

  const emit = (ev, payload = {}) => new Promise((resolve) => {
    const s = getSocket();
    if (!s?.connected) return resolve({ ok: false, error: 'Not connected' });
    s.timeout(6000).emit(ev, payload, (err, res) => {
      resolve(err ? { ok: false, error: 'No reply from server' } : res);
    });
  });

  const snapshot = () => {
    const byUser = new Map();
    for (const p of peers.values()) {
      byUser.set(p.userId, {
        socketId: p.socketId,
        userId: p.userId,
        stream: p.stream,
        audio: p.audio,
        video: p.video,
        netTier: p.netTier,
        speaking: p.speaking,
        connState: p.connState,
      });
    }
    return {
      active,
      joining,
      tableId,
      micOn,
      camOn,
      noiseFilterOn,
      netTier: tierCtrl.tier,
      localStream,
      localSpeaking,
      peers: byUser,
    };
  };

  const notify = () => onChange(snapshot());

  const ensureAudioCtx = () => {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* ignore */ }
    }
    if (audioCtx?.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  };

  const attachLocalMeter = (stream) => {
    localAnalyser = null;
    if (!stream?.getAudioTracks().length) return;
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      localAnalyser = { analyser, data: new Uint8Array(analyser.frequencyBinCount) };
    } catch { /* ignore */ }
  };

  const attachRemoteMeter = (socketId, stream) => {
    remoteAnalysers.delete(socketId);
    if (!stream?.getAudioTracks().length) return;
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      remoteAnalysers.set(socketId, { analyser, data: new Uint8Array(analyser.frequencyBinCount) });
    } catch { /* ignore */ }
  };

  const rmsOf = (entry) => {
    if (!entry) return 0;
    entry.analyser.getByteTimeDomainData(entry.data);
    let sum = 0;
    for (let i = 0; i < entry.data.length; i++) {
      const v = (entry.data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / entry.data.length);
  };

  const syncAudioEl = (peer) => {
    let el = audioEls.get(peer.socketId);
    if (!peer.stream || !peer.stream.getAudioTracks().length) {
      if (el) { el.srcObject = null; el.remove(); audioEls.delete(peer.socketId); }
      return;
    }
    if (!el) {
      el = document.createElement('audio');
      el.autoplay = true;
      el.playsInline = true;
      el.hidden = true;
      document.body.appendChild(el);
      audioEls.set(peer.socketId, el);
    }
    if (el.srcObject !== peer.stream) el.srcObject = peer.stream;
    el.muted = false;
    el.play().catch(() => {});
  };

  const applySenderParams = async (peer) => {
    if (peer.videoSender) {
      try {
        const params = peer.videoSender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        const cfg = encodingParamsFor(tierCtrl.tier, peers.size);
        params.encodings[0].active = camOn && cfg.active;
        if (cfg.active) {
          params.encodings[0].maxBitrate = cfg.maxBitrate;
          params.encodings[0].maxFramerate = cfg.maxFramerate;
          params.encodings[0].scaleResolutionDownBy = cfg.scaleResolutionDownBy;
        }
        params.degradationPreference = 'maintain-framerate';
        await peer.videoSender.setParameters(params);
      } catch { /* browser may reject until connected */ }
    }
    if (peer.audioSender) {
      try {
        const params = peer.audioSender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = AUDIO_MAX_BITRATE;
        params.encodings[0].active = true;
        await peer.audioSender.setParameters(params);
      } catch { /* ignore */ }
    }
  };

  const applyAllSenders = () => {
    for (const p of peers.values()) applySenderParams(p);
  };

  const pushMediaState = () => {
    if (!active) return;
    emit('rtc:media-state', { audio: micOn, video: camOn, netTier: tierCtrl.tier });
  };

  const startTimers = () => {
    if (!statsTimer) {
      statsTimer = setInterval(async () => {
        if (!active || peers.size === 0) return;
        let worstRtt = null;
        let worstLoss = 0;
        for (const p of peers.values()) {
          if (p.pc.connectionState !== 'connected' && p.pc.iceConnectionState !== 'connected') continue;
          try {
            const report = await p.pc.getStats();
            const summary = summarizeStats(report, p.prevStats);
            p.prevStats = summary;
            if (summary.rttMs != null && (worstRtt == null || summary.rttMs > worstRtt)) worstRtt = summary.rttMs;
            if (summary.lossRatio > worstLoss) worstLoss = summary.lossRatio;
          } catch { /* ignore closed peer */ }
        }
        if (worstRtt !== null || worstLoss > 0 || conn?.saveData) {
          const { changed } = tierCtrl.update({ rttMs: worstRtt, lossRatio: worstLoss }, conn);
          if (changed) {
            applyAllSenders();
            pushMediaState();
            notify();
          }
        }
      }, STATS_INTERVAL_MS);
    }

    if (!speakTimer) {
      speakTimer = setInterval(() => {
        if (!active) return;
        let dirty = false;
        const ls = micOn && rmsOf(localAnalyser) > SPEAKING_THRESHOLD;
        if (ls !== localSpeaking) { localSpeaking = ls; dirty = true; }
        for (const p of peers.values()) {
          const entry = remoteAnalysers.get(p.socketId);
          const sp = Boolean(p.audio) && rmsOf(entry) > SPEAKING_THRESHOLD;
          if (sp !== p.speaking) { p.speaking = sp; dirty = true; }
        }
        if (dirty) notify();
      }, SPEAKING_INTERVAL_MS);
    }
  };

  const stopTimers = () => {
    clearInterval(statsTimer);
    clearInterval(speakTimer);
    statsTimer = null;
    speakTimer = null;
  };

  const closePeer = (socketId) => {
    const p = peers.get(socketId);
    if (!p) return;
    peers.delete(socketId);
    remoteAnalysers.delete(socketId);
    const el = audioEls.get(socketId);
    if (el) { el.srcObject = null; el.remove(); audioEls.delete(socketId); }
    try { p.pc.close(); } catch { /* ignore */ }
  };

  const createPeer = (meta, shouldOffer = false) => {
    closePeer(meta.socketId);
    const pc = new RTCPeerConnection({ iceServers: iceServers.length ? iceServers : getIceServers() });
    const peer = {
      socketId: meta.socketId,
      userId: meta.userId,
      pc,
      stream: new MediaStream(),
      audio: Boolean(meta.audio),
      video: Boolean(meta.video),
      netTier: meta.netTier || 'high',
      speaking: false,
      connState: 'connecting',
      prevStats: null,
      videoSender: null,
      audioSender: null,
      makingOffer: false,
      polite: String(getSocket()?.id || '') < String(meta.socketId),
    };
    peers.set(meta.socketId, peer);

    if (localStream) {
      for (const track of localStream.getTracks()) {
        const sender = pc.addTrack(track, localStream);
        if (track.kind === 'video') peer.videoSender = sender;
        if (track.kind === 'audio') peer.audioSender = sender;
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        emit('rtc:ice', { to: peer.socketId, candidate: ev.candidate.toJSON() });
      }
    };

    pc.ontrack = (ev) => {
      if (ev.track) {
        const exists = peer.stream.getTracks().some((t) => t.id === ev.track.id);
        if (!exists) peer.stream.addTrack(ev.track);
      }
      if (ev.track.kind === 'audio') {
        syncAudioEl(peer);
        attachRemoteMeter(peer.socketId, peer.stream);
      }
      notify();
    };

    pc.onconnectionstatechange = () => {
      peer.connState = pc.connectionState;
      if (pc.connectionState === 'connected') applySenderParams(peer);
      if (pc.connectionState === 'failed') {
        try { pc.restartIce(); } catch { /* ignore */ }
      }
      notify();
    };

    if (shouldOffer) {
      sendOffer(peer);
    }
    return peer;
  };

  const sendOffer = async (peer) => {
    try {
      peer.makingOffer = true;
      const offer = await peer.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
      const tuned = { type: offer.type, sdp: tuneOpusSdp(offer.sdp) };
      await peer.pc.setLocalDescription(tuned);
      await emit('rtc:offer', { to: peer.socketId, sdp: tuned });
    } catch { /* peer may have closed */ } finally {
      peer.makingOffer = false;
    }
  };

  const acquireLocalStream = async ({ wantAudio = true, wantVideo = true } = {}) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('Camera/mic requires HTTPS or localhost in this browser', 'err');
      return null;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: wantAudio ? AUDIO_CONSTRAINTS : false,
        video: wantVideo ? VIDEO_CONSTRAINTS : false,
      });
      return s;
    } catch {
      if (wantVideo && wantAudio) {
        // Camera unavailable or denied: fall back smoothly to audio-only.
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: false });
          toast('Camera unavailable — joined with mic only');
          return audioOnly;
        } catch {
          toast('Microphone permission denied', 'err');
          return null;
        }
      }
      toast(wantVideo ? 'Camera permission denied' : 'Microphone permission denied', 'err');
      return null;
    }
  };

  const attachTracksToAllPeers = async () => {
    if (!localStream) return;
    for (const peer of peers.values()) {
      let added = false;
      for (const track of localStream.getTracks()) {
        const sender = peer.pc.getSenders().find((s) => s.track?.kind === track.kind);
        if (sender) {
          await sender.replaceTrack(track).catch(() => {});
          if (track.kind === 'video') peer.videoSender = sender;
          if (track.kind === 'audio') peer.audioSender = sender;
        } else {
          const ns = peer.pc.addTrack(track, localStream);
          if (track.kind === 'video') peer.videoSender = ns;
          if (track.kind === 'audio') peer.audioSender = ns;
          added = true;
        }
      }
      await applySenderParams(peer);
      if (added) sendOffer(peer);
    }
  };

  async function join(tid, { audio = true, video = true } = {}) {
    if (joining) return false;
    if (active && tableId === tid) return true;
    if (active && tableId !== tid) leave();
    if (tid == null) return false;
    joining = true;
    tableId = tid;
    notify();

    const stream = await acquireLocalStream({ wantAudio: true, wantVideo: video });
    if (!stream) {
      joining = false;
      tableId = null;
      notify();
      return false;
    }
    localStream = stream;
    const hasAudio = stream.getAudioTracks().length > 0;
    const hasVideo = stream.getVideoTracks().length > 0;
    // Optionally route mic audio through off-thread RNNoise WASM AudioWorklet (keeps echoCancellation native).
    if (hasAudio && noiseFilterOn) {
      const processed = await maybeEnableNoiseFilter(stream);
      if (processed) rawAudioTrack = processed.oldTrack;
    }
    micOn = hasAudio && audio;
    camOn = hasVideo && video;
    stream.getAudioTracks().forEach((t) => { t.enabled = micOn && echoMuteCount === 0; });
    stream.getVideoTracks().forEach((t) => { t.enabled = camOn; });
    attachLocalMeter(stream);

    const res = await emit('rtc:join', { audio: micOn, video: camOn, netTier: tierCtrl.tier });
    joining = false;
    if (!res?.ok) {
      stopLocalStream();
      tableId = null;
      toast(res?.error || 'Could not join live video', 'err');
      notify();
      return false;
    }

    active = true;
    iceServers = Array.isArray(res.iceServers) && res.iceServers.length ? res.iceServers : getIceServers();
    for (const meta of res.peers || []) {
      createPeer(meta, true); // newcomer initiates offers to existing peers
    }
    startTimers();
    notify();
    return true;
  }

  async function maybeEnableNoiseFilter(stream) {
    try {
      const ctx = ensureAudioCtx();
      if (!ctx?.audioWorklet || !stream.getAudioTracks().length) return null;
      if (!wasmBinaryCache) {
        const res = await fetch('/wasm/rnnoise.wasm');
        if (!res.ok) return null;
        wasmBinaryCache = await res.arrayBuffer();
      }
      if (!workletLoaded) {
        await ctx.audioWorklet.addModule('/js/rtc-noise-worklet.js');
        workletLoaded = true;
      }
      const src = ctx.createMediaStreamSource(stream);
      noiseNode = new AudioWorkletNode(ctx, 'rnnoise-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        processorOptions: { wasmBinary: wasmBinaryCache, enabled: noiseFilterOn },
      });
      noiseDest = ctx.createMediaStreamDestination();
      src.connect(noiseNode);
      noiseNode.connect(noiseDest);
      const outTrack = noiseDest.stream.getAudioTracks()[0];
      if (!outTrack) return null;
      outTrack.enabled = micOn && echoMuteCount === 0;
      const oldTrack = stream.getAudioTracks()[0];
      stream.removeTrack(oldTrack);
      stream.addTrack(outTrack);
      return { oldTrack, outTrack };
    } catch {
      return null; // fall back silently to raw getUserMedia audio
    }
  }

  function toggleNoiseFilter() {
    noiseFilterOn = !noiseFilterOn;
    if (noiseNode) noiseNode.port.postMessage({ enabled: noiseFilterOn });
    notify();
    return noiseFilterOn;
  }

  const stopLocalStream = () => {
    if (noiseNode) { try { noiseNode.disconnect(); } catch { /* ignore */ } noiseNode = null; }
    if (noiseDest) { noiseDest.stream.getTracks().forEach((t) => t.stop()); noiseDest = null; }
    if (rawAudioTrack) { try { rawAudioTrack.stop(); } catch { /* ignore */ } rawAudioTrack = null; }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    localAnalyser = null;
    localSpeaking = false;
  };

  function leave() {
    if (!active && !localStream) { tableId = null; return; }
    emit('rtc:leave');
    stopTimers();
    for (const sid of [...peers.keys()]) closePeer(sid);
    stopLocalStream();
    active = false;
    joining = false;
    micOn = false;
    camOn = false;
    tableId = null;
    notify();
  }

  async function toggleMic(tid = tableId) {
    if (!active) return join(tid, { audio: true, video: false });
    micOn = !micOn;
    if (localStream) localStream.getAudioTracks().forEach((t) => { t.enabled = micOn && echoMuteCount === 0; });
    if (!micOn) localSpeaking = false;
    pushMediaState();
    notify();
    return true;
  }

  /**
   * Temporarily suppress the local mic track while soundboard audio plays out of speakers
   * so it doesn't echo back into the WebRTC call (ref-counted for overlapping clips).
   */
  function setEchoMute(muted) {
    echoMuteCount = Math.max(0, echoMuteCount + (muted ? 1 : -1));
    if (localStream) {
      const enabled = micOn && echoMuteCount === 0;
      localStream.getAudioTracks().forEach((t) => { t.enabled = enabled; });
    }
    if (echoMuteCount > 0) localSpeaking = false;
  }

  async function toggleCam(tid = tableId) {
    if (!active) return join(tid, { audio: true, video: true });
    if (!camOn && (!localStream || localStream.getVideoTracks().length === 0)) {
      const camStream = await acquireLocalStream({ wantAudio: false, wantVideo: true });
      const vTrack = camStream?.getVideoTracks()[0];
      if (!vTrack) return false;
      localStream.addTrack(vTrack);
      camOn = true;
      await attachTracksToAllPeers();
      pushMediaState();
      notify();
      return true;
    }
    camOn = !camOn;
    if (localStream) localStream.getVideoTracks().forEach((t) => { t.enabled = camOn; });
    applyAllSenders();
    pushMediaState();
    notify();
    return true;
  }

  // ---------- Socket signaling handlers ----------
  const bindSocket = (socket) => {
    if (!socket) return;
    socket.on('rtc:peer-joined', (meta) => {
      if (!active || meta.tableId !== tableId) return;
      createPeer(meta, false); // wait for newcomer's offer
      notify();
    });
    socket.on('rtc:peer-left', ({ socketId, tableId: tid }) => {
      if (tid !== tableId) return;
      closePeer(socketId);
      applyAllSenders();
      notify();
    });
    socket.on('rtc:peer-state', (meta) => {
      if (!active || meta.tableId !== tableId) return;
      const peer = peers.get(meta.socketId);
      if (!peer) return;
      peer.audio = Boolean(meta.audio);
      peer.video = Boolean(meta.video);
      peer.netTier = meta.netTier || peer.netTier;
      if (!peer.audio) peer.speaking = false;
      notify();
    });
    socket.on('rtc:offer', async ({ from, fromUserId, tableId: tid, sdp }) => {
      if (!active || tid !== tableId) return;
      let peer = peers.get(from);
      if (!peer) peer = createPeer({ socketId: from, userId: fromUserId, audio: true, video: true }, false);
      try {
        const collision = peer.makingOffer || peer.pc.signalingState !== 'stable';
        if (collision && !peer.polite) return;
        await peer.pc.setRemoteDescription(sdp);
        const answer = await peer.pc.createAnswer();
        const tuned = { type: answer.type, sdp: tuneOpusSdp(answer.sdp) };
        await peer.pc.setLocalDescription(tuned);
        await emit('rtc:answer', { to: from, sdp: tuned });
      } catch { /* ignore stale SDP */ }
    });
    socket.on('rtc:answer', async ({ from, tableId: tid, sdp }) => {
      if (!active || tid !== tableId) return;
      const peer = peers.get(from);
      if (!peer) return;
      try {
        await peer.pc.setRemoteDescription(sdp);
        applySenderParams(peer);
      } catch { /* ignore stale SDP */ }
    });
    socket.on('rtc:ice', async ({ from, tableId: tid, candidate }) => {
      if (!active || tid !== tableId) return;
      const peer = peers.get(from);
      if (!peer) return;
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch { /* ignore out-of-order ICE */ }
    });
  };

  if (conn?.addEventListener) {
    conn.addEventListener('change', () => {
      if (!active) return;
      const next = initialTierFromConnection(conn);
      tierCtrl.setTier(next);
      applyAllSenders();
      pushMediaState();
      notify();
    });
  }

  return {
    join,
    leave,
    toggleMic,
    toggleCam,
    toggleNoiseFilter,
    setEchoMute,
    bindSocket,
    getState: snapshot,
    onTableChanged(newTableId) {
      if (active && tableId !== newTableId) leave();
    },
    unlockAudio() {
      ensureAudioCtx();
      for (const el of audioEls.values()) el.play().catch(() => {});
    },
  };
}
