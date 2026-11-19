/**
 * Structural diff between two graphs.
 *
 * Pure, and keyed by uid throughout. Two things matter here:
 *
 *  1. **Ordering.** Cytoscape cannot hold an edge whose endpoints are absent, so
 *     adds go nodes-then-edges and removes go edges-then-nodes. Getting this
 *     backwards throws at runtime rather than failing a test.
 *
 *  2. **No spurious updates.** Every `update` op costs an incremental re-layout
 *     on the client. Comparison is therefore an order-independent deep equal,
 *     not `JSON.stringify` — two equal objects whose optional keys were assigned
 *     in a different order must not read as a change.
 */

import type { DeltaOp, Graph, GraphEdge, GraphNode } from '../protocol/types.js';

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
}

function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) map.set(item.id, item);
  return map;
}

export function diffGraphs(prev: Graph, next: Graph): DeltaOp[] {
  const prevNodes = byId(prev.nodes);
  const nextNodes = byId(next.nodes);
  const prevEdges = byId(prev.edges);
  const nextEdges = byId(next.edges);

  const addedNodes: GraphNode[] = [];
  const updatedNodes: GraphNode[] = [];
  const removedNodes: string[] = [];
  const addedEdges: GraphEdge[] = [];
  const updatedEdges: GraphEdge[] = [];
  const removedEdges: string[] = [];

  for (const [id, node] of nextNodes) {
    const before = prevNodes.get(id);
    if (!before) addedNodes.push(node);
    else if (!deepEqual(before, node)) updatedNodes.push(node);
  }
  for (const id of prevNodes.keys()) {
    if (!nextNodes.has(id)) removedNodes.push(id);
  }

  for (const [id, edge] of nextEdges) {
    const before = prevEdges.get(id);
    if (!before) addedEdges.push(edge);
    else if (!deepEqual(before, edge)) updatedEdges.push(edge);
  }
  for (const id of prevEdges.keys()) {
    if (!nextEdges.has(id)) removedEdges.push(id);
  }

  const ops: DeltaOp[] = [];
  for (const element of addedNodes) ops.push({ op: 'add', type: 'node', element });
  for (const element of addedEdges) ops.push({ op: 'add', type: 'edge', element });
  for (const element of updatedNodes) ops.push({ op: 'update', type: 'node', element });
  for (const element of updatedEdges) ops.push({ op: 'update', type: 'edge', element });
  for (const id of removedEdges) ops.push({ op: 'remove', type: 'edge', id });
  for (const id of removedNodes) ops.push({ op: 'remove', type: 'node', id });
  return ops;
}

export const EMPTY_GRAPH: Graph = { nodes: [], edges: [] };
