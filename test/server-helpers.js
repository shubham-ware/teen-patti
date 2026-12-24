import { after } from 'node:test';
import { io as connect } from 'socket.io-client';
import { createApp } from '../server/app.js';

const apps = [];
const sockets = [];
after(async () => {
  sockets.forEach((s) => s.close());
  for (const a of apps) await a.close();
});

/** Test stand-in for Google: credential 'test:<sub>' is a verified account <sub>@test.dev; anything else is refused. */
export const fakeGoogle = async (credential) => {
  const m = /^test:(.+)$/.exec(String(credential ?? ''));
  if (!m) throw Object.assign(new Error('Sign in with Google again'), { status: 401 });
  return { sub: m[1], email: `${m[1].toLowerCase()}@test.dev` };
};

/**
 * Sign up through the Google endpoints, the way the browser does. Test fixture: the first account an app gets
 * is made admin, so tests keep a ready admin (the product itself makes admins only from ADMIN_EMAILS).
 */
export async function signUp(app, post, username) {
  const first = app.db.countUsers() === 0;
  const g = await post('/api/google', { credential: `test:${username}` });
  const out = g.body.token ? g.body : (await post('/api/google/create', { pending: g.body.pending, username })).body;
  if (out.error) throw new Error(out.error);
  if (first) {
    app.db.setAdmin(out.user.id, true);
    out.user.isAdmin = true;
  }
  return out;
}

export const FAST = { countdown: 50, result: 50, sideshow: 500, friendly: 500 };

/** Start an app on a random port with an in-memory DB. Each socket keeps every state and event it gets. */
export async function start(opts = {}) {
  const app = await createApp({ dbPath: ':memory:', port: 0, host: '127.0.0.1', timing: FAST, verifyGoogle: fakeGoogle, ...opts });
  apps.push(app);
  const base = `http://127.0.0.1:${app.port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const register = (username) => signUp(app, post, username);
  /** Connect, then open table `open` (1 by default; null opens none) and resolve once it is acked. */
  const sock = (token, { open = 1 } = {}) => new Promise((resolve, reject) => {
    const s = connect(base, { auth: { token }, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.states = [];
    s.events = [];
    s.latest = null;
    s.on('state', (st) => { s.latest = st; s.states.push(st); });
    s.on('event', (e) => s.events.push(e));
    s.lobbyEvents = 0;
    s.on('lobby', (rows) => { s.lobbyRows = rows; s.lobbyEvents++; });
    s.on('me', (m) => { s.me = m; });
    s.once('connect', () => {
      if (open === null) return resolve(s);
      s.timeout(2000).emit('table:open', { tableId: open }, (err, r) => {
        if (err || !r?.ok) reject(new Error(err ? 'table:open: no ack' : r.error));
        else resolve(s);
      });
    });
    s.on('connect_error', reject);
  });
  /** Register and connect each name; returns sockets in the same order. */
  const users = async (...names) => {
    const tokens = [];
    for (const n of names) tokens.push((await register(n)).token); // in order: the first one is the admin
    return Promise.all(tokens.map((t) => sock(t)));
  };
  return { app, base, post, register, sock, users };
}

/** Emit with an ack; an event the server doesn't answer resolves {ok:false} after 2 s instead of hanging. */
export const call = (s, ev, payload) => new Promise((resolve) => {
  s.timeout(2000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: 'no ack' } : res));
});

export async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out waiting');
}

/** Seat sockets 0..n-1 in seats 0..n-1 and wait for a hand to start. */
export async function seatAndDeal(socks) {
  for (let i = 0; i < socks.length; i++) await call(socks[i], 'sit', { seat: i });
  await until(() => socks[0].latest?.phase === 'playing');
}
