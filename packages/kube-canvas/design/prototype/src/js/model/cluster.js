/* Derived cluster model: what is in the namespace, where it sits, and what is
 * connected to what. Everything here is a pure function of store state — the
 * views never compute geometry themselves.
 */

import { GEO } from '../data/tokens.js';
import { NODES, WORKLOADS, SERVICES } from '../data/fixtures.js';

/* --- selection --------------------------------------------------------------- */

export const nsWorkloads = (s) => s.workloads.filter((w) => w.ns === s.ns && !w.gone);
export const nsServices  = (s) => s.services.filter((v) => v.ns === s.ns && !v.gone);

export function nsPods(s) {
  const own = new Set();
  for (const w of nsWorkloads(s)) own.add(w.rs ? w.rs.id : w.id);
  return s.pods.filter((p) => own.has(p.ctrl));
}

/** The workload a pod belongs to, found through its owning ReplicaSet or DaemonSet. */
export function workloadOf(s, ctrlId) {
  return s.workloads.find((w) => w.id === ctrlId || (w.rs && w.rs.id === ctrlId)) || null;
}

export const podById = (s, id) => s.pods.find((p) => p.id === id) || null;
export const svcById = (s, id) => s.services.find((v) => v.id === id) || null;
export const nodeByIndex = (i) => (i == null ? null : NODES[i] || null);

/** Labels a pod actually carries: the workload's plus its pod-template-hash. */
export function podLabels(s, pod) {
  const w = workloadOf(s, pod.ctrl);
  if (!w) return {};
  const base = { ...w.labels, ...(pod.labels || {}) };
  if (w.rs) base['pod-template-hash'] = w.rs.hash;
  if (pod.unlabelled) for (const k of pod.unlabelled) delete base[k];
  return base;
}

/** A Service selector matches when every key it names agrees. */
export function matches(selector, labels) {
  return Object.entries(selector).every(([k, v]) => labels[k] === v);
}

/** A pod counts as present until it is terminating or has not been born yet. */
export const isLive = (p) => p.born !== false && p.phase !== 'Terminating';

/** Pods a Service selects, and which of those are actually endpoints.
 *  Terminating pods leave the endpoints list immediately, as they do in kube. */
export function endpointsFor(s, svc, pods) {
  const mine = pods.filter((p) => isLive(p) && matches(svc.selector, podLabels(s, p)));
  const ready = mine.filter((p) => p.ready && p.phase === 'Running');
  return { mine, ready };
}

/* --- naming ------------------------------------------------------------------ */

export function nameOf(s, id) {
  const w = s.workloads.find((v) => v.id === id);
  if (w) return `${w.kind.toLowerCase()}/${w.name}`;
  const rs = s.workloads.find((v) => v.rs && v.rs.id === id);
  if (rs) return `replicaset/${rs.rs.name}`;
  const v = s.services.find((x) => x.id === id);
  if (v) return `service/${v.name}`;
  if (NODES.some((n) => n.id === id)) return `node/${id}`;
  return `pod/${id}`;
}

/** ownerReference chain, root first — the answer to "why does this exist". */
export function ownerChain(s, sel) {
  if (!sel) return [];
  if (sel.kind === 'pod') {
    const pod = podById(s, sel.id);
    if (!pod) return [];
    const w = workloadOf(s, pod.ctrl);
    const chain = [];
    if (w) {
      chain.push({ kind: 'ctrl', id: w.id, label: `${w.kind.toLowerCase()}/${w.name}` });
      if (w.rs) chain.push({ kind: 'ctrl', id: w.rs.id, label: `rs/${w.rs.name}` });
    }
    chain.push({ kind: 'pod', id: pod.id, label: `pod/${pod.id}` });
    return chain;
  }
  if (sel.kind === 'ctrl') {
    const w = workloadOf(s, sel.id);
    if (!w) return [];
    const chain = [{ kind: 'ctrl', id: w.id, label: `${w.kind.toLowerCase()}/${w.name}` }];
    if (w.rs && w.rs.id === sel.id) chain.push({ kind: 'ctrl', id: w.rs.id, label: `rs/${w.rs.name}` });
    return chain;
  }
  if (sel.kind === 'svc') {
    const v = svcById(s, sel.id);
    return v ? [{ kind: 'svc', id: v.id, label: `service/${v.name}` }] : [];
  }
  if (sel.kind === 'node') return [{ kind: 'node', id: sel.id, label: `node/${sel.id}` }];
  return [];
}

/* --- layout -------------------------------------------------------------------
 * Controllers band across the top, node containers below them, the holding area
 * under those, Services pinned to the right edge. At a 1440x900 frame this
 * reproduces the coordinates in the specification exactly; wider or taller and
 * it grows outward rather than rescaling, because scaled type stops being legible
 * before it stops being pretty.
 * ----------------------------------------------------------------------------- */

