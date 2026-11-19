/**
 * Kubeconfig loading, context selection, and the single place that knows the
 * shape of every list call.
 *
 * @kubernetes/client-node v1 exports the object-param API surface — the
 * `CoreV1Api` you get from `makeApiClient` is `ObjectCoreV1Api`, so list calls
 * take `{ namespace }` and resolve to the list object directly, which is exactly
 * what `ListPromise<T>` wants. Every list function in the app lives in this file
 * so a client upgrade is a one-file change.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter as pathDelimiter, join } from 'node:path';

import {
  AppsV1Api,
  AutoscalingV2Api,
  BatchV1Api,
  CoreV1Api,
  DiscoveryV1Api,
  KubeConfig,
  VersionApi,
  dumpYaml,
  loadYaml,
  type KubernetesObject,
  type ListPromise,
  type V1CronJob,
  type V1DaemonSet,
  type V1Deployment,
  type V1EndpointSlice,
  type V2HorizontalPodAutoscaler,
  type V1Job,
  type V1Node,
  type V1Pod,
  type V1ReplicaSet,
  type V1ReplicationController,
  type V1Service,
  type V1StatefulSet,
} from '@kubernetes/client-node';

import type { ConnectionReason, WatchedKind } from '../protocol/types.js';

/** kubeadm and kind both label control-plane static pods this way. */
export const CONTROL_PLANE_SELECTOR = 'tier=control-plane';

export class ClientError extends Error {
  constructor(
    readonly reason: ConnectionReason,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ClientError';
  }
}

export interface ResourceSpec<T extends KubernetesObject> {
  kind: WatchedKind;
  /** Watch path — informers need the raw path, not just the API object. */
  path: string;
  list: ListPromise<T>;
  /** Node is cluster-scoped; everything else is namespaced. */
  clusterScoped: boolean;
  /** Narrows the watch server-side. Used to pick out the control plane. */
  labelSelector?: string;
}

export interface ResourceSpecs {
  Node: ResourceSpec<V1Node>;
  Pod: ResourceSpec<V1Pod>;
  ReplicaSet: ResourceSpec<V1ReplicaSet>;
  Deployment: ResourceSpec<V1Deployment>;
  DaemonSet: ResourceSpec<V1DaemonSet>;
  StatefulSet: ResourceSpec<V1StatefulSet>;
  ReplicationController: ResourceSpec<V1ReplicationController>;
  Job: ResourceSpec<V1Job>;
  CronJob: ResourceSpec<V1CronJob>;
  HorizontalPodAutoscaler: ResourceSpec<V2HorizontalPodAutoscaler>;
  Service: ResourceSpec<V1Service>;
  EndpointSlice: ResourceSpec<V1EndpointSlice>;
  /** Control-plane static pods, from kube-system regardless of the namespace. */
  ControlPlane: ResourceSpec<V1Pod>;
}

export interface K8sClient {
  kc: KubeConfig;
  context: string;
  server: string;
  namespace: string;
  specs: ResourceSpecs;
  /** Cheap reachability check against /version. */
  probe(): Promise<string>;
}

export interface ClientOptions {
  kubeconfig?: string | undefined;
  context?: string | undefined;
  namespace?: string | undefined;
}

export interface LoadResult {
  kc: KubeConfig;
  /** Contexts dropped because they were malformed. Surfaced as a warning, not an error. */
  droppedContexts: string[];
}

