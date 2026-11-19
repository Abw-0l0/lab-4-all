/* The four-beat scenario the specification storyboards, on a loop.
 *
 * The script is deliberately thin. It types three commands; everything that
 * follows — the replacement pod, the scheduling decision, the readiness beat —
 * falls out of the same reconcile logic the terminal drives. A demo that has to
 * hand-animate its own consequences is a demo that is lying about the product.
 */

import { MOTION } from '../data/tokens.js';
import { PODS } from '../data/fixtures.js';

export const TICK = MOTION.tick;
export const LOOP = 17400;

export const BEATS = [
  { key: 'restart', label: 'restart',     at: 0 },
  { key: 'delete',  label: 'delete pod',  at: 1600 },
  { key: 'replace', label: 'reschedule',  at: 3000 },
  { key: 'probe',   label: 'probe fails', at: 7200 },
  { key: 'cascade', label: 'cascade',     at: 9400 },
];

const SCRIPT = [
  {
    at: 1600,
    run: (api, store) => {
      api.log('$ kubectl delete pod web-7d9b-x4kt', 'cmd');
      store.set({ nextPodName: 'web-7d9b-r5nc' });
      api.deletePod('web-7d9b-x4kt');
    },
  },
  {
    at: 7200,
    run: (api) => api.failProbe('web-7d9b-p8ln', { restarts: 3 }),
  },
  {
    at: 9400,
    run: (api) => {
      api.log('$ kubectl delete deploy cache', 'cmd');
      api.deleteWorkload('dep-cache');
    },
  },
  {
    at: 15200,
    run: (api) => api.log('$ _', 'cmd'),
  },
];

const OPENING = () => ([
  { id: 'seed0', text: '$ kubectl apply -f shop/', color: 'var(--text)' },
  { id: 'seed1', text: 'deployment.apps/web configured', color: 'var(--text-dim)' },
  { id: 'seed2', text: 'service/web unchanged', color: 'var(--text-dim)' },
]);

export function createScenario(store, api) {
  let timer = null;

  function seedPods() {
    return PODS.map((p) => ({ ...p, born: true, s: 1, o: 1, bornAt: -252 }));
  }

  /** Put the cluster back the way it started, without touching view state. */
  function reset({ keepTerminal = false } = {}) {
    api.cancelAll();
    store.set((s) => ({
      pods: seedPods(),
      workloads: s.workloads.map((w) => ({ ...w, gone: w.start === 'absent', replicas: w.baseReplicas })),
      services: s.services.map((v) => ({ ...v, gone: v.start === 'absent' })),
      dead: {},
      accepting: null,
      nextPodName: null,
      selection: null,
      hover: null,
      term: keepTerminal ? s.term : OPENING(),
    }));
  }

  function fire(t) {
    for (const step of SCRIPT) {
      if (t <= step.at && step.at < t + TICK) step.run(api, store);
    }
  }

  /* The wall clock is not the scenario clock. Ages keep counting up while the
     loop is paused, because pausing a replay does not stop time passing for the
     pods you are looking at. */
  function tick() {
    const s = store.get();
    store.set({ clock: s.clock + TICK / 1000 });
    if (!s.running || !s.connected) return;

    const t = s.t + TICK;
    if (t >= LOOP) {
      store.set({ t: 0 });
      reset();
      return;
    }
    store.set({ t });
    fire(t);
  }

  function arm() {
    clearInterval(timer);
    const speed = store.get().speed || 1;
    timer = setInterval(tick, Math.max(40, TICK / speed));
  }

  /** Jump to a beat: rebuild from zero, then fast-forward everything before it. */
  function goTo(key) {
    const beat = BEATS.find((b) => b.key === key);
    if (!beat) return;
    reset();
    api.runFast(() => {
      for (const step of SCRIPT) {
        if (step.at < beat.at) step.run(api, store);
      }
    });
    store.set({ t: Math.max(0, beat.at - TICK) });
    if (!store.get().running) store.set({ running: true });
    arm();
  }

  /** The user typed something that changes the cluster — stop replaying over them. */
  function takeOver() {
    if (!store.get().running) return;
    store.set({ running: false });
    api.log('· scenario paused — the cluster is yours (press play to resume the loop)', 'hint');
  }

  return {
    start() { reset(); arm(); },
    stop() { clearInterval(timer); api.cancelAll(); },
    arm,
    reset,
    goTo,
    takeOver,
    toggle() {
      const running = !store.get().running;
      store.set({ running });
      if (running) api.log('· scenario resumed', 'hint');
    },
    setSpeed(speed) { store.set({ speed }); arm(); },
  };
}
