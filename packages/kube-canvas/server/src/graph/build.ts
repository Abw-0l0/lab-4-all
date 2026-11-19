/**
 * The correctness core: cluster caches in, graph out.
 *
 * Pure and total — no I/O, no clock, no `any`. Given the same snapshot it
 * produces byte-identical output, which is what lets the diff be a plain
 * structural comparison and the tests be plain assertions.
 *
 * Three relationships, three rules:
 *
 *   ownership   metadata.ownerReferences, one edge per hop. Deployment→Pod is
 *               never a single edge; it is Deployment→ReplicaSet→Pod, and the
 *               chain resolves transitively by walking those hops.
 *   selection   Service.spec.selector ⊆ pod.metadata.labels, cross-referenced
 *               against EndpointSlice to decide active vs stale. A pod that
 *               matches the selector but is not a ready endpoint is the single
 *               most useful thing this tool can show, so it is flagged, never
 *               silently dropped.
 *   containment pod.spec.nodeName → the Node's uid, as a compound parent.
 */

import type {
  V1DaemonSet,
  V1Deployment,
  V1EndpointSlice,
  V1LabelSelector,
  V1Node,
  V1OwnerReference,
  V1Pod,
  V1ReplicaSet,
  V1Service,
  V1StatefulSet,
} from '@kubernetes/client-node';

import {
  UNSCHEDULED_ID,
  type AutoscalerData,
  type ControllerData,
  type ControllerKind,
  type DanglingOwner,
  type EdgeKind,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type NodeData,
  type PodData,
  type PodPhase,
  type ServiceData,
  type ServicePort,
  type StaleReason,
} from '../protocol/types.js';
import type { ClusterSnapshot } from '../k8s/snapshot.js';

/* ------------------------------------------------------------------ helpers */

type Labels = Readonly<Record<string, string>>;

const EMPTY_LABELS: Labels = Object.freeze({});

function labelsOf(meta: { labels?: { [k: string]: string } } | undefined): Labels {
  return meta?.labels ? Object.freeze({ ...meta.labels }) : EMPTY_LABELS;
}

function annotationsOf(meta: { annotations?: { [k: string]: string } } | undefined): Labels {
  return meta?.annotations ? Object.freeze({ ...meta.annotations }) : EMPTY_LABELS;
}

/**
 * A selector matches when every key it names agrees. An empty selector matches
 * everything, which is why callers must reject empty selectors *before* asking.
 */
export function selectorMatches(selector: Labels, labels: Labels): boolean {
  for (const key of Object.keys(selector)) {
    if (labels[key] !== selector[key]) return false;
  }
  return true;
}

function matchLabelsOf(selector: V1LabelSelector | undefined): Labels {
  return selector?.matchLabels ? Object.freeze({ ...selector.matchLabels }) : EMPTY_LABELS;
}

/** Accepts both a LabelSelector (apps/batch) and a bare map (ReplicationController). */
function normaliseSelector(
  selector: V1LabelSelector | { [k: string]: string } | undefined,
): Labels {
  if (!selector) return EMPTY_LABELS;
  if ('matchLabels' in selector || 'matchExpressions' in selector) {
    return matchLabelsOf(selector as V1LabelSelector);
  }
  return Object.freeze({ ...(selector as { [k: string]: string }) });
}

function isEmpty(labels: Labels): boolean {
  return Object.keys(labels).length === 0;
}

export function edgeId(kind: EdgeKind, source: string, target: string): string {
  return `${kind}:${source}->${target}`;
}

/* -------------------------------------------------------------- pod status */

/**
 * The design's phase vocabulary is richer than `status.phase`, and deliberately
 * so: the API reports a pod whose readiness probe is failing as `Running`, and a
 * pod being deleted as `Running` with a deletionTimestamp. Both of those are
 * things a person watching a cluster needs to see, so they get their own phase.
 */
export function derivePodPhase(pod: V1Pod, ready: boolean): PodPhase {
  if (pod.metadata?.deletionTimestamp) return 'Terminating';
  switch (pod.status?.phase) {
    case 'Succeeded':
      return 'Succeeded';
    case 'Failed':
      return 'Failed';
    case 'Pending':
      return 'Pending';
    case 'Running':
      return ready ? 'Running' : 'NotReady';
    default:
      return 'Pending';
  }
}

