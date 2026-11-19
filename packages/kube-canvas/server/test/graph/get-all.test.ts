/**
 * The rest of `kubectl get all`, plus the control plane.
 *
 * The point of these is that the four new kinds obey the *same* rules as the
 * six that were already there — a Job owns its pods the way a DaemonSet does, a
 * CronJob reaches its pods in two hops the way a Deployment does — and that the
 * one genuinely different relationship, an HPA's scaleTargetRef, is not smuggled
 * in as ownership.
 */

import { describe, expect, it } from 'vitest';

import { buildGraph, resolveOwnerChain } from '../../src/graph/build.js';
import type { GraphEdge, GraphNode } from '../../src/protocol/types.js';
import {
  autoscaler,
  controlPlanePod,
  cronJob,
  deployment,
  job,
  node,
  ownerRef,
  pod,
  replicationController,
  snapshot,
} from '../fixtures/synthetic.js';

function find(nodes: readonly GraphNode[], name: string): GraphNode {
  const found = nodes.find((n) => n.name === name);
  if (!found) throw new Error(`no node named ${name}; have ${nodes.map((n) => n.name).join(', ')}`);
  return found;
}

const ownership = (edges: readonly GraphEdge[]): GraphEdge[] =>
  edges.filter((e) => e.kind === 'ownership');
const references = (edges: readonly GraphEdge[]): GraphEdge[] =>
  edges.filter((e) => e.kind === 'reference');

/* ------------------------------------------------ ReplicationController */

describe('ReplicationController', () => {
  it('owns its pods directly, with no ReplicaSet in between', () => {
    const graph = buildGraph(
      snapshot({
        nodes: [node('n1', 'uid-node')],
        replicationControllers: [replicationController({ name: 'legacy', uid: 'uid-rc', replicas: 2 })],
        pods: [
          pod({ name: 'legacy-a', uid: 'uid-a', nodeName: 'n1', owners: [ownerRef('ReplicationController', 'legacy', 'uid-rc')] }),
          pod({ name: 'legacy-b', uid: 'uid-b', nodeName: 'n1', owners: [ownerRef('ReplicationController', 'legacy', 'uid-rc')] }),
        ],
      }),
    );

    const owns = ownership(graph.edges);
    expect(owns).toHaveLength(2);
    expect(owns.every((e) => e.source === 'uid-rc')).toBe(true);
    expect(find(graph.nodes, 'legacy').kind).toBe('ReplicationController');
  });

  it('reads a bare label map as a selector, not only a LabelSelector', () => {
    // This is the shape difference that would silently produce an empty selector.
    const graph = buildGraph(
      snapshot({
        replicationControllers: [
          replicationController({ name: 'legacy', uid: 'uid-rc', selector: { app: 'legacy' } }),
        ],
      }),
    );
    const rc = find(graph.nodes, 'legacy');
    if (rc.kind !== 'ReplicationController') throw new Error('expected an RC');
    expect(rc.data.selector).toEqual({ app: 'legacy' });
  });
});

/* --------------------------------------------------------- Job / CronJob */

