/**
 * The proof.
 *
 *   npm run proof -- --namespace default
 *
 * Prints every coalesced graph frame to stdout while you drive kubectl in
 * another terminal. If the ownership, selection and containment rules are wrong,
 * they are wrong *here*, in plain text, before a single pixel has been drawn.
 */

import { parseArgs } from 'node:util';

import { createWatch } from '../cluster.js';
import { ClientError } from '../k8s/client.js';
import type { DeltaOp, Graph, GraphEdge, GraphNode } from '../protocol/types.js';

const C = {
  reset: '[0m',
  dim: '[2m',
  bold: '[1m',
  red: '[31m',
  green: '[32m',
  yellow: '[33m',
  blue: '[34m',
  magenta: '[35m',
  cyan: '[36m',
  grey: '[90m',
};

const useColor = process.stdout.isTTY && !process.env['NO_COLOR'];
const paint = (color: string, text: string): string =>
  useColor ? `${color}${text}${C.reset}` : text;

/* ------------------------------------------------------------------ labels */

/**
 * uid → "Kind/name", so relationships read as relationships instead of uuid
 * pairs. Edge descriptions are remembered too: by the time an edge is *removed*
 * its endpoints may already be gone from the graph, and "- edge
 * ownership:3cca…->ebed…" tells a reader nothing.
 */
class Labels {
  private nodes = new Map<string, string>();
  private edges = new Map<string, string>();

  absorb(graph: Graph): void {
    for (const node of graph.nodes) this.remember(node);
    for (const edge of graph.edges) this.rememberEdge(edge);
  }

  remember(node: GraphNode): void {
    this.nodes.set(node.id, `${node.kind}/${node.name}`);
  }

  rememberEdge(edge: GraphEdge): void {
    this.edges.set(edge.id, describeEdge(edge, this));
  }

  of(uid: string): string {
    return this.nodes.get(uid) ?? paint(C.grey, shortUid(uid));
  }

  edge(id: string): string {
    return this.edges.get(id) ?? paint(C.grey, id);
  }
}

function shortUid(uid: string): string {
  return uid.startsWith('synthetic:') ? uid : `${uid.slice(0, 8)}…`;
}

function describeNode(node: GraphNode, labels: Labels): string {
  switch (node.kind) {
    case 'Pod': {
      const d = node.data;
      const bits = [
        `phase=${d.phase}`,
        `ready=${d.readyContainers}/${d.totalContainers}`,
      ];
      if (d.restarts > 0) bits.push(paint(C.yellow, `restarts=${d.restarts}`));
      if (node.parent) bits.push(`on=${labels.of(node.parent)}`);
      else bits.push(paint(C.grey, 'on=<unwatched node>'));
      if (d.danglingOwner) bits.push(paint(C.grey, `owner=${d.danglingOwner.kind}/${d.danglingOwner.name}(unwatched)`));
      return bits.join(' ');
    }
    case 'Node': {
      const d = node.data;
      return `${d.ready ? 'Ready' : paint(C.red, 'NotReady')} roles=${d.roles.join(',')} ${d.kubeletVersion ?? ''}`.trim();
    }
    case 'Service': {
      const d = node.data;
      /* A selector-less Service (kubernetes, ExternalName, manually-managed
         Endpoints) selects no pods by design — reporting "1/0" would read as a
         fault rather than as the absence of a selector. */
      const ep = Object.keys(d.selector).length === 0
        ? paint(C.grey, `endpoints=${d.readyEndpoints} (no selector)`)
        : d.readyEndpoints < d.selectedPods
          ? paint(C.red, `endpoints=${d.readyEndpoints}/${d.selectedPods}`)
          : `endpoints=${d.readyEndpoints}/${d.selectedPods}`;
      return `${d.type} ${d.clusterIP ?? (d.headless ? 'headless' : '')} ${ep}`.trim();
    }
    case 'Unscheduled':
      return `${node.data.count} pod(s) awaiting a scheduling decision`;
    case 'HorizontalPodAutoscaler': {
      const d = node.data;
      const target = `${d.targetKind}/${d.targetName}`;
      return `${d.currentReplicas}→${d.desiredReplicas} (max ${d.maxReplicas}) target=${
        d.targetResolved ? target : paint(C.grey, `${target}(unresolved)`)
      }`;
    }
    default: {
      const d = node.data;
      const extra = d.schedule ? ` schedule="${d.schedule}"` : '';
      return `ready=${d.ready}/${d.desired} images=[${d.images.join(', ')}]${extra}`;
    }
  }
}

