import { fmt } from './cards.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';

/** One player's record: tiles of numbers and a chips-over-time line. Anyone can open anyone's. */
export function createStats({ send }) {
  const modal = $('stats-modal');
  const svg = $('chips-svg');
  let data = null;

  $('stats-close').addEventListener('click', () => { modal.hidden = true; });
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });
  new ResizeObserver(() => { if (!modal.hidden && data) drawChart(data.chart); }).observe($('chips-chart'));

  async function open(userId) {
    const r = await send('stats', { userId });
    if (!r.ok) return;
    data = r.stats;
    render(data);
    modal.hidden = false;
    drawChart(data.chart);
  }

  function render(s) {
    $('stats-name').textContent = s.username;
    const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n))}`;
    const streak = !s.streak ? '–'
      : `${s.streak.count} ${s.streak.won ? 'win' : 'loss'}${s.streak.count === 1 ? '' : s.streak.won ? 's' : 'es'}`;
    const tiles = [
      ['Chips', fmt(s.chips)],
      ['Win rate', s.handsPlayed ? `${Math.round((100 * s.handsWon) / s.handsPlayed)}%` : '–', `${s.handsWon} of ${s.handsPlayed} hands`],
      ['Best hand', s.bestHand ?? '–', 'best Classic hand won at a show'],
      ['Biggest win', s.biggestWin ? `+${fmt(s.biggestWin)}` : '–', `best pot ${fmt(s.biggestPot)}`],
      ['Current streak', streak, `longest win streak ${s.longestWinStreak}`],
      ['Won at the table', signed(s.netFromHands), s.sideBetNet ? `side-bets ${signed(s.sideBetNet)}` : 'all hands'],
    ];
    const box = $('stat-tiles');
    box.innerHTML = '';
    for (const [label, value, sub] of tiles) {
      const t = document.createElement('div');
      t.className = 'stat-tile';
      const l = document.createElement('small');
      l.textContent = label;
      const v = document.createElement('b');
      v.textContent = value;
      t.append(l, v);
      if (sub) {
        const x = document.createElement('span');
        x.textContent = sub;
        t.append(x);
      }
      box.appendChild(t);
    }
    $('stats-foot').textContent = `Started with ${fmt(s.startingChips)} · admin top-ups ${fmt(s.topUps)}`
      + (s.biggestLoss ? ` · biggest loss ${fmt(-s.biggestLoss)}` : '')
      + (s.tips > 0 ? ` · tipped ${fmt(s.tips)}` : '');
  }

  function el(name, attrs, text) {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  }

  /** Balance after every chip movement, drawn at the box's real pixel size. */
  function drawChart(points) {
    const W = svg.clientWidth;
    const H = svg.clientHeight;
    svg.replaceChildren();
    if (!W || !H) return;
    if (points.length < 2) {
      svg.append(el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'chart-empty' }, 'Not enough hands yet'));
      return;
    }
    const narrow = W < 360;
    const padL = narrow ? 44 : 56;
    const padR = 10;
    const padT = 10;
    const padB = 22;
    const xs = points.map((p) => p.at);
    const ys = points.map((p) => p.chips);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    let y0 = Math.min(...ys);
    let y1 = Math.max(...ys);
    if (y0 === y1) { y0 -= 1; y1 += 1; }
    const X = (t) => padL + ((t - x0) / (x1 - x0 || 1)) * (W - padL - padR);
    const Y = (c) => padT + (1 - (c - y0) / (y1 - y0)) * (H - padT - padB);
    const short = (n) => (Math.abs(n) >= 100000 ? `${Math.round(n / 1000)}k` : fmt(n));
    for (const [v, label] of [[y1, short(y1)], [y0, short(y0)]]) {
      svg.append(el('line', { x1: padL, x2: W - padR, y1: Y(v), y2: Y(v), class: 'chart-grid' }));
      svg.append(el('text', { x: padL - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'chart-label' }, label));
    }
    const day = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    svg.append(el('text', { x: padL, y: H - 6, class: 'chart-label' }, day(x0)));
    svg.append(el('text', { x: W - padR, y: H - 6, 'text-anchor': 'end', class: 'chart-label' }, day(x1)));
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.at).toFixed(1)},${Y(p.chips).toFixed(1)}`).join('');
    svg.append(el('path', { d: `${d}L${X(x1)},${H - padB}L${X(x0)},${H - padB}Z`, class: 'chart-area' }));
    svg.append(el('path', { d, class: 'chart-line' }));
    const last = points[points.length - 1];
    svg.append(el('circle', { cx: X(last.at), cy: Y(last.chips), r: 4, class: 'chart-dot' }));
  }

  return { open };
}
