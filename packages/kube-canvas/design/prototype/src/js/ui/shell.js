/* Top bar, manifest rail and legend bar. Section 01.
 *
 * The rail is the local filesystem, not the cluster: hovering a manifest lights
 * the objects it produced, which is the only place in the interface where a file
 * and a running object are shown to be the same fact.
 */

import { el, reconcile, setText, setClass } from '../util/dom.js';
import { PHASE, PHASE_ORDER, PHASE_NOTE } from '../data/tokens.js';
import { NAMESPACES, FILES, CLUSTER } from '../data/fixtures.js';
import { nsPods, nsWorkloads, isLive } from '../model/cluster.js';
import { BEATS } from '../sim/scenario.js';

const TONE_VAR = {
  accent: 'var(--accent)',
  degraded: 'var(--state-degraded)',
  ghost: 'var(--text-ghost)',
};

/* --- top bar ------------------------------------------------------------------- */

export function createTopbar({ store, api, scenario }) {
  const watch = el('button', { class: 'watch' }, [el('i'), el('span')]);
  const rate = el('div', { class: 'topbar__meta' });
  const seg = el('div', { class: 'seg', role: 'tablist' });
  const themeBtn = el('button', { class: 'topbar__btn' });
  const playBtn = el('button', { class: 'topbar__btn', style: { minWidth: '72px' } });

  const beatSel = el('select', { class: 'topbar__btn', 'aria-label': 'jump to scenario beat' },
    [el('option', { value: '', text: 'beat…' })].concat(
      BEATS.map((b) => el('option', { value: b.key, text: b.label })),
    ));
  beatSel.addEventListener('change', () => {
    if (!beatSel.value) return;
    scenario.goTo(beatSel.value);
    beatSel.value = '';
  });

  const speedSel = el('select', { class: 'topbar__btn', 'aria-label': 'scenario speed' },
    ['0.5', '1', '2'].map((v) => el('option', { value: v, text: `${v}×` })));
  speedSel.value = '1';
  speedSel.addEventListener('change', () => scenario.setSpeed(Number(speedSel.value)));

  for (const view of ['graph', 'tree', 'events']) {
    seg.append(el('button', {
      text: view, role: 'tab', onClick: () => store.set({ view }),
      dataset: { view },
    }));
  }

  watch.addEventListener('click', () => {
    const s = store.get();
    if (s.connected) api.disconnect();
    else api.reconnect();
  });

  themeBtn.addEventListener('click', () => {
    const next = store.get().theme === 'dark' ? 'light' : 'dark';
    store.set({ theme: next });
  });

  playBtn.addEventListener('click', () => scenario.toggle());

  const root = el('div', { class: 'topbar' }, [
    el('div', { class: 'topbar__dots' }, [el('i'), el('i'), el('i')]),
    el('div', { class: 'vrule' }),
    el('div', { class: 'topbar__brand', text: 'kube-canvas' }),
    watch,
    rate,
    el('div', { class: 'grow' }),
    playBtn, beatSel, speedSel,
    seg,
    themeBtn,
  ]);

  function render(s) {
    setClass(watch, 'watch--down', !s.connected);
    setText(watch.querySelector('span'), s.connected ? `watching · ${CLUSTER.context}` : `unreachable · ${CLUSTER.context}`);
    watch.title = s.connected ? 'click to simulate losing the API server' : 'click to reconnect';
    setText(rate, s.connected
      ? `events ${8 + (Math.floor(s.clock) % 7)}/s · resync 0.4s`
      : `retrying every 3s · attempt ${s.attempts || 1}`);
    setText(playBtn, s.running ? '❙❙ pause' : '▶ play');
    playBtn.title = 'the scenario loop — pauses automatically when you type a command';
    setText(themeBtn, s.theme === 'dark' ? '◐ dark' : '◑ light');
    for (const btn of seg.children) {
      btn.setAttribute('aria-selected', String(btn.dataset.view === s.view));
    }
  }

  return { node: root, render };
}

/* --- manifest rail ---------------------------------------------------------------- */

