import { mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const NAME_RE = /^teenpatti-\d{4}-\d{2}-\d{2}\.db$/;
const DAY_MS = 24 * 60 * 60_000;

/**
 * A consistent copy of the live database (VACUUM INTO), one file per UTC day; only the newest `keep` stay.
 * Guards against bad writes and bugs, not a lost volume: Railway's own volume backups cover that.
 */
export function backupNow(db, dir, { now = Date.now, keep = 7 } = {}) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `teenpatti-${new Date(now()).toISOString().slice(0, 10)}.db`);
  if (existsSync(path)) rmSync(path); // VACUUM INTO won't overwrite
  db.raw.prepare('VACUUM INTO ?').run(path);
  const old = readdirSync(dir).filter((f) => NAME_RE.test(f)).sort().slice(0, -keep);
  for (const f of old) rmSync(join(dir, f));
  return path;
}

/** One backup now, then one a day. Failures are logged, never thrown: a backup must not take the game down. */
export function scheduleBackups(db, dir, { onError = (e) => console.error('[teen-patti] backup failed', e) } = {}) {
  const run = () => {
    try { backupNow(db, dir); } catch (e) { onError(e); }
  };
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
