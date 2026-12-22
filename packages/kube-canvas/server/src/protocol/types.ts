/**
 * The wire contract between server and browser.
 *
 * `packages/kube-canvas/web` imports this file through a tsconfig path alias, so the two
 * packages stay in lockstep without a third workspace. It is all types plus one
 * string constant and has no imports of its own, so it compiles cleanly under
 * both the server's nodenext resolution and the browser bundler.
 *
 * Every graph element is keyed by `metadata.uid`. Names are reused by
 * Kubernetes — a Deployment that recreates a pod with the same name is a
 * different object — so a name-keyed graph silently merges the old and the new.
 */

/* ------------------------------------------------------------------ elements */

export type GraphNodeKind =
  | 'Node'
  | 'Pod'
  | 'ReplicaSet'
  | 'Deployment'
  | 'DaemonSet'
  | 'StatefulSet'
  | 'ReplicationController'
  | 'Job'
  | 'CronJob'
  | 'HorizontalPodAutoscaler'
  | 'Service'
  | 'Unscheduled';

/**
 * Everything that owns pods (directly or through another controller). Together
 * with Pod, Service and Node this is exactly what `kubectl get all` returns —
 * the HPA is in that list too, but it owns nothing, so it is not a controller
 * here even though kubectl groups it alongside these.
 */
export type ControllerKind =
  | 'ReplicaSet'
  | 'Deployment'
  | 'DaemonSet'
  | 'StatefulSet'
  | 'ReplicationController'
  | 'Job'
  | 'CronJob';

/**
 * The design system's phase vocabulary, which is richer than `status.phase`.
 * `NotReady` and `Terminating` are derived: the API reports a failing pod as
 * Running, and a deleting pod as Running with a deletionTimestamp.
 */
export type PodPhase =
  | 'Running'
  | 'NotReady'
  | 'Pending'
  | 'Succeeded'
  | 'Failed'
  | 'Terminating';

/** An ownerReference we saw but could not resolve — owner is outside the watch. */
export interface DanglingOwner {
  kind: string;
  name: string;
  uid: string;
}

export interface PodData {
  phase: PodPhase;
  /**
   * A static pod belonging to the control plane (apiserver, scheduler,
   * controller-manager, etcd). Watched outside the selected namespace, because
   * the control plane is not a namespace-scoped concern.
   */
  controlPlane?: boolean;
  /** `component` label, so the pod reads as "etcd" not "etcd-<node-name>". */
  component?: string;
  /** True only when every container is ready. Drives the broken-selection edge. */
  ready: boolean;
  readyContainers: number;
  totalContainers: number;
  restarts: number;
  nodeName?: string;
  podIP?: string;
  hostIP?: string;
  image?: string;
  qosClass?: string;
  createdAt?: string;
  labels: Readonly<Record<string, string>>;
  annotations: Readonly<Record<string, string>>;
  danglingOwner?: DanglingOwner;
}

export interface NodeData {
  ready: boolean;
  roles: readonly string[];
  kubeletVersion?: string;
  internalIP?: string;
  osImage?: string;
  containerRuntime?: string;
  capacity: Readonly<Record<string, string>>;
  allocatable: Readonly<Record<string, string>>;
  unschedulable: boolean;
  createdAt?: string;
}

export interface AutoscalerData {
  minReplicas?: number;
  maxReplicas: number;
  currentReplicas: number;
  /**
   * Only meaningful while `scalingActive`. An HPA that cannot reach a metrics
   * source reports `desiredReplicas: 0`, which is the absence of an answer and
   * not a decision to scale to zero — kubectl prints `<unknown>` for the same
   * reason.
   */
  desiredReplicas: number;
  /** The ScalingActive condition: whether it can compute a replica count at all. */
  scalingActive: boolean;
  /** e.g. FailedGetResourceMetric — why it cannot, when it cannot. */
  scalingReason?: string;
  scalingMessage?: string;
  /** What it scales, by kind and name — there is no uid in a scaleTargetRef. */
  targetKind: string;
  targetName: string;
  /** False when the target is not in the watched set. */
  targetResolved: boolean;
  createdAt?: string;
}

export interface ControllerData {
  desired: number;
  current: number;
  ready: number;
  /** Jobs only: how many pods finished successfully. */
  succeeded?: number;
  /** CronJobs only. */
  schedule?: string;
  suspended?: boolean;
  images: readonly string[];
  selector: Readonly<Record<string, string>>;
  createdAt?: string;
  labels: Readonly<Record<string, string>>;
  danglingOwner?: DanglingOwner;
}

export interface ServiceData {
  type: string;
  clusterIP?: string;
  /** Present and equal to "None" for headless services. */
  headless: boolean;
  ports: readonly ServicePort[];
  selector: Readonly<Record<string, string>>;
  /** Endpoints currently marked ready across all EndpointSlices for this Service. */
  readyEndpoints: number;
  /** Pods whose labels match the selector, whether or not they are endpoints. */
  selectedPods: number;
  createdAt?: string;
}

export interface ServicePort {
  name?: string;
  port: number;
  targetPort?: string | number;
  protocol: string;
}

interface GraphNodeCommon {
  /** metadata.uid, or a synthetic id for the unscheduled bucket. */
  id: string;
  name: string;
  namespace?: string;
  /** Compound parent: a Node uid for scheduled pods, UNSCHEDULED_ID otherwise. */
  parent?: string;
}