describe('Job and CronJob', () => {
  it('links a Job straight to its pods', () => {
    const graph = buildGraph(
      snapshot({
        nodes: [node('n1', 'uid-node')],
        jobs: [job({ name: 'migrate', uid: 'uid-job' })],
        pods: [
          pod({ name: 'migrate-xyz', uid: 'uid-p', nodeName: 'n1', phase: 'Succeeded', owners: [ownerRef('Job', 'migrate', 'uid-job')] }),
        ],
      }),
    );
    const owns = ownership(graph.edges);
    expect(owns.map((e) => `${e.source}->${e.target}`)).toEqual(['uid-job->uid-p']);
    expect(find(graph.nodes, 'migrate-xyz').kind).toBe('Pod');
  });

  it('resolves CronJob → Job → Pod as two hops with no shortcut', () => {
    const cluster = snapshot({
      nodes: [node('n1', 'uid-node')],
      cronJobs: [cronJob({ name: 'nightly', uid: 'uid-cron', schedule: '0 2 * * *' })],
      jobs: [job({ name: 'nightly-123', uid: 'uid-job', owners: [ownerRef('CronJob', 'nightly', 'uid-cron')] })],
      pods: [
        pod({ name: 'nightly-123-abc', uid: 'uid-p', nodeName: 'n1', owners: [ownerRef('Job', 'nightly-123', 'uid-job')] }),
      ],
    });
    const graph = buildGraph(cluster);

    const owns = ownership(graph.edges);
    expect(owns.map((e) => `${e.source}->${e.target}`).sort()).toEqual([
      'uid-cron->uid-job',
      'uid-job->uid-p',
    ]);
    // the shortcut a naive implementation would draw
    expect(owns.some((e) => e.source === 'uid-cron' && e.target === 'uid-p')).toBe(false);

    expect(resolveOwnerChain(cluster, 'uid-p').map((c) => c.kind)).toEqual(['CronJob', 'Job', 'Pod']);
  });

  it('carries the schedule and suspension state a CronJob is actually about', () => {
    const graph = buildGraph(
      snapshot({ cronJobs: [cronJob({ name: 'nightly', uid: 'uid-cron', schedule: '@daily', suspend: true })] }),
    );
    const cron = find(graph.nodes, 'nightly');
    if (cron.kind !== 'CronJob') throw new Error('expected a CronJob');
    expect(cron.data.schedule).toBe('@daily');
    expect(cron.data.suspended).toBe(true);
  });

  it('reads a CronJob image out of jobTemplate, one level deeper than the rest', () => {
    const graph = buildGraph(snapshot({ cronJobs: [cronJob({ name: 'nightly', uid: 'uid-cron' })] }));
    const cron = find(graph.nodes, 'nightly');
    if (cron.kind !== 'CronJob') throw new Error('expected a CronJob');
    expect(cron.data.images).toEqual(['busybox']);
  });
});

/* ---------------------------------------------------------------- HPA */

describe('HorizontalPodAutoscaler', () => {
  const base = {
    deployments: [deployment({ name: 'web', uid: 'uid-dep', replicas: 3 })],
  };

  it('points at its target with a reference edge, never an ownership one', () => {
    const graph = buildGraph(
      snapshot({ ...base, autoscalers: [autoscaler({ name: 'web-hpa', uid: 'uid-hpa', targetName: 'web' })] }),
    );

    expect(ownership(graph.edges)).toHaveLength(0);
    const refs = references(graph.edges);
    expect(refs).toHaveLength(1);
    expect(refs[0]?.source).toBe('uid-hpa');
    expect(refs[0]?.target).toBe('uid-dep');
  });

  it('records an unresolvable target instead of drawing a dangling edge', () => {
    const graph = buildGraph(
      snapshot({ ...base, autoscalers: [autoscaler({ name: 'ghost', uid: 'uid-hpa', targetName: 'not-here' })] }),
    );

    expect(references(graph.edges)).toHaveLength(0);
    const hpa = find(graph.nodes, 'ghost');
    if (hpa.kind !== 'HorizontalPodAutoscaler') throw new Error('expected an HPA');
    expect(hpa.data.targetResolved).toBe(false);
    expect(hpa.data.targetName).toBe('not-here');
    expect(hpa.data.targetKind).toBe('Deployment');
  });

  /* Found against a live cluster with no metrics-server: the HPA reported
     desiredReplicas: 0, which read as "wants to scale to zero" rather than
     "cannot compute an answer". kubectl prints <unknown> for the same reason. */
  it('does not present desiredReplicas as an intent when it cannot compute one', () => {
    const graph = buildGraph(
      snapshot({
        ...base,
        autoscalers: [
          autoscaler({ name: 'web-hpa', uid: 'uid-hpa', targetName: 'web', current: 3, desired: 0, scalingActive: false }),
        ],
      }),
    );
    const hpa = find(graph.nodes, 'web-hpa');
    if (hpa.kind !== 'HorizontalPodAutoscaler') throw new Error('expected an HPA');
    expect(hpa.data.scalingActive).toBe(false);
    expect(hpa.data.scalingReason).toBe('FailedGetResourceMetric');
    expect(hpa.data.scalingMessage).toContain('unable to compute');
    // still reported, so the UI can choose — but flagged, so it cannot mislead
    expect(hpa.data.currentReplicas).toBe(3);
  });

  it('reports a working autoscaler as active, with no reason attached', () => {
    const graph = buildGraph(
      snapshot({
        ...base,
        autoscalers: [autoscaler({ name: 'web-hpa', uid: 'uid-hpa', targetName: 'web', scalingActive: true })],
      }),
    );
    const hpa = find(graph.nodes, 'web-hpa');
    if (hpa.kind !== 'HorizontalPodAutoscaler') throw new Error('expected an HPA');
    expect(hpa.data.scalingActive).toBe(true);
    expect(hpa.data.scalingReason).toBeUndefined();
  });

  it('treats a controller that has not reported yet as active, not as failing', () => {
    // A fresh HPA has no conditions at all; flashing an error there would be wrong.
    const graph = buildGraph(
      snapshot({ ...base, autoscalers: [autoscaler({ name: 'web-hpa', uid: 'uid-hpa', targetName: 'web' })] }),
    );
    const hpa = find(graph.nodes, 'web-hpa');
    if (hpa.kind !== 'HorizontalPodAutoscaler') throw new Error('expected an HPA');
    expect(hpa.data.scalingActive).toBe(true);
  });

  it('does not match a target of the same name in another namespace', () => {
    const graph = buildGraph(
      snapshot({
        deployments: [deployment({ name: 'web', uid: 'uid-dep', namespace: 'other' })],
        autoscalers: [autoscaler({ name: 'web', uid: 'uid-hpa', targetName: 'web' })],
      }),
    );
    expect(references(graph.edges)).toHaveLength(0);
  });
});

