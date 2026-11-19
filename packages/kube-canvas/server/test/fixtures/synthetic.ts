/**
 * Hand-built objects for the cases a real cluster will not hold still for:
 * dangling owners, half-ready endpoints, name reuse across uids.
 *
 * Everything is deterministic — no clocks, no random uids — so a failure is a
 * failure and not a flake.
 */

import type {
  V1CronJob,
  V1DaemonSet,
  V1Deployment,
  V1EndpointSlice,
  V2HorizontalPodAutoscaler,
  V1Job,
  V1Node,
  V1OwnerReference,
  V1Pod,
  V1ReplicaSet,
  V1ReplicationController,
  V1Service,
  V1StatefulSet,
} from '@kubernetes/client-node';

import type { ClusterSnapshot } from '../../src/k8s/snapshot.js';
import { EMPTY_SNAPSHOT } from '../../src/k8s/snapshot.js';

export const NS = 'default';

export function ownerRef(
  kind: string,
  name: string,
  uid: string,
  controller = true,
): V1OwnerReference {
  return { apiVersion: 'apps/v1', kind, name, uid, controller };
}

export function node(name: string, uid: string, ready = true): V1Node {
  return {
    metadata: { name, uid, labels: { 'node-role.kubernetes.io/worker': '' } },
    status: {
      conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }],
      addresses: [{ type: 'InternalIP', address: '10.0.0.1' }],
      capacity: { cpu: '4', memory: '16Gi', pods: '110' },
      allocatable: { cpu: '3800m', memory: '15Gi', pods: '110' },
      nodeInfo: {
        architecture: 'amd64',
        bootID: 'boot',
        containerRuntimeVersion: 'containerd://1.7.0',
        kernelVersion: '6.0.0',
        kubeProxyVersion: 'v1.30.0',
        kubeletVersion: 'v1.30.0',
        machineID: 'machine',
        operatingSystem: 'linux',
        osImage: 'Ubuntu 22.04',
        systemUUID: 'system',
      },
    },
  };
}

export interface PodOptions {
  name: string;
  uid: string;
  labels?: Record<string, string>;
  nodeName?: string | undefined;
  phase?: 'Running' | 'Pending' | 'Succeeded' | 'Failed';
  ready?: boolean;
  restarts?: number;
  owners?: V1OwnerReference[];
  deleting?: boolean;
  namespace?: string;
}

export function pod(options: PodOptions): V1Pod {
  const {
    name,
    uid,
    labels = {},
    nodeName,
    phase = 'Running',
    ready = true,
    restarts = 0,
    owners = [],
    deleting = false,
    namespace = NS,
  } = options;

  return {
    metadata: {
      name,
      uid,
      namespace,
      labels,
      ownerReferences: owners.length ? owners : undefined,
      deletionTimestamp: deleting ? new Date('2026-01-01T00:00:00Z') : undefined,
    },
    spec: {
      containers: [{ name: 'app', image: 'nginx:alpine' }],
      nodeName,
    },
    status: {
      phase,
      conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }],
      containerStatuses: [
        {
          name: 'app',
          ready,
          restartCount: restarts,
          image: 'nginx:alpine',
          imageID: '',
          started: ready,
          state: {},
        },
      ],
      podIP: nodeName ? '10.244.0.5' : undefined,
      hostIP: nodeName ? '172.19.0.2' : undefined,
    },
  };
}

export function service(options: {
  name: string;
  uid: string;
  selector?: Record<string, string> | undefined;
  clusterIP?: string;
  namespace?: string;
  type?: string;
}): V1Service {
  const { name, uid, selector, clusterIP = '10.96.0.10', namespace = NS, type = 'ClusterIP' } = options;
  return {
    metadata: { name, uid, namespace },
    spec: {
      type,
      clusterIP,
      selector,
      ports: [{ port: 80, targetPort: 8080, protocol: 'TCP' }],
    },
  };
}

