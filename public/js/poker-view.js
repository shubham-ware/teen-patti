import { cardEl, setCard, chipEl, fmt } from './cards.js';
import { flyCardBack, flyChips, confetti, banner, speed, toast } from './fx.js';
import { sfx } from './sound.js';
import { potLine } from './poker-pot-line.js';

const SEATS = 9;
const $ = (id) => document.getElementById(id);
const BIG_HANDS = new Set(['Royal flush', 'Straight flush', 'Four of a kind']);

const hueOf = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const initials = (name) => {
  const parts = String(name).trim().split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : String(name).slice(0, 2)).toUpperCase();
};

/**
 * The poker table screen (#poker-room). Same felt, seats, cards, chips and timer ring as the Teen Patti
 * screen, with its own elements. onScreen(): is the table shown the one the page is on? (see app.js)
 */
export function createPokerView({ send, getMe = () => null, onScreen = () => true }) {
  const area = $('pk-area');
  const seatBox = $('pk-seats');
  const spotBox = $('pk-spots');
  const boardEl = $('pk-board');
  const myCardsEl = $('pk-my-cards');
  const actionBar = $('pk-action-bar');
  const status = $('pk-status');
  const meSlot = $('pk-me-slot');

  let view = null;
  let receivedAt = 0;
  let dealingUntil = 0;
  let ringKey = '';
  let barKey = ''; // what the action bar last showed: it is rebuilt only when this changes
  let lastTick = 0;

  const myCardEls = [0, 1].map(() => cardEl('lg'));
  myCardEls.forEach((c) => myCardsEl.appendChild(c));
  const boardEls = [0, 1, 2, 3, 4].map(() => cardEl('sm'));
  boardEls.forEach((c) => boardEl.appendChild(c));

  // ---------- build 9 seats + spots once ----------
  const seatEls = [];
  const spotEls = [];
  for (let i = 0; i < SEATS; i++) {
    const seat = document.createElement('div');
    seat.className = 'seat';
    seat.innerHTML = `
      <div class="tag" hidden></div>
      <div class="avatar"><span class="ini"></span>
        <svg class="ring" viewBox="0 0 100 100" hidden><circle class="track" cx="50" cy="50" r="46"/><circle class="prog" cx="50" cy="50" r="46"/></svg>
        <div class="dealer-btn" hidden>D</div><div class="pk-blind" hidden></div></div>
      <div class="plate"><div class="name"></div><div class="chips"></div></div>
      <button class="sit-btn" hidden>Sit here</button>
      <div class="empty-dot" hidden></div>`;
    // The table on screen goes with it: the server refuses a tap meant for a table this tab has since left.
    seat.querySelector('.sit-btn').addEventListener('click', () => { if (view && onScreen()) send('sit', { seat: i, tableId: view.tableId }); });
    seatBox.appendChild(seat);
    seatEls.push(seat);

    const spot = document.createElement('div');
    spot.className = 'spot';
    spot.innerHTML = '<div class="spot-cards"></div><div class="spot-hand"></div><div class="spot-bet"></div>';
    const cards = spot.querySelector('.spot-cards');
    for (let k = 0; k < 2; k++) cards.appendChild(cardEl('md'));
    spotBox.appendChild(spot);
    spotEls.push(spot);
  }

  // ---------- geometry ----------
  const visual = (i) => (i - (view?.me.seat ?? 0) + SEATS) % SEATS;
  const portraitMQ = window.matchMedia('(orientation: portrait) and (max-width: 820px)');
  let podMode = false;

  function layout() {
    const wrap = area.parentElement;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    if (!W || !H) return; // hidden
    if (portraitMQ.matches) { layoutPods(W, H); return; }
    if (podMode) unPod();
    // Landscape / desktop: oval table, sized as on the Teen Patti screen.
    const short = window.matchMedia('(max-height: 560px) and (orientation: landscape)').matches;
    const ratio = 0.5;
    const spill = 0.14;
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
    // The board and pot shrink with a small table, so they stay clear of the bets around them.
    area.style.setProperty('--cs', Math.max(0.75, Math.min(1.6, w / 900)).toFixed(3));
    for (let i = 0; i < SEATS; i++) {
      const a = ((90 + (visual(i) * 360) / SEATS) * Math.PI) / 180;
      seatEls[i].style.left = `${50 + 51 * Math.cos(a)}%`;
      seatEls[i].style.top = `${50 + 57 * Math.sin(a)}%`;
      // Sideways phones show face-up cards over the seat's avatar (poker.css): there is no room on the felt.
      spotEls[i].style.setProperty('--ax', seatEls[i].style.left);
      spotEls[i].style.setProperty('--ay', seatEls[i].style.top);
      // Sideways phones: spots pulled in from the sides, clear of the seat plates.
      spotEls[i].style.left = `${50 + (short ? 27 : 36) * Math.cos(a)}%`;
      spotEls[i].style.top = `${50 + (short ? (Math.sin(a) > 0 ? 30 : 34) : 35) * Math.sin(a)}%`;
      spotEls[i].style.transform = '';
    }
  }

  /**
   * Phones held upright: every other player is one box, three down the left, two across the top, three down
   * the right, clockwise from you. The board and pot sit in the middle column; your seat is the band below.
   */
  function layoutPods(W, H) {
    podMode = true;
    const pad = 8;
    const gap = 8;
    // A little narrower than thirds, so five board cards fit in the middle column.
    const pw = Math.max(88, Math.min(120, Math.floor((W - 2 * pad - 2 * gap) * 0.29)));
    const s = pw / 104;
    const ph = Math.round(80 * s);
    const top = 6;
    const colTop = top + ph + 10;
    const rowGap = Math.max(6, (H - colTop - 8 - 3 * ph) / 2);
    const cw = W - 2 * (pad + pw + gap);
    area.style.width = `${W}px`;
    area.style.height = `${H}px`;
    area.style.marginTop = '0px';
    area.style.setProperty('--s', s.toFixed(3));
    area.style.setProperty('--pw', `${pw}px`);
    area.style.setProperty('--ph', `${ph}px`);
    area.style.setProperty('--ctop', `${colTop + 6}px`);
    area.style.setProperty('--cw', `${cw}px`);
    area.style.setProperty('--bw', `${Math.max(18, Math.min(40, Math.floor((cw - 4 * 3) / 5)))}px`);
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
      else if (v <= 5) { x = v === 4 ? W / 2 - pw - gap / 2 : W / 2 + gap / 2; y = top; }
      else { x = W - pad - pw; y = colTop + (v - 6) * (ph + rowGap); }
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
    el.wait = setTimeout(() => {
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

  const avatarOf = (i) => seatEls[i]?.querySelector('.avatar');
  const nameOf = (i) => view?.seats[i]?.name ?? 'Someone';
  const elapsed = () => performance.now() - receivedAt;
  const left = (ms) => (ms == null ? null : Math.max(0, ms - elapsed()));

  /**
   * Winning seats → chips won, in the result. lastResult is keyed by seat, so a seat counts only while the
   * player who won it still sits there.
   */
  const winnersOf = (v) => new Map(v.phase === 'result'
    ? (v.lastResult?.winners ?? []).filter((w) => v.seats[w.seat]?.userId === w.userId).map((w) => [w.seat, w.amount])
    : []);

  const cardKey = (c) => `${c.r}${c.s}`;
  /**
   * The winning five cards at a showdown: `inBest(seat, card)` for a winner's own hole cards (winners as from
   * winnersOf, so only while that player still sits there) and `onBoard(card)` for board cards in any winner's
   * best five. `on` is false outside a showdown result (a fold win shows nothing).
   */
  function highlightsOf(v, winners) {
    const best = v.phase === 'result' ? (v.lastResult?.best ?? {}) : {};
    const board = new Set(Object.values(best).flat().map(cardKey));
    return {
      on: board.size > 0,
      onBoard: (c) => board.has(cardKey(c)),
      inBest: (seat, c) => winners.has(seat) && !!best[seat]?.some((b) => cardKey(b) === cardKey(c)),
    };
  }
  /** Gold edge on a winning card, dimmed for every other face-up card at a showdown. */
  const mark = (el, card, win, hl) => {
    el.classList.toggle('win', hl.on && !!card && win);
    el.classList.toggle('dim', hl.on && !!card && !win);
  };

  // ---------- render ----------
  function render(v) {
    const seatChanged = view?.me.seat !== v.me.seat;
    view = v;
    receivedAt = performance.now();
    if (seatChanged) layout();
    $('table-name').textContent = v.tableName ?? '';
    $('hand-no').textContent = v.handNumber ? `Hand #${v.handNumber}` : '';
    const dealing = performance.now() < dealingUntil;
    const winners = winnersOf(v);
    const hl = highlightsOf(v, winners);
    for (let i = 0; i < SEATS; i++) renderSeat(i, v.seats[i], winners, dealing, hl);
    renderBoard(v, hl);
    renderPot(v);
    renderMyHand(v, dealing, hl);
    renderActions(v);
    updateStatus();
  }

  function renderSeat(i, s, winners, dealing, hl) {
    const el = seatEls[i];
    const spot = spotEls[i];
    const q = (sel) => el.querySelector(sel);
    const v = view;
    if (!s) {
      el.className = 'seat empty';
      for (const sel of ['.tag', '.avatar', '.plate']) q(sel).hidden = true;
      q('.sit-btn').hidden = v.me.seat !== null;
      q('.empty-dot').hidden = v.me.seat === null;
      delete q('.chips').dataset.v;
      spot.hidden = true;
      return;
    }
    q('.avatar').hidden = false;
    q('.plate').hidden = false;
    q('.sit-btn').hidden = true;
    q('.empty-dot').hidden = true;
    const acting = v.turnSeat === i;
    const isMe = v.me.seat === i;
    const won = winners.has(i);
    el.className = 'seat';
    el.classList.toggle('acting', acting);
    el.classList.toggle('me', isMe);
    el.classList.toggle('packed', s.inHand && s.folded);
    el.classList.toggle('out', s.sittingOut || (v.phase === 'playing' && !s.inHand));
    el.classList.toggle('offline', !s.connected);
    el.classList.toggle('winner', won);

    q('.avatar').style.setProperty('--hue', hueOf(s.name));
    q('.ini').textContent = initials(s.name);
    q('.name').textContent = isMe ? `${s.name} (you)` : s.name;
    setChips(q('.chips'), s.chips, v.phase === 'result');
    spot.classList.toggle('mine', isMe);
    q('.dealer-btn').hidden = !s.isButton;
    const blind = q('.pk-blind');
    blind.hidden = !(s.inHand && (s.isSmallBlind || s.isBigBlind));
    blind.textContent = s.isBigBlind ? 'BB' : 'SB';

    const tag = q('.tag');
    let t = null;
    if (won) t = ['Winner', 'win'];
    else if (!s.connected) t = ['Away', 'away'];
    else if (s.sittingOut) t = ['Sitting out', 'out'];
    else if (s.leaving) t = ['Leaving', 'away'];
    else if (s.inHand && s.folded) t = ['Folded', 'packed'];
    else if (s.inHand && s.allIn) t = ['All-in', 'allin'];
    tag.hidden = !t;
    if (t) { tag.textContent = t[0]; tag.className = `tag ${t[1]}`; }

    // timer ring
    const ring = q('.ring');
    ring.toggleAttribute('hidden', !acting);
    if (acting) {
      const key = `${v.handNumber}:${v.seq}:${i}`;
      if (key !== ringKey) {
        ringKey = key;
        const prog = ring.querySelector('.prog');
        prog.classList.remove('run');
        void prog.getBoundingClientRect();
        const total = v.turnMs;
        const delay = `${-(total - (v.turnEndsIn ?? total))}ms`;
        prog.style.animationDuration = `${total}ms, ${total}ms`;
        prog.style.animationDelay = `${delay}, ${delay}`;
        prog.classList.add('run');
      }
    }

    // spot: cards, hand name and this street's bet on the felt
    spot.hidden = !s.inHand;
    if (!s.inHand) return;
    const cardsBox = spot.querySelector('.spot-cards');
    const shown = isMe ? null : s.cards; // my own cards are in the hand area below
    cardsBox.hidden = isMe;
    cardsBox.classList.toggle('hide', dealing);
    cardsBox.classList.toggle('packed', s.folded && !shown);
    cardsBox.classList.toggle('reveal', !!shown);
    spot.classList.toggle('revealed', !!shown);
    el.classList.toggle('shown', !!shown);
    [...cardsBox.children].forEach((c, k) => {
      const card = shown ? shown[k] : null;
      setCard(c, card, true);
      mark(c, card, !!card && hl.inBest(i, card), hl);
    });
    spot.querySelector('.spot-hand').textContent = shown ? (s.hand ?? '') : '';
    const bet = spot.querySelector('.spot-bet');
    bet.innerHTML = '';
    bet.classList.toggle('won', won);
    const amount = won ? winners.get(i) : v.phase === 'playing' ? s.bet : 0;
    if (amount > 0) {
      bet.appendChild(chipEl(amount, 'chip-sm'));
      bet.append(won ? `+${fmt(amount)}` : fmt(amount));
    }
  }

  function renderBoard(v, hl) {
    boardEls.forEach((c, k) => {
      const card = v.board[k] ?? null;
      c.classList.toggle('empty', !card);
      setCard(c, card, true);
      mark(c, card, !!card && hl.onBoard(card), hl);
    });
  }

  function renderPot(v) {
    $('pk-pot-amt').textContent = fmt(v.pot);
    const line = $('pk-pots');
    line.textContent = potLine(v.pots ?? []);
    line.hidden = !line.textContent;
    $('pk-blinds').textContent = `Blinds ${fmt(v.settings.smallBlind)}/${fmt(v.settings.bigBlind)}`;
  }

  function renderMyHand(v, dealing, hl) {
    const me = v.me;
    myCardsEl.hidden = !me.inHand || dealing;
    myCardsEl.classList.toggle('packed', me.folded);
    myCardEls.forEach((c, k) => {
      const card = me.cards ? me.cards[k] : null;
      setCard(c, card, true);
      mark(c, card, !!card && hl.inBest(me.seat, card), hl);
    });
    $('pk-my-hand-name').textContent = me.inHand ? (me.folded ? 'Folded' : (me.hand ?? '')) : '';
  }

  // ---------- action bar ----------
  function btn(label, sub, cls, onClick, enabled = true) {
    const b = document.createElement('button');
    b.className = `btn act ${cls}`;
    b.innerHTML = '<span></span>';
    b.querySelector('span').textContent = label;
    if (sub) b.insertAdjacentHTML('beforeend', `<small>${sub}</small>`);
    b.disabled = !enabled;
    b.addEventListener('click', onClick);
    return b;
  }
  const act = (type, amount) => send('act', { type, amount, seq: view.seq });
  const msg = (text) => {
    const d = document.createElement('div');
    d.className = 'wait-msg';
    d.textContent = text;
    return d;
  };
  const row = (cls) => { const d = document.createElement('div'); d.className = `act-row ${cls}`; return d; };

  function renderActions(v) {
    const me = v.me;
    const mine = me.seat !== null ? v.seats[me.seat] : null;
    const broke = !!mine && mine.chips < v.settings.bigBlind;
    const key = JSON.stringify([v.phase, v.seq, v.turnSeat, v.pot, v.currentBet, me.seat, me.inHand, me.folded, me.actions,
      mine?.sittingOut, mine?.allIn, broke, v.settings.bigBlind]);
    if (key === barKey) return; // nothing on the bar changed: leave the buttons (and a typed amount) alone
    barKey = key;
    actionBar.innerHTML = '';
    if (!mine) { actionBar.appendChild(msg('Tap "Sit here" on an empty seat to join the table')); return; }
    if (mine.sittingOut) {
      actionBar.append(msg('You are sitting out.'), btn("I'm back", '', 'btn-gold', () => send('sitOut', { value: false })));
      return;
    }
    if (!me.inHand) {
      actionBar.appendChild(msg(broke
        ? `You need at least ${fmt(v.settings.bigBlind)} chips — ask the admin for a top-up`
        : v.phase === 'playing' ? 'You will be dealt in next hand' : 'Get ready…'));
      return;
    }
    if (me.folded) { actionBar.appendChild(msg('You folded — next hand soon')); return; }
    if (v.phase !== 'playing') return;
    if (mine.allIn) { actionBar.appendChild(msg('You are all-in')); return; }
    const a = me.actions;
    if (v.turnSeat !== me.seat) {
      actionBar.appendChild(msg(v.turnSeat == null ? 'Dealing the board…' : `Waiting for ${nameOf(v.turnSeat)}…`));
      return;
    }
    const flag = document.createElement('div');
    flag.className = 'my-turn-flag';
    flag.textContent = 'YOUR TURN';
    actionBar.appendChild(flag);
    const pri = row('act-pri');
    pri.append(
      btn('Fold', '', 'btn-red', () => act('fold'), a.fold),
      a.check ? btn('Check', '', 'btn-green', () => act('check')) : btn(`Call ${fmt(a.call ?? 0)}`, '', 'btn-green', () => act('call'), a.call != null),
    );
    if (a.raise) {
      const { sec, go } = raiseControl(v, a);
      pri.appendChild(go);
      actionBar.appendChild(sec);
    } else pri.classList.add('two');
    actionBar.appendChild(pri);
  }

  /** Presets (Min, ½ pot, Pot, All-in), an amount box clamped to [min, max] and the "Raise to N" button. */
  function raiseControl(v, a) {
    const { min, max } = a.raise;
    const clamp = (x) => Math.max(min, Math.min(max, Math.floor(Number(x) || 0)));
    // A pot-sized raise: call, then raise by the pot as it would be after the call.
    const potRaise = (f) => clamp(v.currentBet + f * (v.pot + (a.call ?? 0)));
    let amount = min;
    const sec = row('act-sec pk-raise');
    const input = document.createElement('input');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.className = 'pk-amount';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(min);
    input.setAttribute('aria-label', 'Raise to');
    const go = btn('', '', 'btn-blue pk-go', () => act('raise', amount));
    const presets = [['Min', min], ['½ pot', potRaise(0.5)], ['Pot', potRaise(1)], ['All-in', max]].map(([label, value]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill';
      b.textContent = label;
      b.dataset.v = value;
      b.addEventListener('click', () => { set(value); input.value = String(amount); });
      return b;
    });
    function set(x) {
      amount = clamp(x);
      go.querySelector('span').textContent = amount === max ? `All-in ${fmt(max)}` : `Raise to ${fmt(amount)}`;
      for (const b of presets) {
        const on = Number(b.dataset.v) === amount;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }
    input.addEventListener('input', () => set(input.value)); // leave the box alone while typing
    input.addEventListener('change', () => { input.value = String(amount); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { input.value = String(amount); go.click(); } });
    set(min);
    sec.append(...presets, input);
    return { sec, go };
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
      text = v.seats.filter(Boolean).length < 2 ? 'Waiting for players to sit down…' : 'Waiting for players with enough chips…';
    } else if (v.phase === 'countdown') {
      text = `Next hand in ${Math.ceil((left(v.countdownEndsIn) ?? 0) / 1000)}…`;
    } else if (v.phase === 'playing') {
      if (v.turnSeat == null) text = 'All-in — dealing the board';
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
      text = r.winners.map((w) => `${w.name} +${fmt(w.amount)}`).join(' · ');
    }
    status.textContent = text;
  }
  setInterval(updateStatus, 250);

  /** The card you get when you leave your seat (the same card as at Teen Patti). */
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
    $('session-modal').hidden = false; // the Teen Patti screen wires its Close button
  }

  // ---------- events → animations ----------
  function chipsTo(seat, amount, count) {
    const spot = spotEls[seat];
    flyChips(avatarOf(seat), spot && !spot.hidden ? spot : $('pk-pot'), amount, { count });
    sfx.chips();
  }

  function onEvent(e) {
    if (!view) return;
    switch (e.type) {
      case 'handStart':
        $('banner').hidden = true;
        break;
      case 'deal': {
        const per = 110;
        const total = e.order.length * 2 * per + 450;
        dealingUntil = performance.now() + speed(total);
        e.order.forEach((seat, idx) => {
          for (let r = 0; r < 2; r++) {
            const delay = (r * e.order.length + idx) * per;
            // The spot is still hidden when the deal comes ahead of the new hand's state: aim at the seat then.
            const spot = spotEls[seat];
            const to = seat === view.me.seat ? myCardsEl.parentElement : spot.hidden ? avatarOf(seat) : spot.querySelector('.spot-cards');
            flyCardBack(boardEl, to, { delay, duration: 420 });
            setTimeout(() => sfx.deal(), speed(delay + 300));
          }
        });
        setTimeout(() => { dealingUntil = 0; if (view) render(view); }, speed(total));
        break;
      }
      case 'blind':
        chipsTo(e.seat, e.amount, 2);
        break;
      case 'action':
        if (e.kind === 'fold') sfx.pack();
        else if (e.kind === 'check') sfx.chip();
        else if (e.amount > 0) chipsTo(e.seat, e.amount, e.kind === 'call' ? 3 : 5);
        break;
      case 'street':
        sfx.flip();
        break;
      case 'turn':
        if (e.seat === view.me.seat) sfx.turn();
        break;
      case 'win': {
        const iWon = e.winners.some((w) => w.seat === view.me.seat);
        const big = BIG_HANDS.has(e.handName);
        const total = e.winners.reduce((sum, w) => sum + w.amount, 0);
        const who = e.winners.length === 1
          ? `${e.winners[0].name} wins ${fmt(total)}`
          : e.winners.map((w) => `${w.name} +${fmt(w.amount)}`).join(' · ');
        setTimeout(() => {
          e.winners.forEach((w, k) => {
            const count = Math.max(6, Math.min(14, 4 + Math.round(Math.log2(w.amount / (view.settings.bigBlind || 1)))));
            flyChips($('pk-pot'), avatarOf(w.seat), w.amount, { count, delay: k * 150, duration: 700 });
          });
          if (big) { confetti(); sfx.bigWin(); } else if (iWon) sfx.win(); else sfx.chips();
          banner(e.reason === 'fold' ? 'Everyone folded' : `${e.handName}!`, who);
          if (!iWon && view.me.inHand && e.reason !== 'fold') setTimeout(() => sfx.lose(), 500);
        }, speed(e.reason === 'fold' ? 300 : 900));
        break;
      }
      case 'sessionEnd':
        if (e.userId === getMe()?.id) showSession(e);
        else toast(`${e.name} left the table ${e.net >= 0 ? `${fmt(e.net)} up` : `${fmt(-e.net)} down`}`);
        break;
      default:
    }
  }

  return { render, onEvent, layout };
}
