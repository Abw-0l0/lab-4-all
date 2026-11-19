/**
 * A scripted cluster behind the same seam the informers use.
 *
 * `ClusterSnapshot` is the only thing the graph builder consumes, so a fixture
 * source can drive the whole server — bus, protocol, websocket, UI — with no API
 * server anywhere. That is what makes the end-to-end test deterministic: the
 * "replacement pod appears under the same ReplicaSet" flow is a scripted fact,
 * not a race against a real scheduler.
 *
 * It is also the shape a second real source would take, which is why it lives in
 * src rather than in the test folder.
 */

import type { V1Pod } from '@kubernetes/client-node';

import type { ClusterCapabilities, WatchedKind } from '../protocol/types.js';
import type { ClusterSnapshot } from '../k8s/snapshot.js';

const OK: Record<WatchedKind, 'ok'> = {
  Node: 'ok',
  Pod: 'ok',
  ReplicaSet: 'ok',
  Deployment: 'ok',
  DaemonSet: 'ok',
  ReplicationController: 'ok',
  Job: 'ok',
  CronJob: 'ok',
  HorizontalPodAutoscaler: 'ok',
  ControlPlane: 'ok',
  StatefulSet: 'ok',
  Service: 'ok',
  EndpointSlice: 'ok',
};

export interface FixtureManagerOptions {
  namespace?: string;
  context?: string;
}

/**
 * Structurally compatible with InformerManager where the bus and websocket care:
 * snapshot(), capabilities(), deniedKinds(), start(), stop().
 */
export class FixtureManager {
  private snapshotValue: ClusterSnapshot;
  private readonly namespace: string;
  private readonly context: string;
  private listener: (() => void) | null = null;

  constructor(initial: ClusterSnapshot, options: FixtureManagerOptions = {}) {
    this.snapshotValue = initial;
    this.namespace = options.namespace ?? 'default';
    this.context = options.context ?? 'fixture';
  }

  onChange(listener: () => void): void {
    this.listener = listener;
  }

  async start(): Promise<void> {
    this.listener?.();
  }

  async stop(): Promise<void> {
    this.listener = null;
  }

  snapshot(): ClusterSnapshot {
    return this.snapshotValue;
  }

  capabilities(): ClusterCapabilities {
    return { context: this.context, namespace: this.namespace, resources: { ...OK } };
  }

  deniedKinds(): WatchedKind[] {
    return [];
  }

  /** Replace the cluster and notify, exactly as an informer event would. */
  apply(mutate: (current: ClusterSnapshot) => ClusterSnapshot): void {
    this.snapshotValue = mutate(this.snapshotValue);
    this.listener?.();
  }

  removePod(name: string): void {
    this.apply((current) => ({
      ...current,
      pods: current.pods.filter((p) => p.metadata?.name !== name),
      endpointSlices: current.endpointSlices.map((slice) => ({
        ...slice,
        endpoints: (slice.endpoints ?? []).filter((e) => e.targetRef?.name !== name),
      })),
    }));
  }

  addPod(pod: V1Pod): void {
    this.apply((current) => ({ ...current, pods: [...current.pods, pod] }));
  }
}
