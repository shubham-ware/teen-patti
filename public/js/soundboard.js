import { SOUNDBOARD_ITEMS, SOUNDBOARD_BY_ID } from './soundboard-list.js';
import { isMuted } from './sound.js';

/**
 * Soundboard quick-chat player & popover wired to the existing topbar menu.
 * Respects global mute, caps overlapping playback per user, and shows a brief
 * floating label over the sender's seat box.
 */
export function createSoundboard({ send, seatElOf = () => null, onPlayState = () => {} }) {
  const menu = document.getElementById('sb-menu');
  const btn = document.getElementById('btn-sb');
  const pop = document.getElementById('sb-pop');
  const players = new Map(); // userId -> active HTMLAudioElement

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
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        send('soundboard:play', { soundId: item.id });
        pop.hidden = true;
      });
      pop.appendChild(b);
    }
  }

  if (btn && pop) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      pop.hidden = !pop.hidden;
      const reactPop = document.getElementById('react-pop');
      if (reactPop) reactPop.hidden = true;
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
