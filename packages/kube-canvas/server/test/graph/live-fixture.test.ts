/**
 * The same rules, against JSON captured verbatim from a live kind cluster with
 * `kubectl get -o json`.
 *
 * Synthetic fixtures prove the logic; this proves the logic survives contact
 * with what a real API server actually emits — real ownerReferences, real
 * EndpointSlice shapes, real node labels. Recapture with:
 *
 *   kubectl get pods,replicasets,deployments,services,endpointslices,daemonsets \
 *     -n default -o json
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { buildGraph, resolveOwnerChain } from '../../src/graph/build.js';
import { diffGraphs } from '../../src/graph/diff.js';
import type { ClusterSnapshot } from '../../src/k8s/snapshot.js';
import type { GraphNode } from '../../src/protocol/types.js';

function load<T>(name: string): T[] {
  const url = new URL(`../fixtures/live/${name}.json`, import.meta.url);
  const parsed = JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as { items: T[] };
  return parsed.items;
}

const live: ClusterSnapshot = {
  nodes: load('nodes'),
  pods: load('pods'),
  replicaSets: load('replicasets'),
  deployments: load('deployments'),
  daemonSets: load('daemonsets'),
  statefulSets: [],
  replicationControllers: [],
  jobs: [],
  cronJobs: [],
  autoscalers: [],
  services: load('services'),
  endpointSlices: load('endpointslices'),
  controlPlane: [],
};

function byName(nodes: readonly GraphNode[], name: string): GraphNode {
  const found = nodes.find((n) => n.name === name);
  if (!found) throw new Error(`no node named ${name}`);
  return found;
}

describe('live cluster fixture', () => {
  const graph = buildGraph(live);

  it('places every pod inside a real Node container', () => {
    const pods = graph.nodes.filter((n) => n.kind === 'Pod');
    const nodeIds = new Set(graph.nodes.filter((n) => n.kind === 'Node').map((n) => n.id));
    expect(pods.length).toBeGreaterThan(0);
    for (const pod of pods) {
      expect(pod.parent, `${pod.name} has no parent`).toBeDefined();
      expect(nodeIds.has(pod.parent ?? '')).toBe(true);
    }
  });

  it('resolves the real Deployment → ReplicaSet → Pod chain', () => {
    const deployment = graph.nodes.find((n) => n.kind === 'Deployment');
    expect(deployment).toBeDefined();
    if (!deployment) return;

    const rsEdges = graph.edges.filter((e) => e.kind === 'ownership' && e.source === deployment.id);
    expect(rsEdges).toHaveLength(1);
    const rsId = rsEdges[0]?.target ?? '';

    const podEdges = graph.edges.filter((e) => e.kind === 'ownership' && e.source === rsId);
    expect(podEdges.length).toBeGreaterThanOrEqual(3);

    // and the chain walks back up transitively
    const podUid = podEdges[0]?.target ?? '';
    const chain = resolveOwnerChain(live, podUid);
    expect(chain.map((c) => c.kind)).toEqual(['Deployment', 'ReplicaSet', 'Pod']);
  });

  it('links the real DaemonSet straight to its pods', () => {
    const ds = graph.nodes.find((n) => n.kind === 'DaemonSet');
    expect(ds).toBeDefined();
    if (!ds) return;
    const owned = graph.edges.filter((e) => e.kind === 'ownership' && e.source === ds.id);
    expect(owned.length).toBeGreaterThan(0);
    for (const edge of owned) {
      const target = graph.nodes.find((n) => n.id === edge.target);
      expect(target?.kind).toBe('Pod');
    }
  });

  it('marks every real endpoint as active, with no false staleness', () => {
    const service = byName(graph.nodes, 'kc-web');
    if (service.kind !== 'Service') throw new Error('expected a service');

    const selection = graph.edges.filter((e) => e.kind === 'selection' && e.source === service.id);
    expect(selection.length).toBe(service.data.selectedPods);
    expect(selection.length).toBeGreaterThan(0);
    expect(selection.every((e) => !e.stale)).toBe(true);
    expect(service.data.readyEndpoints).toBe(selection.length);
  });

  it('gives the selector-less kubernetes Service no selection edges', () => {
    const service = byName(graph.nodes, 'kubernetes');
    if (service.kind !== 'Service') throw new Error('expected a service');
    expect(Object.keys(service.data.selector)).toHaveLength(0);
    expect(graph.edges.filter((e) => e.source === service.id)).toHaveLength(0);
    // it still has a real endpoint — the API server — which is not a pod
    expect(service.data.readyEndpoints).toBeGreaterThan(0);
  });

  it('never emits an edge whose endpoints are not both present', () => {
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const edge of graph.edges) {
      expect(ids.has(edge.source), `dangling source on ${edge.id}`).toBe(true);
      expect(ids.has(edge.target), `dangling target on ${edge.id}`).toBe(true);
    }
  });

  it('rebuilds the real cluster to a byte-identical graph', () => {
    expect(diffGraphs(buildGraph(live), buildGraph(live))).toEqual([]);
  });
});
