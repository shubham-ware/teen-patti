/** The lobby's filter choices: All, then each mode the admin has on offer. */
export function lobbyFilters(globalModes) {
  return [{ id: 'all', label: 'All' }, ...globalModes.map((m) => ({ id: m.id, label: m.name }))];
}

/** The rows a filter shows ('all', or a mode id: the mode each table is on now), the main table first, then by id. */
export function filterTables(rows, filter) {
  return rows
    .filter((r) => filter === 'all' || r.modeId === filter)
    .sort((a, b) => Number(b.main) - Number(a.main) || a.id - b.id);
}
