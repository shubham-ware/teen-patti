import { createPublicKey, verify as verifySig } from 'node:crypto';

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const FETCH_TIMEOUT_MS = 5000;

const fail = (message, status) => Object.assign(new Error(message), { status });
const badToken = () => fail('Sign in with Google again', 401);
const unavailable = () => fail('Google sign-in is unavailable — try again', 503);

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/**
 * Checks Google ID tokens (from the Google Identity Services button) on our side:
 * RS256 signature against Google's published keys, then issuer, audience, expiry and a verified email.
 */
export function createGoogleVerifier({ clientId, fetchImpl = fetch, now = Date.now }) {
  let keys = null; // kid -> KeyObject
  let expiresAt = 0;
  let loading = null;

  async function load() {
    let res;
    try {
      res = await fetchImpl(CERTS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch {
      throw unavailable();
    }
    if (!res.ok) throw unavailable();
    let body;
    try { body = await res.json(); } catch { throw unavailable(); }
    const next = new Map();
    for (const jwk of body?.keys ?? []) {
      try { next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' })); } catch { /* skip a key we can't read */ }
    }
    if (!next.size) throw unavailable();
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
    keys = next;
    expiresAt = now() + maxAge * 1000;
  }

  async function keyFor(kid) {
    if (!keys || now() >= expiresAt) {
      loading ??= load().finally(() => { loading = null; });
      await loading;
    }
    return keys.get(kid);
  }

  return {
    async verify(credential) {
      const parts = typeof credential === 'string' ? credential.split('.') : [];
      if (parts.length !== 3) throw badToken();
      let head;
      let claims;
      try {
        head = decode(parts[0]);
        claims = decode(parts[1]);
      } catch {
        throw badToken();
      }
      if (head?.alg !== 'RS256' || typeof head.kid !== 'string') throw badToken();
      const key = await keyFor(head.kid);
      if (!key) throw badToken();
      const ok = verifySig('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
      if (!ok) throw badToken();
      if (!ISSUERS.includes(claims.iss) || claims.aud !== clientId) throw badToken();
      if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now()) throw badToken();
      if (claims.email_verified !== true || typeof claims.sub !== 'string' || typeof claims.email !== 'string') throw badToken();
      return { sub: claims.sub, email: claims.email.toLowerCase() };
    },
  };
}
