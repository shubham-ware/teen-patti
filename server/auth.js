import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

const NAME_RE = /^[A-Za-z0-9_ ]{2,16}$/;
const PIN_RE = /^\d{4}$/;
/** Names nobody may take (compared lower-case, spaces and _ removed): staff-looking names and slurs. */
export const RESERVED = [
  'admin', 'administrator', 'moderator', 'mod', 'dealer', 'system', 'support', 'staff', 'owner',
  'nigger', 'nigga', 'faggot', 'retard', 'chutiya', 'madarchod', 'bhenchod', 'randi',
];

/** A valid, unreserved username, trimmed. */
export function validateUsername(username) {
  const name = String(username ?? '').trim();
  if (!NAME_RE.test(name)) throw new Error('Username must be 2–16 letters, digits, spaces or _');
  const key = name.toLowerCase().replace(/[\s_]/g, '');
  if (RESERVED.includes(key)) throw new Error('That username is reserved');
  return name;
}

export function hashPin(pin, salt = randomBytes(16).toString('hex')) {
  return { hash: scryptSync(pin, salt, 32).toString('hex'), salt };
}

export function checkPin(pin, hash, salt) {
  const a = scryptSync(String(pin), salt, 32);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validatePin(pin) {
  if (!PIN_RE.test(String(pin ?? ''))) throw new Error('PIN must be exactly 4 digits');
  return String(pin);
}

export const publicUser = (u) => ({ id: u.id, username: u.username, chips: u.chips, isAdmin: u.isAdmin });
