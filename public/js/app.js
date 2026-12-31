/* global io */
import { cardEl, fmt } from './cards.js';
import { createTableView } from './table-view.js';
import { createPokerView } from './poker-view.js';
import { createAdmin } from './admin.js';
import { logLine } from './log-line.js';
import { nextModeId } from './mode-text.js';
import { createStats } from './stats.js';
import { toast, speed } from './fx.js';
import { createDealerImages } from './dealer-img.js';
import { parseRoute, tablePath } from './route.js';
import { createLobby } from './lobby.js';
import { createDashboard } from './dashboard.js';
import { createShop } from './shop.js';
import { sfx, unlock, isMuted, setMuted } from './sound.js';
import { createRtcClient } from './rtc-client.js';
import { TIERS } from './rtc-adapt.js';
import { createSoundboard } from './soundboard.js';

const $ = (id) => document.getElementById(id);
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

let socket = null;
let me = null;
let view = null;
let leaderboard = [];
const log = [];

// ---------- helpers ----------
function send(event, payload = {}) {
  return new Promise((resolve) => {
    if (!socket?.connected) { toast('Not connected — reconnecting…', 'err'); return resolve({ ok: false }); }
    socket.timeout(8000).emit(event, payload, (err, res) => {
      const r = err ? { ok: false, error: 'No reply from the server' } : res;
      if (!r.ok && r.error) toast(r.error, 'err');
      resolve(r);
    });
  });
}

const images = createDealerImages({ getToken: () => store.get('tp-token') });
const showLevels = () => store.get('tp-dealer-levels') === '1';
// Live WebRTC video + audio (zero server media relay, adaptive throttling).
let config = { shop: false, vip: false, donateUrl: null, rtc: { iceServers: [] } };
const SVG_MIC_ON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg>';
const SVG_MIC_OFF = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 10M5 10v0a7 7 0 0 0 11.95 4.95"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" y1="19" x2="12" y2="22"/></svg>';
const SVG_CAM_ON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><polygon points="22 8 16 12 22 16 22 8"/></svg>';
const SVG_CAM_OFF = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M10.66 6H14a2 2 0 0 1 2 2v2.34l1 1L22 8v8"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/></svg>';

const paintRtcBar = (st) => {
  const bar = $('rtc-bar');
  if (!bar) return;
  const atTable = tableOnScreen != null;
  bar.hidden = !atTable;
  if (!atTable) return;
  const mic = $('rtc-mic-btn');
  const cam = $('rtc-cam-btn');
  const net = $('rtc-net-label');
  mic.className = `rtc-pill-btn${st.active ? (st.micOn ? ' on' : ' off') : ''}`;
  mic.innerHTML = !st.active || st.micOn ? SVG_MIC_ON : SVG_MIC_OFF;
  mic.title = !st.active ? 'Join live voice' : st.micOn ? 'Mute microphone' : 'Unmute microphone';
  cam.className = `rtc-pill-btn${st.active ? (st.camOn ? ' on' : ' off') : ''}`;
  cam.innerHTML = !st.active || st.camOn ? SVG_CAM_ON : SVG_CAM_OFF;
  cam.title = !st.active ? 'Join live video' : st.camOn ? 'Turn camera off' : 'Turn camera on';
  net.hidden = !st.active;
  if (st.active) {
    net.textContent = TIERS[st.netTier]?.label ?? 'HD';
    net.className = `rtc-net-label ${st.netTier}`;
  }
  const mNoise = $('m-noise');
  if (mNoise) mNoise.textContent = `Noise filter: ${st.noiseFilterOn ? 'On' : 'Off'}`;
};
const rtc = createRtcClient({
  getSocket: () => socket,
  getIceServers: () => config.rtc?.iceServers ?? [],
  onChange: (st) => {
    paintRtcBar(st);
    table.syncRtc(st);
    poker.syncRtc(st);
  },
});
// A seat or side-bet tap counts only once the screen shows the table the page is on (see openRoute).
const onScreen = () => route.view === 'table' && route.tableId === tableOnScreen;
const table = createTableView({ send, getMe: () => me, images, showLevels, onScreen, rtc });
// The poker screen counts as on screen only while it is the screen showing (not behind the lobby or a Teen Patti table).
const poker = createPokerView({ send, getMe: () => me, onScreen: () => onScreen() && screen === poker, rtc });
const soundboard = createSoundboard({
  send,
  seatElOf: (i) => screen?.seatElOf?.(i) ?? null,
  onPlayState: (playing) => rtc.setEchoMute(playing),
});
const admin = createAdmin({ send, getMe: () => me, images, getToken: () => store.get('tp-token') });
const stats = createStats({ send });
const lobby = createLobby({ send, getMe: () => me, onOpenTable: (path) => go(path) });
const dash = createDashboard({ send, onOpenTable: (path) => go(path), openSettings: () => admin.open() });
const shop = createShop({ send });
fetch('/api/config').then((r) => r.json()).then((c) => { config = { ...config, ...c }; updateMenu(); }).catch(() => {});
let invite = null; // { tableId, url }: the invite link of a private table you created, while you're at it

