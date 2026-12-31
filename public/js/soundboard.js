import { SOUNDBOARD_ITEMS, SOUNDBOARD_BY_ID, SOUNDBOARD_COOLDOWN_MS } from './soundboard-list.js';
import { isMuted } from './sound.js';
import { toast } from './fx.js';

const SVG_MUSIC = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

/**
 * Unified soundboard quick-chat player & popover.
 * Includes anti-spam cooldown countdown, respects global mute, caps overlapping playback
 * per user, and notifies rtc.setEchoMute so playback never echoes back through the mic.
 */
export function createSoundboard({ send, seatElOf = () => null, onPlayState = () => {} }) {
  const menu = document.getElementById('sb-menu');
  const btn = document.getElementById('btn-sb');
  const pop = document.getElementById('sb-pop');
  const players = new Map(); // userId -> active HTMLAudioElement
  let cooldownUntil = 0;
  let cdTimer = null;

  const paintCooldown = () => {
    if (!btn) return;
    const leftMs = cooldownUntil - Date.now();
    if (leftMs > 0) {
      const secs = Math.ceil(leftMs / 1000);
      btn.classList.add('cooling');
      btn.textContent = `${secs}s`;
      btn.title = `Soundboard cooling down (${secs}s)`;
    } else {
      clearInterval(cdTimer);
      cdTimer = null;
      btn.classList.remove('cooling');
      btn.innerHTML = SVG_MUSIC;
      btn.title = 'Soundboard';
    }
  };

  const startCooldown = (ms = SOUNDBOARD_COOLDOWN_MS) => {
    cooldownUntil = Math.max(cooldownUntil, Date.now() + ms);
    if (!cdTimer) cdTimer = setInterval(paintCooldown, 250);
    paintCooldown();
  };

  if (pop && !pop.childElementCount) {
    for (const item of SOUNDBOARD_ITEMS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sb-btn';
      b.dataset.sound = item.id;
      b.title = item.label;
      b.innerHTML = `<span class="sb-em"></span><span class="sb-lbl"></span>`;
      b.querySelector('.sb-em').textContent = item.emoji;
      b.querySelector('.sb-lbl').textContent = item.label;
      b.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (Date.now() < cooldownUntil) {
          toast(`Wait ${Math.ceil((cooldownUntil - Date.now()) / 1000)}s before playing another sound`, 'err');
          return;
        }
        pop.hidden = true;
        const r = await send('soundboard:play', { soundId: item.id });
        if (r?.skipped && r.retryAfterMs) {
          startCooldown(r.retryAfterMs);
          toast(`Soundboard cooling down (${Math.ceil(r.retryAfterMs / 1000)}s)`);
        } else if (r?.ok) {
          startCooldown(r.cooldownMs ?? SOUNDBOARD_COOLDOWN_MS);
        }
      });
      pop.appendChild(b);
    }
  }

  if (btn && pop) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (Date.now() < cooldownUntil) {
        toast(`Soundboard cooling down (${Math.ceil((cooldownUntil - Date.now()) / 1000)}s)`);
        return;
      }
      pop.hidden = !pop.hidden;
    });
    document.addEventListener('click', () => { pop.hidden = true; });
  }

  function showBubble(seatEl, text) {
    if (!seatEl) return;
    seatEl.querySelector('.sb-bubble')?.remove();
    const el = document.createElement('div');
    el.className = 'sb-bubble';
    el.textContent = text;
    seatEl.appendChild(el);
    setTimeout(() => el.remove(), 2300);
  }

  function onEvent(e) {
    if (e?.type !== 'soundboard') return;
    const item = SOUNDBOARD_BY_ID.get(e.soundId);
    if (!item) return;

    const seatEl = seatElOf(e.seat);
    showBubble(seatEl, `${item.emoji} ${item.label}`);

    if (isMuted()) return;
    const prev = players.get(e.userId);
    if (prev) {
      prev._sbRelease?.();
      try { prev.pause(); prev.currentTime = 0; } catch { /* ignore */ }
    }
    const audio = new Audio(item.file);
    audio.volume = 0.85;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (players.get(e.userId) === audio) players.delete(e.userId);
      onPlayState(false);
    };
    audio._sbRelease = release;
    players.set(e.userId, audio);
    onPlayState(true);
    audio.addEventListener('ended', release);
    audio.addEventListener('error', release);
    audio.play().catch(release);
  }

  function setVisible(show) {
    if (menu) menu.hidden = !show;
    if (!show && pop) pop.hidden = true;
  }

  return { onEvent, setVisible };
}
