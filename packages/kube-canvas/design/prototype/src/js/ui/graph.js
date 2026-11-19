/* The graph canvas.
 *
 * Layers, back to front: edges, break markers, edge hit areas, node containers
 * and the holding area, controllers, services, pods, then the hovered edge and
 * its tooltip on top of everything. Each layer is reconciled by key so elements
 * survive between renders and their CSS transitions actually have something to
 * interpolate.
 */

import { el, reconcile, setText, setClass, setStyle } from '../util/dom.js';
import { PHASE, EDGE, GEO, MOTION } from '../data/tokens.js';
import {
  layout, buildEdges, relatedSet, dimmed, endpointsFor, nsPods, nameOf, isLive,
} from '../model/cluster.js';

const DRAWER_W = 460;

export function createGraph({ store, api }) {
  const world = el('div', { class: 'canvas__world' });
  const root = el('div', { class: 'canvas' }, [world]);

  const layers = {
    own:   el('div'),
    sel:   el('div'),
    bad:   el('div'),
    marks: el('div'),
    hits:  el('div'),
    nodes: el('div'),
    hold:  el('div'),
    ctrls: el('div'),
    svcs:  el('div'),
    pods:  el('div'),
    hot:   el('div'),
  };
  for (const layer of Object.values(layers)) world.append(layer);

  root.addEventListener('mouseleave', () => store.set({ hover: null }));

  const hover = (type, id, owns) => () => {
    const h = store.get().hover;
    if (h && h.type === type && h.id === id) return;
    store.set({ hover: { type, id, owns } });
  };
  const select = (kind, id) => (ev) => {
    ev.stopPropagation();
    const cur = store.get().selection;
    store.set({ selection: cur && cur.kind === kind && cur.id === id ? null : { kind, id }, drawerTab: 'overview' });
  };

  /* --- edge helpers ----------------------------------------------------------- */

  const place = (node, e, scale) => {
    setStyle(node, 'width', `${e.len}px`);
    setStyle(node, 'transform',
      `translate(${e.x}px,${e.y}px) rotate(${e.deg}deg)${scale == null ? '' : ` scaleX(${scale})`}`);
  };

  function edgeLayer(container, list, cls) {
    reconcile(container, list, {
      key: (e) => e.id,
      create: () => el('div', { class: `edge ${cls}` }),
      update: (node, e) => {
        place(node, e, e.alive ? 1 : 0);
        setStyle(node, 'opacity', String(e.alive ? e.opacity : 0));
      },
    });
  }

  /* --- render ------------------------------------------------------------------ */

  let lastFlash = 0;

  function render(s, stage) {
    const L = layout(s, stage);
    const edges = buildEdges(s, L);
    const related = relatedSet(s, s.hover, edges);
    const hotId = s.hover && s.hover.type === 'edge' ? s.hover.id : null;

    setStyle(world, 'width', `${L.world.w}px`);
    setStyle(world, 'height', `${L.world.h}px`);
    setClass(root, 'is-frozen', !s.connected);

    /* the drawer never covers its subject: pan the world left only as far as it
       takes to keep the selected object clear of the panel */
    setStyle(world, 'transform', `translateX(${panFor(s, L, stage)}px)`);

    /* edges, split by type so the stacking order is stable */
    const own = [], sel = [], bad = [], hot = [];
    for (const e of edges) {
      const decorated = { ...e, opacity: dimmed(1, related, e.id) };
      if (e.id === hotId) hot.push(decorated);
      else if (e.type === 'own') own.push(decorated);
      else if (e.type === 'sel') sel.push(decorated);
      else bad.push(decorated);
    }
    edgeLayer(layers.own, own, 'edge--own');
    edgeLayer(layers.sel, sel, 'edge--sel');
    edgeLayer(layers.bad, bad, 'edge--bad');

    /* a break marker sits at the midpoint of every broken selection edge */
    reconcile(layers.marks, bad.concat(hot.filter((e) => e.type === 'bad')), {
      key: (e) => `m:${e.id}`,
      create: () => el('div', { class: 'edge-break', text: '✕' }),
      update: (node, e) => {
        setStyle(node, 'transform', `translate(${e.mx}px,${e.my}px)`);
        setStyle(node, 'opacity', String(e.alive ? e.opacity : 0));
      },
    });

    /* fat invisible hit areas — a 1.5px line is not a hover target */
    reconcile(layers.hits, edges.filter((e) => e.alive), {
      key: (e) => `h:${e.id}`,
      create: (e) => el('div', { class: 'edge-hit', onMouseEnter: hover('edge', e.id) }),
      update: (node, e) => place(node, e, 1),
    });

    /* node containers */
    reconcile(layers.nodes, L.nodes, {
      key: (n) => n.id,
      create: (n) => {
        const box = el('div', { class: 'node-box' }, [
          el('div', { class: 'node-box__head' }, [
            el('div', { class: 'node-box__mark' }),
            el('div', { class: 'node-box__id' }),
            el('div', { class: 'grow' }),
            el('div', { class: 'node-box__load' }),
          ]),
          el('div', { class: 'node-box__meta' }),
          el('button', {
            class: 'node-box__hit', 'aria-label': `node ${n.id}`,
            onMouseEnter: hover('node', n.id), onClick: select('node', n.id),
          }),
        ]);
        return box;
      },
      update: (node, n, i) => {
        Object.assign(node.style, { left: `${n.x}px`, top: `${n.y}px`, width: `${n.w}px`, height: `${n.h}px` });
        setText(node.querySelector('.node-box__id'), n.id);
        setText(node.querySelector('.node-box__load'), `cpu ${n.cpu}%`);
        setText(node.querySelector('.node-box__meta'), `NODE · ${n.role} · ${n.ready ? 'Ready' : 'NotReady'}`);
        // the node border brightens for 200ms as it accepts a pod
        setClass(node, 'is-accepting', s.accepting === i);
        // containers are the ground the graph stands on, so they never dim
      },
    });

    /* holding area — only drawn when something is actually waiting */
    const waiting = L.pods.filter((p) => p.node == null && isLive(p)).length;
    reconcile(layers.hold, waiting ? [L.holding] : [], {
      key: () => 'holding',
      create: () => el('div', { class: 'holding' }, [
        el('div', { class: 'holding__head' }, [
          el('div', { class: 'mono-micro', style: { color: 'var(--text-ghost)' }, text: 'HOLDING AREA · UNSCHEDULED' }),
          el('div', { class: 'mono-micro ghost', text: 'no node assigned yet' }),
        ]),
      ]),
      update: (node, h) => {
        Object.assign(node.style, { left: `${h.x}px`, top: `${h.y}px`, width: `${h.w}px`, height: `${h.h}px` });
      },
    });

    /* controllers */
    reconcile(layers.ctrls, L.ctrls, {
      key: (c) => c.id,
      create: (c) => el('button', {
        class: 'ctrl', onMouseEnter: hover('ctrl', c.id), onClick: select('ctrl', c.id),
      }, [
        el('div', { class: 'ctrl__head' }, [
          el('div', { class: 'ctrl__kind' }),
          el('div', { class: 'grow' }),
          el('div', { class: 'ctrl__scale' }),
        ]),
        el('div', { class: 'ctrl__name' }),
      ]),
      update: (node, c) => {
        const dead = !!s.dead[c.id];
        node.className = `ctrl ctrl--${c.kind}`;
        setClass(node, 'is-hot', s.hover && s.hover.id === c.id);
        setClass(node, 'is-dead', dead);
        setClass(node, 'is-selected', s.selection && s.selection.kind === 'ctrl' && s.selection.id === c.id);
        Object.assign(node.style, { left: `${c.x}px`, top: `${c.y}px`, width: `${c.w}px`, height: `${c.h}px` });
        setStyle(node, 'opacity', String(dimmed(dead ? 0.25 : 1, related, c.id)));
        setStyle(node, 'transform', `scale(${dead ? 0.94 : 1})`);
        setText(node.querySelector('.ctrl__kind'), c.kind);
        setText(node.querySelector('.ctrl__scale'), c.scale);
        setText(node.querySelector('.ctrl__name'), c.name);
      },
    });

    /* services */
    const livePods = nsPods(s);
    reconcile(layers.svcs, L.svcs, {
      key: (v) => v.id,
      create: (v) => el('button', {
        class: 'svc', onMouseEnter: hover('svc', v.id), onClick: select('svc', v.id),
      }, [
        el('div', { class: 'svc__head' }, [
          el('div', { class: 'svc__ring' }),
          el('div', { class: 'svc__kind', text: 'SERVICE' }),
        ]),
        el('div', { class: 'svc__name' }),
        el('div', { class: 'svc__ep' }),
      ]),
      update: (node, v) => {
        const { mine, ready } = endpointsFor(s, v, livePods);
        Object.assign(node.style, { left: `${v.x}px`, top: `${v.y}px`, width: `${v.w}px` });
        setStyle(node, 'opacity', String(dimmed(1, related, v.id)));
        setClass(node, 'is-hot', s.hover && s.hover.id === v.id);
        setClass(node, 'is-selected', s.selection && s.selection.kind === 'svc' && s.selection.id === v.id);
        setText(node.querySelector('.svc__name'), v.name);
        const ep = node.querySelector('.svc__ep');
        setText(ep, `${ready.length}/${mine.length} endpoints`);
        setClass(ep, 'is-short', ready.length < mine.length);
      },
    });

    /* pods */
    reconcile(layers.pods, L.pods, {
      key: (p) => p.id,
      create: (p) => el('button', {
        class: 'pod', onMouseEnter: hover('pod', p.id), onClick: select('pod', p.id),
      }, [
        el('div', { class: 'pod__top' }, [
          el('div', { class: 'pod__glyph' }),
          el('div', { class: 'pod__rs' }),
        ]),
        el('div', { class: 'pod__name' }),
      ]),
      update: (node, p) => {
        const ph = PHASE[p.phase] || PHASE.Running;
        node.className = `pod ${ph.cls}`;
        setClass(node, 'is-terminating', p.phase === 'Terminating');
        setClass(node, 'is-selected', s.selection && s.selection.kind === 'pod' && s.selection.id === p.id);
        setStyle(node, 'opacity', String(dimmed(p.o, related, p.id)));
        setStyle(node, 'transform', `translate(${p.x}px,${p.y}px) scale(${p.s})`);
        setText(node.querySelector('.pod__glyph'), ph.glyph);
        setText(node.querySelector('.pod__name'), p.id.split('-').pop());
        const rs = node.querySelector('.pod__rs');
        setText(rs, p.restarts > 0 ? `↻${p.restarts}` : '');
        setClass(rs, 'is-hot', p.restarts >= 3);
        node.title = `${p.id} · ${ph.label}${p.restarts ? ` · ${p.restarts} restarts` : ''}`;
      },
    });

    /* the hovered edge, redrawn on top with both ends marked and named */
    reconcile(layers.hot, hot, {
      key: (e) => `hot:${e.id}`,
      create: () => {
        const line = el('div', { class: 'edge-hot' });
        const src  = el('div', { class: 'edge-cap edge-cap--src' });
        const dst  = el('div', { class: 'edge-cap edge-cap--dst' });
        const tip  = el('div', { class: 'edge-tip' }, [
          el('div', { class: 'edge-tip__from dim' }),
          el('div', { class: 'edge-tip__rel' }),
          el('div', { class: 'edge-tip__to' }),
        ]);
        const group = el('div');
        group.append(line, src, dst, tip);
        return group;
      },
      update: (node, e) => {
        const st = EDGE[e.type];
        const line = node.querySelector('.edge-hot');
        place(line, e, null);
        Object.assign(line.style, {
          borderTopWidth: `${st.width}px`, borderTopStyle: st.dash, borderTopColor: st.hot,
        });
        const src = node.querySelector('.edge-cap--src');
        const dst = node.querySelector('.edge-cap--dst');
        src.style.transform = `translate(${e.x}px,${e.y}px)`;
        dst.style.transform = `translate(${e.x2}px,${e.y2}px)`;
        src.style.border = `2px solid ${st.hot}`;
        dst.style.border = `2px solid ${st.hot}`;
        const tip = node.querySelector('.edge-tip');
        tip.style.transform = `translate(${e.mx}px,${e.my}px)`;
        tip.style.border = `1px solid ${st.hot}`;
        setText(tip.querySelector('.edge-tip__from'), nameOf(s, e.src));
        const rel = tip.querySelector('.edge-tip__rel');
        setText(rel, `— ${st.label} →`);
        rel.style.color = st.hot;
        setText(tip.querySelector('.edge-tip__to'), nameOf(s, e.dst));
      },
    });

    /* an event landing while the drawer is open flashes the matching object once */
    if (s.flash && s.flash.seq !== lastFlash) {
      lastFlash = s.flash.seq;
      if (s.selection) flashObject(s.flash.id);
    }
  }

  function flashObject(id) {
    const pool = layers.pods.__kcPool;
    const node = pool && pool.get(id);
    if (!node) return;
    node.classList.remove('is-flash');
    void node.offsetWidth; // restart the animation
    node.classList.add('is-flash');
    setTimeout(() => node.classList.remove('is-flash'), MOTION.state + 60);
  }

  /** How far to pan so an open drawer does not sit on top of the selection. */
  function panFor(s, L, stage) {
    if (!s.selection) return 0;
    const subject = subjectRight(s, L);
    if (subject == null) return 0;
    const free = stage.w - subject;
    if (free >= DRAWER_W) return 0;
    return -Math.min(DRAWER_W, DRAWER_W - free + 24);
  }

  function subjectRight(s, L) {
    const { kind, id } = s.selection;
    if (kind === 'pod') {
      const p = L.pods.find((x) => x.id === id);
      return p ? p.x + GEO.pod : null;
    }
    if (kind === 'ctrl') {
      const c = L.ctrls.find((x) => x.id === id);
      return c ? c.x + c.w : null;
    }
    if (kind === 'svc') {
      const v = L.svcs.find((x) => x.id === id);
      return v ? v.x + v.w : null;
    }
    if (kind === 'node') {
      const n = L.nodes.find((x) => x.id === id);
      return n ? n.x + n.w : null;
    }
    return null;
  }

  return { node: root, render };
}
