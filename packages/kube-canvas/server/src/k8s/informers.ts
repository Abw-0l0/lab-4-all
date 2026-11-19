/**
 * Informer lifecycle: one `makeInformer` per watched resource, each with its own
 * reconnect loop and its own failure state.
 *
 * Three behaviours matter and each is easy to get subtly wrong:
 *
 *  reconnect   The informer stops on error. Nothing restarts it for you, so an
 *              unhandled `error` event is a watch that silently goes dead and a
 *              UI that quietly shows a stale cluster forever.
 *
 *  resync      A restarted informer re-lists and replays `add` for everything it
 *              sees. That is harmless here only because the graph is a pure
 *              function of the caches: a resync rebuilds, diffs against what the
 *              client already has, and emits nothing if nothing changed.
 *
 *  RBAC        A 403 disables exactly one resource. A token that cannot list
 *              ReplicaSets should still get a live pod graph, so denial is
 *              recorded in `capabilities` and the other seven keep running.
 */

import {
  makeInformer,
  type Informer,
  type KubernetesObject,
  type ObjectCache,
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

import type {
  ClusterCapabilities,
  ConnectionReason,
  ResourceStatus,
  WatchedKind,
} from '../protocol/types.js';
import { classify, isForbidden, messageOf, type K8sClient, type ResourceSpec } from './client.js';
import type { ClusterSnapshot } from './snapshot.js';

const BACKOFF_MIN_MS = 250;
const BACKOFF_MAX_MS = 30_000;
/**
 * Denial is retried far more slowly than a connection failure, but it *is*
 * retried. Two things make a 403 temporary: a RoleBinding added while the tool
 * is open, and an API server whose authorizer cannot reach etcd — which returns
 * a genuine 403 for a resource the token is in fact allowed to list. Treating
 * the first 403 as permanent means the graph silently shows less than the
 * cluster has, with an "RBAC hidden" badge that is simply wrong.
 */
const DENIED_RETRY_MS = 60_000;

export interface InformerHooks {
  /** Something in some cache changed; the bus decides when to rebuild. */
  onChange(): void;
  /** A resource's availability changed (denied, recovered, unavailable). */
  onCapabilities(): void;
  /** Cluster-level reachability changed. */
  onStatus(connected: boolean, reason: ConnectionReason, detail?: string): void;
}

class ResourceInformer<T extends KubernetesObject> {
  private informer: (Informer<T> & ObjectCache<T>) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private attempt = 0;
  private stopped = false;

  status: ResourceStatus = 'pending';

  constructor(
    private readonly client: K8sClient,
    private readonly spec: ResourceSpec<T>,
    private readonly hooks: InformerHooks,
  ) {}

  get kind(): WatchedKind {
    return this.spec.kind;
  }

  items(): readonly T[] {
    if (!this.informer || this.status !== 'ok') return [];
    return this.informer.list();
  }

  async start(): Promise<void> {
    this.stopped = false;
    const informer = makeInformer<T>(
      this.client.kc,
      this.spec.path,
      this.spec.list,
      this.spec.labelSelector,
    );
    this.informer = informer;

    informer.on('add', this.changed);
    informer.on('update', this.changed);
    informer.on('delete', this.changed);
    informer.on('connect', this.connected);
    informer.on('error', this.failed);

    try {
      await informer.start();
      /* Resolving is not the same as working: the initial list can fail after
         start() returns. The `connect` event is the one that means the watch is
         actually open, so `ok` waits for it and this resource stays `pending`
         until then. */
      this.attempt = 0;
    } catch (err) {
      this.failed(err);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const informer = this.informer;
    this.informer = null;
    if (informer) {
      try {
        await informer.stop();
      } catch {
        /* already down */
      }
    }
  }

  private readonly changed = (): void => {
    this.hooks.onChange();
  };

  private readonly connected = (): void => {
    this.markOk();
  };

  private markOk(): void {
    this.attempt = 0;
    if (this.status !== 'ok') {
      this.status = 'ok';
      this.hooks.onCapabilities();
    }
    /* Deliberately does NOT report cluster reachability. `informer.start()`
       resolves even when the API server is unreachable — the list fails
       asynchronously afterwards — so treating it as proof of a live cluster
       makes an unreachable cluster look like a healthy empty namespace, which is
       the most misleading thing this tool could possibly show. Reachability
       comes from the probe in cluster.ts. */
    this.hooks.onChange();
  }

  private readonly failed = (err: unknown): void => {
    if (this.stopped) return;

    /* A denial disables exactly one resource; everything else keeps working.
       Retrying every few seconds would be nothing but log noise, so this backs
       off to a minute — slow enough to be free, often enough that a permission
       granted while you watch takes effect on its own. */
    if (isForbidden(err)) {
      if (this.status !== 'denied') {
        this.status = 'denied';
        this.hooks.onCapabilities();
        this.hooks.onChange();
      }
      this.scheduleRestart(DENIED_RETRY_MS);
      return;
    }

    const reason = classify(err);
    if (this.status === 'ok') {
      this.status = 'unavailable';
      this.hooks.onCapabilities();
      this.hooks.onChange();
    }
    if (reason === 'unreachable') {
      this.hooks.onStatus(false, reason, messageOf(err));
    }
    this.scheduleRestart();
  };

  private scheduleRestart(fixedDelayMs?: number): void {
    if (this.stopped || this.timer) return;
    const base = fixedDelayMs ?? Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** this.attempt);
    const jitter = base * 0.2 * (Math.random() * 2 - 1);
    if (fixedDelayMs === undefined) this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopped) return;
      void this.restart();
    }, Math.max(BACKOFF_MIN_MS, Math.round(base + jitter)));
  }

  /** Tear the old informer down first, so a retry cannot leave two watches open. */
  private async restart(): Promise<void> {
    const previous = this.informer;
    this.informer = null;
    if (previous) {
      try {
        await previous.stop();
      } catch {
        /* already down */
      }
    }
    if (this.stopped) return;
    await this.start();
  }
}

