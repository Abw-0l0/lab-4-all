import { describe, expect, it } from 'vitest';

import { buildGraph, derivePodPhase, selectorMatches } from '../../src/graph/build.js';
import { UNSCHEDULED_ID } from '../../src/protocol/types.js';
import type { GraphEdge, GraphNode } from '../../src/protocol/types.js';
import {
  daemonSet,
  deployment,
  endpointSlice,
  node,
  ownerRef,
  pod,
  replicaSet,
  service,
  snapshot,
  statefulSet,
} from '../fixtures/synthetic.js';

/* ------------------------------------------------------------------ helpers */

function findNode(nodes: readonly GraphNode[], name: string): GraphNode {
  const found = nodes.find((n) => n.name === name);
  if (!found) throw new Error(`no graph node named ${name}; have: ${nodes.map((n) => n.name).join(', ')}`);
  return found;
}

function edgesFrom(edges: readonly GraphEdge[], source: string): GraphEdge[] {
  return edges.filter((e) => e.source === source);
}

function ownership(edges: readonly GraphEdge[]): GraphEdge[] {
  return edges.filter((e) => e.kind === 'ownership');
}

function selection(edges: readonly GraphEdge[]): GraphEdge[] {
  return edges.filter((e) => e.kind === 'selection');
}

/* ------------------------------------------------------------- label match */

describe('selectorMatches', () => {
  it('matches when every key the selector names agrees', () => {
    expect(selectorMatches({ app: 'web' }, { app: 'web', tier: 'front' })).toBe(true);
  });

  it('does not match when a value differs', () => {
    expect(selectorMatches({ app: 'web' }, { app: 'api' })).toBe(false);
  });

  it('does not match when a key is absent from the pod', () => {
    expect(selectorMatches({ app: 'web', tier: 'front' }, { app: 'web' })).toBe(false);
  });

  it('is a subset test, not an equality test', () => {
    expect(selectorMatches({ app: 'web' }, { app: 'web', extra: 'x', more: 'y' })).toBe(true);
  });
});

/* -------------------------------------------------------------- pod phases */

describe('derivePodPhase', () => {
  it('reports a running, ready pod as Running', () => {
    expect(derivePodPhase(pod({ name: 'p', uid: 'u', ready: true }), true)).toBe('Running');
  });

  it('reports a running pod whose probe is failing as NotReady, not Running', () => {
    expect(derivePodPhase(pod({ name: 'p', uid: 'u', ready: false }), false)).toBe('NotReady');
  });

  it('reports a deleting pod as Terminating even while the API still says Running', () => {
    const deleting = pod({ name: 'p', uid: 'u', ready: true, deleting: true });
    expect(deleting.status?.phase).toBe('Running');
    expect(derivePodPhase(deleting, true)).toBe('Terminating');
  });

  it('passes Succeeded, Failed and Pending through', () => {
    expect(derivePodPhase(pod({ name: 'p', uid: 'u', phase: 'Succeeded' }), true)).toBe('Succeeded');
    expect(derivePodPhase(pod({ name: 'p', uid: 'u', phase: 'Failed' }), false)).toBe('Failed');
    expect(derivePodPhase(pod({ name: 'p', uid: 'u', phase: 'Pending' }), false)).toBe('Pending');
  });
});

/* --------------------------------------------------------------- ownership */