// ---------- routes: / the lobby, /t/<id> a table, /admin the owner dashboard (admins) ----------
let route = parseRoute(location.pathname);
let routeSeq = 0; // only the latest route's reply counts
let tableOnScreen = null; // the table whose state is showing, null on the lobby
let screen = table; // the screen showing it: the Teen Patti one or the poker one
let logTableId = null; // the table the hand log is about

function go(path) {
  if (location.pathname !== path) history.pushState(null, '', path);
  openRoute();
}
window.addEventListener('popstate', () => openRoute());

/** Ask the server for what the current path shows. The table screen appears once that table's state arrives. */
async function openRoute() {
  route = parseRoute(location.pathname);
  const n = ++routeSeq;
  paintAway();
  if (route.view === 'dashboard') {
    if (me && !me.isAdmin) { history.replaceState(null, '', '/'); return openRoute(); }
    if (me) { showDashScreen(); return; }
    // `me` not here yet: the lobby until it says admin (see the 'me' handler)
  }
  dash.hide();
  if (route.view === 'table') {
    const code = new URLSearchParams(location.search).get('invite') ?? undefined; // a private table's invite link
    const r = await send('table:open', { tableId: route.tableId, invite: code }); // a refusal is toasted: "That table has closed"
    if (n === routeSeq && r.ok) {
      invite = r.invite ? { tableId: route.tableId, url: `${location.origin}${location.pathname}?invite=${r.invite}` } : null;
      updateMenu();
    }
    if (n === routeSeq && !r.ok && r.error === 'That table has closed') {
      history.replaceState(null, '', '/');
      openRoute();
    }
    return;
  }
  showLobbyScreen();
  if (route.view === 'shop') { // back from Razorpay: the item arrives with their webhook, a moment later
    const paid = new URLSearchParams(location.search).has('paid');
    history.replaceState(null, '', '/');
    route = parseRoute('/');
    shop.open(paid ? 'Thanks! Your purchase shows up here in a moment.' : undefined);
  }
  const r = await send('lobby:open');
  if (n !== routeSeq || !r.ok) return;
  lobby.show(r.tables, r.modes);
}

function showDashScreen() {
  showLobbyScreen();
  lobby.hide();
  dash.show();
}

function showLobbyScreen() {
  rtc.leave();
  tableOnScreen = null;
  view = null;
  $('room').hidden = true;
  $('poker-room').hidden = true;
  $('btn-tables').hidden = true;
  $('table-name').textContent = '';
  $('hand-no').textContent = '';
  // The table's own overlays: a side-show request comes back as the away banner.
  for (const id of ['sideshow-modal', 'tip-sheet', 'mode-modal']) $(id).hidden = true;
  paintRtcBar(rtc.getState());
  updateMenu();
}

