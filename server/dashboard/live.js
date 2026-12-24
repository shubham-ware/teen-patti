// Owner dashboard: the live snapshot, every 2 s, from memory only (no SQL).
import { startOfDay } from './stats.js';

const HOUR_MS = 60 * 60_000;

/** seed: hand-end times from the last hour and today's online samples, so a restart doesn't zero the numbers. */
export function createLiveStats({ now = Date.now, seed = { handEnds: [], samplesToday: [] } } = {}) {
  let handEnds = [...seed.handEnds];
  let day = startOfDay(now());
  let peak = Math.max(0, ...seed.samplesToday.map((s) => s.online));
  const rollDay = () => {
    const d = startOfDay(now());
    if (d !== day) { day = d; peak = 0; }
  };
  return {
    handEnded(at = now()) { handEnds.push(at); },
    observeOnline(n) { rollDay(); peak = Math.max(peak, n); },
    snapshot({ online, registry, maxTables, alerts }) {
      rollDay();
      peak = Math.max(peak, online);
      const t = now();
      handEnds = handEnds.filter((at) => at > t - HOUR_MS);
      const floor = registry.floor(t);
      return {
        online,
        peakToday: peak,
        tables: { open: floor.length, max: maxTables },
        seated: floor.reduce((a, r) => a + r.seated, 0),
        handsLastHour: handEnds.length,
        floor,
        alerts,
      };
    },
  };
}