function podReadiness(pod: V1Pod): {
  ready: boolean;
  readyContainers: number;
  totalContainers: number;
  restarts: number;
} {
  const statuses = pod.status?.containerStatuses ?? [];
  const readyContainers = statuses.filter((c) => c.ready).length;
  const totalContainers = pod.spec?.containers?.length ?? statuses.length;
  const restarts = statuses.reduce((sum, c) => sum + (c.restartCount ?? 0), 0);

  // The Ready condition is authoritative — it is what the endpoints controller
  // reads. Container counts are the fallback when conditions are absent.
  const condition = pod.status?.conditions?.find((c) => c.type === 'Ready');
  const ready = condition
    ? condition.status === 'True'
    : totalContainers > 0 && readyContainers === totalContainers;

  return { ready, readyContainers, totalContainers, restarts };
}

/* ------------------------------------------------------------------- owners */

/** The managing owner if one is marked, otherwise the first reference. */
function controllerRef(refs: readonly V1OwnerReference[] | undefined): V1OwnerReference | undefined {
  if (!refs?.length) return undefined;
  return refs.find((r) => r.controller) ?? refs[0];
}

function toDangling(ref: V1OwnerReference): DanglingOwner {
  return { kind: ref.kind, name: ref.name, uid: ref.uid };
}

/* -------------------------------------------------------------- controllers */

interface ControllerEntry {
  kind: ControllerKind;
  uid: string;
  name: string;
  namespace: string | undefined;
  data: ControllerData;
  ownerRefs: readonly V1OwnerReference[] | undefined;
}

/** Anything with metadata plus, usually, a selector and a pod template. */
interface ControllerLike {
  metadata?: {
    uid?: string;
    name?: string;
    namespace?: string;
    labels?: { [k: string]: string };
    creationTimestamp?: Date;
    ownerReferences?: V1OwnerReference[];
  };
  spec?: {
    selector?: V1LabelSelector | { [k: string]: string };
    template?: { spec?: { containers?: { image?: string }[] } };
    jobTemplate?: { spec?: { template?: { spec?: { containers?: { image?: string }[] } } } };
  };
}

function controllerEntry(
  kind: ControllerKind,
  obj: ControllerLike,
  counts: { desired: number; current: number; ready: number },
): ControllerEntry | null {
  const uid = obj.metadata?.uid;
  const name = obj.metadata?.name;
  if (!uid || !name) return null;

  /* A CronJob's containers live one level deeper, under jobTemplate. */
  const containers =
    obj.spec?.template?.spec?.containers ??
    obj.spec?.jobTemplate?.spec?.template?.spec?.containers ??
    [];
  const images = containers.map((c) => c.image).filter((i): i is string => typeof i === 'string');

  const data: ControllerData = {
    desired: counts.desired,
    current: counts.current,
    ready: counts.ready,
    images,
    /* A ReplicationController's selector is a bare label map, not a
       LabelSelector with matchLabels. Both shapes land here. */
    selector: normaliseSelector(obj.spec?.selector),
    labels: labelsOf(obj.metadata),
  };
  const createdAt = obj.metadata?.creationTimestamp;
  if (createdAt) data.createdAt = new Date(createdAt).toISOString();

  return { kind, uid, name, namespace: obj.metadata?.namespace, data, ownerRefs: obj.metadata?.ownerReferences };
}

