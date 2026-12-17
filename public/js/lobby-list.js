/** The lobby's filter choices: All, each Teen Patti mode the admin has on offer, then Poker. */
export function lobbyFilters(globalModes) {
  return [{ id: 'all', label: 'All' }, ...globalModes.map((m) => ({ id: m.id, label: m.name })), { id: 'poker', label: 'Poker' }];
}

/** The rows a filter shows ('all', 'poker', or a Teen Patti mode id: the mode each table is on now), the main table first, then by id. */
export function filterTables(rows, filter) {
  return rows
    .filter((r) => filter === 'all'
      || (filter === 'poker' ? r.game === 'poker' : r.game !== 'poker' && r.modeId === filter))
    .sort((a, b) => Number(b.main) - Number(a.main) || a.id - b.id);
}