export interface SliceEndpoint {
  podUid?: string;
  podName?: string;
  ready?: boolean | undefined;
  /** Emit an endpoint with no targetRef — a raw IP endpoint. */
  bare?: boolean;
}

export function endpointSlice(options: {
  name: string;
  uid: string;
  serviceName: string;
  endpoints: SliceEndpoint[];
  namespace?: string;
}): V1EndpointSlice {
  const { name, uid, serviceName, endpoints, namespace = NS } = options;
  return {
    metadata: {
      name,
      uid,
      namespace,
      labels: { 'kubernetes.io/service-name': serviceName },
    },
    addressType: 'IPv4',
    endpoints: endpoints.map((e) => ({
      addresses: ['10.244.0.5'],
      conditions: e.ready === undefined ? {} : { ready: e.ready },
      targetRef: e.bare
        ? undefined
        : { kind: 'Pod', name: e.podName ?? 'pod', uid: e.podUid ?? 'uid-missing', namespace },
    })),
  };
}

export function replicaSet(options: {
  name: string;
  uid: string;
  owners?: V1OwnerReference[];
  replicas?: number;
  ready?: number;
  selector?: Record<string, string>;
  namespace?: string;
}): V1ReplicaSet {
  const { name, uid, owners = [], replicas = 1, ready = replicas, selector = {}, namespace = NS } = options;
  return {
    metadata: { name, uid, namespace, ownerReferences: owners.length ? owners : undefined },
    spec: {
      replicas,
      selector: { matchLabels: selector },
      template: { spec: { containers: [{ name: 'app', image: 'nginx:alpine' }] } },
    },
    status: { replicas, readyReplicas: ready, availableReplicas: ready },
  };
}

export function deployment(options: {
  name: string;
  uid: string;
  replicas?: number;
  ready?: number;
  selector?: Record<string, string>;
  owners?: V1OwnerReference[];
  namespace?: string;
}): V1Deployment {
  const { name, uid, replicas = 1, ready = replicas, selector = {}, owners = [], namespace = NS } = options;
  return {
    metadata: { name, uid, namespace, ownerReferences: owners.length ? owners : undefined },
    spec: {
      replicas,
      selector: { matchLabels: selector },
      template: { spec: { containers: [{ name: 'app', image: 'nginx:alpine' }] } },
    },
    status: { replicas, readyReplicas: ready },
  };
}

export function daemonSet(options: {
  name: string;
  uid: string;
  desired?: number;
  ready?: number;
  namespace?: string;
}): V1DaemonSet {
  const { name, uid, desired = 2, ready = desired, namespace = NS } = options;
  return {
    metadata: { name, uid, namespace },
    spec: {
      selector: { matchLabels: { app: name } },
      template: { spec: { containers: [{ name: 'app', image: 'nginx' }] } },
    },
    status: {
      desiredNumberScheduled: desired,
      currentNumberScheduled: desired,
      numberReady: ready,
      numberMisscheduled: 0,
    },
  };
}

export function statefulSet(options: {
  name: string;
  uid: string;
  replicas?: number;
  ready?: number;
  namespace?: string;
}): V1StatefulSet {
  const { name, uid, replicas = 2, ready = replicas, namespace = NS } = options;
  return {
    metadata: { name, uid, namespace },
    spec: {
      replicas,
      serviceName: name,
      selector: { matchLabels: { app: name } },
      template: { spec: { containers: [{ name: 'app', image: 'postgres' }] } },
    },
    status: { replicas, readyReplicas: ready, availableReplicas: ready },
  };
}

export function snapshot(partial: Partial<ClusterSnapshot>): ClusterSnapshot {
  return { ...EMPTY_SNAPSHOT, ...partial };
}

/* ------------------------------------------- kubectl get all, the rest of it */