function describeEdge(edge: GraphEdge, labels: Labels): string {
  const arrow =
    edge.kind === 'ownership' ? '──▶' : edge.kind === 'reference' ? '· ·>' : '- ->';
  const head =
    edge.kind === 'ownership'
      ? paint(C.blue, 'ownership')
      : edge.kind === 'reference'
        ? paint(C.magenta, 'reference')
        : paint(C.cyan, 'selection');
  const tail = edge.stale ? paint(C.red, `  [stale: ${edge.staleReason}]`) : '';
  return `${head} ${labels.of(edge.source)} ${arrow} ${labels.of(edge.target)}${tail}`;
}

/* --------------------------------------------------------------- op change */

/** For updates, say what actually moved rather than reprinting the whole object. */
function changedFields(
  before: GraphNode | GraphEdge,
  after: GraphNode | GraphEdge,
  labels: Labels,
): string {
  const out: string[] = [];
  if ('kind' in before && 'kind' in after && before.kind === after.kind) {
    if ('data' in before && 'data' in after) {
      const a = before.data as unknown as Record<string, unknown>;
      const b = after.data as unknown as Record<string, unknown>;
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const av = a[key];
        const bv = b[key];
        if (typeof av === 'object' || typeof bv === 'object') continue;
        if (av !== bv) out.push(`${key} ${paint(C.grey, String(av))}→${paint(C.bold, String(bv))}`);
      }
    }
    if ('parent' in before && 'parent' in after && before.parent !== after.parent) {
      const from = before.parent ? labels.of(before.parent) : '<none>';
      const to = after.parent ? labels.of(after.parent) : '<none>';
      out.push(`parent ${paint(C.grey, from)}→${paint(C.bold, to)}`);
    }
  }
  const beforeEdge = before as GraphEdge;
  const afterEdge = after as GraphEdge;
  if (beforeEdge.stale !== afterEdge.stale || beforeEdge.staleReason !== afterEdge.staleReason) {
    const from = beforeEdge.stale ? `stale(${beforeEdge.staleReason})` : 'active';
    const to = afterEdge.stale ? paint(C.red, `stale(${afterEdge.staleReason})`) : paint(C.green, 'active');
    out.push(`${from}→${to}`);
  }
  return out.join('  ');
}

