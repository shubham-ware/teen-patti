import { fmt } from './cards.js';
import { toast } from './fx.js';
import { readyDealers, changeNowMessage } from './dealer-img.js';

const $ = (id) => document.getElementById(id);

export function createAdmin({ send, getMe, images, getToken }) {
  const modal = $('admin-modal');
  const list = $('admin-users');
  const form = $('admin-settings'); // global settings and the defaults for new tables
  const tableForm = $('admin-table-settings');
  const picker = $('admin-table');
  const MAIN = 1;
  let tableId = MAIN; // the table the panel is working on; nothing is remembered across reloads
  let tableNames = new Map();
  let shopItems = []; // the catalog, for Give / Take back

  function fillForm(f, values) {
    // leave a field alone while it is being edited, so a background refresh doesn't eat the typing
    for (const [k, val] of Object.entries(values)) if (f.elements[k] && f.elements[k] !== document.activeElement) f.elements[k].value = val;
  }

  $('admin-resume').addEventListener('click', async () => {
    const r = await send('admin:resume', { tableId });
    if (r.ok) toast('Table resumed');
    refresh();
  });

  $('admin-close-table').addEventListener('click', async () => {
    const btn = $('admin-close-table');
    if (!btn.classList.contains('armed')) { btn.classList.add('armed'); btn.textContent = 'Tap again to close'; return; }
    const r = await send('admin:closeTable', { tableId });
    // A table paused after a failed save closes once Resume saves its hand: the panel stays on it for that.
    if (r.ok && r.waitsForResume) toast('Closes after you press Resume on this table');
    else if (r.ok) { toast('Closing the table'); tableId = MAIN; }
    refresh();
  });

  picker.addEventListener('change', () => { tableId = Number(picker.value); refresh(); });

  function renderPicker(tables) {
    tableNames = new Map(tables.map((t) => [t.id, t.main ? 'Main table' : t.name]));
    picker.innerHTML = '';
    for (const t of tables) {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = `${tableNames.get(t.id)} (${t.seated}/${t.maxSeats})`;
      picker.appendChild(o);
    }
    picker.value = String(tableId);
    const btn = $('admin-close-table');
    btn.hidden = tableId === MAIN;
    btn.classList.remove('armed');
    btn.textContent = 'Close table';
  }

  /** A poker table has no dealers, modes, boot, chaal or pot limit: hide those and show the big blind. */
  function paintGame(poker) {
    for (const el of modal.querySelectorAll('.tp-only')) el.hidden = poker;
    for (const el of modal.querySelectorAll('.poker-only')) el.hidden = !poker;
    for (const el of tableForm.querySelectorAll('.tp-only input')) el.disabled = poker; // disabled fields aren't sent
    for (const el of tableForm.querySelectorAll('.poker-only input')) el.disabled = !poker;
  }

  async function refresh(retry = true) {
    const asked = tableId;
    const r = await send('admin:users', { tableId: asked });
    if (asked !== tableId) return; // the picker moved on while this was in flight
    if (!r.ok) {
      if (retry && tableId !== MAIN && /closed/.test(r.error ?? '')) { tableId = MAIN; return refresh(false); } // the picked table is gone
      return;
    }
    if (!r.tables.some((t) => t.id === tableId)) tableId = MAIN;
    renderPicker(r.tables);
    $('admin-paused').hidden = r.paused !== 'saveFailed';
    if (!shopItems.length) shopItems = (await send('shop:catalog')).items ?? [];
    renderUsers(r.users);
    refreshPayments();
    paintGame(r.table.game === 'poker');
    renderModes(r.modes ?? [], r.table.game === 'poker');
    if (r.table.game !== 'poker' && !$('dealer-list').contains(document.activeElement) && !$('dealer-list').querySelector('.dealer-confirm')) refreshDealers(); // don't wipe an edit or a pending delete
    fillForm(tableForm, r.table.settings);
    fillForm(form, { ...r.settings, ...r.defaults });
  }


  // ---------- dealers ----------
  async function refreshPayments() {
    const r = await send('admin:payments');
    const box = $('admin-payments');
    box.replaceChildren();
    if (!r.ok) return;
    if (!r.payments.length) {
      const li = document.createElement('li');
      li.className = 'hint';
      li.textContent = 'No payments yet.';
      box.appendChild(li);
    }
    const names = new Map(shopItems.map((i) => [i.id, i.name]));
    for (const p of r.payments) {
      const li = document.createElement('li');
      const when = new Date(p.paidAt ?? p.createdAt).toLocaleString();
      const what = p.kind === 'vip' ? 'VIP month' : (names.get(p.item) ?? p.item);
      li.textContent = `${when} · ${p.username} · ${what} · ₹${(p.amount / 100).toLocaleString('en-IN')} · ${p.status}`;
      box.appendChild(li);
    }
  }

  async function refreshDealers(payload) {
    const asked = tableId;
    const r = payload ?? await send('admin:dealers', { tableId: asked });
    if (!r?.ok || asked !== tableId) return;
    renderDealers(r);
  }

  /** Run an admin:dealer op; the ack carries the fresh roster, so the list repaints from it. */
  async function dealerOp(body) {
    const asked = tableId;
    const r = await send('admin:dealer', { ...body, tableId: asked });
    if (r.ok && asked === tableId) renderDealers(r);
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
      images?.url({ id: d.id, versions: d.versions }, lv).then((u) => { if (u) img.src = u; });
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

  function renderModes(modes, poker = false) {
    // global list: what can be offered anywhere
    renderChecklist($('admin-modes'), modes, (m) => m.global, () => false, async (enabled) => send('admin:modes', { enabled }));
    if (poker) return; // no per-table modes at a poker table (that section is hidden)
    // this table's own list: a mode off globally is shown off and can't be ticked, but the table keeps its own
    // flag for it (sent back unchanged), so turning the mode on globally again brings it back here
    const ownOff = modes.filter((m) => !m.global && m.enabled).map((m) => m.id);
    renderChecklist($('admin-table-modes'), modes, (m) => m.global && m.enabled, (m) => !m.global, async (enabled) => send('admin:tableModes', { tableId, enabled: [...enabled, ...ownOff] }));
  }

  function renderChecklist(box, modes, isOn, isDisabled, save) {
    box.innerHTML = '';
    for (const m of modes) {
      const label = document.createElement('label');
      label.className = 'admin-mode';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = m.id;
      cb.checked = m.id === 'classic' || isOn(m);
      cb.disabled = m.id === 'classic' || isDisabled(m); // Classic is always on
      if (cb.disabled && m.id !== 'classic') label.classList.add('off');
      const nm = document.createElement('span');
      nm.textContent = m.name;
      label.append(cb, nm);
      box.appendChild(label);
    }
    box.onchange = async () => {
      const enabled = [...box.querySelectorAll('input:checked')].map((i) => i.value);
      const r = await save(enabled);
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
          <b><span class="dot ${u.online ? 'on' : ''}"></span><span class="nm"></span>${u.isAdmin ? '<span class="badge">ADMIN</span>' : ''}${u.banned ? '<span class="badge badge-red">BANNED</span>' : ''}</b>
          <small>${fmt(u.chips)} chips · ${u.handsWon}/${u.handsPlayed} hands won<span class="at"></span></small>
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
          ${u.isAdmin ? '' : `<button class="btn ${u.banned ? 'btn-ghost' : 'btn-red'} ban">${u.banned ? 'Unban' : 'Ban'}</button>`}
          <select class="gift" aria-label="Shop item"></select>
          <button class="btn btn-ghost give">Give</button>
          <button class="btn btn-ghost take">Take back</button>
        </div>`;
      const gift = row.querySelector('.gift');
      for (const it of shopItems) {
        const o = document.createElement('option');
        o.value = it.id;
        o.textContent = it.name;
        gift.appendChild(o);
      }
      row.querySelector('.give').addEventListener('click', async () => {
        const r = await send('admin:grant', { userId: u.id, item: gift.value });
        if (r.ok) toast(`Gave ${gift.selectedOptions[0]?.textContent} to ${u.username}`); else toast(r.error || 'Could not do that', 'err');
      });
      row.querySelector('.take').addEventListener('click', async () => {
        const r = await send('admin:revoke', { userId: u.id, item: gift.value });
        if (r.ok) toast(`Took back ${gift.selectedOptions[0]?.textContent} from ${u.username}`); else toast(r.error || 'Could not do that', 'err');
      });
      row.querySelector('.nm').textContent = u.username;
      if (u.seated) row.querySelector('.at').textContent = ` · seated at ${tableNames.get(u.tableId) ?? 'a table'}`;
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
      const ban = row.querySelector('.ban');
      ban?.addEventListener('click', async () => {
        if (!u.banned && !ban.classList.contains('armed')) { ban.classList.add('armed'); ban.textContent = 'Tap again to ban'; return; }
        const r = await send('admin:ban', { userId: u.id, value: !u.banned });
        if (r.ok) { toast(u.banned ? `${u.username} can play again` : `${u.username} is banned`); refresh(); } else toast(r.error || 'Could not do that', 'err');
      });
      list.appendChild(row);
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const r = await send('admin:settings', data);
    if (r.ok) toast('Saved — new tables use the defaults from now on');
  });
  tableForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await send('admin:tableSettings', { ...Object.fromEntries(new FormData(tableForm)), tableId });
    if (r.ok) toast('Table settings saved — they apply from the next hand');
  });

  $('admin-close').addEventListener('click', () => close());
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  /** Opens on the given table (the one you're at), else the main table. */
  function open(onTable = MAIN) { modal.hidden = false; tableId = onTable; refresh(); }
  function close() { modal.hidden = true; }
  return { open, close, refresh, isOpen: () => !modal.hidden };
}