function showTableScreen(tableId, game) {
  if (tableOnScreen === tableId) return;
  rtc.onTableChanged(tableId);
  if (logTableId !== tableId) { // the hand log was another table's
    log.length = 0;
    $('log').innerHTML = '';
    logTableId = tableId;
  }
  tableOnScreen = tableId;
  lobby.hide();
  screen = game === 'poker' ? poker : table;
  if (game === 'poker') for (const id of ['sideshow-modal', 'tip-sheet', 'mode-modal']) $(id).hidden = true; // Teen Patti overlays
  $('room').hidden = game === 'poker';
  $('poker-room').hidden = game !== 'poker';
  $('btn-tables').hidden = false;
  paintRtcBar(rtc.getState());
  screen.layout();
}

// ---------- away banner: your turn, or a side-show request, at a table you aren't looking at ----------
const aways = new Map(); // tableId -> its latest `away`, oldest first
let awayTableId = null;
function paintAway() {
  const here = route.view === 'table' ? route.tableId : null;
  const a = [...aways.values()].reverse().find((x) => x.tableId !== here);
  $('away-banner').hidden = !a;
  if (!a) return;
  awayTableId = a.tableId;
  $('away-text').textContent = a.kind === 'sideshow' ? `${a.fromName} wants a side-show at ${a.tableName}` : `Your turn at ${a.tableName}`;
}
$('away-go').addEventListener('click', () => go(`/t/${awayTableId}`));
$('btn-tables').addEventListener('click', () => go('/'));

/** Your side-bet's result, at whichever table it was and wherever you are now. */
function sideBetToast(e) {
  const mine = e.bets.find((b) => b.userId === me?.id);
  if (!mine) return;
  const at = e.tableId != null && e.tableId !== tableOnScreen ? ` at ${e.tableName}` : '';
  setTimeout(() => {
    if (e.refunded) toast(`Nobody backed the winner${at}: your ${fmt(mine.amount)} side-bet is returned`);
    else if (mine.net > 0) { toast(`Your side-bet${at} won ${fmt(mine.net)}!`); sfx.win(); }
    else toast(`Your side-bet on ${mine.seatName ?? 'them'}${at} lost ${fmt(mine.amount)}`, 'err');
  }, speed(1200));
}

// ---------- sign-in (Google) ----------
let pending = null; // a Google sign-in still waiting for its username, or for an old account to link
const LOGIN_CARDS = ['signin-card', 'signup-form', 'link-form'];
const showCard = (id) => LOGIN_CARDS.forEach((c) => { $(c).hidden = c !== id; });

function showLogin() {
  document.documentElement.classList.remove('has-session');
  aways.clear();
  paintAway();
  $('game-view').hidden = true;
  $('login-view').hidden = false;
  pending = null;
  showCard('signin-card');
  const fan = document.querySelector('.login-fan');
  if (!fan.childElementCount) {
    [{ r: 14, s: 'S' }, { r: 13, s: 'H' }, { r: 12, s: 'D' }, { r: 11, s: 'C' }, { r: 10, s: 'S' }].forEach((c, i) => {
      const el = cardEl('lg', c);
      el.style.transform = `translateX(-50%) rotate(${(i - 2) * 14}deg)`;
      fan.appendChild(el);
    });
  }
  renderGoogleButton();
}

const loadScript = (src) => new Promise((resolve, reject) => {
  const el = document.createElement('script');
  el.src = src;
  el.async = true;
  el.onload = resolve;
  el.onerror = reject;
  document.head.appendChild(el);
});

let googleReady = null;
async function renderGoogleButton() {
  $('login-error').textContent = '';
  try {
    googleReady ??= (async () => {
      const { googleClientId } = await (await fetch('/api/config')).json();
      if (!googleClientId) throw new Error('Sign-in isn\'t set up on this server yet');
      await loadScript('https://accounts.google.com/gsi/client');
      window.google.accounts.id.initialize({ client_id: googleClientId, callback: (r) => onGoogle(r.credential), ux_mode: 'popup' });
    })();
    await googleReady;
    window.google.accounts.id.renderButton($('gsi-button'), { theme: 'filled_black', size: 'large', shape: 'pill', text: 'continue_with' });
  } catch (e) {
    googleReady = null; // try again next time the screen shows
    $('login-error').textContent = e.message?.startsWith('Sign-in') ? e.message : 'Cannot reach Google sign-in — check your connection';
  }
}

