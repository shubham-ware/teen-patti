const RIYA = '/img/dealer.jpg';

/** The level of the dealer's photo to show: level 0 unless the player turned "Show dealer levels" on. */
export function shownLevel(view, showLevels) {
  return showLevels ? view.dealer.level : 0;
}

/** Cache key for one image; changes when the admin re-uploads (version) or removes the level. */
export function imageKey(dealer, level) {
  return dealer.builtin ? 'builtin' : `${dealer.id}/${level}/${dealer.versions[level]}`;
}

/**
 * Dealer images behind the sign-in: fetched with the Bearer token and turned into object URLs.
 * url() never rejects: a failed fetch (e.g. a dealer deleted mid-hand) gives Riya's public photo.
 */
export function createDealerImages({ getToken, fetchFn = (...a) => fetch(...a), urls = { create: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) } }) {
  const cache = new Map(); // `${id}/${level}` -> { key, promise, objectUrl }
  return {
    async url(dealer, level) {
      if (dealer.builtin) return RIYA;
      const slot = `${dealer.id}/${level}`;
      const key = imageKey(dealer, level);
      const hit = cache.get(slot);
      if (hit?.key === key) return hit.promise;
      if (hit?.objectUrl) urls.revoke(hit.objectUrl);
      const entry = { key, objectUrl: null, promise: null };
      entry.promise = (async () => {
        try {
          const r = await fetchFn(`/dealer-img/${dealer.id}/${level}?v=${dealer.versions[level]}`, { headers: { Authorization: `Bearer ${getToken()}` } });
          if (!r.ok) throw new Error('image');
          entry.objectUrl = urls.create(await r.blob());
          return entry.objectUrl;
        } catch {
          if (cache.get(slot) === entry) cache.delete(slot); // retry next time
          return RIYA;
        }
      })();
      cache.set(slot, entry);
      return entry.promise;
    },
  };
}

/** Should an open tip sheet close for this view change? Yes when you are dealt in, or your turn comes, so it never covers the action bar. */
export function tipSheetShouldClose(prev, v) {
  const dealtIn = !!v.me.inHand && !prev?.me?.inHand;
  const myTurn = v.me.seat != null && v.turnSeat === v.me.seat && !(prev && prev.turnSeat === prev.me?.seat && prev.me?.seat != null);
  return dealtIn || myTurn;
}

/** The reason a tap on the dealer should only toast: you are in a live hand, where the sheet would cover the action bar. */
export const LIVE_HAND_TIP_REASON = 'Tip between hands, or after you pack';
export const tipSheetBlocked = (v) => v?.me?.tip?.reason === LIVE_HAND_TIP_REASON;

/** Dealers that can be picked as next: those with at least one image. */
export const readyDealers = (dealers) => dealers.filter((d) => d.levels > 0);

/** Toast for "Change now": a shift with no hands yet means the change already happened. */
export const changeNowMessage = (shift) => (shift.handsThisShift === 0 ? 'Changed' : 'Dealer changes at the next deal');
