/* Compact mode, plus the tree and events views.
 *
 * Compact is specified (section 06): above 60 pods names drop, the glyph and
 * border survive, and ownership bundles per controller. Tree and events are not
 * — the specification only draws the graph view. They are built here from the
 * same vocabulary so the segmented control has no dead options; anything
 * abnormal keeps its full-strength glyph in all three.
 */

import { el, reconcile, setText, setClass } from '../util/dom.js';
import { PHASE, COMPACT_AT } from '../data/tokens.js';
import {
  nsPods, nsWorkloads, nsServices, endpointsFor, isLive, fmtAge,
} from '../model/cluster.js';

/* --- compact ---------------------------------------------------------------------- */

export function createCompact({ store }) {
  const head = el('div', { class: 'compact__head' });
  const grid = el('div', { class: 'compact__grid' });
  const root = el('div', { class: 'compact' }, [
    head,
    grid,
    el('div', {
      class: 'compact__note pretty',
      text: 'At this density the graph stops trying to show every edge. Ownership collapses into one bundled trunk per controller; selection edges render only for the hovered or selected Service. Anything abnormal — not ready, failed, restarting — keeps its full-strength glyph, so a bad pod is never the thing that got simplified away.',
    }),
  ]);

  const title = el('div', { class: 'mono', style: { fontSize: '11px', color: 'var(--text)' } });
  const sub = el('div', { class: 'mono', style: { fontSize: '10px', color: 'var(--text-faint)' } });
  head.append(title, sub);

  function render(s) {
    const pods = nsPods(s).filter(isLive);
    setText(title, `compact · ${pods.length} pods · ${s.nodes.length} nodes`);
    setText(sub, 'names drop, glyph and border survive, edges thin and bundle per controller');

    const byNode = s.nodes.map((n, i) => ({
      id: n.id,
      pods: pods.filter((p) => p.node === i),
    }));
    const waiting = pods.filter((p) => p.node == null);
    if (waiting.length) byNode.push({ id: 'holding · unscheduled', pods: waiting });

    reconcile(grid, byNode, {
      key: (n) => n.id,
      create: () => el('div', { class: 'compact__node' }, [
        el('div', { class: 'compact__id' }),
        el('div', { class: 'compact__pods' }),
      ]),
      update: (node, n) => {
        setText(node.firstChild, `${n.id} · ${n.pods.length}`);
        reconcile(node.lastChild, n.pods, {
          key: (p) => p.id,
          create: (p) => el('button', {
            class: 'compact__pod',
            onMouseEnter: () => store.set({ hover: { type: 'pod', id: p.id } }),
            onMouseLeave: () => store.set({ hover: null }),
            onClick: () => store.set({ selection: { kind: 'pod', id: p.id }, drawerTab: 'overview' }),
          }),
          update: (chip, p) => {
            const ph = PHASE[p.phase] || PHASE.Running;
            chip.className = `compact__pod ${ph.cls}`;
            setText(chip, p.restarts >= 3 ? '↻' : ph.glyph);
            chip.title = `${p.id} · ${ph.label}${p.restarts ? ` · ↻${p.restarts}` : ''}`;
          },
        });
      },
    });
  }

  return { node: root, render };
}

/** Compact engages automatically above 60 pods; the shell can force either way. */
export const compactActive = (s, podCount) =>
  (s.compact === 'auto' ? podCount > COMPACT_AT : !!s.compact);

/* --- tree ------------------------------------------------------------------------- */

