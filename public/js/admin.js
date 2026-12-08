import { fmt } from './cards.js';
import { toast } from './fx.js';
import { readyDealers, changeNowMessage } from './dealer-img.js';

const $ = (id) => document.getElementById(id);

export function createAdmin({ send, getMe, images, getToken }) {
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
    if (!$('dealer-list').contains(document.activeElement) && !$('dealer-list').querySelector('.dealer-confirm')) refreshDealers(); // don't wipe an edit or a pending delete
    for (const [k, val] of Object.entries(r.settings)) if (form.elements[k]) form.elements[k].value = val;
  }


  // ---------- dealers ----------
  async function refreshDealers(payload) {
    const r = payload ?? await send('admin:dealers');
    if (!r?.ok) return;
    renderDealers(r);
  }

  /** Run an admin:dealer op; the ack carries the fresh roster, so the list repaints from it. */
  async function dealerOp(body) {
    const r = await send('admin:dealer', body);
    if (r.ok) renderDealers(r);
    return r;
  }

  function renderDealers({ dealers, shift }) {
    $('dealer-shift-line').textContent = `On shift: ${shift.currentName} (hand ${shift.handsThisShift} of ${shift.shiftHands}) · Next: ${shift.nextName}`;
    const pick = $('dealer-pick');
    const keep = pick.value; // the repaint must not reset what the admin is choosing
    pick.innerHTML = '';
    const pickable = readyDealers(dealers);
    for (const d of pickable) {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.name;
      if (d.id === shift.nextId) o.selected = true;
      pick.appendChild(o);
    }
    if (keep && pickable.some((d) => String(d.id) === keep)) pick.value = keep;
    $('dealer-pick-go').disabled = !pickable.length;
    const box = $('dealer-list');
    box.innerHTML = '';
    for (const d of dealers) box.appendChild(dealerRow(d));
  }

  function dealerRow(d) {
    const row = document.createElement('div');
    row.className = 'dealer-row';
    row.dataset.id = d.id;
    row.innerHTML = `
      <div class="dealer-thumbs"></div>
      <div class="ctrl">
        <input type="text" class="dealer-name" maxlength="20" aria-label="Dealer name">
        <button class="btn btn-ghost rename" type="button">Rename</button>
        <button class="btn btn-ghost up" type="button" aria-label="Move up">↑</button>
        <button class="btn btn-ghost down" type="button" aria-label="Move down">↓</button>
        <button class="btn btn-ghost upload" type="button">Upload next level</button>
        <input type="file" class="dealer-file" accept="image/jpeg,image/png,image/webp">
        <button class="btn btn-ghost rmlevel" type="button">Remove last level</button>
        <span class="del-slot"><button class="btn btn-red del" type="button">Delete</button></span>
      </div>`;
    row.querySelector('.dealer-name').value = d.name;
    const thumbs = row.querySelector('.dealer-thumbs');
        for (let lv = 0; lv < d.levels; lv++) {
      const img = document.createElement('img');
      img.alt = `${d.name} level ${lv}`;
      img.title = `Level ${lv}`;
      img.dataset.level = lv;
      images?.url({ id: d.id, builtin: false, versions: d.versions }, lv).then((u) => { img.src = u; });
      const cell = document.createElement('span');
      cell.className = 'dealer-thumb';
      const rep = document.createElement('button');
      rep.type = 'button';
      rep.className = 'btn btn-ghost replace';
      rep.dataset.level = lv;
      rep.textContent = 'Replace';
      rep.addEventListener('click', () => pickFor(lv));
      cell.append(img, rep);
      thumbs.appendChild(cell);
    }
    if (!d.levels) {
      const nr = document.createElement('small');
      nr.className = 'not-ready';
      nr.textContent = 'Not ready';
      thumbs.appendChild(nr);
    }
    row.querySelector('.rename').addEventListener('click', () => dealerOp({ op: 'rename', id: d.id, name: row.querySelector('.dealer-name').value }));
    row.querySelector('.up').addEventListener('click', () => dealerOp({ op: 'move', id: d.id, dir: -1 }));
    row.querySelector('.down').addEventListener('click', () => dealerOp({ op: 'move', id: d.id, dir: 1 }));
    row.querySelector('.rmlevel').disabled = !d.levels;
    row.querySelector('.rmlevel').addEventListener('click', () => dealerOp({ op: 'deleteLevel', id: d.id }));
    const file = row.querySelector('.dealer-file');
    let target = d.levels; // the level the next file pick goes to: the next new one, or a replacement
    const setBusy = (on) => row.querySelectorAll('.upload, .replace').forEach((b) => { b.disabled = on; });
    function pickFor(level) { target = level; file.click(); }
    row.querySelector('.upload').addEventListener('click', () => pickFor(d.levels));
    file.addEventListener('change', async () => {
      const f = file.files[0];
      file.value = '';
      if (!f) return;
      setBusy(true);
      try {
        const res = await fetch(`/api/admin/dealers/${d.id}/levels/${target}`, {
          method: 'POST', headers: { Authorization: `Bearer ${getToken()}`, 'content-type': f.type || 'application/octet-stream' }, body: f,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.error) { toast(body.error || 'Upload failed', 'err'); return; }
        toast(`Level ${target} ${target < d.levels ? 'replaced' : 'uploaded'} for ${d.name}`);
        refreshDealers();
      } catch {
        toast('Upload failed', 'err');
      } finally {
        setBusy(false);
      }
    });
    const slot = row.querySelector('.del-slot');
    row.querySelector('.del').addEventListener('click', () => {
      slot.innerHTML = '<span class="dealer-confirm"><span class="q"></span><button class="btn btn-red yes" type="button">Yes</button><button class="btn btn-ghost no" type="button">No</button></span>';
      slot.querySelector('.q').textContent = `Delete ${d.name}?`;
      slot.querySelector('.yes').addEventListener('click', () => dealerOp({ op: 'delete', id: d.id }));
      slot.querySelector('.no').addEventListener('click', () => refreshDealers());
    });
    return row;
  }

  $('dealer-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('dealer-add-name');
    const r = await dealerOp({ op: 'create', name: input.value.trim() });
    if (r.ok) input.value = '';
  });
  $('dealer-pick-go').addEventListener('click', async () => {
    const r = await dealerOp({ op: 'pickNext', id: Number($('dealer-pick').value) });
    if (r.ok) toast('Next dealer picked');
  });
  $('dealer-change').addEventListener('click', async () => {
    const r = await dealerOp({ op: 'changeNow' });
    if (r.ok) toast(changeNowMessage(r.shift));
  });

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
