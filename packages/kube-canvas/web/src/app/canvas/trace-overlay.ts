/**
 * Trace rendering.
 *
 * Traces are ephemeral overlays and must never mutate graph state. They are
 * therefore rendered as temporary Cytoscape elements tagged `trace`, added and
 * removed here only, and never fed back into `GraphStore` — so a trace cannot
 * survive as a phantom node, and a delta can never collide with one.
 *
 * Hops animate in sequence along the path the request actually took.
 */

import type { Core, EdgeSingular } from 'cytoscape';

import type { Hop, Trace } from '@kube-canvas/protocol';

const HOP_DURATION = 420;
const TRACE_CLASS = 'trace-path';

export class TraceOverlay {
  private active = new Map<string, string[]>();
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly cy: Core) {}

  render(traces: readonly Trace[]): void {
    const seen = new Set(traces.map((t) => t.id));

    for (const [id, elementIds] of this.active) {
      if (seen.has(id)) continue;
      this.removeElements(elementIds);
      this.active.delete(id);
    }

    for (const trace of traces) {
      if (this.active.has(trace.id) && !trace.complete) continue;
      this.draw(trace);
    }
  }

  dispose(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const ids of this.active.values()) this.removeElements(ids);
    this.active.clear();
  }

  private draw(trace: Trace): void {
    const previous = this.active.get(trace.id);
    if (previous) this.removeElements(previous);

    const created: string[] = [];
    const steps = this.pathFor(trace);

    steps.forEach((step, index) => {
      const id = `trace:${trace.id}:${index}`;
      if (this.cy.getElementById(id).nonempty()) return;
      if (this.cy.getElementById(step.source).empty()) return;
      if (this.cy.getElementById(step.target).empty()) return;

      this.cy.add({
        group: 'edges',
        data: { id, source: step.source, target: step.target, label: step.label },
        classes: step.blocked ? `${TRACE_CLASS} trace-blocked` : TRACE_CLASS,
      });
      created.push(id);

      const edge = this.cy.getElementById(id) as EdgeSingular;
      edge.style('opacity', 0);
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (this.cy.getElementById(id).empty()) return;
        edge.animate({ style: { opacity: 0.9 } }, { duration: HOP_DURATION / 2 });
      }, index * HOP_DURATION);
      this.timers.add(timer);
    });

    this.active.set(trace.id, created);
  }

  /**
   * Turn hops into drawable segments. Only hops that name real graph elements
   * become edges — a dns hop that resolved nothing has nothing to draw between.
   */
  private pathFor(trace: Trace): { source: string; target: string; label: string; blocked: boolean }[] {
    const steps: { source: string; target: string; label: string; blocked: boolean }[] = [];
    let cursor = trace.sourcePodUid;

    for (const hop of trace.hops) {
      const next = anchorOf(hop);
      if (!next) {
        if (hop.kind === 'blocked' && cursor) {
          steps.push({ source: cursor, target: cursor, label: 'blocked', blocked: true });
        }
        continue;
      }
      if (cursor && cursor !== next) {
        steps.push({ source: cursor, target: next, label: labelOf(hop), blocked: false });
      }
      cursor = next;
    }
    return steps;
  }

  private removeElements(ids: readonly string[]): void {
    for (const id of ids) {
      const element = this.cy.getElementById(id);
      if (element.nonempty()) element.remove();
    }
  }
}

function anchorOf(hop: Hop): string | undefined {
  switch (hop.kind) {
    case 'dns':
      return hop.serviceUid;
    case 'vip':
      return hop.serviceUid;
    case 'select':
      return hop.podUid;
    case 'deliver':
      return hop.podUid;
    default:
      return undefined;
  }
}

function labelOf(hop: Hop): string {
  switch (hop.kind) {
    case 'dns':
      return hop.clusterIP ? `dns → ${hop.clusterIP}` : 'dns';
    case 'vip':
      return 'vip';
    case 'select':
      return `1 of ${hop.candidates}`;
    case 'deliver':
      return hop.status ? `${hop.status}` : hop.outcome;
    default:
      return '';
  }
}