describe('ownership edges', () => {
  it('resolves Deployment → ReplicaSet → Pod as two hops, not one', () => {
    const graph = buildGraph(
      snapshot({
        deployments: [deployment({ name: 'web', uid: 'uid-dep', replicas: 2 })],
        replicaSets: [
          replicaSet({
            name: 'web-abc',
            uid: 'uid-rs',
            owners: [ownerRef('Deployment', 'web', 'uid-dep')],
            replicas: 2,
          }),
        ],
        pods: [
          pod({ name: 'web-abc-1', uid: 'uid-p1', owners: [ownerRef('ReplicaSet', 'web-abc', 'uid-rs')] }),
          pod({ name: 'web-abc-2', uid: 'uid-p2', owners: [ownerRef('ReplicaSet', 'web-abc', 'uid-rs')] }),
        ],
      }),
    );

    const owns = ownership(graph.edges);
    expect(owns).toHaveLength(3);
    expect(edgesFrom(owns, 'uid-dep').map((e) => e.target)).toEqual(['uid-rs']);
    expect(edgesFrom(owns, 'uid-rs').map((e) => e.target).sort()).toEqual(['uid-p1', 'uid-p2']);
    // there is no shortcut edge from the Deployment straight to a pod
    expect(owns.some((e) => e.source === 'uid-dep' && e.target.startsWith('uid-p'))).toBe(false);
  });

  it('keeps both ReplicaSets during a rollout', () => {
    const graph = buildGraph(
      snapshot({
        deployments: [deployment({ name: 'web', uid: 'uid-dep' })],
        replicaSets: [
          replicaSet({ name: 'web-old', uid: 'uid-old', owners: [ownerRef('Deployment', 'web', 'uid-dep')] }),
          replicaSet({ name: 'web-new', uid: 'uid-new', owners: [ownerRef('Deployment', 'web', 'uid-dep')] }),
        ],
      }),
    );
    expect(edgesFrom(ownership(graph.edges), 'uid-dep').map((e) => e.target).sort()).toEqual([
      'uid-new',
      'uid-old',
    ]);
  });

  it('links DaemonSet and StatefulSet pods directly, with no ReplicaSet in between', () => {
    const graph = buildGraph(
      snapshot({
        daemonSets: [daemonSet({ name: 'agent', uid: 'uid-ds' })],
        statefulSets: [statefulSet({ name: 'db', uid: 'uid-sts' })],
        pods: [
          pod({ name: 'agent-1', uid: 'uid-dp', owners: [ownerRef('DaemonSet', 'agent', 'uid-ds')] }),
          pod({ name: 'db-0', uid: 'uid-sp', owners: [ownerRef('StatefulSet', 'db', 'uid-sts')] }),
        ],
      }),
    );
    const owns = ownership(graph.edges);
    expect(owns.map((e) => `${e.source}->${e.target}`).sort()).toEqual([
      'uid-ds->uid-dp',
      'uid-sts->uid-sp',
    ]);
  });

  it('keeps a pod whose owner is outside the watch, and records the dangling owner', () => {
    const graph = buildGraph(
      snapshot({
        pods: [
          pod({
            name: 'orphan',
            uid: 'uid-orphan',
            owners: [ownerRef('FooController', 'foo', 'uid-not-watched')],
          }),
        ],
      }),
    );

    expect(ownership(graph.edges)).toHaveLength(0);
    const orphan = findNode(graph.nodes, 'orphan');
    if (orphan.kind !== 'Pod') throw new Error('expected a pod');
    expect(orphan.data.danglingOwner).toEqual({
      kind: 'FooController',
      name: 'foo',
      uid: 'uid-not-watched',
    });
  });
});

/* --------------------------------------------------------------- selection */

