/* Cluster mutations, with the motion spec baked into their timing.
 *
 * Both the scripted scenario and the terminal call through here, so a pod you
 * delete by typing dies on exactly the same four-frame storyboard as the one the
 * demo loop deletes. That is the point: the animation is the API's behaviour,
 * not a decoration the demo owns.
 */

import { MOTION } from '../data/tokens.js';
import {
  workloadOf, nsPods, leastLoadedNode, freeSlot, freeHoldingSlot, podLabels, matches,
} from '../model/cluster.js';

const TONE = {
  cmd:  'var(--text)',
  out:  'var(--text-dim)',
  ok:   'var(--state-running)',
  warn: 'var(--state-degraded)',
  err:  'var(--state-failed)',
  gone: 'var(--state-terminating)',
  info: 'var(--state-done)',
  hint: 'var(--text-faint)',
};

export function createApi(store) {
  let timers = new Set();
  let fast = false;
  let seq = 0;

  /* Deferred work. In fast mode every delay collapses to zero and the whole
     lifecycle resolves synchronously — that is how beat-jumping rebuilds a
     coherent world without replaying twenty seconds of animation. */
  function after(ms, fn) {
    if (fast) { fn(); return null; }
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    timers.add(t);
    return t;
  }

  function cancelAll() {
    for (const t of timers) clearTimeout(t);
    timers = new Set();
  }

  const api = {
    after,
    cancelAll,
    get fast() { return fast; },
    runFast(fn) {
      fast = true;
      try { fn(); } finally { fast = false; }
    },

    /* --- terminal + events ---------------------------------------------------- */

    log(text, tone = 'out') {
      store.set((s) => ({ term: [...s.term, { id: `l${seq++}`, text, color: TONE[tone] || TONE.out }].slice(-300) }));
    },

    /* Events are stamped with the namespace of their subject, not filtered by
       live membership — an event has to outlive the object it describes or the
       record of a deletion disappears with the thing deleted. */
    emit(obj, type, reason, msg) {
      const s = store.get();
      const ev = { id: `e${seq++}`, obj, ns: nsOf(s, obj), type, reason, msg, at: s.clock };
      store.set({ events: [...s.events, ev].slice(-200), flash: { id: obj, seq } });
      return ev;
    },

    /* --- pods ------------------------------------------------------------------ */

    patch(id, upd) {
      store.set((s) => ({ pods: s.pods.map((p) => (p.id === id ? { ...p, ...upd } : p)) }));
    },

    add(pod) {
      store.set((s) => ({ pods: [...s.pods, pod] }));
    },

    remove(id) {
      store.set((s) => ({
        pods: s.pods.filter((p) => p.id !== id),
        selection: s.selection && s.selection.kind === 'pod' && s.selection.id === id ? null : s.selection,
      }));
    },

    /* Delete a pod on the 900ms storyboard: recolour, retract, shrink, gone.
       `replace` lets the owning controller notice the gap afterwards. */
    deletePod(id, { replace = true, silent = false, delay = 0 } = {}) {
      const s = store.get();
      const pod = s.pods.find((p) => p.id === id);
      if (!pod) return false;

      after(delay, () => {
        api.patch(id, { phase: 'Terminating', ready: false });
        if (!silent) api.emit(id, 'Normal', 'Killing', `Stopping container ${containerOf(store.get(), pod)}`);

        after(MOTION.retract + MOTION.state, () => api.patch(id, { s: 0.3, o: 0 }));
        after(900, () => {
          api.remove(id);
          if (!silent) api.log(`pod "${id}" deleted`, 'gone');
          if (replace) api.reconcileReplicas(pod.ctrl);
        });
      });
      return true;
    },

    /* Create a pod on the 760ms storyboard: the edge grows from the owner first,
       then the pod scales up at the far end of it. Cause before effect. */
    createPod(ctrlId, { id, node = null, phase = 'Pending' } = {}) {
      const s = store.get();
      const w = workloadOf(s, ctrlId);
      if (!w) return null;
      // the scenario reserves a name so its narration matches the storyboard
      const name = id || s.nextPodName || newPodName(s, w);
      if (!id && s.nextPodName) store.set({ nextPodName: null });
      const pod = {
        id: name, ctrl: ctrlId, node,
        slot: node == null ? freeHoldingSlot(s) : freeSlot(s, node),
        phase, ready: false, restarts: 0,
        born: true, s: 0.4, o: 0, bornAt: s.clock,
      };
      api.add(pod);
      after(240, () => api.patch(name, { s: 1, o: 1 }));
      api.emit(name, 'Normal', 'SuccessfulCreate', `Created pod: ${name}`);
      return pod;
    },

    /* One uninterrupted translate into the node, then readiness as a later beat —
       scheduled and ready are two different things and the motion says so. */
    schedule(id, nodeIndex, { quiet = false } = {}) {
      const s = store.get();
      const pod = s.pods.find((p) => p.id === id);
      if (!pod) return;
      const node = nodeIndex == null ? leastLoadedNode(s) : nodeIndex;
      api.patch(id, { node, slot: freeSlot(s, node) });
      api.emit(id, 'Normal', 'Scheduled', `Successfully assigned ${s.ns}/${id} to ${nodeName(node)}`);
      store.set({ accepting: node });

      after(MOTION.move, () => store.set({ accepting: null }));
      after(MOTION.move + MOTION.state, () => {
        api.patch(id, { phase: 'NotReady', ready: false });
        api.emit(id, 'Normal', 'Pulled', `Container image "${imageOf(store.get(), pod)}" already present on machine`);
        api.emit(id, 'Normal', 'Started', `Started container ${containerOf(store.get(), pod)}`);
      });
      after(1200, () => {
        api.patch(id, { phase: 'Running', ready: true });
        if (!quiet) api.log(`${id}  1/1  Running`, 'ok');
      });
    },

    /* --- controllers ------------------------------------------------------------ */

    /* Bring the live pod count in line with the declared replica count. This is
       what makes the terminal feel like a control loop rather than a script. */
    reconcileReplicas(ctrlId) {
      const s = store.get();
      const w = workloadOf(s, ctrlId);
      if (!w || w.gone || s.dead[w.id]) return;
      const owner = w.rs ? w.rs.id : w.id;
      const live = s.pods.filter((p) => p.ctrl === owner && p.phase !== 'Terminating');

      if (w.kind === 'DaemonSet') return; // one per node, handled at apply time

      const want = w.replicas;
      if (live.length < want) {
        const n = want - live.length;
        /* a scale-up of four is worth narrating pod by pod; a scale-up of forty
           is a wall of text you would scroll past */
        const quiet = n > 4;
        if (quiet) api.log(`replicaset/${w.rs ? w.rs.name : w.name} created ${n} pods`, 'out');
        for (let i = 0; i < n; i += 1) {
          after(i * 120, () => {
            const pod = api.createPod(owner, {});
            if (!pod) return;
            if (!quiet) api.log(`replicaset/${w.rs ? w.rs.name : w.name} created pod ${pod.id}`, 'out');
            after(1400, () => api.schedule(pod.id, null, { quiet }));
          });
        }
      } else if (live.length > want) {
        const doomed = live.slice(want);
        doomed.forEach((p, i) => api.deletePod(p.id, { replace: false, delay: i * MOTION.stagger }));
      }
    },

    scale(workloadId, replicas) {
      store.set((s) => ({ workloads: s.workloads.map((w) => (w.id === workloadId ? { ...w, replicas } : w)) }));
      api.reconcileReplicas(workloadId);
    },

    /* Top-down and staggered, never simultaneous: the stagger renders ownership
       as a direction of travel rather than a line you have to trace. */
    deleteWorkload(workloadId) {
      const s = store.get();
      const w = s.workloads.find((v) => v.id === workloadId);
      if (!w) return false;
      const owner = w.rs ? w.rs.id : w.id;

      store.set((prev) => ({ dead: { ...prev.dead, [w.id]: true } }));
      after(300, () => store.set((prev) => (w.rs ? { dead: { ...prev.dead, [w.rs.id]: true } } : {})));

      const doomed = s.pods.filter((p) => p.ctrl === owner);
      doomed.forEach((p, i) => {
        api.deletePod(p.id, { replace: false, silent: true, delay: 600 + i * MOTION.stagger });
      });

      after(600 + doomed.length * MOTION.stagger + 900, () => {
        store.set((prev) => ({
          workloads: prev.workloads.map((v) => (v.id === workloadId ? { ...v, gone: true } : v)),
          selection: prev.selection && (prev.selection.id === w.id || prev.selection.id === owner) ? null : prev.selection,
        }));
        api.log(`${w.kind.toLowerCase()}.apps "${w.name}" deleted · ${doomed.length} pods evicted`, 'gone');
      });
      return true;
    },

    deleteService(serviceId) {
      const s = store.get();
      const v = s.services.find((x) => x.id === serviceId);
      if (!v) return false;
      store.set((prev) => ({
        services: prev.services.map((x) => (x.id === serviceId ? { ...x, gone: true } : x)),
        selection: prev.selection && prev.selection.id === serviceId ? null : prev.selection,
      }));
      api.log(`service "${v.name}" deleted`, 'gone');
      return true;
    },

    /* Re-apply a workload that had been deleted, or bring an unapplied one up. */
    applyWorkload(workloadId) {
      const s = store.get();
      const w = s.workloads.find((v) => v.id === workloadId);
      if (!w) return false;
      const owner = w.rs ? w.rs.id : w.id;
      const live = s.pods.filter((p) => p.ctrl === owner).length;
      if (!w.gone && live > 0) { api.log(`${w.kind.toLowerCase()}.apps/${w.name} unchanged`, 'out'); return true; }

      store.set((prev) => {
        const dead = { ...prev.dead };
        delete dead[w.id];
        if (w.rs) delete dead[w.rs.id];
        return { workloads: prev.workloads.map((v) => (v.id === workloadId ? { ...v, gone: false } : v)), dead };
      });
      api.log(`${w.kind.toLowerCase()}.apps/${w.name} created`, 'ok');

      if (w.kind === 'DaemonSet') {
        nodeCount().forEach((nodeIndex, i) => {
          after(i * 160, () => {
            const pod = api.createPod(owner, { node: null });
            if (pod) after(600, () => api.schedule(pod.id, nodeIndex));
          });
        });
      } else {
        api.reconcileReplicas(workloadId);
      }
      return true;
    },

    /* --- probes and restarts ------------------------------------------------------ */

    failProbe(id, { restarts, reason = 'Unhealthy', msg } = {}) {
      const s = store.get();
      const pod = s.pods.find((p) => p.id === id);
      if (!pod) return;
      api.patch(id, {
        phase: 'NotReady', ready: false,
        restarts: restarts == null ? pod.restarts : restarts,
      });
      api.emit(id, 'Warning', reason, msg || 'Readiness probe failed: HTTP probe failed with statuscode: 503');
      api.log(`Warning  ${reason}  ${id}  readiness probe failed: 503`, 'warn');
    },

    recover(id) {
      api.patch(id, { phase: 'Running', ready: true });
      api.emit(id, 'Normal', 'Ready', 'Readiness probe succeeded');
    },

    /* --- connection ---------------------------------------------------------------- */

    disconnect(reason = 'connection refused') {
      cancelAll();
      store.set({ connected: false, running: false, connError: reason, attempts: 1 });
      api.log(`E0827 the server could not be reached: ${reason}`, 'err');
    },

    reconnect() {
      store.set({ connected: true, connError: null, running: true });
      api.log('Kubernetes control plane is running at https://127.0.0.1:6443', 'ok');
    },
  };

  /* --- naming helpers ----------------------------------------------------------- */

  /* Deterministic five-character suffixes, seeded from the controller name and a
     monotonic counter — a replay produces the same names twice, and two
     controllers never mint the same suffix in the same breath. */
  const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let mint = 0;
  function newPodName(s, w) {
    const prefix = w.rs ? w.rs.name : w.name;
    for (let attempt = 0; attempt < 64; attempt += 1) {
      let h = 2166136261 >>> 0;
      for (let i = 0; i < prefix.length; i += 1) {
        h = ((h ^ prefix.charCodeAt(i)) * 16777619) >>> 0;
      }
      h = ((h ^ (mint + attempt)) * 16777619) >>> 0;
      let suffix = '';
      for (let i = 0; i < 5; i += 1) {
        suffix += ALPHABET[h % ALPHABET.length];
        h = (h * 1103515245 + 12345) >>> 0;
      }
      const id = `${prefix}-${suffix}`;
      if (!s.pods.some((p) => p.id === id)) { mint += 1; return id; }
    }
    mint += 1;
    return `${prefix}-${mint.toString(36).padStart(5, '0')}`;
  }

  function nodeName(i) {
    const s = store.get();
    return (s.nodes && s.nodes[i] && s.nodes[i].id) || `node-${i}`;
  }
  function nodeCount() {
    const s = store.get();
    return (s.nodes || []).map((_, i) => i);
  }
  /** Which namespace an event belongs to, resolved through whatever it names. */
  function nsOf(s, obj) {
    const pod = s.pods.find((p) => p.id === obj);
    if (pod) {
      const w = workloadOf(s, pod.ctrl);
      if (w) return w.ns;
    }
    const w = s.workloads.find((v) => v.id === obj || (v.rs && v.rs.id === obj));
    if (w) return w.ns;
    const v = s.services.find((x) => x.id === obj);
    if (v) return v.ns;
    return s.ns;
  }
  function containerOf(s, pod) {
    const w = workloadOf(s, pod.ctrl);
    return w ? w.name : 'container';
  }
  function imageOf(s, pod) {
    const w = workloadOf(s, pod.ctrl);
    return w ? w.image : 'unknown';
  }

  api.newPodName = newPodName;
  api.podsOf = (ctrlId) => nsPods(store.get()).filter((p) => p.ctrl === ctrlId);
  api.selects = (svc, pod) => matches(svc.selector, podLabels(store.get(), pod));

  return api;
}