export type GraphNode =
  | (GraphNodeCommon & { kind: 'Pod'; data: PodData })
  | (GraphNodeCommon & { kind: 'Node'; data: NodeData })
  | (GraphNodeCommon & { kind: 'Service'; data: ServiceData })
  | (GraphNodeCommon & { kind: ControllerKind; data: ControllerData })
  | (GraphNodeCommon & { kind: 'HorizontalPodAutoscaler'; data: AutoscalerData })
  | (GraphNodeCommon & { kind: 'Unscheduled'; data: UnscheduledData });

export interface UnscheduledData {
  count: number;
}

/**
 * `reference` is neither ownership nor selection: an HPA names its target by
 * kind and name with no uid, and deleting the HPA kills nothing. Drawing it as
 * ownership would be a lie about what happens when you delete it.
 */
export type EdgeKind = 'ownership' | 'selection' | 'reference';

/**
 * Why a selection edge is stale:
 *  - `absent`   the pod matches the selector but no EndpointSlice lists it
 *  - `notReady` the slice lists it with conditions.ready === false
 */
export type StaleReason = 'absent' | 'notReady';

export interface GraphEdge {
  /** `${kind}:${source}->${target}` — stable across rebuilds. */
  id: string;
  kind: EdgeKind;
  source: string;
  target: string;
  /** Selection edges only. Absent means active. */
  stale?: boolean;
  staleReason?: StaleReason;
}

export interface Graph {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
}

/* --------------------------------------------------------------------- delta */

export type ElementType = 'node' | 'edge';

export type DeltaOp =
  | { op: 'add'; type: 'node'; element: GraphNode }
  | { op: 'add'; type: 'edge'; element: GraphEdge }
  | { op: 'update'; type: 'node'; element: GraphNode }
  | { op: 'update'; type: 'edge'; element: GraphEdge }
  | { op: 'remove'; type: 'node'; id: string }
  | { op: 'remove'; type: 'edge'; id: string };

/* -------------------------------------------------------------- capabilities */

export type WatchedKind =
  | 'Node'
  | 'Pod'
  | 'ReplicaSet'
  | 'Deployment'
  | 'DaemonSet'
  | 'StatefulSet'
  | 'ReplicationController'
  | 'Job'
  | 'CronJob'
  | 'HorizontalPodAutoscaler'
  | 'Service'
  | 'EndpointSlice'
  | 'ControlPlane';

/**
 * `denied` means RBAC refused this resource. The informer is disabled and the
 * rest of the graph keeps running — a token that cannot list ReplicaSets should
 * still get pods and services, not an error page.
 */
export type ResourceStatus = 'ok' | 'denied' | 'unavailable' | 'pending';

/**
 * The integrated terminal needs a native module that a skipped install script
 * can leave unloadable, so its availability is reported rather than assumed —
 * the UI explains why the pane is dark instead of showing a dead black box.
 */
export interface TerminalCapability {
  available: boolean;
  reason?: string;
  /** Which native binding is carrying it — the two cover different platforms. */
  binding?: string;
}

export interface Capabilities {
  context: string;
  namespace: string;
  server?: string;
  resources: Readonly<Record<WatchedKind, ResourceStatus>>;
  terminal: TerminalCapability;
}

/**
 * What the informers can answer on their own. The terminal is a property of the
 * process, not of the cluster, so it is attached where the socket is composed
 * rather than faked inside the informer manager.
 */
export type ClusterCapabilities = Omit<Capabilities, 'terminal'>;

/* --------------------------------------------------------------------- trace */

export type TraceOutcome = 'ok' | 'refused' | 'timeout' | 'dns-failure' | 'error' | 'pending';

export type Hop =
  | {
      kind: 'dns';
      query: string;
      fqdn: string;
      clusterIP?: string;
      serviceUid?: string;
      resolved: boolean;
    }
  | { kind: 'vip'; ip: string; virtual: true; serviceUid: string }
  | { kind: 'select'; podUid: string; candidates: number; endpointCount: number }
  | {
      kind: 'deliver';
      podUid: string;
      status?: number;
      exitCode?: number;
      outcome: TraceOutcome;
    }
  | { kind: 'blocked'; reason: string };

export interface Trace {
  id: string;
  /** uid of the pod the command ran from, when we could resolve it. */
  sourcePodUid?: string;
  command: string;
  hops: readonly Hop[];
  /** False until the command exits and the deliver hop is filled in. */
  complete: boolean;
}

/* ------------------------------------------------------------------- messages */

export type ConnectionReason =
  | 'ok'
  | 'no-kubeconfig'
  | 'no-context'
  | 'unreachable'
  | 'forbidden'
  | 'unknown';

export type ServerMessage =
  | { type: 'snapshot'; graph: Graph; capabilities: Capabilities }
  /**
   * Deliberately an array. The brief writes a single `op`, but also requires a
   * cascade delete to arrive as one frame rather than fifty; only a batch can
   * satisfy that. A single-op burst still ships as a one-element array.
   */
  | { type: 'delta'; ops: readonly DeltaOp[] }
  | { type: 'status'; connected: boolean; reason: ConnectionReason; detail?: string }
  | { type: 'capabilities'; capabilities: Capabilities }
  | { type: 'term'; data: string }
  | { type: 'term-exit'; code: number }
  | { type: 'trace'; trace: Trace }
  | { type: 'error'; scope: string; message: string };

export type ClientMessage =
  | { type: 'term'; data: string }
  | { type: 'term-resize'; cols: number; rows: number }
  | { type: 'ping' };

/* ------------------------------------------------------------------ constants */

/** Synthetic compound parent for pods the scheduler has not placed yet. */
export const UNSCHEDULED_ID = 'synthetic:unscheduled';
