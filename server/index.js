import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.js';

const port = Number(process.env.PORT) || 3000;
// On Railway, attach a Volume and the DB lives on it automatically (the container disk is wiped on every deploy).
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const dbPath = process.env.DB_PATH || (volume ? join(volume, 'teenpatti.db') : 'data/teenpatti.db');
const dealersDir = process.env.DEALERS_DIR || (volume ? join(volume, 'dealers') : 'data/dealers');
const app = await createApp({ port, dbPath, dealersDir });
console.log(`  Database: ${dbPath}`);

const lan = Object.values(networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => `http://${i.address}:${app.port}`);

console.log('\n  ♠ ♥  TEEN PATTI is running  ♦ ♣\n');
console.log(`  On this machine:   http://localhost:${app.port}`);
for (const url of lan) console.log(`  On the office Wi-Fi: ${url}`);
if (app.db.countUsers() === 0) console.log('\n  The first account you create becomes the admin.');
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