async function postJson(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json().catch(() => ({ error: 'Something went wrong' }));
}

function signedIn(data) {
  pending = null;
  store.set('tp-token', data.token);
  $('link-pin').value = '';
  connect(data.token);
}

/** A failure that means the Google sign-in itself is gone: start over from the Google button. */
const restartIfStale = (error) => {
  if (error !== 'Sign in with Google again') return false;
  showCard('signin-card');
  $('login-error').textContent = 'That took a while — sign in with Google again';
  return true;
};

async function onGoogle(credential) {
  unlock();
  $('login-error').textContent = '';
  try {
    const data = await postJson('/api/google', { credential });
    if (data.token) return signedIn(data);
    if (!data.needsAccount) { $('login-error').textContent = data.error || 'Something went wrong'; return; }
    pending = data.pending;
    $('signup-error').textContent = '';
    showCard('signup-form');
    if (matchMedia('(hover: hover)').matches) $('signup-name').focus();
  } catch {
    $('login-error').textContent = 'Cannot reach the game server';
  }
}

$('to-link').addEventListener('click', () => { $('link-error').textContent = ''; showCard('link-form'); });
$('to-create').addEventListener('click', () => { $('signup-error').textContent = ''; showCard('signup-form'); });

$('signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('signup-error').textContent = '';
  try {
    const data = await postJson('/api/google/create', { pending, username: $('signup-name').value.trim() });
    if (data.token) return signedIn(data);
    if (!restartIfStale(data.error)) $('signup-error').textContent = data.error || 'Something went wrong';
  } catch {
    $('signup-error').textContent = 'Cannot reach the game server';
  }
});

$('link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('link-error').textContent = '';
  try {
    const data = await postJson('/api/google/link', { pending, username: $('link-name').value.trim(), pin: $('link-pin').value });
    if (data.token) return signedIn(data);
    if (!restartIfStale(data.error)) $('link-error').textContent = data.error || 'Something went wrong';
  } catch {
    $('link-error').textContent = 'Cannot reach the game server';
  }
});