export class InformerManager {
  private readonly informers: {
    Node: ResourceInformer<V1Node>;
    Pod: ResourceInformer<V1Pod>;
    ReplicaSet: ResourceInformer<V1ReplicaSet>;
    Deployment: ResourceInformer<V1Deployment>;
    DaemonSet: ResourceInformer<V1DaemonSet>;
    StatefulSet: ResourceInformer<V1StatefulSet>;
    ReplicationController: ResourceInformer<V1ReplicationController>;
    Job: ResourceInformer<V1Job>;
    CronJob: ResourceInformer<V1CronJob>;
    HorizontalPodAutoscaler: ResourceInformer<V2HorizontalPodAutoscaler>;
    Service: ResourceInformer<V1Service>;
    EndpointSlice: ResourceInformer<V1EndpointSlice>;
    ControlPlane: ResourceInformer<V1Pod>;
  };

  constructor(
    private readonly client: K8sClient,
    hooks: InformerHooks,
  ) {
    const { specs } = client;
    this.informers = {
      Node: new ResourceInformer(client, specs.Node, hooks),
      Pod: new ResourceInformer(client, specs.Pod, hooks),
      ReplicaSet: new ResourceInformer(client, specs.ReplicaSet, hooks),
      Deployment: new ResourceInformer(client, specs.Deployment, hooks),
      DaemonSet: new ResourceInformer(client, specs.DaemonSet, hooks),
      StatefulSet: new ResourceInformer(client, specs.StatefulSet, hooks),
      ReplicationController: new ResourceInformer(client, specs.ReplicationController, hooks),
      Job: new ResourceInformer(client, specs.Job, hooks),
      CronJob: new ResourceInformer(client, specs.CronJob, hooks),
      HorizontalPodAutoscaler: new ResourceInformer(client, specs.HorizontalPodAutoscaler, hooks),
      Service: new ResourceInformer(client, specs.Service, hooks),
      EndpointSlice: new ResourceInformer(client, specs.EndpointSlice, hooks),
      ControlPlane: new ResourceInformer(client, specs.ControlPlane, hooks),
    };
  }

  /** Starts everything in parallel; a denial on one never blocks the others. */
  async start(): Promise<void> {
    await Promise.all(Object.values(this.informers).map((i) => i.start()));
  }

  async stop(): Promise<void> {
    await Promise.all(Object.values(this.informers).map((i) => i.stop()));
  }

  snapshot(): ClusterSnapshot {
    const i = this.informers;
    return {
      nodes: i.Node.items(),
      pods: i.Pod.items(),
      replicaSets: i.ReplicaSet.items(),
      deployments: i.Deployment.items(),
      daemonSets: i.DaemonSet.items(),
      statefulSets: i.StatefulSet.items(),
      replicationControllers: i.ReplicationController.items(),
      jobs: i.Job.items(),
      cronJobs: i.CronJob.items(),
      autoscalers: i.HorizontalPodAutoscaler.items(),
      services: i.Service.items(),
      endpointSlices: i.EndpointSlice.items(),
      controlPlane: i.ControlPlane.items(),
    };
  }

  capabilities(): ClusterCapabilities {
    const i = this.informers;
    return {
      context: this.client.context,
      namespace: this.client.namespace,
      server: this.client.server,
      resources: {
        Node: i.Node.status,
        Pod: i.Pod.status,
        ReplicaSet: i.ReplicaSet.status,
        Deployment: i.Deployment.status,
        DaemonSet: i.DaemonSet.status,
        StatefulSet: i.StatefulSet.status,
        ReplicationController: i.ReplicationController.status,
        Job: i.Job.status,
        CronJob: i.CronJob.status,
        HorizontalPodAutoscaler: i.HorizontalPodAutoscaler.status,
        Service: i.Service.status,
        EndpointSlice: i.EndpointSlice.status,
        ControlPlane: i.ControlPlane.status,
      },
    };
  }

  /** Kinds RBAC refused — the UI hides their affordances rather than lying. */
  deniedKinds(): WatchedKind[] {
    return Object.values(this.informers)
      .filter((i) => i.status === 'denied')
      .map((i) => i.kind);
  }
}