export function createClient(options: ClientOptions = {}): K8sClient {
  const { kc, droppedContexts } = loadKubeConfig(options.kubeconfig);
  if (droppedContexts.length) {
    process.emitWarning(
      `kube-canvas ignored ${droppedContexts.length} malformed kubeconfig ` +
        `context(s): ${droppedContexts.join(', ')}`,
    );
  }

  if (options.context) {
    const known = kc.getContexts().map((c) => c.name);
    if (!known.includes(options.context)) {
      throw new ClientError(
        'no-context',
        `No context named "${options.context}" in the kubeconfig.`,
        known.length ? `Available: ${known.join(', ')}` : 'The kubeconfig defines no contexts.',
      );
    }
    kc.setCurrentContext(options.context);
  }

  const context = kc.getCurrentContext();
  if (!context) {
    throw new ClientError(
      'no-context',
      'The kubeconfig has no current context. Pass --context, or run `kubectl config use-context <name>`.',
    );
  }

  const cluster = kc.getCurrentCluster();
  if (!cluster) {
    throw new ClientError('no-context', `Context "${context}" does not name a reachable cluster.`);
  }

  const namespace =
    options.namespace ?? kc.getContextObject(context)?.namespace ?? 'default';

  const core = kc.makeApiClient(CoreV1Api);
  const apps = kc.makeApiClient(AppsV1Api);
  const batch = kc.makeApiClient(BatchV1Api);
  const autoscaling = kc.makeApiClient(AutoscalingV2Api);
  const discovery = kc.makeApiClient(DiscoveryV1Api);
  const version = kc.makeApiClient(VersionApi);

  const ns = namespace;
  const specs: ResourceSpecs = {
    Node: {
      kind: 'Node',
      path: '/api/v1/nodes',
      clusterScoped: true,
      list: () => core.listNode(),
    },
    Pod: {
      kind: 'Pod',
      path: `/api/v1/namespaces/${ns}/pods`,
      clusterScoped: false,
      list: () => core.listNamespacedPod({ namespace: ns }),
    },
    Service: {
      kind: 'Service',
      path: `/api/v1/namespaces/${ns}/services`,
      clusterScoped: false,
      list: () => core.listNamespacedService({ namespace: ns }),
    },
    ReplicaSet: {
      kind: 'ReplicaSet',
      path: `/apis/apps/v1/namespaces/${ns}/replicasets`,
      clusterScoped: false,
      list: () => apps.listNamespacedReplicaSet({ namespace: ns }),
    },
    Deployment: {
      kind: 'Deployment',
      path: `/apis/apps/v1/namespaces/${ns}/deployments`,
      clusterScoped: false,
      list: () => apps.listNamespacedDeployment({ namespace: ns }),
    },
    DaemonSet: {
      kind: 'DaemonSet',
      path: `/apis/apps/v1/namespaces/${ns}/daemonsets`,
      clusterScoped: false,
      list: () => apps.listNamespacedDaemonSet({ namespace: ns }),
    },
    StatefulSet: {
      kind: 'StatefulSet',
      path: `/apis/apps/v1/namespaces/${ns}/statefulsets`,
      clusterScoped: false,
      list: () => apps.listNamespacedStatefulSet({ namespace: ns }),
    },
    EndpointSlice: {
      kind: 'EndpointSlice',
      path: `/apis/discovery.k8s.io/v1/namespaces/${ns}/endpointslices`,
      clusterScoped: false,
      list: () => discovery.listNamespacedEndpointSlice({ namespace: ns }),
    },
    ReplicationController: {
      kind: 'ReplicationController',
      path: `/api/v1/namespaces/${ns}/replicationcontrollers`,
      clusterScoped: false,
      list: () => core.listNamespacedReplicationController({ namespace: ns }),
    },
    Job: {
      kind: 'Job',
      path: `/apis/batch/v1/namespaces/${ns}/jobs`,
      clusterScoped: false,
      list: () => batch.listNamespacedJob({ namespace: ns }),
    },
    CronJob: {
      kind: 'CronJob',
      path: `/apis/batch/v1/namespaces/${ns}/cronjobs`,
      clusterScoped: false,
      list: () => batch.listNamespacedCronJob({ namespace: ns }),
    },
    HorizontalPodAutoscaler: {
      kind: 'HorizontalPodAutoscaler',
      /* v2, not v1: only v2 carries status.conditions, and without those an
         HPA that cannot reach a metrics source is indistinguishable from one
         that has decided to scale to zero. A cluster old enough to lack v2
         degrades to "unavailable" like any other refused resource. */
      path: `/apis/autoscaling/v2/namespaces/${ns}/horizontalpodautoscalers`,
      clusterScoped: false,
      list: () => autoscaling.listNamespacedHorizontalPodAutoscaler({ namespace: ns }),
    },
    /* The control plane runs as static pods in kube-system, labelled
       tier=control-plane by kubeadm and kind. Watched regardless of the selected
       namespace: which namespace you are looking at says nothing about whether
       you want to see whether the scheduler is up. Managed clusters expose no
       such pods, and this simply returns nothing there. */
    ControlPlane: {
      kind: 'ControlPlane',
      path: '/api/v1/namespaces/kube-system/pods',
      clusterScoped: false,
      labelSelector: CONTROL_PLANE_SELECTOR,
      list: () =>
        core.listNamespacedPod({
          namespace: 'kube-system',
          labelSelector: CONTROL_PLANE_SELECTOR,
        }),
    },
  };

  return {
    kc,
    context,
    server: cluster.server,
    namespace,
    specs,
    async probe() {
      try {
        const info = await version.getCode();
        return info.gitVersion ?? 'unknown';
      } catch (err) {
        throw new ClientError(classify(err), `Cannot reach ${cluster.server}`, messageOf(err));
      }
    },
  };
}

