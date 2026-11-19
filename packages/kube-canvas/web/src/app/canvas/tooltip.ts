/**
 * Hover tooltips for the canvas.
 *
 * Cytoscape draws to a canvas, so there is nothing to attach a `title` to and no
 * DOM node per element. This positions a plain HTML panel from
 * `renderedPosition()` and keeps it in step with pan and zoom.
 *
 * What it shows is deliberately more than the label: the label answers "which
 * one is this", the tooltip answers "what state is it in and why" — without
 * making you click through to the drawer.
 */

import type { Core, EdgeSingular, NodeSingular } from 'cytoscape';

import type { GraphEdge, GraphNode } from '@kube-canvas/protocol';

export interface TooltipLookup {
  node(id: string): GraphNode | undefined;
  edge(id: string): GraphEdge | undefined;
  /** Human label for an element id, used to name an edge's two ends. */
  nameOf(id: string): string;
  /** Seconds since epoch-ish clock, for ages. */
  now(): number;
}

interface Row {
  key: string;
  value: string;
  tone?: 'warn' | 'bad' | 'good';
}

export class CanvasTooltip {
  private readonly el: HTMLDivElement;
  private visible = false;

  constructor(
    private readonly cy: Core,
    private readonly host: HTMLElement,
    private readonly lookup: TooltipLookup,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'kc-tooltip';
    this.el.setAttribute('role', 'tooltip');
    this.el.style.display = 'none';
    host.append(this.el);

    cy.on('mouseover', 'node, edge', this.onOver);
    cy.on('mouseout', 'node, edge', this.onOut);
    /* Following the element through a pan would be busywork; hiding is honest
       and avoids a tooltip pointing at nothing. */
    cy.on('pan zoom drag', this.onOut);
  }

  dispose(): void {
    this.cy.off('mouseover', 'node, edge', this.onOver);
    this.cy.off('mouseout', 'node, edge', this.onOut);
    this.cy.off('pan zoom drag', this.onOut);
    this.el.remove();
  }

  private readonly onOut = (): void => {
    if (!this.visible) return;
    this.visible = false;
    this.el.style.display = 'none';
  };

  private readonly onOver = (event: { target: NodeSingular | EdgeSingular }): void => {
    const target = event.target;
    const content = target.isNode()
      ? this.renderNode(target.id())
      : this.renderEdge(target.id());
    if (!content) return;

    this.el.innerHTML = content;
    this.el.style.display = 'block';
    this.visible = true;

    const point = target.isNode()
      ? (target as NodeSingular).renderedPosition()
      : (target as EdgeSingular).renderedMidpoint();
    this.place(point.x, point.y);
  };

  /** Keep the panel inside the canvas rather than letting it clip off an edge. */
  private place(x: number, y: number): void {
    const box = this.host.getBoundingClientRect();
    const size = this.el.getBoundingClientRect();
    const margin = 12;

    let left = x + 16;
    let top = y + 16;
    if (left + size.width + margin > box.width) left = x - size.width - 16;
    if (top + size.height + margin > box.height) top = y - size.height - 16;

    this.el.style.left = `${Math.max(margin, left)}px`;
    this.el.style.top = `${Math.max(margin, top)}px`;
  }

  /* ------------------------------------------------------------------ nodes */

