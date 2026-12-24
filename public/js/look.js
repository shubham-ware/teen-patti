// A seated player's look from the shop (badge, VIP star, card back), as plain text and data attributes.

/** "👑 Ana ★ (you)": the badge before the name, the VIP star after. */
export function seatName(s, isMe) {
  const badge = s.look?.badge ? `${s.look.badge} ` : '';
  const star = s.look?.vip ? ' ★' : '';
  return `${badge}${s.name}${star}${isMe ? ' (you)' : ''}`;
}

/** Their card back on a box of face-down cards. */
export function setBack(box, s) {
  box.dataset.back = s.look?.cardBack ?? 'classic';
}