export function createTree({ store }) {
  const root = el('div', { class: 'tree' });

  function rowsFor(s) {
    const rows = [];
    const pods = nsPods(s);
    for (const w of nsWorkloads(s)) {
      const owner = w.rs ? w.rs.id : w.id;
      rows.push({ id: w.id, kind: w.kind, name: w.name, rail: '', depth: 0, sel: { kind: 'ctrl', id: w.id },
        meta: `${pods.filter((p) => p.ctrl === owner && p.ready).length}/${w.replicas} ready` });
      if (w.rs) {
        rows.push({ id: w.rs.id, kind: 'ReplicaSet', name: w.rs.name, rail: '└─ ', depth: 1, sel: { kind: 'ctrl', id: w.rs.id },
          meta: `${w.replicas} desired` });
      }
      const mine = pods.filter((p) => p.ctrl === owner);
      mine.forEach((p, i) => {
        const ph = PHASE[p.phase] || PHASE.Running;
        rows.push({
          id: p.id, kind: 'Pod', name: p.id, depth: w.rs ? 2 : 1,
          rail: `${w.rs ? '   ' : ''}${i === mine.length - 1 ? '└─ ' : '├─ '}`,
          glyph: ph.glyph, cls: ph.cls, sel: { kind: 'pod', id: p.id },
          meta: `${p.ready ? '1/1' : '0/1'}${p.restarts ? ` · ↻${p.restarts}` : ''} · ${fmtAge(s.clock - (p.bornAt ?? 0))}`,
        });
      });
    }
    for (const v of nsServices(s)) {
      const { mine, ready } = endpointsFor(s, v, pods);
      rows.push({ id: v.id, kind: 'Service', name: v.name, rail: '', depth: 0, sel: { kind: 'svc', id: v.id },
        meta: `${ready.length}/${mine.length} endpoints`, short: ready.length < mine.length });
    }
    return rows;
  }

  function render(s) {
    reconcile(root, rowsFor(s), {
      key: (r) => r.id,
      create: (r) => el('button', {
        class: 'tree__row',
        onMouseEnter: () => store.set({ hover: { type: r.sel.kind === 'ctrl' ? 'ctrl' : r.sel.kind, id: r.id } }),
        onMouseLeave: () => store.set({ hover: null }),
        onClick: () => store.set({ selection: r.sel, drawerTab: 'overview' }),
      }, [
        el('div', { class: 'tree__rail' }),
        el('div', { class: 'tree__glyph' }),
        el('div', { class: 'tree__kind' }),
        el('div', { class: 'tree__name' }),
        el('div', { class: 'tree__meta' }),
      ]),
      update: (node, r) => {
        setText(node.children[0], r.rail);
        const glyph = node.children[1];
        setText(glyph, r.glyph || '');
        glyph.className = `tree__glyph ${r.cls || ''}`;
        glyph.style.visibility = r.glyph ? 'visible' : 'hidden';
        setText(node.children[2], r.kind.toUpperCase());
        setText(node.children[3], r.name);
        setText(node.children[4], r.meta);
        node.children[4].style.color = r.short ? 'var(--state-failed)' : 'var(--text-faint)';
        const sel = store.get().selection;
        setClass(node, 'is-selected', !!sel && sel.id === r.id);
      },
    });
  }

  return { node: root, render };
}

/* --- events ------------------------------------------------------------------------- */

export function createEvents({ store }) {
  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } });
  const empty = el('div', { class: 'events__empty', text: 'no events yet — the stream fills as the cluster changes' });
  const root = el('div', { class: 'events' }, [list, empty]);

  function render(s) {
    const rows = s.events.filter((e) => (e.ns || 'default') === s.ns).slice(-60).reverse();
    empty.style.display = rows.length ? 'none' : 'block';

    reconcile(list, rows, {
      key: (e) => e.id,
      create: (e) => el('div', {
        class: 'events__row',
        onMouseEnter: () => store.set({ hover: { type: 'pod', id: e.obj } }),
        onMouseLeave: () => store.set({ hover: null }),
      }, [
        el('div', { class: 'events__age' }),
        el('div', { class: 'events__type' }),
        el('div', { class: 'events__reason' }),
        el('div', { class: 'events__obj' }),
        el('div', { class: 'events__msg' }),
      ]),
      update: (node, e) => {
        const warn = e.type === 'Warning';
        setText(node.children[0], fmtAge(s.clock - e.at));
        setText(node.children[1], e.type);
        node.children[1].style.color = warn ? 'var(--state-degraded)' : 'var(--text-ghost)';
        setText(node.children[2], e.reason);
        node.children[2].style.color = warn ? 'var(--state-degraded)' : 'var(--state-done)';
        setText(node.children[3], e.obj || '—');
        setText(node.children[4], e.msg);
      },
    });
  }

  return { node: root, render };
}