describe('selection edges', () => {
  const base = {
    services: [service({ name: 'web', uid: 'uid-svc', selector: { app: 'web' } })],
    pods: [
      pod({ name: 'p1', uid: 'uid-p1', labels: { app: 'web' }, nodeName: 'n1' }),
      pod({ name: 'p2', uid: 'uid-p2', labels: { app: 'web' }, nodeName: 'n1' }),
      pod({ name: 'p3', uid: 'uid-p3', labels: { app: 'web' }, nodeName: 'n1' }),
      pod({ name: 'other', uid: 'uid-other', labels: { app: 'api' }, nodeName: 'n1' }),
    ],
  };

  it('flags a selected pod that no EndpointSlice lists as stale/absent', () => {
    const graph = buildGraph(
      snapshot({
        ...base,
        endpointSlices: [
          endpointSlice({
            name: 'web-xyz',
            uid: 'uid-slice',
            serviceName: 'web',
            endpoints: [
              { podUid: 'uid-p1', podName: 'p1', ready: true },
              { podUid: 'uid-p2', podName: 'p2', ready: true },
            ],
          }),
        ],
      }),
    );

    const sel = selection(graph.edges);
    expect(sel).toHaveLength(3); // only app=web pods, never the app=api one
    const byTarget = new Map(sel.map((e) => [e.target, e]));
    expect(byTarget.get('uid-p1')?.stale).toBeUndefined();
    expect(byTarget.get('uid-p2')?.stale).toBeUndefined();
    expect(byTarget.get('uid-p3')?.stale).toBe(true);
    expect(byTarget.get('uid-p3')?.staleReason).toBe('absent');
  });

  it('distinguishes a not-ready endpoint from an absent one', () => {
    const graph = buildGraph(
      snapshot({
        ...base,
        endpointSlices: [
          endpointSlice({
            name: 'web-xyz',
            uid: 'uid-slice',
            serviceName: 'web',
            endpoints: [
              { podUid: 'uid-p1', podName: 'p1', ready: true },
              { podUid: 'uid-p2', podName: 'p2', ready: false },
            ],
          }),
        ],
      }),
    );

    const byTarget = new Map(selection(graph.edges).map((e) => [e.target, e]));
    expect(byTarget.get('uid-p2')?.staleReason).toBe('notReady');
    expect(byTarget.get('uid-p3')?.staleReason).toBe('absent');
  });

  it('treats a missing ready condition as ready, per the EndpointSlice API', () => {
    const graph = buildGraph(
      snapshot({
        ...base,
        endpointSlices: [
          endpointSlice({
            name: 'web-xyz',
            uid: 'uid-slice',
            serviceName: 'web',
            endpoints: [{ podUid: 'uid-p1', podName: 'p1', ready: undefined }],
          }),
        ],
      }),
    );
    const edge = selection(graph.edges).find((e) => e.target === 'uid-p1');
    expect(edge?.stale).toBeUndefined();
  });

  it('emits nothing for a Service with no selector', () => {
    const graph = buildGraph(
      snapshot({
        services: [service({ name: 'external', uid: 'uid-ext', selector: undefined })],
        pods: [pod({ name: 'p1', uid: 'uid-p1', labels: { app: 'web' } })],
      }),
    );
    expect(selection(graph.edges)).toHaveLength(0);
    const svc = findNode(graph.nodes, 'external');
    if (svc.kind !== 'Service') throw new Error('expected a service');
    expect(svc.data.selectedPods).toBe(0);
  });

  it('selects for a headless Service and marks it headless', () => {
    const graph = buildGraph(
      snapshot({
        services: [
          service({ name: 'db', uid: 'uid-db', selector: { app: 'db' }, clusterIP: 'None' }),
        ],
        pods: [pod({ name: 'db-0', uid: 'uid-p', labels: { app: 'db' } })],
      }),
    );
    expect(selection(graph.edges)).toHaveLength(1);
    const svc = findNode(graph.nodes, 'db');
    if (svc.kind !== 'Service') throw new Error('expected a service');
    expect(svc.data.headless).toBe(true);
    expect(svc.data.clusterIP).toBeUndefined();
  });

  it('does not select across namespaces', () => {
    const graph = buildGraph(
      snapshot({
        services: [service({ name: 'web', uid: 'uid-svc', selector: { app: 'web' } })],
        pods: [
          pod({ name: 'here', uid: 'uid-here', labels: { app: 'web' } }),
          pod({ name: 'there', uid: 'uid-there', labels: { app: 'web' }, namespace: 'other' }),
        ],
      }),
    );
    expect(selection(graph.edges).map((e) => e.target)).toEqual(['uid-here']);
  });

  it('ignores endpoints with no pod targetRef when matching, but still counts them', () => {
    const graph = buildGraph(
      snapshot({
        services: [service({ name: 'web', uid: 'uid-svc', selector: { app: 'web' } })],
        pods: [pod({ name: 'p1', uid: 'uid-p1', labels: { app: 'web' } })],
        endpointSlices: [
          endpointSlice({
            name: 'web-xyz',
            uid: 'uid-slice',
            serviceName: 'web',
            endpoints: [{ bare: true, ready: true }, { podUid: 'uid-p1', podName: 'p1', ready: true }],
          }),
        ],
      }),
    );
    const svc = findNode(graph.nodes, 'web');
    if (svc.kind !== 'Service') throw new Error('expected a service');
    expect(svc.data.readyEndpoints).toBe(2);
    expect(svc.data.selectedPods).toBe(1);
    expect(selection(graph.edges)).toHaveLength(1);
  });
});

/* ------------------------------------------------------------- containment */

