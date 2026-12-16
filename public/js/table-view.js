import { cardEl, setCard, chipEl, fmt } from './cards.js';
import { flyCardBack, flyChips, confetti, banner, speed, toast, floatEmoji } from './fx.js';
import { sfx } from './sound.js';
import { actionKey } from './action-key.js';
import { badgeLines } from './mode-text.js';
import { shownLevel, imageKey, tipSheetShouldClose, tipSheetBlocked } from './dealer-img.js';

const SEATS = 10;
const $ = (id) => document.getElementById(id);

const hueOf = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const initials = (name) => {
  const parts = String(name).trim().split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : String(name).slice(0, 2)).toUpperCase();
};

export function createTableView({ send, getMe = () => null, images = null, showLevels = () => false }) {
  const area = $('table-area');
  const seatBox = $('seats');
  const spotBox = $('spots');
  const myCardsEl = $('my-cards');
  const actionBar = $('action-bar');
  const status = $('status');
  const ssModal = $('sideshow-modal');
  const meSlot = $('me-slot');
  const dealerEl = $('dealer');

  let view = null;
  let receivedAt = 0;
  let dealingUntil = 0;
  let dealer = null;
  let ringKey = '';
  let ssKey = '';
  let lastTick = 0;
  let barKey = ''; // what the action bar last showed (see action-key.js)
  let betPick = 0; // side-bet amount picked by a spectator (index into the presets)
  const myCardEls = [0, 1, 2].map(() => cardEl('lg'));
  myCardEls.forEach((c) => myCardsEl.appendChild(c));

  // ---------- build 10 seats + spots once ----------
  const seatEls = [];
  const spotEls = [];
  for (let i = 0; i < SEATS; i++) {
    const seat = document.createElement('div');
    seat.className = 'seat';
    seat.innerHTML = `
      <div class="tag" hidden></div>
      <div class="avatar"><span class="ini"></span>
        <svg class="ring" viewBox="0 0 100 100" hidden><circle class="track" cx="50" cy="50" r="46"/><circle class="prog" cx="50" cy="50" r="46"/></svg>
        <div class="dealer-btn" hidden>D</div></div>
      <div class="plate"><div class="name"></div><div class="chips"></div></div>
      <button class="sit-btn" hidden>SIT</button>
      <div class="empty-dot" hidden></div>
      <button class="kick-btn" hidden title="Remove this player from the table">✕</button>`;
    seat.querySelector('.sit-btn').addEventListener('click', () => send('sit', { seat: i }));
    const kick = seat.querySelector('.kick-btn');
    let disarm = 0;
    const resetKick = () => { clearTimeout(disarm); kick.classList.remove('armed'); kick.textContent = '✕'; };
    kick.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const target = view?.seats[i];
      if (!target) return;
      if (!kick.classList.contains('armed')) { // first tap arms it, second tap kicks
        kick.classList.add('armed');
        kick.textContent = 'Kick?';
        disarm = setTimeout(resetKick, 3000);
        return;
      }
      resetKick();
      const r = await send('admin:kick', { userId: target.userId });
      toast(r.ok ? `${target.name} was removed from the table` : (r.error || 'Could not remove that player'), r.ok ? '' : 'err');
    });
    seatBox.appendChild(seat);
    seatEls.push(seat);

    const spot = document.createElement('div');
    spot.className = 'spot';
    spot.innerHTML = '<div class="spot-cards"></div><div class="spot-hand"></div><div class="spot-bet"></div>';
    const cards = spot.querySelector('.spot-cards');
    for (let k = 0; k < 3; k++) cards.appendChild(cardEl('md'));
    spotBox.appendChild(spot);
    spotEls.push(spot);
  }

  myCardsEl.addEventListener('click', () => {
    if (view?.me.actions.see) send('act', { type: 'see' });
  });
  $('ss-accept').addEventListener('click', () => send('act', { type: 'sideshowReply', accept: true }));
  $('ss-deny').addEventListener('click', () => send('act', { type: 'sideshowReply', accept: false }));

  // ---------- geometry ----------
  const visual = (i) => (i - (view?.me.seat ?? 0) + SEATS) % SEATS;
  const portraitMQ = window.matchMedia('(orientation: portrait) and (max-width: 820px)');
  let podMode = false;

  function layout() {
    const wrap = area.parentElement;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    if (portraitMQ.matches) { layoutPods(W, H); return; }
    if (podMode) unPod();
    // Landscape / desktop: oval table. Seats and the pot scale with the table (--s) so text stays
    // readable on big screens; seats overhang the rail, so leave room for them.
    const short = window.matchMedia('(max-height: 560px) and (orientation: landscape)').matches; // phone held sideways
    const ratio = 0.5; // height / width, matches the CSS aspect-ratio
    const spill = 0.14; // seat centres sit this fraction of h beyond the rail (both edges)
    let s = 1;
    let w = 0;
    let vTop = 0;
    let vBot = 0;
    for (let k = 0; k < 4; k++) {
      const side = 70 * s;
      vTop = 50 * s;
      vBot = 92 * s;
      const hMax = (H - vTop - vBot) / (1 + spill);
      w = Math.max(220, Math.min(W - 2 * side, hMax / ratio));
      s = Math.min(1.6, Math.max(short ? 0.6 : 1, w / 1000));
    }
    area.style.width = `${Math.floor(w)}px`;
    area.style.marginTop = `${Math.round(vTop - vBot)}px`;
    area.style.setProperty('--s', s.toFixed(3));
    for (let i = 0; i < SEATS; i++) {
      const a = ((90 + visual(i) * 36) * Math.PI) / 180;
      seatEls[i].style.left = `${50 + 51 * Math.cos(a)}%`;
      seatEls[i].style.top = `${50 + 57 * Math.sin(a)}%`;
      spotEls[i].style.left = `${50 + 35 * Math.cos(a)}%`;
      spotEls[i].style.top = `${50 + 31 * Math.sin(a)}%`;
      spotEls[i].style.transform = '';
    }
  }

  /**
   * Phones held upright: every other player is one fixed box (name, chips, cards, status, bet), three
   * down the left, three across the top, three down the right, clockwise from you. The dealer and pot
   * sit in the middle column. Your own seat (or seat 0 when watching) moves to the band under the table.
   */
  function layoutPods(W, H) {
    podMode = true;
    const pad = 8;
    const gap = 8;
    const pw = Math.max(92, Math.min(128, Math.floor((W - 2 * pad - 2 * gap) / 3)));
    const s = pw / 104;
    const ph = Math.round(80 * s);
    const top = 6;
    const colTop = top + ph + 10;
    const rowGap = Math.max(6, (H - colTop - 8 - 3 * ph) / 2);
    area.style.width = `${W}px`;
    area.style.height = `${H}px`;
    area.style.marginTop = '0px';
    area.style.setProperty('--s', s.toFixed(3));
    area.style.setProperty('--pw', `${pw}px`);
    area.style.setProperty('--ph', `${ph}px`);
    
    area.style.setProperty('--ctop', `${colTop - 2}px`);
    const cw = W - 2 * (pad + pw + gap);
    area.style.setProperty('--cw', `${cw}px`);
    // dealer photo is 4:5; keep her inside the middle column and leave room for the pot under her
    area.style.setProperty('--dhp', `${Math.round(Math.max(56, Math.min(150 * s, H - colTop - 170, (cw - 6) / 0.8)))}px`);
    for (let i = 0; i < SEATS; i++) {
      const v = visual(i);
      const seat = seatEls[i];
      const spot = spotEls[i];
      if (v === 0) {
        if (seat.parentElement !== meSlot) meSlot.append(seat, spot);
        for (const el of [seat, spot]) { el.style.left = ''; el.style.top = ''; el.style.transform = ''; }
        continue;
      }
      if (seat.parentElement !== seatBox) { seatBox.appendChild(seat); spotBox.appendChild(spot); }
      let x;
      let y;
      if (v <= 3) { x = pad; y = colTop + (3 - v) * (ph + rowGap); }
      else if (v <= 6) { x = pad + (v - 4) * ((W - 2 * pad - pw) / 2); y = top; }
      else { x = W - pad - pw; y = colTop + (v - 7) * (ph + rowGap); }
      seat.style.left = `${x}px`;
      seat.style.top = `${y}px`;
      seat.style.transform = '';
      spot.style.left = `${x + 8}px`;
      spot.style.top = `${y + ph - 7}px`;
      spot.style.transform = 'translateY(-100%)';
    }
  }

  function unPod() {
    podMode = false;
    area.style.height = '';
    for (let i = 0; i < SEATS; i++) {
      if (seatEls[i].parentElement !== seatBox) { seatBox.appendChild(seatEls[i]); spotBox.appendChild(spotEls[i]); }
    }
  }
  new ResizeObserver(layout).observe(area.parentElement);

  /** Balance text that counts up when someone wins chips. */
  function setChips(el, value, animate) {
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

  const isWild = (card) => !!card && !!view?.wildRanks?.includes(card.r);
  const avatarOf = (i) => seatEls[i]?.querySelector('.avatar');
  const nameOf = (i) => view?.seats[i]?.name ?? 'Someone';
  const elapsed = () => performance.now() - receivedAt;
  const left = (ms) => (ms == null ? null : Math.max(0, ms - elapsed()));

  // ---------- render ----------
  function render(v) {
    if (!tipSheet.hidden && tipSheetShouldClose(view, v)) closeTip();
    const seatChanged = view?.me.seat !== v.me.seat;
    view = v;
    receivedAt = performance.now();
    if (seatChanged) layout();
    $('table-name').textContent = v.tableName ?? '';
    $('hand-no').textContent = v.handNumber ? `Hand #${v.handNumber}` : '';
    const dealing = performance.now() < dealingUntil;
    const winners = new Set((v.lastResult?.winners ?? []).map((w) => w.seat));
    const reveals = v.lastResult?.reveals ?? {};

    for (let i = 0; i < SEATS; i++) renderSeat(i, v.seats[i], winners, dealing, reveals);
    renderPot(v);
    renderMode(v);
    renderMyHand(v, dealing);
    renderActions(v);
    renderSideshow(v);
    renderFriendly(v);
    renderVote(v);
    renderDealer(v);
    renderTip(v);
    updateStatus();
  }

  function renderSeat(i, s, winners, dealing, reveals) {
    const el = seatEls[i];
    const spot = spotEls[i];
    const q = (sel) => el.querySelector(sel);
    const v = view;
    if (!s) {
      el.className = 'seat empty';
      for (const sel of ['.tag', '.avatar', '.plate']) q(sel).hidden = true;
      q('.sit-btn').hidden = v.me.seat !== null;
      q('.empty-dot').hidden = v.me.seat === null;
      q('.kick-btn').hidden = true;
      delete q('.chips').dataset.v;
      spot.hidden = true;
      return;
    }
    q('.avatar').hidden = false;
    q('.plate').hidden = false;
    q('.sit-btn').hidden = true;
    q('.empty-dot').hidden = true;
    const acting = v.turnSeat === i && !v.sideshow;
    const isMe = v.me.seat === i;
    const inSideshow = v.sideshow && (v.sideshow.from === i || v.sideshow.to === i);
    el.className = 'seat';
    el.classList.toggle('acting', acting);
    el.classList.toggle('me', isMe);
    el.classList.toggle('packed', s.packed);
    el.classList.toggle('out', s.sittingOut || (v.phase === 'playing' && !s.inHand));
    el.classList.toggle('offline', !s.connected);
    el.classList.toggle('winner', v.phase === 'result' && winners.has(i));
    el.classList.toggle('sideshow', !!inSideshow);

    const av = q('.avatar');
    av.style.setProperty('--hue', hueOf(s.name));
    q('.ini').textContent = initials(s.name);
    q('.name').textContent = isMe ? `${s.name} (you)` : s.name;
    setChips(q('.chips'), s.chips, v.phase === 'result');
    const kick = q('.kick-btn');
    kick.hidden = !(getMe()?.isAdmin && !isMe && !s.leaving && (!s.connected || s.sittingOut));
    spot.classList.toggle('mine', isMe);
    q('.dealer-btn').hidden = !s.isDealer || !s.inHand;

    // status tag
    const tag = q('.tag');
    let t = null;
    if (v.phase === 'result' && winners.has(i)) t = ['WINNER', 'win'];
    else if (!s.connected) t = ['AWAY', 'away'];
    else if (s.sittingOut) t = ['SITTING OUT', 'out'];
    else if (s.leaving) t = ['LEAVING', 'away'];
    else if (s.inHand && s.packed) t = ['PACKED', 'packed'];
    else if (inSideshow) t = ['SIDE-SHOW', 'side'];
    else if (s.inHand) t = s.seen ? ['SEEN', 'seen'] : ['BLIND', 'blind'];
    tag.hidden = !t;
    if (t) { tag.textContent = t[0]; tag.className = `tag ${t[1]}`; }

    // timer ring
    const ring = q('.ring');
    ring.toggleAttribute('hidden', !acting); // SVG elements have no .hidden property
    if (acting) {
      const key = `${v.handNumber}:${v.seq}:${i}`;
      if (key !== ringKey) {
        ringKey = key;
        const prog = ring.querySelector('.prog');
        prog.classList.remove('run');
        void prog.getBoundingClientRect();
        const total = v.turnMs;
        prog.style.animationDuration = `${total}ms, ${total}ms`;
        prog.style.animationDelay = `${-(total - (v.turnEndsIn ?? total))}ms, ${-(total - (v.turnEndsIn ?? total))}ms`;
        prog.classList.add('run');
      }
    }

    // spot: cards + bet on felt
    spot.hidden = !s.inHand;
    if (!s.inHand) return;
    const cardsBox = spot.querySelector('.spot-cards');
    const shown = isMe ? (reveals[i] ?? null) : s.cards; // my own seen cards live in the hand area below
    cardsBox.hidden = isMe && !shown;
    cardsBox.classList.toggle('hide', dealing);
    cardsBox.classList.toggle('packed', s.packed && !shown);
    cardsBox.classList.toggle('reveal', !!shown);
    spot.classList.toggle('revealed', !!shown);
    el.classList.toggle('shown', !!shown);
    [...cardsBox.children].forEach((c, k) => {
      setCard(c, shown ? shown[k] : null, true, !!shown && isWild(shown[k]));
      c.classList.toggle('win', !!shown && v.phase === 'result' && winners.has(i));
    });
    spot.querySelector('.spot-hand').textContent = shown && (reveals[i] || !isMe) ? (s.hand?.name ?? '') : '';
    const bet = spot.querySelector('.spot-bet');
    bet.innerHTML = '';
    if (s.contributed > 0) {
      bet.appendChild(chipEl(s.contributed, 'chip-sm'));
      bet.append(fmt(s.contributed));
    }
  }

  function renderPot(v) {
    $('pot-amt').textContent = fmt(v.pot);
    const pile = $('pot-pile');
    const n = v.pot > 0 ? Math.min(20, 2 + Math.round(3 * Math.log2(v.pot / (v.settings.boot || 1)))) : 0;
    if (pile.dataset.n !== String(n)) {
      pile.dataset.n = n;
      pile.innerHTML = '';
      const denoms = [100, 1000, 500, 25]; // green, purple, black, blue: one colour per stack
      const cols = Math.min(4, Math.ceil(n / 3));
      for (let c = 0; c < cols; c++) {
        const stack = document.createElement('div');
        stack.className = 'pile-stack';
        const h = Math.floor(n / cols) + (c < n % cols ? 1 : 0);
        for (let k = 0; k < h; k++) {
          const chip = chipEl(denoms[c]);
          chip.style.bottom = `${k * 3}px`;
          stack.appendChild(chip);
        }
        stack.style.setProperty('--h', h);
        pile.appendChild(stack);
      }
    }
    const side = v.sideBets?.pool ? ` · side pool ${fmt(v.sideBets.pool)}` : '';
    $('stake').textContent = v.phase === 'playing'
      ? `Chaal · blind ${fmt(v.stake)} · seen ${fmt(v.stake * 2)}${side}`
      : `Boot ${fmt(v.settings.boot)}`;
  }

  // ---------- mode badge + joker ----------
  const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : '');
  const jokerCard = cardEl('sm');
  jokerCard.classList.add('joker-face');
  $('joker-card').appendChild(jokerCard);

  function renderMode(v) {
    const badge = $('mode-badge');
    badge.hidden = !v.mode;
    if (v.mode) {
      const lines = badgeLines(v);
      $('mode-text').textContent = lines.text;
      const next = $('mode-next');
      next.hidden = !lines.next;
      next.textContent = lines.next ?? '';
    }
    $('joker-card').hidden = !v.joker;
    setCard(jokerCard, v.joker ?? null, false, !!v.joker);
  }

  function renderMyHand(v, dealing) {
    const me = v.me;
    myCardsEl.hidden = !me.inHand || dealing;
    myCardsEl.classList.toggle('packed', me.packed);
    myCardsEl.classList.toggle('can-see', !!me.actions.see);
    myCardsEl.title = me.actions.see ? 'Tap to see your cards' : '';
    myCardEls.forEach((c, k) => setCard(c, me.cards ? me.cards[k] : null, true, !!me.cards && isWild(me.cards[k])));
    $('my-hand-name').textContent = me.inHand && me.cards ? (me.hand?.name ?? '') : (me.inHand && !me.packed ? 'Playing blind' : '');
  }

  function btn(label, sub, cls, onClick, enabled = true) {
    const b = document.createElement('button');
    b.className = `btn act ${cls}`;
    b.innerHTML = `<span>${label}</span>${sub ? `<small>${sub}</small>` : ''}`;
    b.disabled = !enabled;
    b.addEventListener('click', onClick);
    return b;
  }
  const act = (type) => () => send('act', { type, seq: view.seq });
  const msg = (text) => {
    const d = document.createElement('div');
    d.className = 'wait-msg';
    d.textContent = text;
    return d;
  };

  function renderActions(v) {
    const key = actionKey(v, { betPick, myChips: getMe()?.chips ?? 0 });
    if (key === barKey) return; // nothing on the bar changed: leave the buttons alone
    barKey = key;
    actionBar.innerHTML = '';
    const me = v.me;
    const a = me.actions;
    if (me.seat === null) {
      renderSideBets(v);
      actionBar.appendChild(msg('Tap an empty SIT spot to join the table'));
      return;
    }
    const mine = v.seats[me.seat];
    if (mine.sittingOut) {
      actionBar.append(msg('You are sitting out.'), btn("I'm back", '', 'btn-gold', () => send('sitOut', { value: false })));
      return;
    }
    if (!me.inHand) {
      const broke = mine.chips < v.settings.boot;
      actionBar.appendChild(msg(broke
        ? `You need at least ${fmt(v.settings.boot)} chips — ask the admin for a top-up`
        : v.phase === 'playing' ? 'You will be dealt in next hand' : 'Get ready…'));
      return;
    }
    const row = (cls) => { const d = document.createElement('div'); d.className = `act-row ${cls}`; return d; };
    if (me.packed) {
      const targets = v.phase === 'playing' ? (a.friendly ?? []) : [];
      if (v.phase === 'playing' && me.friendlyWaiting) {
        actionBar.appendChild(msg('You packed')); // the floating card above shows the wait
      } else if (targets.length) {
        actionBar.appendChild(msg('You packed. Friendly show: ask a player to show you their cards'));
        const asks = row('act-sec friendly-asks');
        for (const t of targets) asks.appendChild(btn(nameOf(t), 'show me', 'btn-purple', () => send('friendlyShow', { seat: t })));
        actionBar.appendChild(asks);
      } else if (v.phase === 'playing' && v.seats.some((x) => x?.inHand && !x.packed && !x.seen)) {
        actionBar.appendChild(msg('You packed. Friendly show opens once a player still in has seen their cards'));
      } else {
        actionBar.appendChild(msg('You packed — next hand soon'));
      }
      return;
    }
    if (v.phase !== 'playing') return;
    const myTurn = v.turnSeat === me.seat && !v.sideshow;
    if (myTurn) {
      const flag = document.createElement('div');
      flag.className = 'my-turn-flag';
      flag.textContent = 'YOUR TURN';
      actionBar.appendChild(flag);
    }
    const sec = row('act-sec');
    const pri = row('act-pri');
    if (a.see) sec.appendChild(btn('See', 'cards', 'btn-ghost', () => send('act', { type: 'see' })));
    if (!myTurn) {
      if (sec.childElementCount) actionBar.appendChild(sec);
      actionBar.appendChild(msg(v.sideshow ? 'Side-show in progress…' : `Waiting for ${nameOf(v.turnSeat)}…`));
      return;
    }
    const kind = me.seen ? 'seen' : 'blind';
    pri.append(
      btn('Pack', 'fold', 'btn-red', act('pack')),
      btn('Chaal', a.chaal != null ? `${fmt(a.chaal)} ${kind}` : 'not enough', 'btn-green', act('chaal'), a.chaal != null),
      btn('Raise', a.raise != null ? fmt(a.raise) : 'limit', 'btn-blue', act('raise'), a.raise != null),
    );
    if (a.sideshow != null) sec.appendChild(btn('Side-show', fmt(a.sideshow), 'btn-purple', act('sideshow')));
    if (a.show != null) sec.appendChild(btn('Show', fmt(a.show), 'btn-gold', act('show')));
    if (sec.childElementCount) actionBar.appendChild(sec);
    actionBar.appendChild(pri);
  }

  /** People watching: back a player in the first round, then see where their bet stands. */
  function renderSideBets(v) {
    const sb = v.sideBets;
    if (v.phase !== 'playing' || !sb) return;
    const mine = v.me.sideBet;
    if (mine) {
      actionBar.appendChild(msg(`You backed ${nameOf(mine.seat)} with ${fmt(mine.amount)} · side pool ${fmt(sb.pool)}`));
      return;
    }
    if (!sb.open) {
      if (sb.pool) actionBar.appendChild(msg(`Side-bets closed · pool ${fmt(sb.pool)}`));
      return;
    }
    const balance = getMe()?.chips ?? 0;
    const presets = [1, 5, 10, 50].map((x) => x * sb.min).filter((x) => x <= balance);
    if (!presets.length) {
      actionBar.appendChild(msg(`Side-bets are open, but you need ${fmt(sb.min)} chips to join`));
      return;
    }
    betPick = Math.min(betPick, presets.length - 1);
    const box = document.createElement('div');
    box.className = 'side-bet';
    const head = document.createElement('div');
    head.className = 'side-bet-head';
    head.textContent = `Side-bet: back who wins this hand${sb.pool ? ` · pool ${fmt(sb.pool)}` : ''}`;
    const amounts = document.createElement('div');
    amounts.className = 'side-bet-amounts';
    presets.forEach((x, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `pill${k === betPick ? ' on' : ''}`;
      b.textContent = fmt(x);
      b.setAttribute('aria-pressed', String(k === betPick));
      b.addEventListener('click', () => { betPick = k; render(view); });
      amounts.appendChild(b);
    });
    const who = document.createElement('div');
    who.className = 'side-bet-who';
    for (let i = 0; i < SEATS; i++) {
      const s = v.seats[i];
      if (!s?.inHand || s.packed) continue;
      who.appendChild(btn(s.name, `back · ${fmt(presets[betPick])}`, 'btn-blue', () => send('sideBet', { seat: i, amount: presets[betPick] })));
    }
    box.append(head, amounts, who);
    actionBar.appendChild(box);
  }

  // ---------- friendly show: a floating card, so it never moves the betting buttons ----------
  const fsCard = $('friendly-card');
  let fsKey = '';
  $('fs-deny').addEventListener('click', () => send('friendlyReply', { accept: false }));
  $('fs-show').addEventListener('click', () => send('friendlyReply', { accept: true }));

  function renderFriendly(v) {
    const me = v.me;
    const playing = v.phase === 'playing';
    const ask = playing ? me.friendlyPrompt : null; // someone asked me
    const wait = playing && !ask ? me.friendlyWaiting : null; // I asked someone
    fsCard.hidden = !ask && !wait;
    if (fsCard.hidden) { fsKey = ''; return; }
    const key = ask ? `${v.handNumber}:${ask.fromSeat}>${me.seat}` : `${v.handNumber}:${me.seat}>${wait.toSeat}`;
    if (key === fsKey) return;
    fsKey = key;
    $('friendly-text').textContent = ask
      ? `${ask.fromName} (packed) asks to see your cards. Only they will see them.`
      : `Friendly show: waiting for ${wait.toName} to answer…`;
    $('friendly-btns').hidden = !ask;
    const bar = $('friendly-bar');
    bar.getAnimations().forEach((x) => x.cancel());
    bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: (ask ?? wait).endsIn ?? 15000, fill: 'forwards' });
  }

  // ---------- mode vote: floats like the friendly-show card, never inside the action bar ----------
  const voteCard = $('vote-card');
  let voteKey = '';
  let voteEnds = 0;
  $('vote-yes').addEventListener('click', () => send('mode:vote', { yes: true }));
  $('vote-no').addEventListener('click', () => send('mode:vote', { yes: false }));

  function renderVote(v) {
    const vote = v.vote;
    voteCard.hidden = !vote;
    if (!vote) { voteKey = ''; voteEnds = 0; voteCard.style.bottom = ''; return; }
    const blurb = v.modes?.find((m) => m.id === vote.modeId)?.blurb;
    $('vote-text').textContent = `${vote.byName} wants ${vote.modeName}${blurb ? ` — ${lowerFirst(blurb)}` : ''}`;
    $('vote-tally').textContent = `Yes ${vote.yes} · No ${vote.no} of ${vote.eligible}`;
    $('vote-btns').hidden = !(v.me.vote?.canVote && !v.me.vote.mine);
    // when the friendly-show card is up too, stack above it
    voteCard.style.bottom = !fsCard.hidden ? `calc(100% + 12px + ${fsCard.offsetHeight}px)` : '';
    const key = `${vote.byName}:${vote.modeId}`;
    if (key !== voteKey || vote.endsIn > voteEnds + 500) {
      voteKey = key;
      const bar = $('vote-bar');
      bar.getAnimations().forEach((x) => x.cancel());
      bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: vote.endsIn ?? 10000, fill: 'forwards' });
    }
    voteEnds = vote.endsIn ?? 0;
  }

  /** The card you get when you leave your seat: how the time at the table went. */
  function showSession(e) {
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
  $('session-close').addEventListener('click', () => { $('session-modal').hidden = true; });

  function renderSideshow(v) {
    const p = v.me.sideshowPrompt;
    ssModal.hidden = !p;
    if (!p) { ssKey = ''; return; }
    const key = `${v.handNumber}:${p.fromSeat}:${v.seq}`;
    $('sideshow-text').textContent = `${p.fromName} wants to compare cards with you. The lower hand packs (a tie goes against ${p.fromName}).`;
    if (key !== ssKey) {
      ssKey = key;
      const bar = $('sideshow-bar');
      bar.getAnimations().forEach((x) => x.cancel());
      bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: p.endsIn ?? 15000, fill: 'forwards' });
    }
  }

  function updateStatus() {
    if (!view) return;
    const v = view;
    let text = '';
    if (v.phase === 'waiting' && v.paused) {
      text = {
        saveFailed: 'Table paused — the last hand couldn\'t be saved',
        closing: 'This table is closing',
      }[v.paused] ?? 'Server restarting after this hand';
    } else if (v.phase === 'waiting') {
      const seated = v.seats.filter(Boolean).length;
      text = seated < 2 ? 'Waiting for players to sit down…' : 'Waiting for players with enough chips…';
    } else if (v.phase === 'countdown') {
      text = `Next hand in ${Math.ceil((left(v.countdownEndsIn) ?? 0) / 1000)}…`;
    } else if (v.phase === 'playing') {
      if (v.sideshow) text = `${nameOf(v.sideshow.from)} ⇄ ${nameOf(v.sideshow.to)} side-show`;
      else {
        const secs = Math.ceil((left(v.turnEndsIn) ?? 0) / 1000);
        text = v.turnSeat === v.me.seat ? `Your turn · ${secs}s` : `${nameOf(v.turnSeat)} to act · ${secs}s`;
        if (v.turnSeat === v.me.seat && secs <= 5 && secs > 0 && secs !== lastTick) {
          lastTick = secs;
          sfx.tick();
        }
      }
    } else if (v.phase === 'result' && v.lastResult) {
      const r = v.lastResult;
      text = `${r.winners.map((w) => w.name).join(' & ')} won ${fmt(r.pot)}`;
    }
    status.textContent = text;
  }
  setInterval(updateStatus, 250);


  // ---------- dealer: photo, name tag, level pip, tip sheet, speech bubble ----------
  const photoEl = dealerEl.querySelector('.dealer-photo');
  const tagEl = dealerEl.querySelector('.dealer-tag');
  const lvEl = dealerEl.querySelector('.dealer-lv');
  const bubbleEl = $('dealer-bubble');
  const RIYA = { builtin: true };
  let photoKey = 'builtin';
  let photoSeq = 0;
  let bubbleTimer = 0;
  let dealerBannerUntil = 0;

  function setPhoto(url, isRiya) {
    // crossfade: a layer with the new image fades in over the old one, then becomes the photo
    const fade = document.createElement('div');
    fade.className = `dealer-fade${isRiya ? ' riya' : ''}`;
    if (!isRiya) fade.style.backgroundImage = `url("${url}")`;
    photoEl.appendChild(fade);
    void fade.offsetWidth;
    fade.classList.add('in');
    setTimeout(() => {
      photoEl.classList.toggle('riya', isRiya);
      photoEl.style.backgroundImage = isRiya ? '' : `url("${url}")`;
      fade.remove();
    }, speed(520));
  }

  async function renderDealer(v) {
    const d = v.dealer;
    if (!d) return;
    tagEl.textContent = d.name;
    lvEl.hidden = !(d.levels > 1 && d.level >= 1);
    lvEl.textContent = `Lv ${d.level}`;
    // a dealer with no uploaded images (or a missing one) shows Riya's photo
    const level = Math.min(shownLevel(v, showLevels()), d.levels - 1);
    const src = d.builtin || level < 0 ? RIYA : d;
    const key = src.builtin ? 'builtin' : imageKey(d, level);
    if (key === photoKey) return;
    photoKey = key;
    const seq = ++photoSeq;
    const url = src.builtin || !images ? '/img/dealer.jpg' : await images.url(d, level);
    if (seq !== photoSeq) return;
    setPhoto(url, src.builtin || url === '/img/dealer.jpg');
  }

  const tipSheet = $('tip-sheet');
  const tipBtns = [];
  function openTip() {
    if (view && tipSheetBlocked(view)) { toast(view.me.tip.reason); return; }
    tipSheet.hidden = false;
    if (view) renderTip(view);
  }
  function closeTip() { tipSheet.hidden = true; }
  function renderTip(v) {
    if (tipSheet.hidden) return;
    const tip = v.me.tip;
    $('tip-title').textContent = `Tip ${v.dealer.name}`;
    const amounts = tip?.amounts ?? [];
    if (tipBtns.length !== amounts.length) {
      $('tip-amounts').innerHTML = '';
      tipBtns.length = 0;
      for (const a of amounts) {
        const b = document.createElement('button');
        b.className = 'btn btn-gold tip-amt';
        b.dataset.amount = a;
        b.textContent = fmt(a);
        b.addEventListener('click', async () => {
          const r = await send('dealer:tip', { amount: a }); // send() toasts an error from the ack
          if (r.ok) closeTip();
        });
        $('tip-amounts').appendChild(b);
        tipBtns.push(b);
      }
    }
    for (const b of tipBtns) b.disabled = !tip?.allowed;
    $('tip-hint').textContent = tip?.allowed ? 'Tips go to the dealer, not the pot.' : (tip?.reason ?? '');
  }
  $('tip-close').addEventListener('click', closeTip);
  tipSheet.addEventListener('click', (e) => { if (e.target === tipSheet) closeTip(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTip(); });
  dealerEl.addEventListener('click', openTip);
  dealerEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTip(); } });

  function showBubble(text) {
    bubbleEl.textContent = text;
    bubbleEl.hidden = false;
    bubbleEl.style.animation = 'none';
    void bubbleEl.offsetWidth;
    bubbleEl.style.animation = '';
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => { bubbleEl.hidden = true; }, 2500);
  }

  /** The tip event: a chip flies from the tipper's seat to the dealer, who answers in a bubble. */
  function onTip(e) {
    const seat = view.seats.findIndex((s) => s && s.name === e.name);
    const from = seat >= 0 ? avatarOf(seat) : null;
    if (from) flyChips(from, photoEl, e.amount, { count: 1 });
    sfx.chips();
    setTimeout(() => showBubble(e.text), from ? speed(450) : 0);
  }

  // ---------- events → animations ----------
  function onEvent(e) {
    if (!view) return;
    switch (e.type) {
      case 'modeVoteResult':
        if (e.outcome === 'passed') toast(`${e.modeName} from the next hand`);
        else if (e.outcome === 'failed') toast(`Mode stays ${e.stayName}`);
        else toast('Vote cancelled');
        break;
      case 'modeChanged':
        toast(`The admin turned that mode off: ${e.modeName ?? e.modeId} from the next hand`);
        break;
      case 'tip':
        onTip(e);
        break;
      case 'dealerShift':
        if (!e.sameDealer) { banner('', `${e.dealerName} takes over the table`, 3000); dealerBannerUntil = performance.now() + 3000; }
        break;
      case 'dealerLevel':
        photoEl.classList.remove('level-up');
        void photoEl.offsetWidth;
        photoEl.classList.add('level-up');
        sfx.chips();
        break;
      case 'handStart':
        dealer = e.dealer;
        // dealerShift arrives just before handStart: leave its banner up
        if (performance.now() > dealerBannerUntil) document.getElementById('banner').hidden = true;
        break;
      case 'deal': {
        const per = 110;
        const total = e.order.length * 3 * per + 450;
        dealingUntil = performance.now() + speed(total);
        const from = dealerEl.querySelector('.dealer-photo');
        e.order.forEach((seat, idx) => {
          for (let r = 0; r < 3; r++) {
            const delay = (r * e.order.length + idx) * per;
            const to = seat === view.me.seat ? myCardsEl.parentElement : spotEls[seat].querySelector('.spot-cards');
            flyCardBack(from, to, { delay, duration: 420 });
            setTimeout(() => sfx.deal(), speed(delay + 300));
          }
        });
        setTimeout(() => { dealingUntil = 0; if (view) render(view); }, speed(total));
        break;
      }
      case 'bet':
        flyChips(avatarOf(e.seat), $('pot-pile'), e.amount, { count: e.kind === 'raise' ? 5 : 3 }).then(() => {
          const pot = $('pot');
          pot.classList.remove('bump');
          void pot.offsetWidth;
          pot.classList.add('bump');
        });
        sfx.chips();
        break;
      case 'see':
        if (e.seat === view.me.seat) sfx.flip();
        break;
      case 'pack':
        sfx.pack();
        if (e.why === 'timeout') toast(`${nameOf(e.seat)} ran out of time and packed`);
        break;
      case 'turn':
        if (e.seat === view.me.seat) sfx.turn();
        break;
      case 'sideshowRequest':
        if (e.to === view.me.seat) sfx.alert();
        else toast(`${nameOf(e.from)} asked ${nameOf(e.to)} for a side-show`);
        break;
      case 'sideshowResult':
        if (e.outcome === 'accepted') toast(`Side-show: ${nameOf(e.loser)} lost and packed`);
        else if (e.outcome === 'denied' || e.outcome === 'timeout') toast(`${nameOf(e.to)} denied the side-show`);
        break;
      case 'sessionEnd':
        if (e.userId === getMe()?.id) showSession(e);
        else toast(`${e.name} left the table ${e.net >= 0 ? `${fmt(e.net)} up` : `${fmt(-e.net)} down`}`);
        break;
      case 'sideBet':
        toast(`${e.name} backed ${nameOf(e.seat)} with ${fmt(e.amount)} · side pool ${fmt(e.pool)}`);
        break;
      case 'sideBetResult': {
        const mine = e.bets.find((b) => b.userId === getMe()?.id);
        if (!mine) break;
        setTimeout(() => {
          if (e.refunded) toast(`Nobody backed the winner: your ${fmt(mine.amount)} side-bet is returned`);
          else if (mine.net > 0) { toast(`Your side-bet won ${fmt(mine.net)}!`); sfx.win(); }
          else toast(`Your side-bet on ${nameOf(mine.seat)} lost ${fmt(mine.amount)}`, 'err');
        }, speed(1200));
        break;
      }
      case 'reaction':
        floatEmoji(avatarOf(e.seat), e.emoji);
        break;
      case 'friendlyRequest':
        if (e.to === view.me.seat) sfx.alert(); // others: the hand log is enough
        break;
      case 'friendlyResult':
        if (e.outcome === 'cancelled') break;
        if (e.from === view.me.seat) {
          toast(e.outcome === 'accepted' ? `${nameOf(e.to)} showed you their cards` : `${nameOf(e.to)} declined your friendly show`, e.outcome === 'accepted' ? '' : 'err');
          if (e.outcome === 'accepted') {
            sfx.flip();
            const spot = spotEls[e.to];
            spot.classList.remove('friendly-reveal');
            void spot.offsetWidth; // restart the glow
            spot.classList.add('friendly-reveal');
            setTimeout(() => spot.classList.remove('friendly-reveal'), 2500);
          }
        }
        break;
      case 'show':
        sfx.alert();
        toast(`${nameOf(e.from)} asked for a SHOW!`);
        break;
      case 'win': {
        const big = !!e.handBig;
        const iWon = e.winners.some((w) => w.seat === view.me.seat);
        const names = e.winners.map((w) => w.name).join(' & ');
        const amount = e.winners.reduce((s, w) => s + w.amount, 0);
        setTimeout(() => {
          e.winners.forEach((w, k) => {
            const count = Math.max(6, Math.min(14, 4 + Math.round(Math.log2(w.amount / (view.settings.boot || 1)))));
            flyChips($('pot-pile'), avatarOf(w.seat), w.amount, { count, delay: k * 150, duration: 700 });
          });
          if (big) { confetti(); sfx.bigWin(); } else if (iWon) sfx.win(); else sfx.chips();
          const tie = e.winners.length > 1 ? ' split the pot' : ` win${e.winners.length === 1 ? 's' : ''} ${fmt(amount)}`;
          banner(e.reason === 'fold' ? 'Everyone packed' : `${e.handName}!`, `${names}${tie}`);
          if (!iWon && view.me.inHand && e.reason !== 'fold') setTimeout(() => sfx.lose(), 500);
        }, speed(e.reason === 'fold' ? 300 : 900));
        break;
      }
      default:
    }
  }

  return { render, onEvent, layout, openTip };
}
