/**
 * Keep only the answer to the latest request when requests overlap.
 *
 * `next()` starts a request and returns its `isLatest` check; any later
 * `next()` makes every earlier check false. The Sessions tab uses it for
 * the background session detection: a refresh on focus and one on a tab
 * switch can overlap, and their answers can arrive in either order. An
 * older answer applied last would put back an older live set — and drop
 * a row that lives only while detection lists it (a running session
 * history does not know yet, #149) until the next refresh.
 *
 * Pure, no React: tested on its own (latest-gate.test.ts).
 */
export interface LatestGate {
  next(): () => boolean;
}

export const createLatestGate = (): LatestGate => {
  let generation = 0;
  return {
    next: () => {
      const mine = ++generation;
      return () => mine === generation;
    },
  };
};