export function replicationController(options: {
  name: string;
  uid: string;
  replicas?: number;
  ready?: number;
  selector?: Record<string, string>;
  namespace?: string;
}): V1ReplicationController {
  const { name, uid, replicas = 2, ready = replicas, selector = { app: name }, namespace = NS } = options;
  return {
    metadata: { name, uid, namespace },
    /* Note the shape: a bare label map, not a LabelSelector. This is the whole
       reason normaliseSelector exists. */
    spec: {
      replicas,
      selector,
      template: { spec: { containers: [{ name: 'app', image: 'nginx:alpine' }] } },
    },
    status: { replicas, readyReplicas: ready },
  };
}

export function job(options: {
  name: string;
  uid: string;
  completions?: number;
  active?: number;
  succeeded?: number;
  owners?: V1OwnerReference[];
  namespace?: string;
}): V1Job {
  const { name, uid, completions = 1, active = 0, succeeded = 1, owners = [], namespace = NS } = options;
  return {
    metadata: { name, uid, namespace, ownerReferences: owners.length ? owners : undefined },
    spec: {
      completions,
      template: { spec: { containers: [{ name: 'app', image: 'busybox' }] } },
    },
    status: { active, succeeded },
  };
}

export function cronJob(options: {
  name: string;
  uid: string;
  schedule?: string;
  suspend?: boolean;
  activeJobs?: number;
  namespace?: string;
}): V1CronJob {
  const { name, uid, schedule = '*/5 * * * *', suspend = false, activeJobs = 0, namespace = NS } = options;
  return {
    metadata: { name, uid, namespace },
    spec: {
      schedule,
      suspend,
      jobTemplate: {
        spec: { template: { spec: { containers: [{ name: 'app', image: 'busybox' }] } } },
      },
    },
    status: {
      active: Array.from({ length: activeJobs }, (_, i) => ({ name: `${name}-${i}`, uid: `uid-active-${i}` })),
    },
  };
}

export function autoscaler(options: {
  name: string;
  uid: string;
  targetKind?: string;
  targetName: string;
  min?: number;
  max?: number;
  current?: number;
  desired?: number;
  /** Omit for a controller that has not reported a condition yet. */
  scalingActive?: boolean;
  scalingReason?: string;
  namespace?: string;
}): V2HorizontalPodAutoscaler {
  const {
    name, uid, targetKind = 'Deployment', targetName,
    min = 1, max = 10, current = 1, desired = 1, namespace = NS,
    scalingActive, scalingReason = 'FailedGetResourceMetric',
  } = options;
  return {
    metadata: { name, uid, namespace },
    spec: {
      scaleTargetRef: { apiVersion: 'apps/v1', kind: targetKind, name: targetName },
      minReplicas: min,
      maxReplicas: max,
    },
    status: {
      currentReplicas: current,
      desiredReplicas: desired,
      ...(scalingActive === undefined
        ? {}
        : {
            conditions: [
              {
                type: 'ScalingActive',
                status: scalingActive ? 'True' : 'False',
                reason: scalingActive ? 'ValidMetricFound' : scalingReason,
                message: scalingActive
                  ? 'the HPA was able to compute the replica count'
                  : 'the HPA was unable to compute the replica count: no metrics source',
                lastTransitionTime: new Date('2026-01-01T00:00:00Z'),
              },
            ],
          }),
    },
  };
}

/** A control-plane static pod, as kubeadm and kind create them. */
export function controlPlanePod(options: {
  component: string;
  nodeName: string;
  uid: string;
  ready?: boolean;
}): V1Pod {
  const { component, nodeName, uid, ready = true } = options;
  return {
    metadata: {
      name: `${component}-${nodeName}`,
      uid,
      namespace: 'kube-system',
      labels: { component, tier: 'control-plane' },
      ownerReferences: [
        { apiVersion: 'v1', kind: 'Node', name: nodeName, uid: `uid-node-${nodeName}`, controller: true },
      ],
    },
    spec: { nodeName, containers: [{ name: component, image: `registry.k8s.io/${component}:v1.30.0` }] },
    status: {
      phase: 'Running',
      conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }],
      containerStatuses: [
        { name: component, ready, restartCount: 0, image: '', imageID: '', started: ready, state: {} },
      ],
    },
  };
}
