import { describe, expect, it } from 'vitest';

import { buildGraph } from '../../src/graph/build.js';
import { deepEqual, diffGraphs, EMPTY_GRAPH } from '../../src/graph/diff.js';
import type { DeltaOp } from '../../src/protocol/types.js';
import { node, ownerRef, pod, replicaSet, service, snapshot } from '../fixtures/synthetic.js';

function kinds(ops: readonly DeltaOp[]): string[] {
  return ops.map((op) => `${op.op}:${op.type}`);
}

describe('deepEqual', () => {
  it('ignores key order', () => {
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  });

  it('separates a missing key from an undefined one', () => {
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });

  it('compares arrays by position', () => {
    expect(deepEqual([1, 2], [1, 2])).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
  });

  it('recurses into nested records', () => {
    expect(deepEqual({ d: { x: [1, { y: 'z' }] } }, { d: { x: [1, { y: 'z' }] } })).toBe(true);
    expect(deepEqual({ d: { x: [1, { y: 'z' }] } }, { d: { x: [1, { y: 'w' }] } })).toBe(false);
  });
});

describe('diffGraphs', () => {
  const base = snapshot({
    nodes: [node('n1', 'uid-node')],
    replicaSets: [replicaSet({ name: 'web-abc', uid: 'uid-rs', replicas: 1 })],
    pods: [
      pod({
        name: 'web-abc-1',
        uid: 'uid-p1',
        nodeName: 'n1',
        labels: { app: 'web' },
        owners: [ownerRef('ReplicaSet', 'web-abc', 'uid-rs')],
      }),
    ],
    services: [service({ name: 'web', uid: 'uid-svc', selector: { app: 'web' } })],
  });

  it('emits nothing when nothing changed', () => {
    const graph = buildGraph(base);
    expect(diffGraphs(graph, graph)).toEqual([]);
  });

  it('emits node adds before edge adds so an edge never lands before its endpoints', () => {
    const graph = buildGraph(base);
    const ops = kinds(diffGraphs(EMPTY_GRAPH, graph));
    const lastAddNode = ops.lastIndexOf('add:node');
    const firstAddEdge = ops.indexOf('add:edge');
    expect(firstAddEdge).toBeGreaterThan(lastAddNode);
  });

  it('emits edge removes before node removes for the same reason, in reverse', () => {
    const graph = buildGraph(base);
    const ops = kinds(diffGraphs(graph, EMPTY_GRAPH));
    const lastRemoveEdge = ops.lastIndexOf('remove:edge');
    const firstRemoveNode = ops.indexOf('remove:node');
    expect(firstRemoveNode).toBeGreaterThan(lastRemoveEdge);
  });

  it('reports a changed pod as one update, not a remove and an add', () => {
    const before = buildGraph(base);
    const after = buildGraph(
      snapshot({
        ...base,
        pods: [
          pod({
            name: 'web-abc-1',
            uid: 'uid-p1',
            nodeName: 'n1',
            labels: { app: 'web' },
            owners: [ownerRef('ReplicaSet', 'web-abc', 'uid-rs')],
            ready: false,
            restarts: 3,
          }),
        ],
      }),
    );

    const ops = diffGraphs(before, after);
    const podOps = ops.filter((op) => op.op !== 'remove' && op.element.id === 'uid-p1');
    expect(podOps).toHaveLength(1);
    expect(podOps[0]?.op).toBe('update');
  });

  it('treats a recreated pod with the same name as a remove plus an add', () => {
    const recreated = snapshot({
      ...base,
      pods: [
        pod({
          name: 'web-abc-1',
          uid: 'uid-p2',
          nodeName: 'n1',
          labels: { app: 'web' },
          owners: [ownerRef('ReplicaSet', 'web-abc', 'uid-rs')],
        }),
      ],
    });

    const ops = diffGraphs(buildGraph(base), buildGraph(recreated));
    const added = ops.filter((op) => op.op === 'add' && op.type === 'node');
    const removed = ops.filter((op) => op.op === 'remove' && op.type === 'node');
    expect(added.map((op) => (op.op === 'add' ? op.element.id : ''))).toEqual(['uid-p2']);
    expect(removed.map((op) => (op.op === 'remove' ? op.id : ''))).toEqual(['uid-p1']);
    expect(ops.some((op) => op.op === 'update')).toBe(false);
  });

  it('reports a selection edge going stale as an update to that edge alone', () => {
    const healthy = buildGraph({
      ...base,
      endpointSlices: [
        {
          metadata: {
            name: 'web-1',
            uid: 'uid-slice',
            namespace: 'default',
            labels: { 'kubernetes.io/service-name': 'web' },
          },
          addressType: 'IPv4',
          endpoints: [
            {
              addresses: ['10.0.0.1'],
              conditions: { ready: true },
              targetRef: { kind: 'Pod', name: 'web-abc-1', uid: 'uid-p1' },
            },
          ],
        },
      ],
    });
    const broken = buildGraph(base); // no slices at all → the pod is absent

    const ops = diffGraphs(healthy, broken);
    const edgeUpdates = ops.filter((op) => op.op === 'update' && op.type === 'edge');
    expect(edgeUpdates).toHaveLength(1);
    const updated = edgeUpdates[0];
    if (!updated || updated.op !== 'update' || updated.type !== 'edge') throw new Error('expected an edge update');
    expect(updated.element.stale).toBe(true);
    expect(updated.element.staleReason).toBe('absent');
  });

  it('does not emit spurious updates when the same snapshot is rebuilt', () => {
    // Every update costs the client an incremental re-layout, so a rebuild that
    // changed nothing must diff to nothing.
    expect(diffGraphs(buildGraph(base), buildGraph(base))).toEqual([]);
  });
});
