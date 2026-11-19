import { computed, effect, inject, Injectable, signal, type Signal } from '@angular/core';

import type {
  Capabilities,
  ConnectionReason,
  DeltaOp,
  Graph,
  GraphEdge,
  GraphNode,
  ServerMessage,
  Trace,
} from '@kube-canvas/protocol';
import { SocketService } from './socket.service';

export type Selection =
  | { kind: 'node'; id: string }
  | null;

/**
 * All cluster state, as signals.
 *
 * Angular views read the signals. Cytoscape does not — it subscribes to
 * `onSnapshot`/`onDelta` and mutates itself, because rebuilding a graph from a
 * signal on every change is exactly the full-redraw the design forbids. The
 * store is the single source of truth either way; only the delivery differs.
 */
@Injectable({ providedIn: 'root' })
export class GraphStore {
  private readonly socket = inject(SocketService);

  private readonly nodeMap = signal<ReadonlyMap<string, GraphNode>>(new Map());
  private readonly edgeMap = signal<ReadonlyMap<string, GraphEdge>>(new Map());

  readonly capabilities = signal<Capabilities | null>(null);
  readonly connected = signal(false);
  readonly connectionReason = signal<ConnectionReason>('unknown');
  readonly connectionDetail = signal<string | undefined>(undefined);

  /**
   * Whether the control-plane band is drawn. Defaults on — the control plane is
   * the part of the cluster you cannot `kubectl apply` back if you break it.
   */
  readonly showControlPlane = signal(true);

  readonly selection = signal<Selection>(null);
  readonly hovered = signal<string | null>(null);
  readonly traces = signal<readonly Trace[]>([]);

  readonly nodes = computed(() => [...this.nodeMap().values()]);
  readonly edges = computed(() => [...this.edgeMap().values()]);
  readonly podCount = computed(() => this.nodes().filter((n) => n.kind === 'Pod').length);

  readonly selectedNode = computed<GraphNode | null>(() => {
    const selection = this.selection();
    if (!selection) return null;
    return this.nodeMap().get(selection.id) ?? null;
  });

  /** True once a snapshot has arrived, so the UI can tell "empty" from "not yet". */
  readonly loaded = signal(false);

  readonly isEmpty = computed(
    () => this.loaded() && this.nodes().every((n) => n.kind === 'Node' || (n.kind === 'Pod' && n.data.controlPlane)),
  );

  readonly controlPlanePods = computed(
    () => this.nodes().filter((n) => n.kind === 'Pod' && n.data.controlPlane).length,
  );

  /**
   * A managed cluster runs its control plane on hardware you cannot see, so the
   * informer legitimately returns nothing. That is different from being denied
   * it, and different again from not having looked yet — say which.
   */
  readonly controlPlaneState = computed<'visible' | 'managed' | 'denied' | 'pending'>(() => {
    if (this.controlPlanePods() > 0) return 'visible';
    const status = this.capabilities()?.resources['ControlPlane'];
    if (status === 'denied') return 'denied';
    if (!this.loaded() || status === 'pending') return 'pending';
    return 'managed';
  });

  /**
   * The API server answers, but not one watched resource is readable. Neither
   * "watching" nor "disconnected" describes that, and showing green over an
   * empty canvas is the most misleading thing this bar could do.
   */
  readonly nothingReadable = computed(() => {
    const caps = this.capabilities();
    if (!caps) return false;
    const statuses = Object.values(caps.resources);
    return statuses.length > 0 && statuses.every((s) => s === 'denied' || s === 'unavailable');
  });

  readonly deniedKinds = computed(() => {
    const caps = this.capabilities();
    if (!caps) return [] as string[];
    return Object.entries(caps.resources)
      .filter(([, status]) => status === 'denied')
      .map(([kind]) => kind);
  });

  private readonly snapshotListeners = new Set<(graph: Graph) => void>();
  private readonly deltaListeners = new Set<(ops: readonly DeltaOp[]) => void>();

  constructor() {
    this.socket.on((message) => this.apply(message));

    /* A reconnect means the server rebuilt from scratch; the next snapshot is
       authoritative and the canvas is told to start over. */
    effect(() => {
      this.socket.connectionGeneration();
    });
  }

  onSnapshot(listener: (graph: Graph) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  onDelta(listener: (ops: readonly DeltaOp[]) => void): () => void {
    this.deltaListeners.add(listener);
    return () => this.deltaListeners.delete(listener);
  }

  /** Current graph, for a canvas that mounts after the snapshot already arrived. */
  currentGraph(): Graph {
    return { nodes: this.nodes(), edges: this.edges() };
  }

  node(id: string): GraphNode | undefined {
    return this.nodeMap().get(id);
  }

  select(id: string | null): void {
    this.selection.set(id ? { kind: 'node', id } : null);
  }

  /* -------------------------------------------------------------- ingestion */

  private apply(message: ServerMessage): void {
    switch (message.type) {
      case 'snapshot': {
        const nodes = new Map(message.graph.nodes.map((n) => [n.id, n]));
        const edges = new Map(message.graph.edges.map((e) => [e.id, e]));
        this.nodeMap.set(nodes);
        this.edgeMap.set(edges);
        this.capabilities.set(message.capabilities);
        this.loaded.set(true);
        for (const listener of this.snapshotListeners) listener(message.graph);
        break;
      }
      case 'delta': {
        this.applyOps(message.ops);
        for (const listener of this.deltaListeners) listener(message.ops);
        break;
      }
      case 'status':
        this.connected.set(message.connected);
        this.connectionReason.set(message.reason);
        this.connectionDetail.set(message.detail);
        break;
      case 'capabilities':
        this.capabilities.set(message.capabilities);
        break;
      case 'trace':
        this.acceptTrace(message.trace);
        break;
      default:
        break;
    }
  }

  private applyOps(ops: readonly DeltaOp[]): void {
    const nodes = new Map(this.nodeMap());
    const edges = new Map(this.edgeMap());

    for (const op of ops) {
      if (op.op === 'remove') {
        if (op.type === 'node') {
          nodes.delete(op.id);
          if (this.selection()?.id === op.id) this.selection.set(null);
        } else {
          edges.delete(op.id);
        }
        continue;
      }
      if (op.type === 'node') nodes.set(op.element.id, op.element);
      else edges.set(op.element.id, op.element);
    }

    this.nodeMap.set(nodes);
    this.edgeMap.set(edges);
  }

  /**
   * Traces are overlays. They live here, never in `nodeMap`/`edgeMap`, so no
   * trace can ever mutate graph state or survive as a phantom element.
   */
  private acceptTrace(trace: Trace): void {
    this.traces.update((current) => {
      const next = current.filter((t) => t.id !== trace.id);
      next.push(trace);
      return next.slice(-6);
    });

    if (trace.complete) {
      setTimeout(() => {
        this.traces.update((current) => current.filter((t) => t.id !== trace.id));
      }, 6000);
    }
  }
}

export function displayName(node: GraphNode | undefined): string {
  if (!node) return 'unknown';
  return `${node.kind.toLowerCase()}/${node.name}`;
}

export type { Graph, GraphEdge, GraphNode, Trace, Capabilities } from '@kube-canvas/protocol';

/** Convenience for templates that need the store's signal types. */
export type StoreSignal<T> = Signal<T>;
