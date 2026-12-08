import { fmt } from './cards.js';
import { toast } from './fx.js';

const $ = (id) => document.getElementById(id);

export function createAdmin({ send, getMe }) {
  const modal = $('admin-modal');
  const list = $('admin-users');
  const form = $('admin-settings');

  $('admin-resume').addEventListener('click', async () => {
    const r = await send('admin:resume');
    if (r.ok) toast('Table resumed');
    refresh();
  });

  async function refresh() {
    const r = await send('admin:users');
    if (!r.ok) return;
    $('admin-paused').hidden = r.paused !== 'saveFailed';
    renderUsers(r.users);
    renderModes(r.modes ?? []);
    for (const [k, val] of Object.entries(r.settings)) if (form.elements[k]) form.elements[k].value = val;
  }

  function renderModes(modes) {
    const box = $('admin-modes');
    box.innerHTML = '';
    for (const m of modes) {
      const label = document.createElement('label');
      label.className = 'admin-mode';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = m.id;
      cb.checked = m.id === 'classic' || m.enabled;
      cb.disabled = m.id === 'classic'; // Classic is always on offer
      const nm = document.createElement('span');
      nm.textContent = m.name;
      label.append(cb, nm);
      box.appendChild(label);
    }
    box.onchange = async () => {
      const enabled = [...box.querySelectorAll('input:checked')].map((i) => i.value);
      const r = await send('admin:modes', { enabled });
      if (r.ok) toast('Modes updated');
      refresh();
    };
  }

  function renderUsers(users) {
    list.innerHTML = '';
    const me = getMe();
    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'admin-user';
      row.innerHTML = `
        <div class="info">
          <b><span class="dot ${u.online ? 'on' : ''}"></span><span class="nm"></span>${u.isAdmin ? '<span class="badge">ADMIN</span>' : ''}</b>
          <small>${fmt(u.chips)} chips · ${u.handsWon}/${u.handsPlayed} hands won${u.seated ? ' · seated' : ''}</small>
        </div>
        <div class="ctrl">
          <input type="number" min="1" step="100" placeholder="Amount" class="amt" aria-label="Chips to add">
          <button class="btn btn-gold add">Add chips</button>
          <button class="btn btn-ghost q" data-q="1000">+1k</button>
          <button class="btn btn-ghost q" data-q="5000">+5k</button>
          <button class="btn btn-ghost q" data-q="10000">+10k</button>
          <input type="password" inputmode="numeric" maxlength="4" placeholder="New PIN" class="pin" aria-label="New PIN">
          <button class="btn btn-ghost reset">Reset PIN</button>
          <button class="btn btn-ghost adm">${u.isAdmin ? 'Remove admin' : 'Make admin'}</button>
          ${u.seated && u.id !== me?.id ? '<button class="btn btn-red kick">Remove from seat</button>' : ''}
        </div>`;
      row.querySelector('.nm').textContent = u.username;
      const add = async (amount) => {
        const r = await send('admin:addChips', { userId: u.id, amount: Number(amount) });
        if (r.ok) { toast(`Added ${fmt(amount)} chips to ${u.username}`); refresh(); }
      };
      row.querySelector('.add').addEventListener('click', () => add(row.querySelector('.amt').value));
      row.querySelectorAll('.q').forEach((b) => b.addEventListener('click', () => add(b.dataset.q)));
      row.querySelector('.reset').addEventListener('click', async () => {
        const r = await send('admin:resetPin', { userId: u.id, pin: row.querySelector('.pin').value });
        if (r.ok) { toast(`PIN reset for ${u.username}`); row.querySelector('.pin').value = ''; }
      });
      const adm = row.querySelector('.adm');
      if (u.id === me?.id && u.isAdmin) adm.title = 'You can remove your own admin only if another admin exists';
      adm.addEventListener('click', async () => {
        const r = await send('admin:setAdmin', { userId: u.id, value: !u.isAdmin });
        if (r.ok) refresh();
      });
      const kick = row.querySelector('.kick');
      kick?.addEventListener('click', async () => {
        if (!kick.classList.contains('armed')) { kick.classList.add('armed'); kick.textContent = 'Tap again to remove'; return; }
        const r = await send('admin:kick', { userId: u.id });
        if (r.ok) { toast(`${u.username} was removed from the table`); refresh(); } else toast(r.error || 'Could not remove that player', 'err');
      });
      list.appendChild(row);
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const r = await send('admin:settings', data);
    if (r.ok) toast('Settings saved — they apply from the next hand');
  });

  $('admin-close').addEventListener('click', () => close());
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  function open() { modal.hidden = false; refresh(); }
  function close() {
    modal.hidden = true;
    if (location.pathname === '/admin') history.replaceState(null, '', '/');
  }
  return { open, close, refresh, isOpen: () => !modal.hidden };
}