function collectControllers(snapshot: ClusterSnapshot): ControllerEntry[] {
  const out: ControllerEntry[] = [];

  for (const d of snapshot.deployments) {
    const entry = controllerEntry('Deployment', d, {
      desired: d.spec?.replicas ?? 0,
      current: d.status?.replicas ?? 0,
      ready: d.status?.readyReplicas ?? 0,
    });
    if (entry) out.push(entry);
  }
  for (const rs of snapshot.replicaSets) {
    const entry = controllerEntry('ReplicaSet', rs, {
      desired: rs.spec?.replicas ?? 0,
      current: rs.status?.replicas ?? 0,
      ready: rs.status?.readyReplicas ?? 0,
    });
    if (entry) out.push(entry);
  }
  for (const ds of snapshot.daemonSets) {
    const entry = controllerEntry('DaemonSet', ds, {
      desired: ds.status?.desiredNumberScheduled ?? 0,
      current: ds.status?.currentNumberScheduled ?? 0,
      ready: ds.status?.numberReady ?? 0,
    });
    if (entry) out.push(entry);
  }
  for (const sts of snapshot.statefulSets) {
    const entry = controllerEntry('StatefulSet', sts, {
      desired: sts.spec?.replicas ?? 0,
      current: sts.status?.replicas ?? 0,
      ready: sts.status?.readyReplicas ?? 0,
    });
    if (entry) out.push(entry);
  }
  for (const rc of snapshot.replicationControllers) {
    const entry = controllerEntry('ReplicationController', rc, {
      desired: rc.spec?.replicas ?? 0,
      current: rc.status?.replicas ?? 0,
      ready: rc.status?.readyReplicas ?? 0,
    });
    if (entry) out.push(entry);
  }
  for (const job of snapshot.jobs) {
    /* A Job's "desired" is its completion count, not a replica count: a Job that
       wanted one pod and got it is 1/1 even though nothing is running now. */
    const desired = job.spec?.completions ?? job.spec?.parallelism ?? 1;
    const entry = controllerEntry('Job', job, {
      desired,
      current: job.status?.active ?? 0,
      ready: job.status?.succeeded ?? 0,
    });
    if (entry) {
      entry.data.succeeded = job.status?.succeeded ?? 0;
      out.push(entry);
    }
  }
  for (const cron of snapshot.cronJobs) {
    /* A CronJob has no replicas at all. "Ready" is how many of its Jobs are
       currently running, which is the only number that means anything here. */
    const active = cron.status?.active?.length ?? 0;
    const entry = controllerEntry('CronJob', cron, {
      desired: active,
      current: active,
      ready: active,
    });
    if (entry) {
      entry.data.schedule = cron.spec?.schedule ?? '';
      entry.data.suspended = cron.spec?.suspend === true;
      out.push(entry);
    }
  }
  return out;
}

/* --------------------------------------------------------------- endpoints */

interface EndpointEntry {
  ready: boolean;
}

/**
 * Index EndpointSlices by service name → pod uid → readiness.
 *
 * Per the EndpointSlice API, a nil `ready` condition must be read as ready; only
 * an explicit `false` means not ready. Getting that backwards would paint every
 * healthy endpoint as broken on clusters that omit the field.
 */
function indexEndpoints(slices: readonly V1EndpointSlice[]): Map<string, Map<string, EndpointEntry>> {
  const byService = new Map<string, Map<string, EndpointEntry>>();

  for (const slice of slices) {
    const serviceName = slice.metadata?.labels?.['kubernetes.io/service-name'];
    if (!serviceName) continue;

    let podMap = byService.get(serviceName);
    if (!podMap) {
      podMap = new Map<string, EndpointEntry>();
      byService.set(serviceName, podMap);
    }

    for (const endpoint of slice.endpoints ?? []) {
      const ready = endpoint.conditions?.ready ?? true;
      const target = endpoint.targetRef;
      if (target?.kind !== 'Pod' || !target.uid) continue;
      // A pod can appear in several slices; ready anywhere counts as ready.
      const existing = podMap.get(target.uid);
      podMap.set(target.uid, { ready: (existing?.ready ?? false) || ready });
    }
  }
  return byService;
}

function countReadyEndpoints(
  slices: readonly V1EndpointSlice[],
  serviceName: string,
): number {
  let total = 0;
  for (const slice of slices) {
    if (slice.metadata?.labels?.['kubernetes.io/service-name'] !== serviceName) continue;
    for (const endpoint of slice.endpoints ?? []) {
      if ((endpoint.conditions?.ready ?? true) === true) total += 1;
    }
  }
  return total;
}

/* ------------------------------------------------------------------- nodes */