export function createRail({ store, api }) {
  const nsName = el('div', { class: 'mono', text: 'default' });
  const alts = el('div', { class: 'ns-alts' });
  const files = el('div', { class: 'rail__files' });
  const foot = el('div', { class: 'rail__foot' }, [el('div'), el('button', { class: 'faint', text: '◧ collapse' })]);
  const dir = el('div', { class: 'mono-micro faint', style: { letterSpacing: '0' } });

  const current = el('button', { class: 'ns-current' }, [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
      el('div', { class: 'ns-current__mark' }), nsName,
    ]),
    el('div', { class: 'faint', style: { fontSize: '11px' }, text: '▾' }),
  ]);
  current.addEventListener('click', () => cycleNamespace());

  const root = el('div', { class: 'rail' }, [
    el('div', { class: 'rail__ns' }, [
      el('div', { class: 'section-label', text: 'Namespace' }),
      current,
      alts,
    ]),
    el('div', { class: 'rail__head' }, [
      el('div', { class: 'section-label', text: 'Manifests' }),
      dir,
    ]),
    files,
    foot,
  ]);

  foot.lastChild.addEventListener('click', () => store.set({ railCollapsed: true }));

  function cycleNamespace() {
    const s = store.get();
    const i = NAMESPACES.indexOf(s.ns);
    switchTo(NAMESPACES[(i + 1) % NAMESPACES.length]);
  }

  function switchTo(ns) {
    store.set({ ns, selection: null, hover: null });
    api.log(`$ kubectl config set-context --current --namespace=${ns}`, 'cmd');
    api.log(`Context "${CLUSTER.context}" modified.`, 'out');
  }

  function render(s) {
    setText(nsName, s.ns);
    setText(dir, s.ns === 'default' ? '~/dev/shop' : `~/dev/${s.ns}`);

    reconcile(alts, NAMESPACES.filter((n) => n !== s.ns), {
      key: (n) => n,
      create: (n) => el('button', { text: n, onClick: () => switchTo(n) }),
      update: (node, n) => setText(node, n),
    });

    const list = FILES[s.ns] || [];
    reconcile(files, list, {
      key: (f) => f.name,
      create: (f) => {
        const node = el('button', { class: 'file' }, [
          el('div', { class: 'file__icon' }),
          el('div', { class: 'file__name' }),
          el('div', { class: 'file__tint' }),
        ]);
        node.addEventListener('mouseenter', () => store.set({ hover: { type: 'file', id: f.name, owns: f.owns || [] } }));
        node.addEventListener('mouseleave', () => store.set({ hover: null }));
        node.addEventListener('click', () => openFile(f));
        return node;
      },
      update: (node, f) => {
        setText(node.children[0], f.icon);
        setText(node.children[1], f.name);
        node.children[1].style.paddingLeft = f.depth ? '10px' : '0';
        const st = fileState(store.get(), f);
        setText(node.children[2], st.tint);
        node.children[2].style.color = TONE_VAR[st.tone] || 'var(--text-ghost)';
        const h = store.get().hover;
        setClass(node, 'is-linked', !!h && h.type === 'file' && h.id === f.name);
        node.title = st.title;
      },
    });

    setText(foot.firstChild, `${nsPods(s).filter(isLive).length} pods · ${s.nodes.length} nodes`);
  }

  /** A file's tint is live: applied, drifted, or waiting to be applied. */
  function fileState(s, f) {
    if (!f.owns || !f.owns.length) {
      return { tint: f.tint, tone: f.tone, title: f.tint === 'not applied' ? 'click to apply' : f.name };
    }
    const objs = f.owns.map((id) => s.workloads.find((w) => w.id === id) || s.services.find((v) => v.id === id)).filter(Boolean);
    if (!objs.length || objs.every((o) => o.gone)) return { tint: 'not applied', tone: 'ghost', title: 'click to apply' };
    const drifted = objs.some((o) => o.baseReplicas != null && o.replicas !== o.baseReplicas);
    if (drifted) return { tint: 'drift', tone: 'degraded', title: 'live spec differs from this file · click to reconcile' };
    return { tint: f.tint === 'managed' ? 'managed' : 'applied', tone: f.tint === 'managed' ? 'ghost' : 'accent', title: 'click to select' };
  }

  function openFile(f) {
    const s = store.get();
    if (!f.owns || !f.owns.length) {
      api.log(`$ kubectl apply -f ${f.name}`, 'cmd');
      api.log(`nothing to apply — ${f.name} declares no workload in this build`, 'hint');
      return;
    }
    const st = fileState(s, f);
    if (st.tint === 'not applied' || st.tint === 'drift') {
      api.log(`$ kubectl apply -f ${f.name}`, 'cmd');
      for (const id of f.owns) {
        const w = s.workloads.find((v) => v.id === id);
        if (w) {
          if (w.replicas !== w.baseReplicas) api.scale(w.id, w.baseReplicas);
          api.applyWorkload(w.id);
        } else {
          store.set((prev) => ({ services: prev.services.map((v) => (v.id === id ? { ...v, gone: false } : v)) }));
          const svc = s.services.find((v) => v.id === id);
          if (svc) api.log(`service/${svc.name} created`, 'ok');
        }
      }
      return;
    }
    const first = f.owns[0];
    const isSvc = s.services.some((v) => v.id === first);
    store.set({ selection: { kind: isSvc ? 'svc' : 'ctrl', id: first }, drawerTab: 'overview' });
  }

  return { node: root, render, switchTo };
}