describe('containment', () => {
  it('parents a scheduled pod to its Node by uid', () => {
    const graph = buildGraph(
      snapshot({
        nodes: [node('worker-1', 'uid-node')],
        pods: [pod({ name: 'p1', uid: 'uid-p1', nodeName: 'worker-1' })],
      }),
    );
    expect(findNode(graph.nodes, 'p1').parent).toBe('uid-node');
    expect(graph.nodes.some((n) => n.kind === 'Unscheduled')).toBe(false);
  });

  it('puts a pod with no nodeName under the synthetic unscheduled parent', () => {
    const graph = buildGraph(
      snapshot({
        nodes: [node('worker-1', 'uid-node')],
        pods: [
          pod({ name: 'waiting', uid: 'uid-w', nodeName: undefined, phase: 'Pending', ready: false }),
          pod({ name: 'placed', uid: 'uid-p', nodeName: 'worker-1' }),
        ],
      }),
    );
    expect(findNode(graph.nodes, 'waiting').parent).toBe(UNSCHEDULED_ID);
    const bucket = graph.nodes.find((n) => n.kind === 'Unscheduled');
    if (!bucket || bucket.kind !== 'Unscheduled') throw new Error('expected the unscheduled bucket');
    expect(bucket.data.count).toBe(1);
  });

  it('omits the unscheduled bucket entirely when everything is placed', () => {
    const graph = buildGraph(
      snapshot({
        nodes: [node('worker-1', 'uid-node')],
        pods: [pod({ name: 'p', uid: 'uid-p', nodeName: 'worker-1' })],
      }),
    );
    expect(graph.nodes.find((n) => n.id === UNSCHEDULED_ID)).toBeUndefined();
  });

  it('does not call a pod unscheduled just because its Node is unwatched', () => {
    // Node informer denied by RBAC: the pod is scheduled, we just cannot see where.
    const graph = buildGraph(
      snapshot({ pods: [pod({ name: 'p', uid: 'uid-p', nodeName: 'worker-1' })] }),
    );
    expect(findNode(graph.nodes, 'p').parent).toBeUndefined();
    expect(graph.nodes.some((n) => n.kind === 'Unscheduled')).toBe(false);
  });
});

/* ------------------------------------------------------------ housekeeping */

describe('graph hygiene', () => {
  it('keys every element by uid and never by name', () => {
    // Kubernetes reuses names: a recreated pod is a different object. Keying by
    // name would silently merge the outgoing pod with its replacement.
    const graph = buildGraph(
      snapshot({
        nodes: [node('n1', 'uid-node')],
        pods: [
          pod({ name: 'web', uid: 'uid-old', nodeName: 'n1' }),
          pod({ name: 'web', uid: 'uid-new', nodeName: 'n1' }),
        ],
      }),
    );
    const podIds = graph.nodes.filter((n) => n.kind === 'Pod').map((n) => n.id).sort();
    expect(podIds).toEqual(['uid-new', 'uid-old']);
  });

  it('skips objects with no uid rather than inventing an identity', () => {
    const nameless = pod({ name: 'x', uid: 'placeholder' });
    delete nameless.metadata?.uid;
    const graph = buildGraph(snapshot({ pods: [nameless] }));
    expect(graph.nodes).toHaveLength(0);
  });

  it('produces identical output for identical input, in a stable order', () => {
    const input = snapshot({
      nodes: [node('n2', 'uid-n2'), node('n1', 'uid-n1')],
      services: [service({ name: 'web', uid: 'uid-svc', selector: { app: 'web' } })],
      pods: [
        pod({ name: 'b', uid: 'uid-b', labels: { app: 'web' }, nodeName: 'n1' }),
        pod({ name: 'a', uid: 'uid-a', labels: { app: 'web' }, nodeName: 'n2' }),
      ],
    });
    const first = buildGraph(input);
    const second = buildGraph(input);
    expect(second).toEqual(first);

    const ids = first.nodes.map((n) => n.id);
    expect(ids).toEqual([...ids].sort());
    const edgeIds = first.edges.map((e) => e.id);
    expect(edgeIds).toEqual([...edgeIds].sort());
  });

  it('renders an empty namespace as an empty graph without throwing', () => {
    const graph = buildGraph(snapshot({}));
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
  });
});