export function layout(s, stage) {
  const pods = nsPods(s);
  const workloads = nsWorkloads(s);
  const services = nsServices(s);

  const worldW = Math.max(GEO.worldMinW, stage.w);

  /* controllers: one column per workload, wrapping into extra bands */
  const usable = worldW - GEO.ctrlX0 - GEO.svcInset;
  const perBand = Math.max(1, Math.floor(usable / GEO.ctrlPitch));
  const bands = Math.max(1, Math.ceil(workloads.length / perBand));
  const ctrls = [];
  workloads.forEach((w, i) => {
    const band = Math.floor(i / perBand);
    const centre = GEO.ctrlX0 + GEO.depW / 2 + (i % perBand) * GEO.ctrlPitch;
    const bandY = GEO.ctrlBandY + band * 130;
    if (w.kind === 'DaemonSet') {
      ctrls.push({
        id: w.id, wl: w, kind: 'DAEMONSET', name: w.name, scale: `${w.ready ?? w.replicas}/${w.replicas}`,
        x: centre - GEO.dsW / 2, y: bandY + GEO.dsY - GEO.ctrlBandY, w: GEO.dsW, h: GEO.dsH,
      });
    } else {
      ctrls.push({
        id: w.id, wl: w, kind: w.kind.toUpperCase(), name: w.name, scale: `${w.ready ?? w.replicas}/${w.replicas}`,
        x: centre - GEO.depW / 2, y: bandY, w: GEO.depW, h: GEO.depH,
      });
      if (w.rs) {
        ctrls.push({
          id: w.rs.id, wl: w, kind: 'REPLICASET', name: w.rs.name, scale: String(w.replicas),
          x: centre - GEO.rsW / 2, y: bandY + GEO.rsY - GEO.ctrlBandY, w: GEO.rsW, h: GEO.rsH,
        });
      }
    }
  });

  /* node containers: tall enough for the fullest one, so the row stays a grid */
  let maxRows = 2;
  for (const p of pods) {
    if (p.node == null) continue;
    maxRows = Math.max(maxRows, Math.floor(p.slot / GEO.cols) + 1);
  }
  const nodeH = Math.max(GEO.nodeH, GEO.nodePadY + (maxRows - 1) * GEO.row + GEO.pod + 10);

  const nodeY0 = GEO.ctrlBandY + bands * 130 + 26;
  /* As many node containers per row as fit before the Service column starts —
     they share a horizontal band, so touching is the limit and overlap is not. */
  const nodeRoom = worldW - GEO.svcInset - GEO.holdX;
  const perRow = Math.max(1, Math.floor((nodeRoom + GEO.nodeGap) / (GEO.nodeW + GEO.nodeGap)));
  const nodes = NODES.map((n, i) => ({
    ...n,
    x: GEO.holdX + (i % perRow) * (GEO.nodeW + GEO.nodeGap),
    y: nodeY0 + Math.floor(i / perRow) * (nodeH + 22),
    w: GEO.nodeW,
    h: nodeH,
  }));

  const nodesBottom = nodes.length
    ? Math.max(...nodes.map((n) => n.y + n.h))
    : nodeY0;

  /* holding area: wide enough for everything waiting on a scheduling decision */
  const waiting = pods.filter((p) => p.node == null).length;
  const holding = {
    x: GEO.holdX,
    y: nodesBottom + GEO.holdGap,
    w: Math.max(GEO.holdW, GEO.holdPadX + Math.max(1, waiting) * GEO.pitch + 6),
    h: GEO.holdH,
  };

  const svcs = services.map((v, i) => ({
    ...v,
    x: worldW - GEO.svcInset,
    y: GEO.svcY + i * GEO.svcGap,
    w: GEO.svcW,
    h: GEO.svcH,
  }));

  const svcBottom = svcs.length ? Math.max(...svcs.map((v) => v.y + v.h)) : 0;
  const worldH = Math.max(GEO.worldMinH, stage.h, holding.y + holding.h + 24, svcBottom + 24);

  const nodeIndex = new Map(nodes.map((n, i) => [i, n]));
  const pos = (p) => {
    const n = p.node == null ? null : nodeIndex.get(p.node);
    if (!n) {
      return { x: holding.x + GEO.holdPadX + p.slot * GEO.pitch, y: holding.y + GEO.holdPadY };
    }
    return {
      x: n.x + GEO.nodePadX + (p.slot % GEO.cols) * GEO.pitch,
      y: n.y + GEO.nodePadY + Math.floor(p.slot / GEO.cols) * GEO.row,
    };
  };

  const placed = pods.map((p) => ({ ...p, ...pos(p) }));

  return { world: { w: worldW, h: worldH }, ctrls, nodes, svcs, holding, pods: placed };
}

/* --- edges --------------------------------------------------------------------
 * An edge is start point, length and angle. The renderer draws it as a rotated
 * border, which is what lets `owns` retract with scaleX from the owner end.
 * ----------------------------------------------------------------------------- */

function segment(from, to, meta) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return {
    x: from.x, y: from.y, x2: to.x, y2: to.y,
    len: Math.sqrt(dx * dx + dy * dy),
    deg: (Math.atan2(dy, dx) * 180) / Math.PI,
    mx: from.x + dx / 2, my: from.y + dy / 2,
    ...meta,
  };
}

