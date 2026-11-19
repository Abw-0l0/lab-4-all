/**
 * The event bus: informer churn in, coalesced graph frames out.
 *
 * A cascade delete of a Deployment produces one informer event per pod, per
 * ReplicaSet, per EndpointSlice revision — dozens within a few milliseconds.
 * Forwarding each one separately would make the client run dozens of layouts and
 * animate the teardown as a stutter instead of a cascade. So events only mark
 * the graph dirty; a 50ms quiet window (with a 250ms ceiling, so a continuous
 * stream still flushes) rebuilds once and emits a single frame.
 *
 * Rebuilding the whole graph per frame is O(pods × services) and comfortably
 * fast at v1 scale. `ClusterSnapshot` is the seam to swap in an incremental
 * rebuild if that ever stops being true.
 */

import { buildGraph } from './graph/build.js';
import { diffGraphs, EMPTY_GRAPH } from './graph/diff.js';
import type { InformerManager } from './k8s/informers.js';
import type {
  ClusterCapabilities,
  ConnectionReason,
  DeltaOp,
  Graph,
} from './protocol/types.js';

export interface Frame {
  ops: readonly DeltaOp[];
  graph: Graph;
  /** How many informer events were folded into this frame. */
  coalesced: number;
  /** Milliseconds from the first event in this window to the flush. */
  windowMs: number;
  buildMs: number;
}

export interface ConnectionState {
  connected: boolean;
  reason: ConnectionReason;
  detail?: string;
}

type FrameListener = (frame: Frame) => void;
type StatusListener = (state: ConnectionState) => void;
type CapabilitiesListener = (capabilities: ClusterCapabilities) => void;

export interface GraphBusOptions {
  /** Quiet period before a flush. */
  windowMs?: number;
  /** Hard ceiling from the first dirty event, so churn cannot starve the flush. */
  maxWaitMs?: number;
}

export class GraphBus {
  private graph: Graph = EMPTY_GRAPH;
  private timer: NodeJS.Timeout | null = null;
  private firstDirtyAt = 0;
  private pending = 0;
  /**
   * Informers start firing before `prime()` runs, and their debounce timer can
   * win the race. Flushing then would emit the initial cluster as a frame *and*
   * again as the snapshot. Nothing is delivered until prime has drawn the line.
   */
  private primed = false;

  private readonly frameListeners = new Set<FrameListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly capabilityListeners = new Set<CapabilitiesListener>();

  private readonly windowMs: number;
  private readonly maxWaitMs: number;

  private connection: ConnectionState = { connected: false, reason: 'unknown' };

  constructor(
    private readonly manager: InformerManager,
    options: GraphBusOptions = {},
  ) {
    this.windowMs = options.windowMs ?? 50;
    this.maxWaitMs = options.maxWaitMs ?? 250;
  }

  /* ------------------------------------------------------------ subscribe */

  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onCapabilities(listener: CapabilitiesListener): () => void {
    this.capabilityListeners.add(listener);
    return () => this.capabilityListeners.delete(listener);
  }

  /* ---------------------------------------------------------------- state */

  currentGraph(): Graph {
    return this.graph;
  }

  currentStatus(): ConnectionState {
    return this.connection;
  }

  capabilities(): ClusterCapabilities {
    return this.manager.capabilities();
  }

  /* --------------------------------------------------------------- inputs */

  markDirty(): void {
    this.pending += 1;
    const now = Date.now();
    if (!this.firstDirtyAt) this.firstDirtyAt = now;

    if (this.timer) clearTimeout(this.timer);
    const elapsed = now - this.firstDirtyAt;
    const wait = Math.max(0, Math.min(this.windowMs, this.maxWaitMs - elapsed));
    this.timer = setTimeout(() => this.flush(), wait);
  }

  setStatus(connected: boolean, reason: ConnectionReason, detail?: string): void {
    const next: ConnectionState = detail === undefined
      ? { connected, reason }
      : { connected, reason, detail };
    if (
      this.connection.connected === next.connected &&
      this.connection.reason === next.reason
    ) {
      return;
    }
    this.connection = next;
    for (const listener of this.statusListeners) listener(next);
  }

  emitCapabilities(): void {
    const capabilities = this.manager.capabilities();
    for (const listener of this.capabilityListeners) listener(capabilities);
  }

  /** Rebuild now and emit a frame if anything actually changed. */
  flush(): Frame | null {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    /* Pre-prime churn is discarded rather than emitted: prime() rebuilds from
       the same caches a moment later and captures all of it. */
    if (!this.primed) {
      this.firstDirtyAt = 0;
      this.pending = 0;
      return null;
    }

    const windowMs = this.firstDirtyAt ? Date.now() - this.firstDirtyAt : 0;
    const coalesced = this.pending;
    this.firstDirtyAt = 0;
    this.pending = 0;

    const startedAt = Date.now();
    const next = buildGraph(this.manager.snapshot());
    const ops = diffGraphs(this.graph, next);
    const buildMs = Date.now() - startedAt;
    this.graph = next;

    if (ops.length === 0) return null;

    const frame: Frame = { ops, graph: next, coalesced, windowMs, buildMs };
    for (const listener of this.frameListeners) listener(frame);
    return frame;
  }

  /** Build the first graph without emitting a frame, and open the gate. */
  prime(): Graph {
    this.graph = buildGraph(this.manager.snapshot());
    this.primed = true;
    return this.graph;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.frameListeners.clear();
    this.statusListeners.clear();
    this.capabilityListeners.clear();
  }
}
