// The shop: looks and VIP, paid on Razorpay's own page. Nothing here changes chips or play.
import { toast } from './fx.js';

const $ = (id) => document.getElementById(id);
const SECTIONS = [
  ['cardBack', 'Card backs', 'Everyone sees them on your cards.'],
  ['felt', 'Table felt', 'Only you see your felt.'],
  ['avatar', 'Badges', 'Shown by your name at the table.'],
  ['reactions', 'Reactions', 'Extra reactions to send from your seat.'],
];
const FREE = { cardBack: { value: 'classic', name: 'Classic' }, felt: { value: 'green', name: 'Green felt' }, avatar: { value: null, name: 'None' } };
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function createShop({ send }) {
  const modal = $('shop-modal');
  const body = $('shop-body');
  let data = null;

  $('shop-close').addEventListener('click', () => close());
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  function swatch(kind, value) {
    const s = el('span', `shop-swatch sw-${kind}`);
    if (kind === 'cardBack') s.dataset.back = value;
    if (kind === 'felt') s.dataset.felt = value;
    return s;
  }

  async function buy(btn, event, payload) {
    btn.disabled = true;
    btn.textContent = 'Opening Razorpay…';
    const r = await send(event, payload);
    if (r.ok && r.url) { location.href = r.url; return; } // Razorpay's page; they come back to /shop
    toast(r.error || 'Could not open the payment page', 'err');
    paint();
  }

  async function equip(kind, value) {
    const r = await send('shop:equip', { kind, value });
    if (!r.ok) toast(r.error || 'Could not do that', 'err');
    await load();
  }

  function itemRow(kind, value, name, { owned, worn, price, item }) {
    const row = el('li', `shop-item${worn ? ' worn' : ''}`);
    if (kind !== 'reactions' && kind !== 'avatar') row.append(swatch(kind, value));
    row.append(el('span', 'shop-name', name));
    if (kind === 'reactions') {
      row.append(el('span', 'shop-dim', owned ? 'Yours' : ''));
    } else if (owned) {
      const b = el('button', `btn btn-small${worn ? ' btn-gold' : ''}`, worn ? 'Wearing' : 'Use');
      b.type = 'button';
      b.disabled = worn;
      b.addEventListener('click', () => equip(kind, value));
      row.append(b);
    }
    if (!owned) {
      const b = el('button', 'btn btn-small btn-gold', `Buy ${rupees(price)}`);
      b.type = 'button';
      b.disabled = !data.open;
      b.addEventListener('click', () => buy(b, 'shop:buy', { item }));
      row.append(b);
    }
    return row;
  }

  function paint() {
    if (!data) return;
    body.replaceChildren();
    if (!data.open) body.append(el('p', 'shop-note', 'The shop is closed for now. You can still use what you own.'));
    // VIP
    const vipBox = el('section', 'shop-vip');
    const until = data.vipUntil && data.vipUntil > Date.now() ? new Date(data.vipUntil) : null;
    vipBox.append(el('h3', null, '★ VIP'), el('p', 'shop-dim',
      'Private tables with an invite link, two tables open at once and a ★ by your name. No chips, no edge in a hand.'));
    if (until) {
      vipBox.append(el('p', null, `You're VIP until ${until.toLocaleDateString()}; it renews each month.`));
      const stop = el('button', 'btn btn-small', 'Stop renewing');
      stop.type = 'button';
      stop.addEventListener('click', async () => {
        if (!stop.classList.contains('armed')) { stop.classList.add('armed'); stop.textContent = 'Tap again to stop renewing'; return; }
        stop.disabled = true;
        const r = await send('shop:vip:cancel', {});
        if (r.ok) toast(`VIP won't renew. It stays on until ${until.toLocaleDateString()}.`);
        else toast(r.error || 'Could not do that', 'err');
        stop.textContent = r.ok ? 'Won\'t renew' : 'Stop renewing';
      });
      vipBox.append(stop);
    }
    else if (data.vip) {
      const b = el('button', 'btn btn-gold', `Become VIP · ${rupees(data.vipPrice)}/month`);
      b.type = 'button';
      b.addEventListener('click', () => buy(b, 'shop:vip', {}));
      vipBox.append(b);
    }
    if (until || data.vip) body.append(vipBox);
    // Looks
    for (const [kind, title, note] of SECTIONS) {
      const sec = el('section', 'shop-section');
      sec.append(el('h3', null, title), el('p', 'shop-dim', note));
      const list = el('ul', 'shop-list');
      if (FREE[kind]) {
        const f = FREE[kind];
        list.append(itemRow(kind, f.value, f.name, { owned: true, worn: data.look[kind] === f.value }));
      }
      for (const it of data.items.filter((i) => i.kind === kind)) {
        list.append(itemRow(kind, it.value, it.name, { owned: data.owned.includes(it.id), worn: data.look[kind] === it.value, price: it.price, item: it.id }));
      }
      sec.append(list);
      body.append(sec);
    }
  }

  async function load() {
    const r = await send('shop:catalog');
    if (!r.ok) return toast(r.error || 'Could not load the shop', 'err');
    data = r;
    paint();
  }

  /** note: shown at the top, e.g. after coming back from paying. */
  async function open(note) {
    modal.hidden = false;
    $('shop-note-top').textContent = note ?? '';
    $('shop-note-top').hidden = !note;
    await load();
  }
  function close() { modal.hidden = true; }
  return { open, close, isOpen: () => !modal.hidden, refresh: () => { if (!modal.hidden) load(); } };
}