  private renderNode(id: string): string | null {
    const node = this.lookup.node(id);
    if (!node) return null;

    const rows: Row[] = [];
    let subtitle = '';

    switch (node.kind) {
      case 'Pod': {
        const d = node.data;
        const reported = d.phase === 'NotReady' ? 'Running' : d.phase;
        subtitle = d.controlPlane ? 'control plane' : (node.namespace ?? '');
        if (d.component) rows.push({ key: 'component', value: d.component });
        rows.push(
          { key: 'status', value: `${reported} · ${d.readyContainers}/${d.totalContainers} ready`, tone: d.ready ? 'good' : 'warn' },
          { key: 'restarts', value: String(d.restarts), tone: d.restarts >= 3 ? 'bad' : d.restarts > 0 ? 'warn' : undefined },
          { key: 'node', value: d.nodeName ?? 'not scheduled yet' },
          { key: 'pod IP', value: d.podIP ?? '—' },
          { key: 'image', value: d.image ?? '—' },
          { key: 'age', value: age(d.createdAt, this.lookup.now()) },
        );
        if (d.danglingOwner) {
          rows.push({ key: 'owner', value: `${d.danglingOwner.kind}/${d.danglingOwner.name} (not watched)`, tone: 'warn' });
        }
        break;
      }
      case 'Node': {
        const d = node.data;
        subtitle = d.roles.join(', ');
        rows.push(
          { key: 'status', value: d.ready ? 'Ready' : 'NotReady', tone: d.ready ? 'good' : 'bad' },
          { key: 'kubelet', value: d.kubeletVersion ?? '—' },
          { key: 'internal IP', value: d.internalIP ?? '—' },
          { key: 'os', value: d.osImage ?? '—' },
          { key: 'capacity', value: resources(d.capacity) },
          { key: 'allocatable', value: resources(d.allocatable) },
        );
        if (d.unschedulable) rows.push({ key: 'scheduling', value: 'cordoned', tone: 'warn' });
        break;
      }
      case 'Service': {
        const d = node.data;
        const hasSelector = Object.keys(d.selector).length > 0;
        subtitle = node.namespace ?? '';
        rows.push(
          { key: 'type', value: d.type },
          { key: 'cluster IP', value: d.clusterIP ?? (d.headless ? 'None (headless)' : '—') },
          { key: 'ports', value: d.ports.map((p) => `${p.port}/${p.protocol} → ${p.targetPort ?? p.port}`).join(', ') || '—' },
          { key: 'selector', value: hasSelector ? pairs(d.selector) : 'none — selects nothing' },
          {
            key: 'endpoints',
            value: hasSelector ? `${d.readyEndpoints} ready of ${d.selectedPods} selected` : String(d.readyEndpoints),
            tone: hasSelector && d.readyEndpoints < d.selectedPods ? 'bad' : undefined,
          },
        );
        break;
      }
      case 'HorizontalPodAutoscaler': {
        const d = node.data;
        subtitle = node.namespace ?? '';
        rows.push(
          { key: 'target', value: `${d.targetKind.toLowerCase()}/${d.targetName}`, tone: d.targetResolved ? undefined : 'bad' },
          ...(d.targetResolved ? [] : [{ key: 'warning', value: 'that target is not in this namespace', tone: 'bad' as const }]),
          { key: 'replicas', value: `${d.currentReplicas} now` },
          {
            key: 'wants',
            value: d.scalingActive ? String(d.desiredReplicas) : 'unknown — it cannot compute one',
            tone: d.scalingActive ? undefined : 'warn',
          },
          { key: 'bounds', value: `${d.minReplicas ?? 1} – ${d.maxReplicas}` },
          ...(d.scalingActive
            ? []
            : [{ key: 'why', value: d.scalingMessage ?? d.scalingReason ?? 'not scaling', tone: 'warn' as const }]),
        );
        break;
      }
      case 'Unscheduled':
        subtitle = 'holding area';
        rows.push({
          key: 'waiting',
          value: `${node.data.count} pod(s) with no node assigned`,
          tone: 'warn',
        });
        break;
      default: {
        const d = node.data;
        subtitle = node.namespace ?? '';
        rows.push(
          node.kind === 'CronJob'
            ? { key: 'schedule', value: d.schedule || '—' }
            : node.kind === 'Job'
              ? { key: 'succeeded', value: `${d.succeeded ?? 0} of ${d.desired}`, tone: (d.succeeded ?? 0) >= d.desired ? 'good' : 'warn' }
              : { key: 'ready', value: `${d.ready} of ${d.desired}`, tone: d.ready < d.desired ? 'warn' : 'good' },
          ...(node.kind === 'CronJob' && d.suspended
            ? [{ key: 'state', value: 'suspended', tone: 'warn' as const }]
            : []),
          { key: 'images', value: d.images.join(', ') || '—' },
          { key: 'selector', value: pairs(d.selector) || 'none' },
          { key: 'age', value: age(d.createdAt, this.lookup.now()) },
        );
        if (d.danglingOwner) {
          rows.push({ key: 'owner', value: `${d.danglingOwner.kind}/${d.danglingOwner.name} (not watched)`, tone: 'warn' });
        }
        break;
      }
    }

    return this.panel(node.kind, node.name, subtitle, rows);
  }

