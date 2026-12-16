/** Which screen a path shows: `/t/<id>` a table, `/admin` the admin panel over the lobby, anything else the lobby. */
export function parseRoute(pathname) {
  const t = /^\/t\/(\d+)$/.exec(pathname);
  if (t) return { view: 'table', tableId: Number(t[1]) };
  if (pathname === '/admin') return { view: 'admin' };
  return { view: 'lobby' };
}
