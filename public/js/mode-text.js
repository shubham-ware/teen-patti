/** Mode text for the table, from a view. view.nextMode is a mode id (or null), view.modes lists {id, name, blurb}. No DOM: runs in node tests. */
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : '');

/** The badge's two lines: `text` for the current mode, `next` for a pending change (or null). */
export function badgeLines(v) {
  const next = v.nextMode ? v.modes?.find((m) => m.id === v.nextMode) : null;
  return {
    text: `${v.mode.name} · ${lowerFirst(v.mode.blurb)}`,
    next: next ? `Next hand: ${next.name}` : null,
  };
}

/** The mode the next deal will use. */
export const nextModeId = (v) => v.nextMode ?? v.mode.id;
