import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  viewChild,
} from '@angular/core';

import cytoscape, { type Core, type ElementDefinition, type NodeSingular } from 'cytoscape';
import dagre from 'cytoscape-dagre';

import type { DeltaOp, Graph, GraphEdge, GraphNode } from '@kube-canvas/protocol';
import { GraphStore } from '../core/graph.store';
import { SAFE_ZOOM, buildStylesheet, readTokens } from './cytoscape-style';
import { GEO, containerSize, slotOffset } from './geometry';
import { CanvasTooltip } from './tooltip';
import { TraceOverlay } from './trace-overlay';

cytoscape.use(dagre);

/** Motion tokens the layout has to agree with (section 07). */
const DUR_MOVE = 520;
const DUR_STATE = 200;
const DUR_RETRACT = 420;
/* Cytoscape accepts a cubic-bezier easing at runtime; its typings only list the
   named keywords, so the design's ease-arrive curve needs the cast. */
const EASE_ARRIVE = 'cubic-bezier(0.2, 0.7, 0.2, 1)' as unknown as cytoscape.Css.TransitionTimingFunction;

/** Padding around a fit, and the zoom below which labels stop being worth reading. */
const FIT_PADDING = 44;
/* Derived in cytoscape-style.ts from the smallest label and the size below
   which Cytoscape stops drawing one, so fit() cannot blank the diagram. */
const MIN_READABLE_ZOOM = SAFE_ZOOM;

const reducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