function nodeData(node: V1Node): NodeData {
  const conditions = node.status?.conditions ?? [];
  const readyCondition = conditions.find((c) => c.type === 'Ready');
  const info = node.status?.nodeInfo;
  const addresses = node.status?.addresses ?? [];
  const internal = addresses.find((a) => a.type === 'InternalIP')?.address;

  const roles = Object.keys(node.metadata?.labels ?? {})
    .filter((k) => k.startsWith('node-role.kubernetes.io/'))
    .map((k) => k.slice('node-role.kubernetes.io/'.length))
    .filter(Boolean)
    .sort();

  const data: NodeData = {
    ready: readyCondition?.status === 'True',
    roles: roles.length ? roles : ['worker'],
    capacity: Object.freeze({ ...(node.status?.capacity ?? {}) }),
    allocatable: Object.freeze({ ...(node.status?.allocatable ?? {}) }),
    unschedulable: node.spec?.unschedulable === true,
  };
  if (info?.kubeletVersion) data.kubeletVersion = info.kubeletVersion;
  if (info?.osImage) data.osImage = info.osImage;
  if (info?.containerRuntimeVersion) data.containerRuntime = info.containerRuntimeVersion;
  if (internal) data.internalIP = internal;
  const createdAt = node.metadata?.creationTimestamp;
  if (createdAt) data.createdAt = new Date(createdAt).toISOString();
  return data;
}

/* ---------------------------------------------------------------- services */

function servicePorts(service: V1Service): ServicePort[] {
  return (service.spec?.ports ?? []).map((p) => {
    const port: ServicePort = { port: p.port, protocol: p.protocol ?? 'TCP' };
    if (p.name) port.name = p.name;
    if (p.targetPort !== undefined) port.targetPort = p.targetPort as string | number;
    return port;
  });
}

/* ------------------------------------------------------------------- build */

