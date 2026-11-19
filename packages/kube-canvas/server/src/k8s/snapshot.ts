/**
 * The read-only view of the cluster that the graph builder consumes.
 *
 * This is the seam. In production it is filled from the informer caches; in
 * tests and the Playwright run it is filled from fixture JSON. Nothing
 * downstream of here knows or cares which.
 */

import type {
  V1CronJob,
  V1DaemonSet,
  V1Deployment,
  V1EndpointSlice,
  V2HorizontalPodAutoscaler,
  V1Job,
  V1Node,
  V1Pod,
  V1ReplicaSet,
  V1ReplicationController,
  V1Service,
  V1StatefulSet,
} from '@kubernetes/client-node';

export interface ClusterSnapshot {
  readonly nodes: readonly V1Node[];
  readonly pods: readonly V1Pod[];
  readonly replicaSets: readonly V1ReplicaSet[];
  readonly deployments: readonly V1Deployment[];
  readonly daemonSets: readonly V1DaemonSet[];
  readonly statefulSets: readonly V1StatefulSet[];
  readonly replicationControllers: readonly V1ReplicationController[];
  readonly jobs: readonly V1Job[];
  readonly cronJobs: readonly V1CronJob[];
  readonly autoscalers: readonly V2HorizontalPodAutoscaler[];
  readonly services: readonly V1Service[];
  readonly endpointSlices: readonly V1EndpointSlice[];
  /** Control-plane static pods, from kube-system whatever namespace is selected. */
  readonly controlPlane: readonly V1Pod[];
}

export const EMPTY_SNAPSHOT: ClusterSnapshot = {
  nodes: [],
  pods: [],
  replicaSets: [],
  deployments: [],
  daemonSets: [],
  statefulSets: [],
  replicationControllers: [],
  jobs: [],
  cronJobs: [],
  autoscalers: [],
  services: [],
  endpointSlices: [],
  controlPlane: [],
};

/**
 * Anything the informers hand us should have a uid, but a hand-written fixture
 * or a partially-populated object might not. Objects without one cannot be
 * keyed, so the builder skips them rather than inventing an identity that would
 * collide on the next rebuild.
 */
export interface Identified {
  metadata?: { uid?: string; name?: string; namespace?: string };
}

export function uidOf(obj: Identified): string | undefined {
  return obj.metadata?.uid;
}