/* ------------------------------------------------------------ config loading */

interface RawKubeConfig {
  clusters?: unknown[];
  users?: unknown[];
  contexts?: { name?: string; context?: { cluster?: string; user?: string } }[];
  'current-context'?: string;
  [key: string]: unknown;
}

/**
 * Load the kubeconfig, tolerating contexts kubectl tolerates.
 *
 * client-node validates every context up front and throws on the first one
 * missing a cluster — so a single half-written entry left over from a tutorial
 * makes the whole file unloadable, even when the context you actually want is
 * fine. kubectl only validates the context it is about to use. We match kubectl:
 * on a validation failure, re-parse, drop the malformed contexts, and carry on.
 */
export function loadKubeConfig(explicitPath?: string): LoadResult {
  const kc = new KubeConfig();
  try {
    if (explicitPath) kc.loadFromFile(explicitPath);
    else kc.loadFromDefault();
    return { kc, droppedContexts: [] };
  } catch (firstError) {
    const paths = explicitPath ? [explicitPath] : defaultKubeConfigPaths();
    const salvaged = salvage(paths);
    if (!salvaged) {
      throw new ClientError(
        'no-kubeconfig',
        explicitPath
          ? `Could not read kubeconfig at ${explicitPath}`
          : 'No usable kubeconfig found. Set KUBECONFIG, pass --kubeconfig, or create ~/.kube/config.',
        messageOf(firstError),
      );
    }
    return salvaged;
  }
}

function defaultKubeConfigPaths(): string[] {
  const fromEnv = process.env['KUBECONFIG'];
  if (fromEnv) return fromEnv.split(pathDelimiter).filter(Boolean);
  return [join(homedir(), '.kube', 'config')];
}

function salvage(paths: string[]): LoadResult | null {
  const merged: RawKubeConfig = { clusters: [], users: [], contexts: [] };
  const dropped: string[] = [];
  let found = false;

  for (const p of paths) {
    let raw: RawKubeConfig;
    try {
      raw = loadYaml<RawKubeConfig>(readFileSync(p, 'utf8'));
    } catch {
      continue;
    }
    found = true;
    for (const ctx of raw.contexts ?? []) {
      if (ctx?.context?.cluster) (merged.contexts as unknown[]).push(ctx);
      else if (ctx?.name) dropped.push(ctx.name);
    }
    (merged.clusters as unknown[]).push(...(raw.clusters ?? []));
    (merged.users as unknown[]).push(...(raw.users ?? []));
    if (!merged['current-context'] && raw['current-context']) {
      merged['current-context'] = raw['current-context'];
    }
  }

  if (!found || (merged.contexts as unknown[]).length === 0) return null;

  // the current context may have been one of the malformed ones
  const names = new Set(
    (merged.contexts as { name?: string }[]).map((c) => c.name).filter(Boolean),
  );
  if (merged['current-context'] && !names.has(merged['current-context'])) {
    delete merged['current-context'];
  }

  const kc = new KubeConfig();
  kc.loadFromString(dumpYaml({ apiVersion: 'v1', kind: 'Config', ...merged }));
  return { kc, droppedContexts: dropped };
}

/* ---------------------------------------------------------------- diagnosis */

/** HTTP status carried by client-node's ApiException, if this is one. */
export function httpStatusOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'number') return code;
  const status = (err as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' ? status : undefined;
}

export function isForbidden(err: unknown): boolean {
  const status = httpStatusOf(err);
  if (status === 403 || status === 401) return true;
  // A missing API group reads as 404 on the initial list; treat it as unavailable
  // rather than fatal so a cluster without EndpointSlice v1 still renders.
  return /forbidden|is not allowed|cannot list/i.test(messageOf(err));
}

export function classify(err: unknown): ConnectionReason {
  if (isForbidden(err)) return 'forbidden';
  const text = messageOf(err);
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|fetch failed|socket hang up/i.test(text)) {
    return 'unreachable';
  }
  const status = httpStatusOf(err);
  if (status !== undefined && status >= 500) return 'unreachable';
  return 'unknown';
}

export function messageOf(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    const causeText = cause instanceof Error ? ` (${cause.message})` : '';
    return `${err.message}${causeText}`;
  }
  return String(err);
}
