import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';

import type { GraphEdge, GraphNode } from '@kube-canvas/protocol';
import { GraphStore } from '../core/graph.store';

interface Crumb {
  id: string;
  label: string;
  current: boolean;
  watched: boolean;
}

/**
 * Detail drawer. Section 02.
 *
 * The breadcrumb across the top is the ownerReference chain — the answer to "why
 * does this object exist". Each hop is clickable and both selects and centres
 * that element, which is the fastest way to walk from a broken pod up to the
 * controller responsible for it.
 */
@Component({
  selector: 'kc-detail-drawer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (node(); as subject) {
      <aside class="drawer" [class.is-open]="true">
        <header>
          <div class="row">
            <span class="section-label">{{ subject.kind }}</span>
            <span class="grow"></span>
            <button class="close" (click)="store.select(null)" aria-label="close">✕</button>
          </div>

          <div class="title">
            <span class="glyph" [class]="glyphClass()">{{ glyph() }}</span>
            <span class="name">{{ subject.name }}</span>
          </div>

          <div class="badges">
            @for (badge of badges(); track badge.text) {
              <span class="chip" [class]="'chip--' + badge.tone">{{ badge.text }}</span>
            }
          </div>

          <nav class="crumbs" aria-label="ownerReference chain">
            @for (crumb of crumbs(); track crumb.id; let last = $last) {
              <button
                class="crumb"
                [class.current]="crumb.current"
                [class.unwatched]="!crumb.watched"
                [disabled]="!crumb.watched || crumb.current"
                (click)="focus.emit(crumb.id)"
              >{{ crumb.label }}</button>
              @if (!last) { <span class="sep">→</span> }
            }
          </nav>
        </header>

        <div class="body">
          <dl class="grid">
            @for (row of rows(); track row.key) {
              <dt>{{ row.key }}</dt>
              <dd [class.warn]="row.warn">{{ row.value }}</dd>
            }
          </dl>

          @if (labels().length) {
            <section>
              <div class="section-label">Labels</div>
              <div class="chips">
                @for (label of labels(); track label.text) {
                  <span class="chip" [class.chip--selector]="label.selected">{{ label.text }}</span>
                }
              </div>
              <p class="note">
                A blue label is matched by a Service selector — hover its edge on the canvas.
              </p>
            </section>
          }

          @if (related().length) {
            <section>
              <div class="section-label">{{ relatedTitle() }}</div>
              <div class="chips">
                @for (item of related(); track item.id) {
                  <button class="chip chip--link" (click)="focus.emit(item.id)">{{ item.text }}</button>
                }
              </div>
            </section>
          }
        </div>
      </aside>
    }
  `,
  styles: [
    `
      :host { display: contents; }
      .drawer {
        position: absolute; top: 0; right: 0; bottom: 0;
        width: 460px; max-width: 100%; z-index: 20;
        background: var(--surface-panel); border-left: 1px solid var(--line);
        display: flex; flex-direction: column; overflow: hidden;
        box-shadow: -30px 0 80px rgba(0,0,0,.5);
        animation: slide var(--dur-drawer, 260ms) var(--ease-drawer, ease-out);
      }
      @keyframes slide { from { transform: translateX(100%); } to { transform: none; } }
      @media (prefers-reduced-motion: reduce) {
        .drawer { animation: fade 120ms linear; }
        @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
      }
      header { padding: 14px 16px 12px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 10px; }
      .row { display: flex; align-items: center; gap: 10px; }
      .grow { flex: 1; }
      .close { font-family: var(--mono); font-size: var(--type-3); color: var(--text-faint); }
      .close:hover { color: var(--text); }
      .section-label { font-family: var(--sans); font-size: var(--type-1); letter-spacing: .14em; text-transform: uppercase; color: var(--text-ghost); }
      .title { display: flex; align-items: center; gap: 10px; }
      .glyph { width: 26px; height: 26px; border-radius: 6px; flex: none; font-family: var(--mono); font-size: var(--type-4); line-height: 23px; text-align: center; }
      .name { font-family: var(--mono); font-size: var(--type-5); color: var(--text); word-break: break-all; }
      .badges, .chips { display: flex; gap: 6px; flex-wrap: wrap; }
      .chip {
        font-family: var(--mono); font-size: var(--type-2); line-height: var(--lh-2); padding: 2px 8px; border-radius: 4px;
        background: var(--surface-sunk); border: 1px solid var(--line-strong); color: var(--text-dim);
      }
      .chip--running { background: var(--run-bg); border-color: var(--run-bc); color: var(--state-running); }
      .chip--degraded { background: var(--deg-bg); border-color: var(--deg-bc); color: var(--state-degraded); }
      .chip--failed { background: var(--fail-bg); border-color: var(--fail-bc); color: var(--state-failed); }
      .chip--idle { background: var(--idle-bg); border-color: var(--idle-bc); color: var(--state-idle); }
      .chip--done { background: var(--done-bg); border-color: var(--done-bc); color: var(--state-done); }
      .chip--terminating { background: var(--term-bg); border-color: var(--term-bc); color: var(--state-terminating); }
      .chip--selector { background: var(--svc-bg); border-color: var(--svc-bc); color: var(--svc-fg); }
      .chip--link { cursor: pointer; }
      .chip--link:hover { border-color: var(--accent); color: var(--text); }
      .crumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .crumb { font-family: var(--mono); font-size: var(--type-3); color: var(--text-faint); }
      .crumb:hover:not(:disabled) { color: var(--text); }
      .crumb.current { color: var(--text); border-bottom: 1px solid var(--accent); }
      .crumb.unwatched { color: var(--text-ghost); font-style: italic; }
      .sep { color: var(--edge-owns); font-size: var(--type-3); }
      .body { flex: 1; overflow-y: auto; }
      .grid { display: grid; grid-template-columns: 104px 1fr; gap: 9px 12px; padding: 14px 16px; margin: 0; border-bottom: 1px solid var(--line-hairline); }
      dt { font-family: var(--mono); font-size: var(--type-3); color: var(--text-faint); }
      dd { font-family: var(--mono); font-size: var(--type-3); color: var(--text); margin: 0; word-break: break-all; }
      dd.warn { color: var(--state-degraded); }
      section { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; border-bottom: 1px solid var(--line-hairline); }
      .note { font-family: var(--sans); font-size: var(--type-2); line-height: var(--lh-2); color: var(--text-faint); margin: 0; text-wrap: pretty; }
    `,
  ],
})
export class DetailDrawerComponent {
  readonly store = inject(GraphStore);

  /** Emits the id the canvas should select and centre. */
  readonly focus = output<string>();

  readonly node = this.store.selectedNode;

  readonly glyph = computed(() => {
    const node = this.node();
    if (!node) return '';
    if (node.kind === 'Pod') {
      return { Running: '●', NotReady: '◐', Pending: '○', Succeeded: '✓', Failed: '✕', Terminating: '◌' }[
        node.data.phase
      ] ?? '·';
    }
    if (node.kind === 'Service') return '◌';
    if (node.kind === 'Node') return '▣';
    return '▤';
  });

  readonly glyphClass = computed(() => {
    const node = this.node();
    if (!node) return 'chip--idle';
    if (node.kind === 'Pod') return `chip--${tone(node.data.phase)}`;
    if (node.kind === 'Node') return node.data.ready ? 'chip--running' : 'chip--failed';
    return 'chip--running';
  });

  readonly badges = computed(() => {
    const node = this.node();
    if (!node) return [] as { text: string; tone: string }[];

    switch (node.kind) {
      case 'Pod': {
        const d = node.data;
        const reported = d.phase === 'NotReady' ? 'Running' : d.phase;
        const badges = [
          { text: `${reported} · ${d.readyContainers}/${d.totalContainers} ready`, tone: tone(d.phase) },
        ];
        if (d.restarts) {
          badges.push({ text: `↻${d.restarts} restarts`, tone: d.restarts >= 3 ? 'failed' : 'degraded' });
        }
        return badges;
      }
      case 'Node': {
        const d = node.data;
        return [
          { text: d.ready ? 'Ready' : 'NotReady', tone: d.ready ? 'running' : 'failed' },
          { text: d.roles.join(', '), tone: 'idle' },
          ...(d.unschedulable ? [{ text: 'cordoned', tone: 'degraded' }] : []),
        ];
      }
      case 'Service': {
        const d = node.data;
        const short = d.readyEndpoints < d.selectedPods;
        return [
          {
            text: Object.keys(d.selector).length ? `${d.readyEndpoints}/${d.selectedPods} endpoints` : 'no selector',
            tone: short ? 'failed' : 'running',
          },
          { text: d.type, tone: 'idle' },
        ];
      }
      case 'HorizontalPodAutoscaler': {
        const d = node.data;
        return [
          {
            text: d.scalingActive ? `${d.currentReplicas} → ${d.desiredReplicas}` : `${d.currentReplicas} → ?`,
            tone: d.scalingActive ? 'running' : 'degraded',
          },
          { text: `${d.minReplicas ?? 1}–${d.maxReplicas} replicas`, tone: 'idle' },
          ...(d.targetResolved ? [] : [{ text: 'target not found', tone: 'failed' }]),
          ...(d.scalingActive ? [] : [{ text: d.scalingReason ?? 'not scaling', tone: 'degraded' }]),
        ];
      }
      case 'Unscheduled':
        return [{ text: `${node.data.count} waiting`, tone: 'idle' }];
      default: {
        const d = node.data;
        return [
          { text: `${d.ready}/${d.desired} ready`, tone: d.ready === d.desired ? 'running' : 'degraded' },
        ];
      }
    }
  });

  readonly rows = computed(() => {
    const node = this.node();
    if (!node) return [] as { key: string; value: string; warn?: boolean }[];

    switch (node.kind) {
      case 'Pod': {
        const d = node.data;
        return [
          { key: 'node', value: d.nodeName ?? 'unscheduled' },
          { key: 'pod IP', value: d.podIP ?? '—' },
          { key: 'host IP', value: d.hostIP ?? '—' },
          { key: 'QoS', value: d.qosClass ?? '—' },
          { key: 'image', value: d.image ?? '—' },
          { key: 'restarts', value: String(d.restarts), warn: d.restarts > 0 },
          ...(d.danglingOwner
            ? [{ key: 'owner', value: `${d.danglingOwner.kind}/${d.danglingOwner.name} (not watched)` }]
            : []),
        ];
      }
      case 'Node': {
        const d = node.data;
        return [
          { key: 'roles', value: d.roles.join(', ') },
          { key: 'internal IP', value: d.internalIP ?? '—' },
          { key: 'kubelet', value: d.kubeletVersion ?? '—' },
          { key: 'runtime', value: d.containerRuntime ?? '—' },
          { key: 'os image', value: d.osImage ?? '—' },
          { key: 'capacity', value: describeResources(d.capacity) },
          { key: 'allocatable', value: describeResources(d.allocatable) },
        ];
      }
      case 'Service': {
        const d = node.data;
        return [
          { key: 'type', value: d.type },
          { key: 'cluster IP', value: d.clusterIP ?? (d.headless ? 'None (headless)' : '—') },
          { key: 'ports', value: d.ports.map((p) => `${p.port}/${p.protocol} → ${p.targetPort ?? p.port}`).join(', ') || '—' },
          { key: 'dns', value: `${node.name}.${node.namespace ?? 'default'}.svc.cluster.local` },
          {
            key: 'endpoints',
            value: `${d.readyEndpoints} ready of ${d.selectedPods} selected`,
            warn: d.readyEndpoints < d.selectedPods,
          },
        ];
      }
      case 'HorizontalPodAutoscaler': {
        const d = node.data;
        return [
          { key: 'target', value: `${d.targetKind.toLowerCase()}/${d.targetName}`, warn: !d.targetResolved },
          {
            key: 'replicas',
            value: d.scalingActive
              ? `${d.currentReplicas} current / ${d.desiredReplicas} desired`
              : `${d.currentReplicas} current / desired unknown`,
            warn: !d.scalingActive,
          },
          { key: 'bounds', value: `min ${d.minReplicas ?? 1} · max ${d.maxReplicas}` },
          ...(d.scalingActive
            ? []
            : [{ key: 'not scaling', value: d.scalingMessage ?? d.scalingReason ?? '', warn: true }]),
        ];
      }
      case 'Unscheduled':
        return [{ key: 'waiting', value: `${node.data.count} pod(s) with no nodeName yet` }];
      default: {
        const d = node.data;
        return [
          { key: 'replicas', value: `${d.ready} ready / ${d.desired} desired`, warn: d.ready < d.desired },
          { key: 'images', value: d.images.join(', ') || '—' },
          { key: 'selector', value: describeSelector(d.selector) },
          ...(d.danglingOwner
            ? [{ key: 'owner', value: `${d.danglingOwner.kind}/${d.danglingOwner.name} (not watched)` }]
            : []),
        ];
      }
    }
  });

  readonly labels = computed(() => {
    const node = this.node();
    if (!node || node.kind !== 'Pod') return [] as { text: string; selected: boolean }[];

    const selectorKeys = new Set<string>();
    for (const candidate of this.store.nodes()) {
      if (candidate.kind !== 'Service') continue;
      for (const key of Object.keys(candidate.data.selector)) selectorKeys.add(key);
    }

    return Object.entries(node.data.labels).map(([key, value]) => ({
      text: `${key}=${value}`,
      selected: selectorKeys.has(key),
    }));
  });

  readonly relatedTitle = computed(() => {
    const node = this.node();
    if (!node) return '';
    if (node.kind === 'Service') return 'Endpoints';
    if (node.kind === 'Node' || node.kind === 'Unscheduled') return 'Hosted pods';
    if (node.kind === 'Pod') return 'Selected by';
    return 'Pods';
  });

  readonly related = computed(() => {
    const node = this.node();
    if (!node) return [] as { id: string; text: string }[];

    const nodes = this.store.nodes();
    const edges = this.store.edges();

    if (node.kind === 'Node' || node.kind === 'Unscheduled') {
      return nodes
        .filter((n) => n.parent === node.id)
        .map((n) => ({ id: n.id, text: n.name }));
    }

    if (node.kind === 'Pod') {
      return edges
        .filter((e: GraphEdge) => e.kind === 'selection' && e.target === node.id)
        .map((e) => {
          const service = nodes.find((n) => n.id === e.source);
          return { id: e.source, text: `${service?.name ?? e.source}${e.stale ? ' · stale' : ''}` };
        });
    }

    const targets = edges.filter((e) => e.source === node.id);
    return targets.map((e) => {
      const target = nodes.find((n) => n.id === e.target);
      return { id: e.target, text: `${target?.name ?? e.target}${e.stale ? ' · stale' : ''}` };
    });
  });

  /**
   * Walk ownership edges up to the root. The server already guarantees these are
   * one hop each, so the chain is just repeated lookups — and it terminates on a
   * dangling owner with a label saying so, rather than silently stopping.
   */
  readonly crumbs = computed<Crumb[]>(() => {
    const node = this.node();
    if (!node) return [];

    const nodes = new Map(this.store.nodes().map((n) => [n.id, n]));
    const owners = new Map<string, string>();
    for (const edge of this.store.edges()) {
      if (edge.kind === 'ownership') owners.set(edge.target, edge.source);
    }

    const chain: GraphNode[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined = node.id;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const current = nodes.get(cursor);
      if (!current) break;
      chain.push(current);
      cursor = owners.get(cursor);
    }
    chain.reverse();

    const crumbs: Crumb[] = chain.map((entry) => ({
      id: entry.id,
      label: `${entry.kind.toLowerCase()}/${entry.name}`,
      current: entry.id === node.id,
      watched: true,
    }));

    const dangling =
      node.kind === 'Pod' || isController(node) ? node.data.danglingOwner : undefined;
    if (dangling && crumbs.length && !owners.has(chain[0]?.id ?? '')) {
      crumbs.unshift({
        id: dangling.uid,
        label: `${dangling.kind.toLowerCase()}/${dangling.name}`,
        current: false,
        watched: false,
      });
    }
    return crumbs;
  });
}

function tone(phase: string): string {
  switch (phase) {
    case 'Running': return 'running';
    case 'NotReady': return 'degraded';
    case 'Failed': return 'failed';
    case 'Terminating': return 'terminating';
    case 'Succeeded': return 'done';
    default: return 'idle';
  }
}

function isController(node: GraphNode): node is Extract<GraphNode, { kind: 'Deployment' }> {
  return ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet', 'ReplicationController', 'Job', 'CronJob'].includes(
    node.kind,
  );
}

function describeResources(resources: Readonly<Record<string, string>>): string {
  const cpu = resources['cpu'];
  const memory = resources['memory'];
  const pods = resources['pods'];
  return [cpu && `cpu ${cpu}`, memory && `mem ${memory}`, pods && `pods ${pods}`]
    .filter(Boolean)
    .join(' · ') || '—';
}

function describeSelector(selector: Readonly<Record<string, string>>): string {
  const entries = Object.entries(selector);
  return entries.length ? entries.map(([k, v]) => `${k}=${v}`).join(', ') : 'none';
}
