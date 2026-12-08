const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANK = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 10: '10' };

export const rankLabel = (r) => RANK[r] ?? String(r);

/** A flippable card. size: 'sm' | 'md' | 'lg'. */
export function cardEl(size = 'md', card = null) {
  const el = document.createElement('div');
  el.className = `card ${size}`;
  el.innerHTML = '<div class="card-inner"><div class="face back"></div><div class="face front"></div></div>';
  if (card) setCard(el, card, false);
  return el;
}

/** Show `card` face up (flipping if animate), or face down when card is null. wild: a wild card in this mode, marked with a gold star. */
export function setCard(el, card, animate = true, wild = false) {
  const front = el.querySelector('.front');
  const key = card ? `${card.r}${card.s}${wild ? '*' : ''}` : '';
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    if (card) {
      const suit = SUIT[card.s];
      const r = rankLabel(card.r);
      front.className = `face front${card.s === 'H' || card.s === 'D' ? ' red' : ''}${card.r >= 11 && card.r <= 13 ? ' court' : ''}${wild ? ' wild' : ''}`;
      front.innerHTML = `<div class="corner tl"><b>${r}</b><i>${suit}</i></div><div class="pip">${card.r >= 11 && card.r <= 13 ? r : suit}</div><div class="corner br"><b>${r}</b><i>${suit}</i></div>${wild ? '<span class="wild-star" aria-label="wild">★</span>' : ''}`;
    }
  }
  if (!animate) {
    const inner = el.querySelector('.card-inner');
    inner.style.transition = 'none';
    el.classList.toggle('up', !!card);
    void inner.offsetWidth;
    inner.style.transition = '';
  } else {
    el.classList.toggle('up', !!card);
  }
}

/** Chip colour for an amount, casino-style denominations. */
export function chipClass(amount) {
  if (amount >= 5000) return 'c-gold';
  if (amount >= 1000) return 'c-purple';
  if (amount >= 500) return 'c-black';
  if (amount >= 100) return 'c-green';
  if (amount >= 25) return 'c-blue';
  return 'c-red';
}

export function chipEl(amount, extra = '') {
  const c = document.createElement('span');
  c.className = `chip ${chipClass(amount)} ${extra}`.trim();
  return c;
}

export const fmt = (n) => Number(n ?? 0).toLocaleString('en-IN');
