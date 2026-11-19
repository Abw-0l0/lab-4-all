/* A very small observable store.
 *
 * Renders are coalesced into one animation frame so a scenario beat that patches
 * six objects still paints once. Subscribers receive the whole state; each view
 * decides what changed. With keyed reconciliation that is cheap enough, and it
 * keeps the data flow one-directional: mutate here, paint there.
 */

export function createStore(initial) {
  let state = initial;
  const subscribers = new Set();
  let queued = 0;

  function flush() {
    queued = 0;
    for (const fn of subscribers) fn(state);
  }

  function schedule() {
    if (queued) return;
    queued = requestAnimationFrame(flush);
  }

  return {
    get: () => state,

    /** `patch` is an object or a (state) => partial function. */
    set(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      if (!next) return state;
      state = { ...state, ...next };
      schedule();
      return state;
    },

    /** Force a paint without changing state — used when the viewport resizes. */
    touch: schedule,

    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}