export function buildGraph(snapshot: ClusterSnapshot): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  /** Every uid we are rendering — an ownerReference only becomes an edge if it lands here. */
  const known = new Set<string>();

  const nodeUidByName = new Map<string, string>();
  for (const node of snapshot.nodes) {
    const uid = node.metadata?.uid;
    const name = node.metadata?.name;
    if (!uid || !name) continue;
    nodeUidByName.set(name, uid);
    known.add(uid);
    nodes.push({ id: uid, kind: 'Node', name, data: nodeData(node) });
  }

  const controllers = collectControllers(snapshot);
  for (const c of controllers) known.add(c.uid);

  for (const service of snapshot.services) {
    const uid = service.metadata?.uid;
    if (uid) known.add(uid);
  }

  /* ------------------------------------------------------------------ pods */

  const endpointsByService = indexEndpoints(snapshot.endpointSlices);
  const podLabelIndex: { uid: string; namespace: string | undefined; labels: Labels }[] = [];
  let unscheduledCount = 0;

  /* Control-plane pods go through exactly the same path as workload pods: they
     really are static pods on a node, so parenting them anywhere else would be a
     drawing rather than the truth. They are only tagged differently. */
  const allPods: { pod: V1Pod; controlPlane: boolean }[] = [
    ...snapshot.pods.map((pod) => ({ pod, controlPlane: false })),
    ...snapshot.controlPlane.map((pod) => ({ pod, controlPlane: true })),
  ];

  for (const { pod, controlPlane } of allPods) {
    const uid = pod.metadata?.uid;
    const name = pod.metadata?.name;
    if (!uid || !name) continue;
    if (known.has(uid)) continue; // a control-plane pod in the watched namespace
    known.add(uid);

    const readiness = podReadiness(pod);
    const labels = labelsOf(pod.metadata);
    const nodeName = pod.spec?.nodeName;

    /* Containment. A pod with no nodeName is genuinely unscheduled. A pod whose
       nodeName we cannot resolve is NOT unscheduled — it is scheduled onto a
       node we are not watching (the Node informer may be RBAC-denied), so it
       gets no parent rather than a misleading one. */
    let parent: string | undefined;
    if (!nodeName) {
      parent = UNSCHEDULED_ID;
      unscheduledCount += 1;
    } else {
      parent = nodeUidByName.get(nodeName);
    }

    const data: PodData = {
      phase: derivePodPhase(pod, readiness.ready),
      ready: readiness.ready,
      readyContainers: readiness.readyContainers,
      totalContainers: readiness.totalContainers,
      restarts: readiness.restarts,
      labels,
      annotations: annotationsOf(pod.metadata),
    };
    if (controlPlane) {
      data.controlPlane = true;
      const component = pod.metadata?.labels?.['component'];
      if (component) data.component = component;
    }
    if (nodeName) data.nodeName = nodeName;
    if (pod.status?.podIP) data.podIP = pod.status.podIP;
    if (pod.status?.hostIP) data.hostIP = pod.status.hostIP;
    if (pod.status?.qosClass) data.qosClass = pod.status.qosClass;
    const image = pod.spec?.containers?.[0]?.image;
    if (image) data.image = image;
    const createdAt = pod.metadata?.creationTimestamp;
    if (createdAt) data.createdAt = new Date(createdAt).toISOString();

    const node: GraphNode = {
      id: uid,
      kind: 'Pod',
      name,
      data,
      ...(pod.metadata?.namespace ? { namespace: pod.metadata.namespace } : {}),
      ...(parent ? { parent } : {}),
    };
    nodes.push(node);

    podLabelIndex.push({ uid, namespace: pod.metadata?.namespace, labels });

    /* Ownership: one edge per reference we can resolve. An unresolvable
       managing reference is recorded so the drawer can say who owns this
       without pretending the owner is on the canvas. */
    const refs = pod.metadata?.ownerReferences ?? [];
    for (const ref of refs) {
      if (!known.has(ref.uid)) continue;
      edges.push({
        id: edgeId('ownership', ref.uid, uid),
        kind: 'ownership',
        source: ref.uid,
        target: uid,
      });
    }
    const owner = controllerRef(refs);
    if (owner && !known.has(owner.uid)) data.danglingOwner = toDangling(owner);
  }

  if (unscheduledCount > 0) {
    nodes.push({
      id: UNSCHEDULED_ID,
      kind: 'Unscheduled',
      name: 'unscheduled',
      data: { count: unscheduledCount },
    });
  }

  /* ----------------------------------------------------------- controllers */

  for (const c of controllers) {
    nodes.push({
      id: c.uid,
      kind: c.kind,
      name: c.name,
      data: c.data,
      ...(c.namespace ? { namespace: c.namespace } : {}),
    });

    const refs = c.ownerRefs ?? [];
    for (const ref of refs) {
      if (!known.has(ref.uid)) continue;
      edges.push({
        id: edgeId('ownership', ref.uid, c.uid),
        kind: 'ownership',
        source: ref.uid,
        target: c.uid,
      });
    }
    const owner = controllerRef(refs);
    if (owner && !known.has(owner.uid)) c.data.danglingOwner = toDangling(owner);
  }

  /* -------------------------------------------------------------- services */

  for (const service of snapshot.services) {
    const uid = service.metadata?.uid;
    const name = service.metadata?.name;
    if (!uid || !name) continue;

    const selector = Object.freeze({ ...(service.spec?.selector ?? {}) });
    const namespace = service.metadata?.namespace;
    const clusterIP = service.spec?.clusterIP;

    /* An empty selector selects nothing, not everything. ExternalName services
       and manually-managed Endpoints both land here. */
    const matched = isEmpty(selector)
      ? []
      : podLabelIndex.filter(
          (p) => p.namespace === namespace && selectorMatches(selector, p.labels),
        );

    const endpoints = endpointsByService.get(name);
    for (const pod of matched) {
      const entry = endpoints?.get(pod.uid);
      let stale: StaleReason | undefined;
      if (!entry) stale = 'absent';
      else if (!entry.ready) stale = 'notReady';

      const edge: GraphEdge = {
        id: edgeId('selection', uid, pod.uid),
        kind: 'selection',
        source: uid,
        target: pod.uid,
      };
      if (stale) {
        edge.stale = true;
        edge.staleReason = stale;
      }
      edges.push(edge);
    }

    const data: ServiceData = {
      type: service.spec?.type ?? 'ClusterIP',
      headless: clusterIP === 'None',
      ports: servicePorts(service),
      selector,
      readyEndpoints: countReadyEndpoints(snapshot.endpointSlices, name),
      selectedPods: matched.length,
    };
    if (clusterIP && clusterIP !== 'None') data.clusterIP = clusterIP;
    const createdAt = service.metadata?.creationTimestamp;
    if (createdAt) data.createdAt = new Date(createdAt).toISOString();

    nodes.push({
      id: uid,
      kind: 'Service',
      name,
      data,
      ...(namespace ? { namespace } : {}),
    });
  }

  /* ---------------------------------------------------------- autoscalers */

  for (const hpa of snapshot.autoscalers) {
    const uid = hpa.metadata?.uid;
    const name = hpa.metadata?.name;
    const target = hpa.spec?.scaleTargetRef;
    if (!uid || !name || !target) continue;

    /* A scaleTargetRef names its target by kind and name — there is no uid — so
       resolution is a lookup, and an unresolvable target is recorded rather than
       drawn, exactly like a dangling ownerReference. */
    const resolved = controllers.find(
      (c) => c.kind === target.kind && c.name === target.name && c.namespace === hpa.metadata?.namespace,
    );

    /* Absent conditions mean the controller has not reported yet; treat that as
       active rather than as a failure, so a fresh HPA does not flash an error. */
    const scaling = hpa.status?.conditions?.find((c) => c.type === 'ScalingActive');

    const data: AutoscalerData = {
      maxReplicas: hpa.spec?.maxReplicas ?? 0,
      currentReplicas: hpa.status?.currentReplicas ?? 0,
      desiredReplicas: hpa.status?.desiredReplicas ?? 0,
      scalingActive: scaling ? scaling.status === 'True' : true,
      targetKind: target.kind,
      targetName: target.name,
      targetResolved: Boolean(resolved),
    };
    if (scaling && scaling.status !== 'True') {
      if (scaling.reason) data.scalingReason = scaling.reason;
      if (scaling.message) data.scalingMessage = scaling.message;
    }
    if (hpa.spec?.minReplicas !== undefined) data.minReplicas = hpa.spec.minReplicas;
    const createdAt = hpa.metadata?.creationTimestamp;
    if (createdAt) data.createdAt = new Date(createdAt).toISOString();

    nodes.push({
      id: uid,
      kind: 'HorizontalPodAutoscaler',
      name,
      data,
      ...(hpa.metadata?.namespace ? { namespace: hpa.metadata.namespace } : {}),
    });

    if (resolved) {
      edges.push({
        id: edgeId('reference', uid, resolved.uid),
        kind: 'reference',
        source: uid,
        target: resolved.uid,
      });
    }
  }

  /* Deterministic order so the diff is a structural comparison, not a guess. */
  nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { nodes, edges };
}