/* -------------------------------------------------------- control plane */

describe('control plane', () => {
  const cluster = snapshot({
    nodes: [node('cp', 'uid-cp'), node('worker', 'uid-worker')],
    pods: [pod({ name: 'web', uid: 'uid-web', nodeName: 'worker' })],
    controlPlane: [
      controlPlanePod({ component: 'etcd', nodeName: 'cp', uid: 'uid-etcd' }),
      controlPlanePod({ component: 'kube-apiserver', nodeName: 'cp', uid: 'uid-api' }),
      controlPlanePod({ component: 'kube-scheduler', nodeName: 'cp', uid: 'uid-sched' }),
      controlPlanePod({ component: 'kube-controller-manager', nodeName: 'cp', uid: 'uid-cm' }),
    ],
  });

  it('places control-plane pods inside the node that actually runs them', () => {
    const graph = buildGraph(cluster);
    for (const name of ['etcd-cp', 'kube-apiserver-cp', 'kube-scheduler-cp', 'kube-controller-manager-cp']) {
      const found = find(graph.nodes, name);
      expect(found.kind).toBe('Pod');
      expect(found.parent, `${name} should sit on the control-plane node`).toBe('uid-cp');
    }
  });

  it('tags them so the UI can tell infrastructure from workload', () => {
    const graph = buildGraph(cluster);
    const etcd = find(graph.nodes, 'etcd-cp');
    if (etcd.kind !== 'Pod') throw new Error('expected a pod');
    expect(etcd.data.controlPlane).toBe(true);
    expect(etcd.data.component).toBe('etcd');

    const web = find(graph.nodes, 'web');
    if (web.kind !== 'Pod') throw new Error('expected a pod');
    expect(web.data.controlPlane).toBeUndefined();
  });

  it('renders nothing extra on a managed cluster, where no such pods exist', () => {
    const managed = buildGraph(snapshot({ ...cluster, controlPlane: [] }));
    expect(managed.nodes.filter((n) => n.kind === 'Pod')).toHaveLength(1);
  });

  it('does not duplicate a control-plane pod that is also in the watched namespace', () => {
    // Watching kube-system means the same pod arrives from both informers.
    const overlapping = snapshot({
      ...cluster,
      pods: [...cluster.pods, controlPlanePod({ component: 'etcd', nodeName: 'cp', uid: 'uid-etcd' })],
    });
    const graph = buildGraph(overlapping);
    expect(graph.nodes.filter((n) => n.id === 'uid-etcd')).toHaveLength(1);
  });
});