/* --- collapsed rail ---------------------------------------------------------------- */

export function createRailStub({ store }) {
  const root = el('button', {
    class: 'rail',
    style: {
      width: '30px', alignItems: 'center', paddingTop: '12px', cursor: 'pointer',
      writingMode: 'vertical-rl', fontFamily: 'var(--mono)', fontSize: '10px',
      letterSpacing: '.14em', color: 'var(--text-faint)',
    },
    text: '▶ MANIFESTS',
    onClick: () => store.set({ railCollapsed: false }),
  });
  return { node: root, render() {} };
}

/* --- legend bar ---------------------------------------------------------------------- */

export function createLegend({ store }) {
  const phases = el('div', { class: 'legend__phases' });
  const counts = el('div', { class: 'mono', style: { fontSize: '10px', lineHeight: '14px', color: 'var(--text-ghost)' } });

  const root = el('div', { class: 'legend' }, [
    el('div', { class: 'section-label', text: 'Legend' }),
    el('div', { class: 'legend__item' }, [el('div', { class: 'legend__line legend__line--owns' }), el('div', { text: 'owns' })]),
    el('div', { class: 'legend__item' }, [el('div', { class: 'legend__line legend__line--selects' }), el('div', { text: 'selects' })]),
    el('div', { class: 'legend__item' }, [
      el('div', { class: 'legend__line legend__line--broken' }),
      el('div', { class: 'legend__break', text: '✕' }),
      el('div', { text: 'selects, not ready' }),
    ]),
    el('div', { class: 'vrule' }),
    phases,
    el('div', { class: 'grow', style: { flex: '1 1 auto' } }),
    counts,
    el('div', { class: 'mono', style: { fontSize: '10px', lineHeight: '14px', color: 'var(--text-ghost)' }, text: '↻n = restarts' }),
  ]);

  for (const key of PHASE_ORDER) {
    const ph = PHASE[key];
    phases.append(el('div', { class: 'legend__item', title: PHASE_NOTE[key] }, [
      el('div', { class: `legend__swatch ${ph.cls}`, text: ph.glyph }),
      el('div', { text: ph.label.replace('Running · ready', 'Running').replace('Running · not ready', 'not ready') }),
    ]));
  }

  function render(s) {
    const pods = nsPods(s).filter(isLive);
    const bad = pods.filter((p) => !p.ready || p.phase === 'Failed').length;
    setText(counts, bad ? `${bad} of ${pods.length} not ready` : `${pods.length} pods · ${nsWorkloads(s).length} workloads`);
    counts.style.color = bad ? 'var(--state-degraded)' : 'var(--text-ghost)';
  }

  return { node: root, render };
}
