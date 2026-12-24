import { tablePath } from './route.js';
import { filterTables, lobbyFilters } from './lobby-list.js';
import { toast } from './fx.js';

const $ = (id) => document.getElementById(id);
const FILTER_KEY = 'tp-lobby-filter';
const store = {
  get: () => { try { return localStorage.getItem(FILTER_KEY); } catch { return null; } },
  set: (v) => { try { localStorage.setItem(FILTER_KEY, v); } catch { /* ignore */ } },
};

/**
 * The lobby: the list of open tables, a mode filter and the "Create table" form.
 * `show(rows, modes)` paints it (modes: the global ones on offer, from `lobby:open`); `update(rows)` repaints
 * with new rows (or the same rows, e.g. when `me.tableId` changed); `hide()` hides it.
 */
export function createLobby({ send, onOpenTable, getMe }) {
  const root = $('lobby-view');
  const list = $('lobby-list');
  const filterBox = $('lobby-filter');
  const empty = $('lobby-empty');
  const modal = $('create-modal');
  const form = $('create-form');
  let rows = [];
  let modes = [];
  let filter = store.get() || 'all';

  /** The stored filter, unless its mode is no longer on offer. */
  const activeFilter = () => (lobbyFilters(modes).some((f) => f.id === filter) ? filter : 'all');

  function paintFilter() {
    const active = activeFilter();
    filterBox.innerHTML = '';
    for (const f of lobbyFilters(modes)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = f.label;
      b.classList.toggle('on', f.id === active);
      b.setAttribute('aria-pressed', String(f.id === active));
      b.addEventListener('click', () => {
        filter = f.id;
        store.set(filter);
        paint();
      });
      filterBox.appendChild(b);
    }
  }

  function rowEl(r, mine) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `lobby-row${mine ? ' mine' : ''}`;
    b.innerHTML = '<span class="lr-mark" aria-hidden="true"></span><span class="lr-name"></span><span class="lr-game"></span>'
      + '<span class="lr-seats"></span><span class="lr-boot"></span><span class="lr-go" aria-hidden="true">›</span>';
    b.querySelector('.lr-mark').textContent = mine ? '●' : '';
    b.querySelector('.lr-name').textContent = r.private ? `🔒 ${r.name}` : r.name; // a private table: only its creator sees it here
    b.querySelector('.lr-game').textContent = r.game === 'poker' ? `Poker · ${r.modeName}` : `Teen Patti · ${r.modeName}`;
    b.querySelector('.lr-seats').textContent = `${r.seated}/${r.maxSeats}`;
    b.querySelector('.lr-boot').textContent = r.game === 'poker' ? `blinds ${r.smallBlind}/${r.bigBlind}` : `boot ${r.boot}`;
    if (mine) b.title = "You're seated here";
    b.addEventListener('click', () => onOpenTable(tablePath(r.id, r.game)));
    li.appendChild(b);
    return li;
  }

  function paint() {
    paintFilter();
    const active = activeFilter();
    const shown = filterTables(rows, active);
    const myTable = getMe()?.tableId ?? null;
    list.innerHTML = '';
    for (const r of shown) list.appendChild(rowEl(r, r.id === myTable));
    const label = lobbyFilters(modes).find((f) => f.id === active)?.label;
    empty.hidden = shown.length > 0;
    empty.textContent = active === 'all' ? 'No tables open.' : `No tables on ${label} right now.`;
  }

  function show(newRows, newModes = modes) {
    rows = newRows;
    modes = newModes;
    root.hidden = false;
    paint();
  }
  function update(newRows = rows) {
    rows = newRows;
    if (!root.hidden) paint();
  }
  function hide() {
    root.hidden = true;
    modal.hidden = true;
  }

  // ---------- create a table ----------
  function openCreate() {
    const sel = $('create-mode');
    sel.innerHTML = '';
    for (const m of modes) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.name;
      sel.appendChild(o);
    }
    sel.value = modes.some((m) => m.id === 'classic') ? 'classic' : (modes[0]?.id ?? '');
    $('create-boot').value = '10';
    $('create-name').value = '';
    $('create-game').value = 'teenpatti';
    $('create-private').checked = false;
    $('create-private-label').hidden = !getMe()?.vip; // private tables are a VIP perk
    paintCreateGame();
    modal.hidden = false;
    if (matchMedia('(hover: hover)').matches) $('create-name').focus();
  }
  /** Poker has no starting mode, and its boot is the big blind. */
  function paintCreateGame() {
    const poker = $('create-game').value === 'poker';
    $('create-mode-label').hidden = poker;
    $('create-boot-label').firstChild.textContent = poker ? 'Big blind' : 'Boot';
  }
  $('create-game').addEventListener('change', paintCreateGame);
  const closeCreate = () => { modal.hidden = true; };
  $('lobby-create').addEventListener('click', openCreate);
  $('create-close').addEventListener('click', closeCreate);
  $('create-cancel').addEventListener('click', closeCreate);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeCreate(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = $('create-submit');
    submit.disabled = true;
    // send() shows the server's refusal (name length, one table each, too many tables) as a toast.
    const game = $('create-game').value;
    const r = await send('table:create', {
      game, name: $('create-name').value, modeId: $('create-mode').value, boot: Number($('create-boot').value), private: $('create-private').checked,
    });
    submit.disabled = false;
    if (!r.ok) return;
    closeCreate();
    onOpenTable(tablePath(r.tableId, game));
    if ($('create-private').checked) toast('Private table: copy its invite link from the ☰ menu');
  });

  return { show, hide, update };
}