/* ------------------------------------------------------------- owner chain */

export interface OwnerChainLink {
  uid: string;
  kind: string;
  name: string;
  /** False when the reference points outside the watched set. */
  watched: boolean;
}

/**
 * Walk ownerReferences to the root — the answer to "why does this object exist".
 * Returns root-first, ending with the object itself. Cycles are impossible in a
 * healthy cluster but are guarded anyway, because a cycle here would hang the UI.
 */
export function resolveOwnerChain(snapshot: ClusterSnapshot, uid: string): OwnerChainLink[] {
  const index = new Map<string, { kind: string; name: string; refs: readonly V1OwnerReference[] }>();

  const add = (kind: string, obj: { metadata?: { uid?: string; name?: string; ownerReferences?: V1OwnerReference[] } }) => {
    const id = obj.metadata?.uid;
    const name = obj.metadata?.name;
    if (id && name) index.set(id, { kind, name, refs: obj.metadata?.ownerReferences ?? [] });
  };

  /* Every kind that can appear in a chain has to be indexed here, or the walk
     stops early and the drawer's breadcrumb quietly loses a hop — a CronJob's
     pod would claim its Job is the root. */
  snapshot.pods.forEach((o) => add('Pod', o));
  snapshot.controlPlane.forEach((o) => add('Pod', o));
  snapshot.replicaSets.forEach((o) => add('ReplicaSet', o));
  snapshot.deployments.forEach((o) => add('Deployment', o));
  snapshot.daemonSets.forEach((o) => add('DaemonSet', o));
  snapshot.statefulSets.forEach((o) => add('StatefulSet', o));
  snapshot.replicationControllers.forEach((o) => add('ReplicationController', o));
  snapshot.jobs.forEach((o) => add('Job', o));
  snapshot.cronJobs.forEach((o) => add('CronJob', o));
  snapshot.autoscalers.forEach((o) => add('HorizontalPodAutoscaler', o));
  snapshot.services.forEach((o) => add('Service', o));
  snapshot.nodes.forEach((o) => add('Node', o));

  const chain: OwnerChainLink[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined = uid;

  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const entry = index.get(cursor);
    if (!entry) break;
    chain.push({ uid: cursor, kind: entry.kind, name: entry.name, watched: true });
    const ref = controllerRef(entry.refs);
    if (!ref) break;
    if (!index.has(ref.uid)) {
      chain.push({ uid: ref.uid, kind: ref.kind, name: ref.name, watched: false });
      break;
    }
    cursor = ref.uid;
  }

  return chain.reverse();
}