// ---------- game connection ----------
function connect(token) {
  rtc.leave();
  socket?.disconnect();
  socket = io({ auth: { token } });
  rtc.bindSocket(socket);
  socket.on('connect', () => {
    $('login-view').hidden = true;
    $('game-view').hidden = false;
    aways.clear(); // the server sends the ones still open
    openRoute(); // after a reconnect too: the server forgot what this socket was looking at
    loadPeriod();
  });
  socket.on('connect_error', (err) => {
    if (err.message === 'unauthorized') {
      store.del('tp-token');
      socket.disconnect();
      showLogin();
    }
  });
  socket.on('disconnect', (reason) => {
    // The server cut us off (e.g. our PIN was reset): reconnect once, so a dead session lands on the login screen.
    if (reason === 'io server disconnect') { socket.connect(); return; }
    if (reason !== 'io client disconnect') toast('Connection lost — reconnecting…', 'err');
  });
  socket.on('state', (v) => {
    if (route.view !== 'table' || v.tableId !== route.tableId) return; // left that table since
    const game = v.game ?? 'teenpatti';
    if (game !== route.game) { // opened by the wrong path: show the right one
      history.replaceState(null, '', tablePath(v.tableId, game));
      route = parseRoute(location.pathname);
    }
    showTableScreen(v.tableId, game);
    view = v;
    viewAt = performance.now();
    screen.render(v);
    updateMenu();
  });
  socket.on('event', (e) => {
    if (e.type === 'sideBetResult') sideBetToast(e);
    // Sent to you alone (it names its table): a side-bet result from a table you have left shows as the toast only.
    if (e.tableId != null && e.tableId !== tableOnScreen) return;
    if (e.type === 'soundboard') { soundboard.onEvent(e); return; }
    screen.onEvent(e);
    addLog(e);
  });
  socket.on('lobby', (rows) => lobby.update(rows));
  socket.on('tableClosed', ({ tableId }) => {
    if (route.view !== 'table' || route.tableId !== tableId) return;
    toast('That table has closed', 'err');
    history.replaceState(null, '', '/');
    openRoute();
  });
  socket.on('away', (a) => {
    aways.delete(a.tableId);
    aways.set(a.tableId, a);
    paintAway();
  });
  socket.on('away:clear', ({ tableId }) => {
    aways.delete(tableId);
    paintAway();
  });
  socket.on('me', (m) => {
    if (!m) return;
    const moved = m.tableId !== me?.tableId;
    me = m;
    if (moved) lobby.update(); // the ● marks the table you're seated at
    $('my-balance').querySelector('b').textContent = fmt(m.chips);
    $('btn-admin').hidden = !m.isAdmin;
    $('m-admin').hidden = !m.isAdmin;
    $('menu-who').textContent = m.username;
    $('m-dash').hidden = !m.isAdmin;
    // Your looks: your felt (only you see it) and your own card backs.
    document.body.dataset.felt = m.look?.felt ?? 'green';
    for (const id of ['my-cards', 'pk-my-cards']) $(id).dataset.back = m.look?.cardBack ?? 'classic';
    for (const b of document.querySelectorAll('.pack-reaction')) b.hidden = !m.owned?.includes('reactions:party');
    updateMenu();
    shop.refresh();
    if (route.view === 'dashboard' && !dash.isOpen()) openRoute(); // now we know whether they may see it
    if (!m.isAdmin && dash.isOpen()) go('/');
    renderBoard();
  });
  socket.on('leaderboard', (rows) => {
    leaderboard = rows;
    renderBoard();
    refreshPeriod();
    if (admin.isOpen()) admin.refresh();
  });
  socket.on('toast', (t) => { toast(t.text); sfx.chips(); });
  socket.on('admin:dash:live', (d) => dash.onLive(d));
  socket.on('admin:dash:trends', (d) => dash.onTrends(d));
}

// ---------- leaderboard & log ----------
/** Share of hands played that were won, e.g. "23% wins"; a dash before the first hand. */
const winPct = (r) => (r.handsPlayed > 0 ? `${Math.round((100 * r.handsWon) / r.handsPlayed)}% wins` : '– wins');
const rate = (r) => (r.handsPlayed > 0 ? r.handsWon / r.handsPlayed : 0);
const MIN_HANDS_FOR_RATE = { all: 10, week: 5, today: 3 };
const lb = { period: store.get('tp-lb-period') || 'all', sort: store.get('tp-lb-sort') || 'chips', rows: null, wait: 0 };

/** Start of today, or of this week (Monday), on this device's clock. */
function periodStart(period) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (period === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

async function loadPeriod() {
  if (lb.period === 'all') { lb.rows = null; renderBoard(); return; }
  const period = lb.period;
  const r = await send('leaderboard', { since: periodStart(period) });
  if (r.ok && period === lb.period) { lb.rows = r.leaderboard; renderBoard(); }
}
/** Live updates arrive for all time only; a period view re-asks at most twice a second. */
function refreshPeriod() {
  if (lb.period === 'all' || lb.wait) return;
  lb.wait = setTimeout(() => { lb.wait = 0; loadPeriod(); }, 500);
}

function paintSegs() {
  for (const [id, v] of [['lb-period', lb.period], ['lb-sort', lb.sort]]) {
    for (const b of $(id).querySelectorAll('button')) {
      b.classList.toggle('on', b.dataset.v === v);
      b.setAttribute('aria-pressed', String(b.dataset.v === v));
    }
  }
}
$('lb-period').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  lb.period = b.dataset.v;
  store.set('tp-lb-period', lb.period);
  paintSegs();
  lb.rows = null;
  renderBoard();
  loadPeriod();
});
$('lb-sort').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  lb.sort = b.dataset.v;
  store.set('tp-lb-sort', lb.sort);
  paintSegs();
  renderBoard();
});
paintSegs();

