import { join, dirname } from 'node:path';
import { createApp } from './app.js';
import { createGoogleVerifier } from './google.js';
import { scheduleBackups } from './backup.js';

// Error reporting, only when a Sentry DSN is set.
let report = () => {};
if (process.env.SENTRY_DSN) {
  const Sentry = await import('@sentry/node');
  Sentry.init({ dsn: process.env.SENTRY_DSN });
  report = (e) => Sentry.captureException(e);
}
process.on('unhandledRejection', (e) => {
  console.error('[teen-patti] unhandled rejection', e);
  report(e);
});

const port = Number(process.env.PORT) || 3000;
// On Railway, attach a Volume and the DB lives on it automatically (the container disk is wiped on every deploy).
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const dbPath = process.env.DB_PATH || (volume ? join(volume, 'teenpatti.db') : 'data/teenpatti.db');
const dealersDir = process.env.DEALERS_DIR || (volume ? join(volume, 'dealers') : 'data/dealers');
const googleClientId = process.env.GOOGLE_CLIENT_ID || null;
if (!googleClientId) console.warn('  GOOGLE_CLIENT_ID is not set: nobody can sign in.');
const adminEmails = (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean);
const app = await createApp({
  port, dbPath, dealersDir, googleClientId, adminEmails, trustProxy: process.env.TRUST_PROXY === '1',
  ...(googleClientId && { verifyGoogle: createGoogleVerifier({ clientId: googleClientId }).verify }),
});
console.log(`  Database: ${dbPath}`);
if (dbPath !== ':memory:') {
  const backupDir = process.env.BACKUP_DIR || join(dirname(dbPath), 'backups');
  scheduleBackups(app.db, backupDir, { onError: (e) => { console.error('[teen-patti] backup failed', e); report(e); } });
  console.log(`  Backups:  ${backupDir} (daily, last 7 kept)`);
}

console.log('\n  ♠ ♥  TEEN PATTI is running  ♦ ♣\n');
console.log(`  On this machine:   http://localhost:${app.port}`);
if (!adminEmails.length) console.log('\n  ADMIN_EMAILS is not set: nobody new becomes admin.');
console.log('\n  Press Ctrl+C to stop.\n');

const stop = async () => { await app.close(); process.exit(0); };
// Railway sends SIGTERM before a deploy replaces us: finish the hand in play first (a second SIGTERM stops at once).
let draining = false;
process.on('SIGTERM', async () => {
  if (draining) return stop();
  draining = true;
  console.log('  Restart requested: finishing the hand in play…');
  const { cancelled } = await app.drain({ maxMs: Number(process.env.DRAIN_MS) || 110000 });
  if (cancelled) console.log('  The hand in play was cancelled.');
  await new Promise((r) => setTimeout(r, 300)); // let the last toasts reach the browsers
  await stop();
});
process.on('SIGINT', stop);