  /* ------------------------------------------------------------------ edges */

  private renderEdge(id: string): string | null {
    const edge = this.lookup.edge(id);
    if (!edge) return null;

    const from = this.lookup.nameOf(edge.source);
    const to = this.lookup.nameOf(edge.target);

    /* Say what the relationship *means*, not just its name. The difference
       between "owns" and "selects" is the difference between deleting the owner
       killing the pod and deleting the Service killing nothing. */
    let title: string;
    let explanation: string;
    let tone: Row['tone'];

    if (edge.kind === 'ownership') {
      title = 'owns';
      explanation = 'Created by, and deleted with, the owner. This is an ownerReference.';
    } else if (edge.stale) {
      title = 'selects · not an endpoint';
      tone = 'bad';
      explanation =
        edge.staleReason === 'notReady'
          ? 'The label selector matches, and the EndpointSlice lists this pod as not ready, so the Service will not send it traffic.'
          : 'The label selector matches, but no EndpointSlice lists this pod at all, so the Service will not send it traffic.';
    } else if (edge.kind === 'reference') {
      title = 'scales';
      explanation =
        'An autoscaler pointing at this workload by kind and name. It owns nothing — delete the autoscaler and the workload stays exactly as it is.';
    } else {
      title = 'selects';
      explanation = 'A label selector happens to match. Delete the Service and not one pod dies.';
    }

    return this.panel('EDGE', title, '', [
      { key: 'from', value: from },
      { key: 'to', value: to },
      { key: 'meaning', value: explanation, tone },
    ]);
  }

  /* ------------------------------------------------------------------ markup */

  private panel(kind: string, name: string, subtitle: string, rows: readonly Row[]): string {
    const head =
      `<div class="kc-tt-head">` +
      `<span class="kc-tt-kind">${esc(kind)}</span>` +
      `<span class="kc-tt-name">${esc(name)}</span>` +
      (subtitle ? `<span class="kc-tt-sub">${esc(subtitle)}</span>` : '') +
      `</div>`;

    const body = rows
      .filter((r) => r.value)
      .map(
        (r) =>
          `<dt>${esc(r.key)}</dt><dd${r.tone ? ` class="kc-tt-${r.tone}"` : ''}>${esc(r.value)}</dd>`,
      )
      .join('');

    return `${head}<dl class="kc-tt-rows">${body}</dl>`;
  }
}

/* --------------------------------------------------------------------- utils */

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

function pairs(map: Readonly<Record<string, string>>): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
}

function resources(map: Readonly<Record<string, string>>): string {
  const cpu = map['cpu'];
  const memory = map['memory'];
  const pods = map['pods'];
  return [cpu && `cpu ${cpu}`, memory && `mem ${memory}`, pods && `pods ${pods}`]
    .filter(Boolean)
    .join(' · ') || '—';
}

function age(createdAt: string | undefined, nowMs: number): string {
  if (!createdAt) return '—';
  const started = Date.parse(createdAt);
  if (Number.isNaN(started)) return '—';
  const seconds = Math.max(0, Math.floor((nowMs - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}
