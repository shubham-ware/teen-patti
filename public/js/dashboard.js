// The owner dashboard at /admin: live floor, growth, chip economy, watchlist, popular. Admins only.
import { toast } from './fx.js';
import { tablePath } from './route.js';
import { fmtChips, pct, sparkPath, hourRange, ago } from './dash-format.js';

const $ = (id) => document.getElementById(id);
const ARM_MS = 4000;

/** A DOM element with a class and text: user-written names never go through innerHTML. */
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function createDashboard({ send, onOpenTable, openSettings }) {
  const root = $('dash-view');
  let live = null;
  let trends = null;
  const armed = new Map(); // `kick:<uid>` / `ban:<uid>` -> timer: the second tap does it

  $('dash-settings').addEventListener('click', () => openSettings());

  /** A destructive button: the first tap arms it ("Tap again"), the second sends. Survives the 2 s repaint. */
  function armedButton(key, label, run) {
    const b = el('button', `btn btn-small${armed.has(key) ? ' armed' : ''}`, armed.has(key) ? 'Tap again' : label);
    b.type = 'button';
    b.addEventListener('click', async () => {
      if (!armed.has(key)) {
        armed.set(key, setTimeout(() => { armed.delete(key); paintLive(); }, ARM_MS));
        paintLive();
        return;
      }
      clearTimeout(armed.get(key));
      armed.delete(key);
      const r = await run();
      if (!r.ok) toast(r.error || 'Could not do that', 'err');
      paintLive();
    });
    return b;
  }
  const kick = (p) => armedButton(`kick:${p.userId}`, 'Remove', async () => {
    const r = await send('admin:kick', { userId: p.userId });
    if (r.ok) toast(`${p.name} removed from the table`);
    return r;
  });
  const ban = (u) => armedButton(`ban:${u.id}`, `Ban ${u.name}`, async () => {
    const r = await send('admin:ban', { userId: u.id, value: true });
    if (r.ok) toast(`${u.name} is banned`);
    return r;
  });

  function stat(value, label) {
    const d = el('div', 'dash-stat');
    d.append(el('b', null, value), el('span', null, label));
    return d;
  }

  function tableLabel(t) {
    if (t.game === 'poker') return `Poker ${t.smallBlind}/${t.bigBlind}`;
    return `Teen Patti · ${t.modeName} · boot ${t.boot}`;
  }

  function tableStatus(t) {
    if (t.paused === 'saveFailed') return el('span', 'dash-badge warn', '⏸ not saved');
    if (t.paused) return el('span', 'dash-badge', '⏸ paused');
    if (t.phase === 'playing') return el('span', 'dash-badge live', '● live');
    if (t.closesInMs != null) return el('span', 'dash-badge', `○ closes in ${Math.max(1, Math.ceil(t.closesInMs / 60_000))} min`);
    return el('span', 'dash-badge', '○ idle');
  }

  function paintLive() {
    if (!live || root.hidden) return;
    const s = $('dash-live');
    s.replaceChildren(
      stat(String(live.online), `online · peak today ${live.peakToday}`),
      stat(`${live.tables.open}/${live.tables.max}`, 'tables open'),
      stat(String(live.seated), 'seated'),
      stat(String(live.handsLastHour), 'hands in the last hour'),
    );
    if (live.revenueToday != null) s.append(stat(`₹${(live.revenueToday / 100).toLocaleString('en-IN')}`, 'revenue today'));

    const floor = $('dash-floor');
    floor.replaceChildren();
    for (const t of live.floor) {
      const row = el('li', 'dash-table');
      const head = el('div', 'dash-table-head');
      const name = el('button', 'dash-link', t.name);
      name.type = 'button';
      name.title = 'Open this table';
      name.addEventListener('click', () => onOpenTable(tablePath(t.id, t.game)));
      head.append(name, el('span', 'dash-dim', tableLabel(t)), el('span', null, `${t.seated}/${t.maxSeats}`));
      if (t.handNumber) head.append(el('span', 'dash-dim', `hand #${t.handNumber}`));
      if (t.pot) head.append(el('span', null, `pot ${t.pot.toLocaleString('en-US')}`));
      head.append(tableStatus(t));
      row.append(head);
      if (t.players.length) {
        const ps = el('ul', 'dash-players');
        for (const p of t.players) {
          const li = el('li', null);
          li.append(el('span', null, p.name), kick(p), ban({ id: p.userId, name: p.name }));
          ps.append(li);
        }
        row.append(ps);
      }
      floor.append(row);
    }

    const watch = $('dash-watch');
    watch.replaceChildren();
    $('dash-watch-empty').hidden = live.alerts.length > 0;
    for (const a of live.alerts) {
      const li = el('li', `dash-alert kind-${a.kind}`);
      const text = el('div', null);
      text.append(el('span', null, `⚠ ${a.text}`), el('span', 'dash-dim', ` · ${ago(Date.now() - a.at)}`));
      const acts = el('div', 'dash-actions');
      if (a.tableId != null && live.floor.some((t) => t.id === a.tableId)) {
        const t = live.floor.find((x) => x.id === a.tableId);
        const open = el('button', 'btn btn-small', 'Open table');
        open.type = 'button';
        open.addEventListener('click', () => onOpenTable(tablePath(t.id, t.game)));
        acts.append(open);
      }
      for (const u of a.users ?? []) acts.append(ban(u));
      const dismiss = el('button', 'btn btn-small btn-ghost', 'Dismiss');
      dismiss.type = 'button';
      dismiss.addEventListener('click', () => send('admin:dash:dismiss', { id: a.id }));
      acts.append(dismiss);
      li.append(text, acts);
      watch.append(li);
    }
  }

  function line(label, value, note) {
    const d = el('div', 'dash-line');
    d.append(el('span', 'dash-dim', label), el('b', null, value));
    if (note) d.append(el('span', 'dash-dim', note));
    return d;
  }

  function spark(values, { w = 84, h = 20, cls = 'dash-spark', label }) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', cls);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', sparkPath(values, w, h - 2));
    path.setAttribute('transform', 'translate(0 1)');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(path);
    return svg;
  }

  function paintTrends() {
    if (!trends || root.hidden) return;
    const { growth: g, economy: e, popular: p } = trends;
    const active = line('Active', String(g.active7d.at(-1)), 'today');
    active.append(spark(g.active7d, { label: `Active players, last 7 days: ${g.active7d.join(', ')}` }));
    const online = trends.online7d.map((p) => p.online);
    const box = $('dash-online');
    box.replaceChildren();
    if (online.length > 1) {
      box.append(
        el('span', 'dash-dim', `Online, last 7 days (hourly) · high ${Math.max(...online)}`),
        spark(online, { w: 336, h: 40, cls: 'dash-spark dash-spark-wide', label: `Players online each hour over the last 7 days, from ${Math.min(...online)} to ${Math.max(...online)}` }),
      );
    }
    $('dash-growth').replaceChildren(
      line('Signups', String(g.signupsToday), `today · ${g.signups7d} this week`),
      active,
      line('Returning', pct(g.returningPct), 'of today’s players played before'),
    );
    const change = e.changePct == null ? '—' : `${e.changePct >= 0 ? '▲' : '▼'} ${pct(Math.abs(e.changePct))} today`;
    $('dash-economy').replaceChildren(
      line('Created', e.created ? `+${fmtChips(e.created)}` : '0', 'signups, refills, top-ups'),
      line('Removed', e.removed ? `−${fmtChips(e.removed)}` : '0', 'tips, deletions'),
      line('In circulation', fmtChips(e.circulation), change),
    );
    const modes = p.byMode.length ? p.byMode.map((m) => `${m.name} ${m.share}%`).join(' · ') : 'No hands yet today';
    const winners = p.topWinners.length ? p.topWinners.map((w) => `${w.username} +${fmtChips(w.net)}`).join(' · ') : '—';
    $('dash-popular').replaceChildren(
      line('Games today', modes),
      line('Busiest hours', hourRange(trends.busiestHours), 'last 7 days'),
      line('Top winners today', winners),
    );
  }

  return {
    /** Also after a reconnect: the server forgot this socket was watching. */
    show() {
      root.hidden = false;
      send('admin:dash:watch');
    },
    hide() {
      if (root.hidden) return;
      root.hidden = true;
      send('admin:dash:unwatch');
    },
    isOpen: () => !root.hidden,
    onLive(d) { live = d; paintLive(); },
    onTrends(d) { trends = d; paintTrends(); },
  };
}
