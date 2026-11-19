/* kube-canvas — wiring.
 *
 * One store, one paint per frame, six views that all read the same state. The
 * scenario and the shell are two drivers of the same API; nothing in the views
 * knows which one is holding the wheel.
 */

import { createStore } from './core/store.js';
import { createApi } from './sim/api.js';
import { createScenario } from './sim/scenario.js';
import { createShell } from './sim/kubectl.js';
import { createGraph } from './ui/graph.js';
import { createDrawer } from './ui/drawer.js';
import { createTopbar, createRail, createRailStub, createLegend } from './ui/shell.js';
import { createTerminal } from './ui/terminal.js';
import { createCompact, createTree, createEvents, compactActive } from './ui/views.js';
import { createEmptyState, createErrorState } from './ui/states.js';
import { NODES, SEED_EVENTS } from './data/fixtures.js';
import { seedWorkloads, seedServices, nsPods, nsWorkloads, nsServices, isLive } from './model/cluster.js';
import { el } from './util/dom.js';

const store = createStore({
  ns: 'default',
  view: 'graph',
  theme: localStorage.getItem('kc-theme') || 'dark',
  connected: true,
  attempts: 1,

  nodes: NODES,
  pods: [],
  workloads: seedWorkloads(),
  services: seedServices(),
  dead: {},
  accepting: null,
  nextPodName: null,

  hover: null,
  selection: null,
  drawerTab: 'overview',

  events: SEED_EVENTS.map((e, i) => ({ ...e, id: `seed${i}`, ns: 'default' })),
  term: [],
  termCollapsed: false,
  termTab: 'shell',

  running: true,
  speed: 1,
  t: 0,
  clock: 0,

  compact: 'auto',
  railCollapsed: false,
  flash: { id: null, seq: 0 },
});

const api = createApi(store);
const scenario = createScenario(store, api);
const shell = createShell({ store, api, scenario });

const ctx = { store, api, scenario, shell };

const topbar  = createTopbar(ctx);
const rail    = createRail(ctx);
const stub    = createRailStub(ctx);
const legend  = createLegend(ctx);
const terminal = createTerminal({ store, shell });
const graph   = createGraph(ctx);
const compact = createCompact(ctx);
const tree    = createTree(ctx);
const events  = createEvents(ctx);
const empty   = createEmptyState(ctx);
const error   = createErrorState(ctx);
const drawer  = createDrawer(ctx);

/* --- assemble ------------------------------------------------------------------- */

/* Stacking is DOM order: the error wash sits under the canvas so the frozen
   graph reads through it, and the error panel sits over everything but the drawer. */
const stage = el('div', { class: 'stage' });
stage.append(error.wash, graph.node, compact.node, tree.node, events.node, empty.node, error.node, drawer.node);

const centre = el('div', { class: 'centre' }, [stage, legend.node, terminal.node]);
const bodyRow = el('div', { class: 'body' }, [rail.node, centre]);
const app = el('div', { class: 'app' }, [topbar.node, bodyRow]);

document.body.append(app);

/* --- stage measurement ------------------------------------------------------------ */

let size = { w: 1200, h: 530 };
const measure = () => {
  const r = stage.getBoundingClientRect();
  if (r.width) size = { w: Math.round(r.width), h: Math.round(r.height) };
};
measure();
new ResizeObserver(() => { measure(); store.touch(); }).observe(stage);

/* --- paint -------------------------------------------------------------------------- */

const show = (node, on) => { node.style.display = on ? '' : 'none'; };

function paint(s) {
  document.documentElement.dataset.theme = s.theme;

  const pods = nsPods(s).filter(isLive);
  const barren = pods.length === 0 && nsWorkloads(s).length === 0 && nsServices(s).length === 0;
  const isCompact = s.view === 'graph' && !barren && compactActive(s, pods.length);

  const showError  = !s.connected;
  const showEmpty  = !showError && s.view === 'graph' && barren;
  const showGraph  = s.view === 'graph' && !barren && !isCompact;
  const showTree   = s.view === 'tree';
  const showEvents = s.view === 'events';

  /* the graph stays mounted even when hidden: the error state shows the last
     known graph behind it, frozen and desaturated */
  show(graph.node, showGraph || (showError && s.view === 'graph' && !barren && !isCompact));
  show(compact.node, isCompact);
  show(tree.node, showTree);
  show(events.node, showEvents);
  show(empty.node, showEmpty);
  show(error.node, showError);
  show(error.wash, showError);

  topbar.render(s);
  legend.render(s);
  terminal.render(s);
  drawer.render(s);

  show(rail.node, !s.railCollapsed);
  show(stub.node, s.railCollapsed);
  if (!s.railCollapsed) rail.render(s);

  if (showGraph || showError) graph.render(s, size);
  if (isCompact) compact.render(s);
  if (showTree) tree.render(s);
  if (showEvents) events.render(s);
  if (showEmpty) empty.render(s);
  if (showError) error.render(s);

  localStorage.setItem('kc-theme', s.theme);
}

bodyRow.insertBefore(stub.node, centre);
store.subscribe(paint);

/* --- keyboard ------------------------------------------------------------------------ */

document.addEventListener('keydown', (ev) => {
  const typing = ev.target instanceof HTMLInputElement;
  if (ev.key === 'Escape') {
    if (store.get().selection) { store.set({ selection: null }); ev.preventDefault(); }
    return;
  }
  if (!typing && (ev.key === '/' || (ev.key === '`' && ev.ctrlKey))) {
    terminal.focus();
    ev.preventDefault();
    return;
  }
  if (typing) return;
  if (ev.key === '1') store.set({ view: 'graph' });
  if (ev.key === '2') store.set({ view: 'tree' });
  if (ev.key === '3') store.set({ view: 'events' });
});

/* --- deep links -------------------------------------------------------------------------
 * ?ns=monitoring&view=tree&theme=light&select=pod/web-7d9b-p8ln&tab=yaml&paused&offline
 * Enough to link someone straight at the thing you are talking about.
 * ------------------------------------------------------------------------------------- */

function applyQuery() {
  const q = new URLSearchParams(location.search);

  /* the beat jump rebuilds the world, so it has to land before anything that
     describes what to look at once it has */
  if (q.has('beat')) scenario.goTo(q.get('beat'));

  const patch = {};
  if (q.has('ns')) patch.ns = q.get('ns');
  if (q.has('view')) patch.view = q.get('view');
  if (q.has('theme')) patch.theme = q.get('theme');
  if (q.has('compact')) patch.compact = q.get('compact') === 'auto' ? 'auto' : q.get('compact') !== 'false';
  if (q.has('select')) {
    const [kind, ...rest] = q.get('select').split('/');
    patch.selection = { kind, id: rest.join('/') };
    patch.drawerTab = q.get('tab') || 'overview';
  }
  if (q.has('paused')) patch.running = false;
  if (Object.keys(patch).length) store.set(patch);

  if (q.has('offline')) api.disconnect();
}

/* --- go ------------------------------------------------------------------------------- */

scenario.start();
api.log('kube-canvas · type `help` for the shell, or watch the loop', 'hint');
applyQuery();
paint(store.get());

/* handles for the console — the whole cluster is inspectable from devtools */
window.kc = { store, api, scenario, shell, get stage() { return { ...size }; } };