export function buildEdges(s, L) {
  const edges = [];
  const anchor = new Map();
  for (const c of L.ctrls) anchor.set(c.id, { x: c.x + c.w / 2, y: c.y + c.h });

  /* Deployment down to its ReplicaSet. */
  for (const w of nsWorkloads(s)) {
    if (!w.rs) continue;
    const dep = L.ctrls.find((c) => c.id === w.id);
    const rs = L.ctrls.find((c) => c.id === w.rs.id);
    if (!dep || !rs) continue;
    edges.push(segment(
      { x: dep.x + dep.w / 2, y: dep.y + dep.h },
      { x: rs.x + rs.w / 2, y: rs.y },
      { id: `${w.id}>${w.rs.id}`, src: w.id, dst: w.rs.id, type: 'own', alive: !s.dead[w.id] },
    ));
  }

  /* Controller down to each pod it created, and Service in from the side. */
  for (const p of L.pods) {
    const a = anchor.get(p.ctrl);
    const alive = isLive(p);
    if (a) {
      edges.push(segment(a, { x: p.x + GEO.pod / 2, y: p.y }, {
        id: `${p.ctrl}>${p.id}`, src: p.ctrl, dst: p.id, type: 'own',
        alive: alive && !s.dead[p.ctrl],
      }));
    }
    const labels = podLabels(s, p);
    for (const v of L.svcs) {
      if (!matches(v.selector, labels)) continue;
      const broken = p.ready === false && p.phase !== 'Terminating' && p.phase !== 'Pending' && alive;
      edges.push(segment(
        { x: v.x, y: v.y + 26 },
        { x: p.x + GEO.pod, y: p.y + GEO.pod / 2 },
        { id: `${v.id}>${p.id}`, src: v.id, dst: p.id, type: broken ? 'bad' : 'sel', alive },
      ));
    }
  }
  return edges;
}

/* --- hover relatedness --------------------------------------------------------
 * One hop. Hovering an object lights the things it is directly related to and
 * dims the rest to 14%; hovering an edge lights just its two ends. A manifest
 * file lights everything it produced, because a file's relationship to the
 * cluster is not a graph edge.
 * ----------------------------------------------------------------------------- */

export function relatedSet(s, hover, edges) {
  if (!hover) return null;
  const set = new Set();
  if (hover.type === 'edge') {
    const e = edges.find((x) => x.id === hover.id);
    if (e) { set.add(e.src); set.add(e.dst); set.add(e.id); }
    return set;
  }
  if (hover.type === 'file') {
    for (const id of hover.owns || []) {
      set.add(id);
      const w = s.workloads.find((v) => v.id === id);
      if (w && w.rs) set.add(w.rs.id);
    }
    for (const e of edges) {
      if (set.has(e.src) || set.has(e.dst)) { set.add(e.src); set.add(e.dst); set.add(e.id); }
    }
    return set;
  }
  /* Seed, then exactly one hop out from the seed — never transitively, or a
     hovered Deployment would light the whole namespace and say nothing. */
  const seed = new Set([hover.id]);
  if (hover.type === 'node') {
    /* a node is not a graph vertex; its relationship is membership */
    const index = NODES.findIndex((n) => n.id === hover.id);
    for (const p of s.pods) if (p.node === index) seed.add(p.id);
  }
  for (const id of seed) set.add(id);
  for (const e of edges) {
    if (seed.has(e.src)) { set.add(e.dst); set.add(e.id); }
    else if (seed.has(e.dst)) { set.add(e.src); set.add(e.id); }
  }
  return set;
}

export const DIM = 0.14;

/** Opacity for an object given the current hover. */
export function dimmed(o, related, id) {
  if (!related) return o;
  return related.has(id) ? o : o * DIM;
}

/* --- helpers used by several views -------------------------------------------- */

export function freeSlot(s, nodeIndex) {
  const used = new Set(s.pods.filter((p) => p.node === nodeIndex).map((p) => p.slot));
  let i = 0;
  while (used.has(i)) i += 1;
  return i;
}

export function freeHoldingSlot(s) {
  const used = new Set(s.pods.filter((p) => p.node == null).map((p) => p.slot));
  let i = 0;
  while (used.has(i)) i += 1;
  return i;
}

/** The node with the fewest pods — enough of a scheduler for a visualiser. */
export function leastLoadedNode(s) {
  const counts = NODES.map((_, i) => s.pods.filter((p) => p.node === i).length);
  let best = 0;
  for (let i = 1; i < counts.length; i += 1) if (counts[i] < counts[best]) best = i;
  return best;
}

export function podIP(pod) {
  const n = pod.node == null ? 0 : pod.node;
  let h = 0;
  for (let i = 0; i < pod.id.length; i += 1) h = (h * 31 + pod.id.charCodeAt(i)) % 200;
  return `10.244.${n + 1}.${10 + h % 240}`;
}

export function fmtAge(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d${h % 24}h`;
}

export const seedWorkloads = () =>
  WORKLOADS.map((w) => ({
    ...w, ready: w.replicas, baseReplicas: w.replicas, gone: w.start === 'absent',
  }));
export const seedServices = () =>
  SERVICES.map((v) => ({ ...v, gone: v.start === 'absent' }));