@Component({
  selector: 'kc-canvas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="canvas-host" #host></div>
    <div class="zoom" role="group" aria-label="zoom">
      <button (click)="zoomBy(1.3)" title="zoom in (+)">+</button>
      <button (click)="zoomBy(1 / 1.3)" title="zoom out (-)">&minus;</button>
      <button (click)="fit()" title="fit everything (0)">fit</button>
    </div>
  `,
  styles: [
    `
      :host { display: block; position: relative; height: 100%; width: 100%; }
      .canvas-host {
        position: absolute;
        inset: 0;
        background: var(--surface-canvas);
        background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px);
        background-size: 24px 24px;
      }
      .zoom {
        position: absolute; right: 14px; bottom: 14px; z-index: 15;
        display: flex; gap: 4px; padding: 3px;
        background: var(--surface-panel); border: 1px solid var(--line);
        border-radius: 7px; box-shadow: 0 4px 14px rgba(0,0,0,.35);
      }
      .zoom button {
        min-width: 28px; height: 26px; padding: 0 8px; border-radius: 4px;
        font-family: var(--mono); font-size: var(--type-3); color: var(--text-dim);
        transition: background 150ms linear, color 150ms linear;
      }
      .zoom button:hover { background: var(--surface-raised); color: var(--text); }

      /* The tooltip element is created imperatively by CanvasTooltip, so it
         carries no Angular scoping attribute — hence ::ng-deep. */
      :host ::ng-deep .kc-tooltip {
        position: absolute; z-index: 30; pointer-events: none;
        max-width: 340px; padding: 9px 11px;
        background: var(--surface-panel);
        border: 1px solid var(--line-strong); border-radius: 8px;
        box-shadow: 0 10px 30px rgba(0, 0, 0, .55);
      }
      :host ::ng-deep .kc-tt-head {
        display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;
        margin-bottom: 7px; padding-bottom: 7px;
        border-bottom: 1px solid var(--line-hairline);
      }
      :host ::ng-deep .kc-tt-kind {
        font-family: var(--mono); font-size: var(--type-1); letter-spacing: .14em;
        text-transform: uppercase; color: var(--text-ghost);
      }
      :host ::ng-deep .kc-tt-name {
        font-family: var(--mono); font-size: var(--type-3); color: var(--text); word-break: break-all;
      }
      :host ::ng-deep .kc-tt-sub { font-family: var(--mono); font-size: var(--type-2); color: var(--text-faint); }
      :host ::ng-deep .kc-tt-rows {
        margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 4px 10px;
      }
      :host ::ng-deep .kc-tt-rows dt {
        font-family: var(--mono); font-size: var(--type-2); color: var(--text-faint); white-space: nowrap;
      }
      :host ::ng-deep .kc-tt-rows dd {
        margin: 0; font-family: var(--mono); font-size: var(--type-3); line-height: var(--lh-3);
        color: var(--text-dim); word-break: break-word;
      }
      :host ::ng-deep .kc-tt-good { color: var(--state-running); }
      :host ::ng-deep .kc-tt-warn { color: var(--state-degraded); }
      :host ::ng-deep .kc-tt-bad  { color: var(--state-failed); }
      /* Edge explanations are prose, not identifiers. */
      :host ::ng-deep .kc-tt-rows dd { font-family: var(--sans); }
      :host ::ng-deep .kc-tt-name { font-family: var(--mono); }
    `,
  ],
})
export class CanvasComponent {
  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private readonly store = inject(GraphStore);
  private readonly destroyRef = inject(DestroyRef);

  private cy: Core | null = null;
  private overlay: TraceOverlay | null = null;
  private tooltip: CanvasTooltip | null = null;

  /** Containers whose pods need re-slotting on the next flush. */
  private dirtyContainers = new Set<string>();
  /** Set when the controller DAG changed and dagre must run again. */
  private controllersDirty = false;
  private flushHandle: number | null = null;

  constructor() {
    afterNextRender(() => this.mount());

    /* Selection and hover come from signals — they only restyle, never relayout. */
    effect(() => {
      const selection = this.store.selection();
      this.applySelection(selection?.id ?? null);
    });
    effect(() => {
      const traces = this.store.traces();
      this.overlay?.render(traces);
    });
    /* Hiding is a style change plus a re-slot of the nodes that held them. It is
       deliberately not a rebuild: the elements stay, so flipping it back is
       instant and no delta is lost while the band is off. */
    effect(() => {
      const show = this.store.showControlPlane();
      this.applyControlPlane(show);
    });
  }

  /* ------------------------------------------------------------------ mount */

  private mount(): void {
    const cy = cytoscape({
      container: this.host().nativeElement,
      style: buildStylesheet(readTokens()),
      /* Cytoscape's default is 1. At 0.2 a normal scroll gesture moved the zoom
         a fifth as far as anywhere else on the machine, which reads as the app
         being broken rather than as a preference. */
      wheelSensitivity: 1,
      /* Below ~0.35 the labels are unreadable anyway, so there is nothing to be
         gained by letting the view go there. */
      minZoom: 0.35,
      maxZoom: 3,
      boxSelectionEnabled: false,
      autoungrabify: false,
    });
    this.cy = cy;
    this.overlay = new TraceOverlay(cy);
    this.tooltip = new CanvasTooltip(cy, this.host().nativeElement, {
      node: (id) => this.store.node(id),
      edge: (id) => this.store.edges().find((e) => e.id === id),
      nameOf: (id) => {
        const node = this.store.node(id);
        return node ? `${node.kind.toLowerCase()}/${node.name}` : id.slice(0, 8);
      },
      now: () => Date.now(),
    });

    cy.on('tap', 'node', (event) => {
      const node = event.target as NodeSingular;
      this.store.select(node.id());
    });
    cy.on('tap', (event) => {
      if (event.target === cy) this.store.select(null);
    });
    cy.on('mouseover', 'node, edge', (event) => {
      this.highlight(event.target.id() as string);
    });
    cy.on('mouseout', 'node, edge', () => this.highlight(null));

    /* Feed Cytoscape directly rather than through an effect: the graph is
       imperative state and re-entering change detection per delta would fight
       the animation this whole design exists to produce. */
    const offSnapshot = this.store.onSnapshot((graph) => this.applySnapshot(graph));
    const offDelta = this.store.onDelta((ops) => this.applyDelta(ops));
    this.destroyRef.onDestroy(() => {
      offSnapshot();
      offDelta();
      this.overlay?.dispose();
      this.tooltip?.dispose();
      cy.destroy();
    });

    /* A canvas that mounts after the snapshot already landed still needs it. */
    const current = this.store.currentGraph();
    if (current.nodes.length) this.applySnapshot(current);

    /* Read-only view of what Cytoscape actually holds. The end-to-end test
       asserts against this rather than against the DOM, because the questions
       worth asking — "is the replacement under the same ReplicaSet" — are about
       the graph, not about pixels. Handy from devtools too. */
    (window as unknown as { __kcProbe?: () => unknown }).__kcProbe = () => ({
      nodes: cy.nodes().map((n) => ({
        id: n.id(),
        kind: n.data('kind') as string,
        name: n.data('name') as string,
        parent: n.data('parent') as string | undefined,
        classes: n.classes().join(' '),
        position: n.position(),
      })),
      edges: cy.edges().map((e) => ({
        id: e.id(),
        source: e.data('source') as string,
        target: e.data('target') as string,
        classes: e.classes().join(' '),
      })),
    });
    this.destroyRef.onDestroy(() => {
      delete (window as unknown as { __kcProbe?: unknown }).__kcProbe;
    });
  }

  /** Rebuild the stylesheet after a theme switch, without touching the graph. */
  restyle(): void {
    this.cy?.style(buildStylesheet(readTokens()) as never);
  }

  /**
   * Fit, but never below a legible zoom.
   *
   * `cy.fit()` on a small namespace happily lands at 0.4 and centres it, which is
   * how a graph of nine objects ended up rendered at about 7px of text. Fitting
   * and then clamping keeps the whole graph in view when it is big and keeps the
   * type readable when it is small.
   */
  fit(animate = true): void {
    const cy = this.cy;
    if (!cy || cy.elements().empty()) return;

    cy.fit(cy.elements(), FIT_PADDING);
    if (cy.zoom() < MIN_READABLE_ZOOM) {
      cy.zoom({ level: MIN_READABLE_ZOOM, renderedPosition: this.centreOfViewport() });
      cy.center(cy.elements());
    }
    if (animate) {
      /* Nudge so the clamp does not read as a jump cut. */
      const target = cy.zoom();
      cy.zoom(target * 0.94);
      cy.animate({ zoom: { level: target, renderedPosition: this.centreOfViewport() } }, { duration: 180 });
    }
  }

  zoomBy(factor: number): void {
    const cy = this.cy;
    if (!cy) return;
    cy.animate(
      { zoom: { level: cy.zoom() * factor, renderedPosition: this.centreOfViewport() } },
      { duration: 140 },
    );
  }

  private centreOfViewport(): { x: number; y: number } {
    const cy = this.cy;
    if (!cy) return { x: 0, y: 0 };
    return { x: cy.width() / 2, y: cy.height() / 2 };
  }

  /* --------------------------------------------------------------- snapshot */

  private applySnapshot(graph: Graph): void {
    const cy = this.cy;
    if (!cy) return;

    cy.batch(() => {
      cy.elements().remove();
      cy.add(graph.nodes.map((n) => toNodeDefinition(n)));
      cy.add(graph.edges.map((e) => toEdgeDefinition(e)).filter(Boolean) as ElementDefinition[]);
    });

    this.layoutAll();
    this.fit(false);
  }

  /* ------------------------------------------------------------------ delta */

  /**
   * Patch individual elements. Never a rebuild, never a full relayout — the
   * whole point of the delta protocol is that the picture *moves* rather than
   * blinking, and a rebuild throws away the positions the animation interpolates
   * from.
   */
  private applyDelta(ops: readonly DeltaOp[]): void {
    const cy = this.cy;
    if (!cy) return;

    const entering: string[] = [];
    const leavingEdges: string[] = [];
    const leavingNodes: string[] = [];

    cy.batch(() => {
      for (const op of ops) {
        if (op.op === 'remove') {
          /* Removals are only *recorded* here. An animation started inside
             cy.batch() never fires its complete callback, so the element would
             fade out and then stay on the canvas forever. They run below. */
          if (op.type === 'edge') leavingEdges.push(op.id);
          else leavingNodes.push(op.id);
          continue;
        }
        if (op.type === 'node') {
          const existing = cy.getElementById(op.element.id);
          if (existing.nonempty()) {
            this.updateNode(existing as NodeSingular, op.element);
          } else {
            cy.add(toNodeDefinition(op.element));
            entering.push(op.element.id);
            this.markDirty(op.element);
          }
          continue;
        }
        const existingEdge = cy.getElementById(op.element.id);
        if (existingEdge.nonempty()) {
          existingEdge.classes(edgeClasses(op.element).join(' '));
        } else {
          const definition = toEdgeDefinition(op.element);
          if (definition && this.endpointsPresent(op.element)) cy.add(definition);
        }
      }
    });

    /* Edges retract before their endpoints go, so the eye is pulled toward the
       controller that will react rather than to the hole left behind. */
    for (const id of leavingEdges) this.retract(id);
    for (const id of leavingNodes) this.dissolve(id);

    /* A new pod is born on its owner, then travels to its slot: cause before
       effect, exactly as the storyboard describes it. */
    for (const id of entering) this.placeAtOrigin(id);

    this.scheduleFlush();
  }

  private endpointsPresent(edge: GraphEdge): boolean {
    const cy = this.cy;
    if (!cy) return false;
    return cy.getElementById(edge.source).nonempty() && cy.getElementById(edge.target).nonempty();
  }

  private updateNode(node: NodeSingular, next: GraphNode): void {
    const previousParent = node.data('parent') as string | undefined;
    node.data(toNodeData(next));
    node.classes(nodeClasses(next).join(' '));

    if (previousParent !== next.parent) {
      /* A scheduling decision. Move it into the container and flash the border
         as the node accepts it. */
      node.move({ parent: next.parent ?? null });
      if (previousParent) this.markContainerDirty(previousParent);
      if (next.parent) {
        this.markContainerDirty(next.parent);
        this.flashAccepting(next.parent);
      }
    }
  }

  private markDirty(node: GraphNode): void {
    if (node.kind === 'Pod') {
      if (node.parent) this.markContainerDirty(node.parent);
      return;
    }
    if (node.kind === 'Node' || node.kind === 'Unscheduled') {
      this.markContainerDirty(node.id);
      this.controllersDirty = true;
      return;
    }
    this.controllersDirty = true;
  }

  private markContainerDirty(id: string): void {
    this.dirtyContainers.add(id);
  }

  /* ----------------------------------------------------------- removal FX */

  /**
   * Removal is driven by a timer, not by the animation's completion callback.
   * The graph has to converge on what the server says regardless of whether an
   * animation ran, was interrupted, or silently failed — a phantom element that
   * outlives its object is worse than a missing flourish.
   */
  private removeAfter(id: string, delay: number): void {
    window.setTimeout(() => {
      const cy = this.cy;
      if (!cy) return;
      const element = cy.getElementById(id);
      if (element.nonempty()) element.remove();
      this.scheduleFlush();
    }, delay);
  }

  /** Edges retract before their endpoints go, so the eye follows the cause. */
  private retract(id: string): void {
    const cy = this.cy;
    if (!cy) return;
    const edge = cy.getElementById(id);
    if (edge.empty()) return;

    if (reducedMotion()) {
      edge.remove();
      return;
    }
    edge.animate({ style: { opacity: 0, width: 0 } }, { duration: DUR_RETRACT, easing: 'ease-in-out' });
    this.removeAfter(id, DUR_RETRACT + 40);
  }

  private dissolve(id: string): void {
    const cy = this.cy;
    if (!cy) return;
    const node = cy.getElementById(id);
    if (node.empty()) return;

    const parent = node.data('parent') as string | undefined;
    if (parent) this.markContainerDirty(parent);
    if (node.hasClass('controller')) this.controllersDirty = true;

    if (reducedMotion()) {
      node.remove();
      this.scheduleFlush();
      return;
    }
    /* Shrink in place — sliding away would read as movement, not deletion. */
    node.animate(
      { style: { opacity: 0, width: 12, height: 12 } },
      { duration: DUR_STATE + 120, easing: 'ease-in' },
    );
    this.removeAfter(id, DUR_STATE + 160);
  }

  private flashAccepting(containerId: string): void {
    const cy = this.cy;
    if (!cy) return;
    const container = cy.getElementById(containerId);
    if (container.empty()) return;
    container.addClass('accepting');
    setTimeout(() => container.removeClass('accepting'), DUR_STATE);
  }

  /* --------------------------------------------------------------- layout */

  private scheduleFlush(): void {
    if (this.flushHandle !== null) return;
    this.flushHandle = window.requestAnimationFrame(() => {
      this.flushHandle = null;
      this.flushLayout();
    });
  }

  /**
   * Re-slot only the containers a delta touched, and re-run dagre only when the
   * controller DAG itself changed. Everything else keeps its position, which is
   * what keeps the movement legible.
   */
  private flushLayout(): void {
    const cy = this.cy;
    if (!cy) return;

    /* A control-plane pod that arrived while the band was off must not flash
       into view. Cheap: the selector is empty on managed clusters. */
    if (!this.store.showControlPlane()) cy.nodes('.control-plane').addClass('kc-hidden');

    const containers = [...this.dirtyContainers];
    this.dirtyContainers.clear();

    for (const id of containers) {
      const container = cy.getElementById(id);
      if (container.nonempty()) this.slotPods(container as NodeSingular, true);
    }

    if (this.controllersDirty) {
      this.controllersDirty = false;
      this.layoutContainers();
      this.layoutControllers(true);
      this.layoutServices(true);
    }
  }

  private layoutAll(): void {
    this.layoutContainers();
    const cy = this.cy;
    if (!cy) return;
    cy.nodes('.container').forEach((container) => this.slotPods(container, false));
    this.layoutControllers(false);
    this.layoutServices(false);
  }

  /**
   * Node containers sit in a row; the unscheduled bucket goes underneath.
   *
   * A compound parent has no position of its own — Cytoscape derives it from the
   * bounding box of its children. So placing a container means working backwards
   * from where its box should land to where its first pod has to go, otherwise
   * containers holding different numbers of pods drift out of line with each
   * other and eventually overlap.
   */
  private layoutContainers(): void {
    const cy = this.cy;
    if (!cy) return;

    const containers = cy.nodes('.container.kind-Node').sort((a, b) =>
      (a.data('name') as string).localeCompare(b.data('name') as string),
    );

    let left = 0;
    let tallest: number = GEO.nodeMinH;

    containers.forEach((container) => {
      const count = container.children().length;
      const { width, height } = containerSize(count);
      const columns = Math.max(1, Math.min(GEO.cols, count));
      const rows = Math.max(1, Math.ceil(count / GEO.cols));
      const spanX = (columns - 1) * GEO.pitch;
      const spanY = (rows - 1) * GEO.row;

      /* Centre the children inside the box we want, then place the box. */
      container.scratch('_kcOrigin', {
        x: left + width / 2 - spanX / 2,
        y: GEO.nodeBandY + height / 2 - spanY / 2,
        centre: { x: left + width / 2, y: GEO.nodeBandY + height / 2 },
      });

      left += width + GEO.nodeGapX;
      tallest = Math.max(tallest, height);
    });

    cy.nodes('.container.unscheduled').forEach((container) => {
      const count = container.children().length;
      const { width, height } = containerSize(count);
      const columns = Math.max(1, Math.min(GEO.cols, count));
      const spanX = (columns - 1) * GEO.pitch;
      const y = GEO.nodeBandY + tallest / 2 + GEO.unscheduledGapY + height / 2;
      container.scratch('_kcOrigin', {
        x: width / 2 - spanX / 2,
        y,
        centre: { x: width / 2, y },
      });
    });
  }

  /**
   * Place a container's pods on the slot grid. Compound parents in Cytoscape are
   * positioned by their children, so placing the children *is* placing the box.
   */
  private slotPods(container: NodeSingular, animate: boolean): void {
    const scratch = container.scratch('_kcOrigin') as
      | { x: number; y: number; centre: { x: number; y: number } }
      | undefined;
    const origin = scratch ?? {
      x: container.position('x'),
      y: container.position('y'),
      centre: { x: container.position('x'), y: container.position('y') },
    };

    /* `:visible` matters: a hidden control-plane pod must not hold a slot open
       and leave a gap in the grid. */
    const pods = container.children(':visible').sort((a, b) =>
      (a.data('name') as string).localeCompare(b.data('name') as string),
    );

    /* An empty container has no children to derive a position from, so it is
       positioned directly and styled to its minimum size. */
    if (pods.empty()) {
      container.position(origin.centre);
      return;
    }

    pods.forEach((pod, index) => {
      const { dx, dy } = slotOffset(index);
      const target = { x: origin.x + dx, y: origin.y + dy };

      if (!animate || reducedMotion() || pod.hasClass('entering')) {
        pod.position(target);
        return;
      }
      /* One uninterrupted translate, decelerating on arrival. */
      pod.stop();
      pod.animate({ position: target }, { duration: DUR_MOVE, easing: EASE_ARRIVE });
    });
  }

  private applyControlPlane(show: boolean): void {
    const cy = this.cy;
    if (!cy) return;
    const pods = cy.nodes('.control-plane');
    if (pods.empty()) return;

    cy.batch(() => {
      if (show) pods.removeClass('kc-hidden');
      else pods.addClass('kc-hidden');
    });
    cy.nodes('.container').forEach((container) => this.slotPods(container, true));
  }

  /** dagre over the ownership DAG only — the part that genuinely is a DAG. */
  private layoutControllers(animate: boolean): void {
    const cy = this.cy;
    if (!cy) return;

    const controllers = cy.nodes('.controller');
    if (controllers.empty()) return;

    const ownership = cy.edges('.ownership').filter((edge) => {
      const source = edge.source();
      const target = edge.target();
      return source.hasClass('controller') && target.hasClass('controller');
    });

    const layout = controllers.union(ownership).layout({
      name: 'dagre',
      rankDir: 'TB',
      nodeSep: 40,
      rankSep: 44,
      fit: false,
      animate: animate && !reducedMotion(),
      animationDuration: DUR_MOVE,
      animationEasing: EASE_ARRIVE,
      /* Keep the band above the node containers rather than letting dagre
         choose an origin that drifts every time a controller appears. */
      boundingBox: { x1: 0, y1: GEO.controllerBandY, w: 1200, h: 200 },
    } as never);
    layout.run();
  }

  /** Services pin to the right of the node band, stacked. */
  private layoutServices(animate: boolean): void {
    const cy = this.cy;
    if (!cy) return;

    const services = cy.nodes('.service').sort((a, b) =>
      (a.data('name') as string).localeCompare(b.data('name') as string),
    );
    if (services.empty()) return;

    const containers = cy.nodes('.container');
    const right = containers.nonempty()
      ? Math.max(...containers.map((c) => c.position('x') + c.outerWidth() / 2))
      : 900;
    const x = right + GEO.serviceInset;

    services.forEach((service, index) => {
      const target = { x, y: GEO.nodeBandY + index * GEO.serviceGapY };
      if (!animate || reducedMotion()) service.position(target);
      else service.animate({ position: target }, { duration: DUR_MOVE, easing: EASE_ARRIVE });
    });
  }

  /**
   * Put a newly created element where it was created *from* before it moves to
   * its slot, so growth reads as descent from the controller rather than a fade
   * in from nowhere.
   */
  private placeAtOrigin(id: string): void {
    const cy = this.cy;
    if (!cy) return;
    const node = cy.getElementById(id);
    if (node.empty()) return;

    const owner = cy.edges(`edge.ownership[target = "${id}"]`).sources().first();
    if (owner.nonempty()) {
      node.position({ ...owner.position() });
    }

    node.style('opacity', 0);
    node.removeClass('entering');
    if (reducedMotion()) {
      node.animate({ style: { opacity: 1 } }, { duration: DUR_STATE });
      return;
    }
    node.animate({ style: { opacity: 1 } }, { duration: DUR_STATE, easing: 'ease-out' });
  }

  /* ------------------------------------------------------------ highlight */

  private highlight(id: string | null): void {
    const cy = this.cy;
    if (!cy) return;

    cy.batch(() => {
      cy.elements().removeClass('dimmed hot');
      if (!id) return;

      const element = cy.getElementById(id);
      if (element.empty()) return;

      /* One hop out: the element, whatever it directly touches, and the
         containers those sit in. Never transitive — a hovered Deployment
         lighting up the whole namespace would say nothing at all. */
      const neighbourhood = element.closedNeighborhood();
      const related = neighbourhood.union(neighbourhood.ancestors()).union(element.ancestors());

      cy.elements().difference(related).addClass('dimmed');
      if (element.isEdge()) element.addClass('hot');
    });
  }

  private applySelection(id: string | null): void {
    const cy = this.cy;
    if (!cy) return;
    cy.batch(() => {
      cy.elements().unselect();
      if (!id) return;
      const element = cy.getElementById(id);
      if (element.nonempty()) element.select();
    });
  }

  /** Centre the viewport on an element — the drawer breadcrumbs call this. */
  centerOn(id: string): void {
    const cy = this.cy;
    if (!cy) return;
    const element = cy.getElementById(id);
    if (element.empty()) return;
    cy.animate({ center: { eles: element }, duration: 300, easing: 'ease-out' });
  }
}

/* ------------------------------------------------------------- conversions */

function podGlyph(phase: string): string {
  switch (phase) {
    case 'Running': return '●';
    case 'NotReady': return '◐';
    case 'Pending': return '○';
    case 'Succeeded': return '✓';
    case 'Failed': return '✕';
    case 'Terminating': return '◌';
    default: return '·';
  }
}

export function nodeLabel(node: GraphNode): string {
  switch (node.kind) {
    case 'Pod': {
      /* The full name, not just the trailing segment. It renders below the box
         now, so there is room for it, and "bn5jq" on its own tells you nothing
         about which workload the pod belongs to. */
      const badge = node.data.restarts > 0 ? ` ↻${node.data.restarts}` : '';
      /* "etcd" reads better than "etcd-cka-cluster3-control-plane", and the node
         it sits in already tells you which machine that is. */
      /* Every control-plane component is prefixed "kube-", so the prefix
         distinguishes nothing and costs five characters of a label that has to
         fit in a slot. The drawer and tooltip still show the full name. */
      const shown = node.data.component?.replace(/^kube-/, '') ?? node.name;
      return `${podGlyph(node.data.phase)} ${shown}${badge}`;
    }
    case 'Node':
      return `${node.name}   ${node.data.ready ? '' : 'NotReady'}`.trimEnd();
    case 'Unscheduled':
      return 'unscheduled · no node assigned yet';
    case 'HorizontalPodAutoscaler': {
      const d = node.data;
      /* "?" rather than a number when the HPA cannot compute one at all —
         showing status.desiredReplicas there would read as "wants zero". */
      const wants = d.scalingActive ? String(d.desiredReplicas) : '?';
      return `HPA  ${d.currentReplicas}→${wants}
${node.name}
${
        d.targetResolved ? `${d.targetKind.toLowerCase()}/${d.targetName}` : 'target not found'
      }`;
    }
    case 'Service': {
      const d = node.data;
      const endpoints = Object.keys(d.selector).length === 0
        ? 'no selector'
        : `${d.readyEndpoints}/${d.selectedPods} endpoints`;
      return `SERVICE\n${node.name}\n${endpoints}`;
    }
    default: {
      const d = node.data;
      return `${node.kind.toUpperCase()}  ${d.ready}/${d.desired}\n${node.name}`;
    }
  }
}

function nodeClasses(node: GraphNode): string[] {
  const classes: string[] = [`kind-${node.kind}`];
  switch (node.kind) {
    case 'Pod':
      classes.push('pod', `phase-${node.data.phase}`);
      if (node.data.controlPlane) classes.push('control-plane');
      if (node.data.phase === 'Terminating') classes.push('terminating');
      if (node.data.restarts >= 3) classes.push('restarts-high');
      else if (node.data.restarts > 0) classes.push('restarts-warn');
      if (!node.data.ready) classes.push('not-ready');
      break;
    case 'Node':
      classes.push('container');
      if (!node.data.ready) classes.push('not-ready');
      break;
    case 'Unscheduled':
      classes.push('container', 'unscheduled');
      break;
    case 'Service':
      classes.push('service');
      if (node.data.readyEndpoints < node.data.selectedPods) classes.push('short');
      break;
    case 'HorizontalPodAutoscaler':
      classes.push('autoscaler');
      if (!node.data.targetResolved || !node.data.scalingActive) classes.push('degraded');
      break;
    default:
      classes.push('controller');
      if (node.data.ready < node.data.desired) classes.push('degraded');
      break;
  }
  return classes;
}

function edgeClasses(edge: GraphEdge): string[] {
  if (edge.kind === 'ownership') return ['ownership'];
  if (edge.kind === 'reference') return ['reference'];
  return edge.stale ? ['selection', 'selection-stale'] : ['selection'];
}

function toNodeData(node: GraphNode): Record<string, unknown> {
  return {
    id: node.id,
    parent: node.parent,
    kind: node.kind,
    name: node.name,
    label: nodeLabel(node),
  };
}

function toNodeDefinition(node: GraphNode): ElementDefinition {
  return {
    group: 'nodes',
    data: toNodeData(node),
    classes: nodeClasses(node).join(' '),
  };
}

function toEdgeDefinition(edge: GraphEdge): ElementDefinition {
  return {
    group: 'edges',
    data: { id: edge.id, source: edge.source, target: edge.target },
    classes: edgeClasses(edge).join(' '),
  };
}
