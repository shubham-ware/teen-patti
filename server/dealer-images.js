import { mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' };

/** Look at the first bytes only; returns 'jpeg' | 'png' | 'webp' | null. */
export function sniffImage(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const num = (n, what) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`Bad ${what}`);
  return n;
};
const ext = (type) => {
  if (!Object.hasOwn(EXT, type)) throw new Error('Bad image type');
  return EXT[type];
};

/** Files live at dir/<dealerId>/<level>.<ext>. Ids and levels are checked as integers, so no path can escape dir. */
export function createImageStore(dir) {
  const dealerDir = (id) => join(dir, String(num(id, 'dealer id')));
  const file = (id, level, type) => join(dealerDir(id), `${num(level, 'level')}.${ext(type)}`);
  const removeLevel = (id, level) => {
    for (const e of Object.values(EXT)) rmSync(join(dealerDir(id), `${num(level, 'level')}.${e}`), { force: true });
  };
  return {
    write(id, level, type, buf) {
      const target = file(id, level, type);
      mkdirSync(dealerDir(id), { recursive: true });
      removeLevel(id, level);
      const tmp = `${target}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, target);
    },
    read(id, level, type) {
      const path = file(id, level, type); // validates before touching the disk
      try { return readFileSync(path); } catch { return null; }
    },
    removeLevel,
    removeDealer(id) { rmSync(dealerDir(id), { recursive: true, force: true }); },
  };
}