/* -------------------------------------------------------------------- main */

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      namespace: { type: 'string', short: 'n' },
      context: { type: 'string', short: 'c' },
      kubeconfig: { type: 'string' },
      window: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      'kube-canvas proof — print coalesced graph deltas while you drive kubectl\n\n' +
        '  --namespace, -n   namespace to watch (default: from context)\n' +
        '  --context,   -c   kubeconfig context\n' +
        '  --kubeconfig      path to a kubeconfig file\n' +
        '  --window          coalescing window in ms (default 50)\n',
    );
    return;
  }

  const windowMs = values.window ? Number(values.window) : 50;

  const watch = createWatch({
    namespace: values.namespace,
    context: values.context,
    kubeconfig: values.kubeconfig,
    bus: { windowMs, maxWaitMs: Math.max(windowMs * 5, 250) },
  });

  const labels = new Labels();
  const previous = new Map<string, GraphNode | GraphEdge>();
  let frameNo = 0;

  watch.bus.onStatus((state) => {
    const badge = state.connected
      ? paint(C.green, '● connected')
      : paint(C.red, `✕ disconnected (${state.reason})`);
    process.stdout.write(`\n${badge}${state.detail ? paint(C.grey, ` — ${state.detail}`) : ''}\n`);
  });

  watch.bus.onCapabilities(() => {
    const caps = watch.bus.capabilities();
    // `pending` only means "still starting" — losing a resource is the news
    const denied = Object.entries(caps.resources).filter(
      ([, v]) => v === 'denied' || v === 'unavailable',
    );
    if (denied.length) {
      const list = denied.map(([k, v]) => `${k}=${v}`).join(' ');
      process.stdout.write(paint(C.yellow, `\n⚠ degraded: ${list}\n`));
    }
  });

  watch.bus.onFrame((frame) => {
    frameNo += 1;
    labels.absorb(frame.graph);

    const header =
      `[frame ${frameNo}] ${frame.ops.length} op(s) · ` +
      `${frame.coalesced} event(s) coalesced over ${frame.windowMs}ms · ` +
      `rebuild ${frame.buildMs}ms`;
    process.stdout.write(`\n${paint(C.bold, header)}\n`);

    for (const op of frame.ops) {
      process.stdout.write(`  ${renderOp(op, labels, previous)}\n`);
    }
    rememberFrame(frame.ops, previous);
  });

  process.stdout.write(paint(C.bold, 'kube-canvas · graph delta proof\n'));

  const graph = await watch.start();
  labels.absorb(graph);
  rememberGraph(graph, previous);

  const caps = watch.bus.capabilities();
  process.stdout.write(
    `${paint(C.grey, 'context')}  ${watch.client.context}\n` +
      `${paint(C.grey, 'server')}   ${watch.client.server}${watch.version ? ` (${watch.version})` : ''}\n` +
      `${paint(C.grey, 'namespace')} ${watch.client.namespace}\n` +
      `${paint(C.grey, 'watching')} ${Object.entries(caps.resources).map(([k, v]) => (v === 'ok' ? k : paint(C.yellow, `${k}:${v}`))).join(' ')}\n`,
  );

  process.stdout.write(
    `\n${paint(C.bold, 'initial snapshot')} — ${graph.nodes.length} node(s), ${graph.edges.length} edge(s)\n`,
  );
  for (const node of [...graph.nodes].sort(byKindThenName)) {
    process.stdout.write(`  ${paint(C.green, '·')} ${padKind(node)} ${describeNode(node, labels)}\n`);
  }
  for (const edge of graph.edges) {
    process.stdout.write(`  ${paint(C.grey, '·')} ${describeEdge(edge, labels)}\n`);
  }

  process.stdout.write(
    paint(C.grey, '\nwatching for changes — drive kubectl in another terminal, Ctrl-C to stop\n'),
  );

  const shutdown = async (): Promise<void> => {
    process.stdout.write(paint(C.grey, '\nstopping informers…\n'));
    await watch.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

function renderOp(
  op: DeltaOp,
  labels: Labels,
  previous: Map<string, GraphNode | GraphEdge>,
): string {
  if (op.op === 'remove') {
    const what = op.type === 'node' ? labels.of(op.id) : labels.edge(op.id);
    return `${paint(C.red, '-')} ${op.type.padEnd(4)} ${what}`;
  }
  if (op.type === 'node') {
    const node = op.element;
    if (op.op === 'add') {
      labels.remember(node);
      return `${paint(C.green, '+')} node ${padKind(node)} ${describeNode(node, labels)}`;
    }
    const before = previous.get(node.id);
    const delta = before ? changedFields(before, node, labels) : '';
    return `${paint(C.yellow, '~')} node ${padKind(node)} ${delta || describeNode(node, labels)}`;
  }
  const edge = op.element;
  labels.rememberEdge(edge);
  if (op.op === 'add') return `${paint(C.green, '+')} edge ${describeEdge(edge, labels)}`;
  const before = previous.get(edge.id);
  const delta = before ? changedFields(before, edge, labels) : '';
  return `${paint(C.yellow, '~')} edge ${describeEdge(edge, labels)}${delta ? `  ${delta}` : ''}`;
}

function padKind(node: GraphNode): string {
  return `${node.kind}/${node.name}`.padEnd(34);
}

function byKindThenName(a: GraphNode, b: GraphNode): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function rememberGraph(graph: Graph, into: Map<string, GraphNode | GraphEdge>): void {
  for (const node of graph.nodes) into.set(node.id, node);
  for (const edge of graph.edges) into.set(edge.id, edge);
}

function rememberFrame(ops: readonly DeltaOp[], into: Map<string, GraphNode | GraphEdge>): void {
  for (const op of ops) {
    if (op.op === 'remove') into.delete(op.id);
    else into.set(op.element.id, op.element);
  }
}

main().catch((err: unknown) => {
  if (err instanceof ClientError) {
    process.stderr.write(`\n${paint(C.red, err.message)}\n`);
    if (err.detail) process.stderr.write(`${paint(C.grey, err.detail)}\n`);
    process.exit(1);
  }
  process.stderr.write(`\n${paint(C.red, String(err instanceof Error ? err.stack : err))}\n`);
  process.exit(1);
});