function renderBoard() {
  const ol = $('board');
  const all = lb.period === 'all';
  const source = all ? leaderboard : lb.rows;
  ol.innerHTML = '';
  if (!source) { $('board-note').textContent = 'Loading…'; return; }
  const min = MIN_HANDS_FOR_RATE[lb.period];
  const money = (r) => (all ? r.chips : r.net);
  const rows = [...source];
  if (lb.sort === 'rate') {
    // Few hands make a wild rate: players under the minimum go below, by hands played.
    rows.sort((a, b) => (b.handsPlayed >= min) - (a.handsPlayed >= min) || rate(b) - rate(a) || b.handsPlayed - a.handsPlayed);
  } else if (lb.sort === 'pot') rows.sort((a, b) => b.biggestPot - a.biggestPot || money(b) - money(a));
  else rows.sort((a, b) => money(b) - money(a) || a.username.localeCompare(b.username));
  const label = { today: 'today', week: 'this week' }[lb.period];
  $('board-note').textContent = [
    all ? 'Chips = balance now.' : `Chips = won or lost ${label}, side-bets and tips included.`,
    lb.sort === 'rate' ? `Win rate ranks players with ${min}+ hands first.` : '',
    !rows.length ? `No hands played ${label ?? 'yet'}.` : '',
  ].filter(Boolean).join(' ');
  rows.forEach((r, i) => {
    const li = document.createElement('li');
    if (me && r.id === me.id) li.className = 'me';
    const amt = all ? fmt(r.chips) : `${r.net > 0 ? '+' : r.net < 0 ? '−' : ''}${fmt(Math.abs(r.net))}`;
    const cls = all ? '' : r.net > 0 ? ' up' : r.net < 0 ? ' down' : '';
    li.innerHTML = `<div class="rank">${i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</div>
      <div class="who"><b><span class="dot ${r.online ? 'on' : ''}"></span><span class="nm"></span></b>
      <small>${r.handsWon} won · ${r.handsPlayed} played · best pot ${fmt(r.biggestPot)}</small></div>
      <div class="amt${cls}">${amt}<small class="pct">${winPct(r)}</small></div>`;
    li.querySelector('.nm').textContent = r.username;
    li.tabIndex = 0;
    li.title = `${r.username}'s stats`;
    li.addEventListener('click', () => stats.open(r.id));
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter') stats.open(r.id); });
    ol.appendChild(li);
  });
}

function addLog(e) {
  const html = logLine(e, (seat) => view?.seats[seat]?.name ?? '?');
  if (!html) return;
  log.unshift({ html, win: e.type === 'win' });
  log.length = Math.min(log.length, 40);
  $('log').innerHTML = log.map((l) => `<li class="${l.win ? 'win' : ''}">${l.html}</li>`).join('');
}

// ---------- top bar ----------
function updateMenu() {
  const seat = view?.me.seat;
  const s = seat != null ? view.seats[seat] : null;
  const tp = view?.game !== 'poker'; // tips, reactions and modes are Teen Patti only
  $('react-menu').hidden = !s || !tp; // reactions float over your own seat
  soundboard.setVisible(Boolean(s));
  if (!s || !tp) $('react-pop').hidden = true;
  $('m-stand').hidden = !s;
  $('m-tip').hidden = !view || !tp || !view.dealer; // no dealer uploaded: nobody to tip
  $('m-levels').hidden = !!view && (!tp || !view.dealer);
  $('m-sitout').hidden = !s;
  $('m-shop').hidden = !(config.shop || me?.owned?.length); // with the shop closed, still somewhere to wear what you own
  $('m-invite').hidden = !(invite && tableOnScreen === invite.tableId);
  const donate = $('m-donate');
  donate.hidden = !config.donateUrl;
  if (config.donateUrl) donate.href = config.donateUrl;
  paintModeItem();
  if (s) $('m-sitout').textContent = s.sittingOut ? "I'm back — deal me in" : 'Sit out next hands';
}

