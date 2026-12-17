/** The path of a table: `/poker/<id>` for poker, `/t/<id>` for Teen Patti. */
export function tablePath(id, game) {
  return game === 'poker' ? `/poker/${id}` : `/t/${id}`;
}

/** Which screen a path shows: `/t/<id>` a table, `/admin` the admin panel over the lobby, anything else the lobby. */
export function parseRoute(pathname) {
  const t = /^\/(t|poker)\/(\d+)$/.exec(pathname);
  if (t) return { view: 'table', tableId: Number(t[2]), game: t[1] === 'poker' ? 'poker' : 'teenpatti' };
  if (pathname === '/admin') return { view: 'admin' };
  return { view: 'lobby' };
}
