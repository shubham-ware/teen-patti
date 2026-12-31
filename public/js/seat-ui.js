import { fmt } from './cards.js';
import { speed } from './fx.js';

/** Seat and session pieces shared by the Teen Patti and poker table screens. */
const $ = (id) => document.getElementById(id);

export const hueOf = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const initials = (name) => {
  const parts = String(name).trim().split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : String(name).slice(0, 2)).toUpperCase();
};

/** Balance text that counts up when someone wins chips. */
export function setChips(el, value, animate) {
  const prev = Number(el.dataset.v);
  el.dataset.v = value;
  cancelAnimationFrame(el.raf);
  clearTimeout(el.wait);
  if (!animate || !(value > prev)) { el.textContent = fmt(value); return; }
  el.textContent = fmt(prev);
  el.wait = setTimeout(() => { // start once the chips have landed
    const t0 = performance.now();
    const dur = speed(900);
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = fmt(Math.round(prev + (value - prev) * k));
      if (k < 1) el.raf = requestAnimationFrame(step);
    };
    el.raf = requestAnimationFrame(step);
  }, speed(1500));
}

let sessionWired = false;
/** The card you get when you leave your seat: how the time at the table went. */
export function showSession(e) {
  if (!sessionWired) { // the Close button, wired once for both table screens
    sessionWired = true;
    $('session-close').addEventListener('click', () => { $('session-modal').hidden = true; });
  }
  const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n))}`;
  const net = $('session-net');
  net.textContent = e.net > 0 ? `You left ${fmt(e.net)} up` : e.net < 0 ? `You left ${fmt(-e.net)} down` : 'You left even';
  net.className = `session-net ${e.net > 0 ? 'up' : e.net < 0 ? 'down' : ''}`;
  const rows = [
    ['Chips when you sat down', fmt(e.startChips)],
    ['Rebuys (admin top-ups)', e.topUps ? `+${fmt(e.topUps)}` : 'none'],
    ['Chips when you left', fmt(e.endChips)],
    ['Won or lost at the table', signed(e.net)],
    ['Hands played', `${e.hands}`],
    ['Hands won', e.hands ? `${e.wins} (${Math.round((100 * e.wins) / e.hands)}%)` : '0'],
    ['Time at the table', e.minutes < 1 ? 'under a minute' : `${e.minutes} min`],
  ];
  const list = $('session-list');
  list.innerHTML = '';
  for (const [k, val] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = val;
    list.append(dt, dd);
  }
  $('session-modal').hidden = false;
}

const TIER_TITLES = { high: 'Good connection (HD)', medium: 'Balanced connection', low: 'Low bandwidth — reduced video', audio: 'Poor connection — audio only' };
const SVG_MIC_ON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/></svg>';
const SVG_MIC_OFF = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 10M5 10v0a7 7 0 0 0 11.95 4.95"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/></svg>';
const SVG_CAM_ON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><polygon points="22 8 16 12 22 16 22 8"/></svg>';
const SVG_CAM_OFF = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M10.66 6H14a2 2 0 0 1 2 2v2.34l1 1L22 8v8"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/></svg>';

/** Attach live video, speaking ring, mic badge, net dot and mic/cam controls to a seat element once. */
export function wireSeatRtc(seatEl, { onToggleMic, onToggleCam } = {}) {
  const avatar = seatEl.querySelector('.avatar');
  if (!avatar || avatar.querySelector('.seat-video')) return;

  const video = document.createElement('video');
  video.className = 'seat-video';
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true; // audio plays via dedicated remote <audio> elements
  video.hidden = true;
  avatar.prepend(video);

  const micBadge = document.createElement('span');
  micBadge.className = 'seat-mic-badge';
  micBadge.hidden = true;
  avatar.appendChild(micBadge);

  const netDot = document.createElement('span');
  netDot.className = 'seat-net-dot';
  netDot.hidden = true;
  avatar.appendChild(netDot);

  const controls = document.createElement('div');
  controls.className = 'seat-rtc';
  controls.hidden = true;
  controls.innerHTML = `
    <button class="seat-rtc-btn mic" type="button" title="Mic on/off" aria-label="Toggle microphone">${SVG_MIC_ON}</button>
    <button class="seat-rtc-btn cam" type="button" title="Camera on/off" aria-label="Toggle camera">${SVG_CAM_ON}</button>`;
  controls.querySelector('.mic').addEventListener('click', (ev) => { ev.stopPropagation(); onToggleMic?.(); });
  controls.querySelector('.cam').addEventListener('click', (ev) => { ev.stopPropagation(); onToggleCam?.(); });
  seatEl.appendChild(controls);
}

/** Update live camera/mic UI inside an occupied seat box without restarting video playback. */
export function syncSeatRtc(seatEl, { userId = null, isMe = false, rtcState = null } = {}) {
  const video = seatEl.querySelector('.seat-video');
  const micBadge = seatEl.querySelector('.seat-mic-badge');
  const netDot = seatEl.querySelector('.seat-net-dot');
  const controls = seatEl.querySelector('.seat-rtc');
  if (!video || !micBadge || !netDot || !controls) return;

  if (userId == null) {
    video.hidden = true;
    if (video.srcObject) video.srcObject = null;
    micBadge.hidden = true;
    netDot.hidden = true;
    controls.hidden = true;
    seatEl.classList.remove('has-video', 'speaking');
    return;
  }

  let stream = null;
  let showVideo = false;
  let speaking = false;
  let micOn = false;
  let netTier = null;

  if (isMe) {
    const active = Boolean(rtcState?.active);
    stream = rtcState?.localStream ?? null;
    micOn = Boolean(rtcState?.micOn);
    showVideo = Boolean(active && rtcState?.camOn && stream?.getVideoTracks().some((t) => t.enabled));
    speaking = Boolean(active && rtcState?.localSpeaking);
    netTier = active ? (rtcState?.netTier || 'high') : null;

    controls.hidden = false;
    const micBtn = controls.querySelector('.mic');
    const camBtn = controls.querySelector('.cam');
    micBtn.classList.toggle('on', active && micOn);
    micBtn.classList.toggle('off', active && !micOn);
    micBtn.innerHTML = !active || micOn ? SVG_MIC_ON : SVG_MIC_OFF;
    micBtn.setAttribute('aria-pressed', String(active && micOn));
    micBtn.title = !active ? 'Turn mic on (join live voice)' : micOn ? 'Mute mic' : 'Unmute mic';

    camBtn.classList.toggle('on', active && Boolean(rtcState?.camOn));
    camBtn.classList.toggle('off', active && !rtcState?.camOn);
    camBtn.innerHTML = !active || rtcState?.camOn ? SVG_CAM_ON : SVG_CAM_OFF;
    camBtn.setAttribute('aria-pressed', String(active && Boolean(rtcState?.camOn)));
    camBtn.title = !active ? 'Turn camera on (join live video)' : rtcState?.camOn ? 'Turn camera off' : 'Turn camera on';
    micBadge.hidden = true;
  } else {
    controls.hidden = true;
    const peer = rtcState?.peers?.get(userId) ?? null;
    if (peer) {
      stream = peer.stream;
      micOn = Boolean(peer.audio);
      const hasLiveVideo = Boolean(peer.stream?.getVideoTracks().length);
      showVideo = Boolean(peer.video && hasLiveVideo && peer.netTier !== 'audio');
      speaking = Boolean(peer.speaking);
      netTier = peer.netTier || 'high';
      micBadge.hidden = micOn;
      micBadge.classList.toggle('muted', !micOn);
      micBadge.textContent = '🔇';
      micBadge.title = micOn ? 'Mic on' : 'Mic muted';
    } else {
      micBadge.hidden = true;
    }
  }

  seatEl.classList.toggle('has-video', showVideo);
  seatEl.classList.toggle('speaking', speaking);

  if (showVideo && stream) {
    if (video.srcObject !== stream) video.srcObject = stream;
    video.hidden = false;
    video.play?.().catch(() => {});
  } else {
    video.hidden = true;
    if (video.srcObject) video.srcObject = null;
  }

  if (netTier) {
    netDot.hidden = false;
    netDot.className = `seat-net-dot ${netTier}`;
    netDot.title = TIER_TITLES[netTier] || netTier;
  } else {
    netDot.hidden = true;
  }
}