// "Change mode": disabled with a countdown during the cooldown; opens a list of the other enabled modes.
let viewAt = 0;
function paintModeItem() {
  const b = $('m-mode');
  const req = view?.me.modeRequest;
  b.hidden = view?.me.seat == null || !req || view.game === 'poker';
  if (b.hidden) return;
  b.disabled = !req.allowed;
  const secs = req.cooldownEndsIn > 0 ? Math.ceil((req.cooldownEndsIn - (performance.now() - viewAt)) / 1000) : 0;
  b.textContent = !req.allowed && secs > 0 ? `Change mode (wait ${secs}s)` : 'Change mode';
}
setInterval(paintModeItem, 500);

function openModeList() {
  const box = $('mode-list');
  box.innerHTML = '';
  const nextId = nextModeId(view);
  for (const m of view.modes.filter((x) => x.enabled && x.id !== nextId)) {
    const b = document.createElement('button');
    b.className = 'mode-opt';
    b.dataset.mode = m.id;
    b.innerHTML = '<b class="mo-name"></b><small class="mo-blurb"></small>';
    b.querySelector('.mo-name').textContent = m.name;
    b.querySelector('.mo-blurb').textContent = m.blurb;
    b.addEventListener('click', async () => {
      $('mode-modal').hidden = true;
      await send('mode:propose', { modeId: m.id }); // send() toasts an error from the ack
    });
    box.appendChild(b);
  }
  if (!box.childElementCount) box.textContent = 'No other modes are on offer.';
  $('mode-modal').hidden = false;
}
$('m-mode').addEventListener('click', () => { if (view?.modes) openModeList(); });
$('mode-close').addEventListener('click', () => { $('mode-modal').hidden = true; });
$('mode-modal').addEventListener('click', (e) => { if (e.target === $('mode-modal')) $('mode-modal').hidden = true; });

$('m-tip').addEventListener('click', () => table.openTip());
const paintLevels = () => { $('m-levels').textContent = `Show dealer levels: ${showLevels() ? 'On' : 'Off'}`; };
paintLevels();
$('m-levels').addEventListener('click', () => {
  store.set('tp-dealer-levels', showLevels() ? '0' : '1');
  paintLevels();
  if (view && view.game !== 'poker') table.render(view);
});

const drawer = $('drawer');
$('btn-board').addEventListener('click', () => drawer.classList.toggle('open'));
$('drawer-close').addEventListener('click', () => drawer.classList.remove('open'));
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $('tab-board').hidden = t.dataset.tab !== 'board';
  $('tab-log').hidden = t.dataset.tab !== 'log';
}));
/** ⚙️: from the lobby, the dashboard; at a table, that table's settings; on the dashboard, the settings. */
function adminButton() {
  if (route.view === 'table') admin.open(route.tableId);
  else if (route.view === 'dashboard') admin.open();
  else go('/admin');
}
$('btn-admin').addEventListener('click', adminButton);
$('m-admin').addEventListener('click', adminButton);
$('m-dash').addEventListener('click', () => go('/admin'));
$('m-shop').addEventListener('click', () => shop.open());
$('m-invite').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(invite.url);
    toast('Invite link copied — anyone with it can join');
  } catch {
    toast(invite.url); // no clipboard (http, old browser): show it to copy by hand
  }
});
$('m-board').addEventListener('click', () => drawer.classList.add('open'));

// Phones in portrait: dock Mic, Cam, React, and Soundboard into a floating right-edge thumb rail (Option C).
const narrowMQ = matchMedia('(max-width: 820px) and (orientation: portrait)');
let thumbRail = null;
const placeReact = () => {
  const r = $('react-menu');
  const sb = $('sb-menu');
  const rtcBar = $('rtc-bar');
  if (narrowMQ.matches) {
    if (!thumbRail) {
      thumbRail = document.createElement('div');
      thumbRail.id = 'thumb-rail';
      thumbRail.className = 'thumb-rail';
      $('game-view').appendChild(thumbRail);
    }
    if (rtcBar) thumbRail.appendChild(rtcBar);
    if (r) thumbRail.appendChild(r);
    if (sb) thumbRail.appendChild(sb);
  } else {
    const soundBtn = $('btn-sound');
    if (soundBtn) {
      if (rtcBar) soundBtn.before(rtcBar);
      if (sb) soundBtn.before(sb);
      if (r) soundBtn.before(r);
    }
  }
};
narrowMQ.addEventListener('change', placeReact);
placeReact();
$('m-noise')?.addEventListener('click', () => {
  const on = rtc.toggleNoiseFilter();
  toast(on ? 'RNNoise noise filter enabled' : 'Noise filter bypassed');
});

const soundBtn = $('btn-sound');
const paintSound = () => {
  soundBtn.textContent = isMuted() ? '🔇' : '🔊';
  $('m-sound').textContent = isMuted() ? 'Sound: off' : 'Sound: on';
};
paintSound();
const toggleSound = () => { setMuted(!isMuted()); paintSound(); unlock(); sfx.chip(); };
soundBtn.addEventListener('click', toggleSound);
$('m-sound').addEventListener('click', toggleSound);

const reactPop = $('react-pop');
$('btn-react').addEventListener('click', (e) => { e.stopPropagation(); reactPop.hidden = !reactPop.hidden; });
reactPop.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-emoji]');
  if (!b) return;
  e.stopPropagation();
  send('react', { emoji: b.dataset.emoji });
});
document.addEventListener('click', () => { reactPop.hidden = true; });

const menuPop = $('menu-pop');
$('btn-menu').addEventListener('click', (e) => { e.stopPropagation(); menuPop.hidden = !menuPop.hidden; });
document.addEventListener('click', () => { menuPop.hidden = true; });
$('m-sitout').addEventListener('click', () => {
  const s = view?.seats[view.me.seat];
  send('sitOut', { value: !s?.sittingOut });
});
$('m-stand').addEventListener('click', () => send('stand'));
$('m-stats').addEventListener('click', () => { if (me) stats.open(me.id); });
$('m-logout').addEventListener('click', async () => {
  const token = store.get('tp-token');
  rtc.leave();
  store.del('tp-token');
  socket?.disconnect();
  socket = null;
  try { await fetch('/api/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }); } catch { /* ignore */ }
  showLogin();
});

$('m-logout-all').addEventListener('click', async () => {
  const r = await send('account:logoutAll');
  if (r?.ok) store.del('tp-token'); // the server cuts every tab off; this one lands on the sign-in screen
});
$('m-delete').addEventListener('click', () => {
  $('delete-confirm').value = '';
  $('delete-error').textContent = '';
  $('delete-modal').hidden = false;
});
$('delete-close').addEventListener('click', () => { $('delete-modal').hidden = true; });
$('delete-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await send('account:delete', { confirm: $('delete-confirm').value });
  if (!r?.ok) { $('delete-error').textContent = r?.error || 'Something went wrong'; return; }
  store.del('tp-token');
  $('delete-modal').hidden = true;
});

$('rtc-mic-btn')?.addEventListener('click', () => { rtc.unlockAudio(); rtc.toggleMic(tableOnScreen); });
$('rtc-cam-btn')?.addEventListener('click', () => { rtc.unlockAudio(); rtc.toggleCam(tableOnScreen); });
document.addEventListener('pointerdown', () => { unlock(); rtc.unlockAudio(); }, { once: false, passive: true });

// ---------- boot ----------
const saved = store.get('tp-token');
if (saved) connect(saved);
else showLogin();
