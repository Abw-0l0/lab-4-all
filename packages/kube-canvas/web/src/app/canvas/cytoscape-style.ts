/**
 * The Cytoscape stylesheet, built at runtime from the CSS custom properties in
 * styles/tokens.css.
 *
 * Cytoscape paints to a canvas and cannot read CSS variables, so the palette has
 * to be handed over as literal values. Reading them from the live document keeps
 * one source of truth for colour and means a theme switch is a restyle rather
 * than a second hard-coded palette that will drift.
 */

import type { StylesheetStyle } from 'cytoscape';

import { GEO } from './geometry';

/** Every rule here is the {selector, style} form. */
type Stylesheet = StylesheetStyle;

export type Tokens = Record<string, string>;

const TOKEN_NAMES = [
  'surface-canvas', 'surface-node', 'surface-panel', 'surface-sunk', 'surface-raised',
  'line', 'line-strong', 'line-node',
  'text', 'text-dim', 'text-faint', 'text-ghost',
  'state-running', 'state-degraded', 'state-failed', 'state-terminating', 'state-done', 'state-idle',
  'run-bg', 'run-bc', 'deg-bg', 'deg-bc', 'idle-bg', 'idle-bc',
  'done-bg', 'done-bc', 'fail-bg', 'fail-bc', 'term-bg', 'term-bc',
  'edge-owns', 'edge-selects', 'edge-broken',
  'edge-owns-hot', 'edge-selects-hot', 'edge-broken-hot',
  'accent', 'accent-soft', 'svc-bg', 'svc-bc', 'svc-fg',
  'ctrl-dep-bg', 'ctrl-dep-bc', 'ctrl-rs-bg', 'ctrl-rs-bc', 'ctrl-ds-bg', 'ctrl-ds-bc',
  'ctrl-rs-fg', 'ctrl-ds-fg',
] as const;

export function readTokens(root: HTMLElement = document.documentElement): Tokens {
  const computed = getComputedStyle(root);
  const tokens: Tokens = {};
  for (const name of TOKEN_NAMES) {
    tokens[name] = computed.getPropertyValue(`--${name}`).trim() || '#888888';
  }
  return tokens;
}

/* Cytoscape paints to a canvas and cannot resolve a CSS variable, so the stack
   is duplicated here. It must stay in step with --mono in styles/tokens.css. */
/* No quotes: Cytoscape validates this itself and rejects a quoted family name,
   silently falling back to its own default. The previous value was quoted too,
   so canvas labels have never actually rendered in the intended face. */
const MONO = 'JetBrains Mono, Consolas, Menlo, monospace';

/** The smallest label on the canvas, in CSS px. Drives SAFE_ZOOM below. */
export const SMALLEST_LABEL_PX = 11;

/**
 * Below this rendered size Cytoscape stops drawing a label entirely. Blank is
 * better than the grey mush that unreadable type turns into — the shapes and
 * border styles still carry the state, which is the whole point of the design's
 * rule that meaning never depends on one channel.
 *
 * This and the canvas's zoom floor are one decision seen from two sides, so
 * SAFE_ZOOM is derived from it rather than picked separately. Picked separately
 * they disagreed: a floor of 0.62 rendered an 11px label at 6.8px, under a
 * threshold of 9 — so every label vanished at exactly the zoom `fit()` lands on.
 */
const MIN_LABEL_PX = 8;

/**
 * The lowest zoom at which the smallest label is still drawn. `fit()` clamps to
 * this, so fitting the graph can never blank it.
 */
export const SAFE_ZOOM = MIN_LABEL_PX / SMALLEST_LABEL_PX;

/** Phase → fill, border colour, border style, glyph colour. Section 04. */
const PHASE_STYLE: Record<string, { bg: string; bc: string; style: string; fg: string; width: number }> = {
  Running: { bg: 'run-bg', bc: 'run-bc', style: 'solid', fg: 'state-running', width: 1.5 },
  NotReady: { bg: 'deg-bg', bc: 'deg-bc', style: 'dashed', fg: 'state-degraded', width: 1.5 },
  Pending: { bg: 'idle-bg', bc: 'idle-bc', style: 'dotted', fg: 'state-idle', width: 1.5 },
  Succeeded: { bg: 'done-bg', bc: 'done-bc', style: 'solid', fg: 'state-done', width: 1.5 },
  // the only 2px stroke in the pod set, so failure has weight at any zoom
  Failed: { bg: 'fail-bg', bc: 'fail-bc', style: 'solid', fg: 'state-failed', width: 2 },
  Terminating: { bg: 'term-bg', bc: 'term-bc', style: 'dashed', fg: 'state-terminating', width: 1.5 },
};

export function buildStylesheet(t: Tokens): Stylesheet[] {
  const phaseRules: Stylesheet[] = Object.entries(PHASE_STYLE).map(([phase, spec]) => ({
    selector: `node.pod.phase-${phase}`,
    style: {
      'background-color': t[spec.bg] ?? '#111',
      'border-color': t[spec.bc] ?? '#333',
      'border-style': spec.style,
      'border-width': spec.width,
      color: t[spec.fg] ?? '#eee',
    },
  })) as Stylesheet[];

  return [
    /* ---------------------------------------------------------- containers */
    {
      selector: 'node.container',
      style: {
        shape: 'round-rectangle',
        'background-color': t['surface-node'] ?? '#111',
        'background-opacity': 1,
        'border-color': t['line-node'] ?? '#263036',
        'border-width': 1,
        'corner-radius': 12,
        padding: GEO.nodePadding,
        'min-width': GEO.nodeMinW,
        'min-height': GEO.nodeMinH,
        label: 'data(label)',
        'font-family': MONO,
        'font-size': 13,
        'min-zoomed-font-size': MIN_LABEL_PX,
        color: t['text-dim'] ?? '#8A9A9D',
        'text-valign': 'top',
        'text-halign': 'center',
        'text-margin-y': 20,
        'text-wrap': 'none',
      },
    },
    {
      selector: 'node.container:childless',
      style: { width: GEO.nodeMinW, height: GEO.nodeMinH },
    },
    {
      selector: 'node.container.unscheduled',
      style: {
        'background-color': t['surface-sunk'] ?? '#0F1315',
        'border-style': 'dashed',
        'border-color': t['text-ghost'] ?? '#3E4B50',
        'border-width': 1.5,
        color: t['text-ghost'] ?? '#3E4B50',
        'min-height': 120,
      },
    },
    {
      selector: 'node.container.not-ready',
      style: { 'border-color': t['state-failed'] ?? '#E85F52' },
    },
    /* The node border brightens for 200ms as it accepts a pod. */
    {
      selector: 'node.container.accepting',
      style: { 'border-color': t['accent'] ?? '#3ECFC4', 'border-width': 2 },
    },

    /* ---------------------------------------------------------------- pods */
    {
      selector: 'node.pod',
      style: {
        shape: 'round-rectangle',
        'corner-radius': 9,
        width: GEO.pod,
        height: GEO.pod,
        /* The label sits BELOW the box, not inside it. A generated pod name does
           not fit in 58px, and the previous attempt to make it fit is what left
           the text unreadable. The square itself still carries the phase through
           its fill and border style; the label carries the glyph and the full
           name, at a size someone can actually read. */
        label: 'data(label)',
        'font-family': MONO,
        'font-size': 11,
        'min-zoomed-font-size': MIN_LABEL_PX,
        'text-wrap': 'wrap',
        'text-max-width': 112,
        /* Generated pod names contain no spaces, so wrapping on whitespace never
           fires and the label runs straight over its neighbour. */
        'text-overflow-wrap': 'anywhere',
        /* Pod labels sit below the box, in the band the service edges cross.
           An outline around the glyphs keeps the name readable where an edge
           passes through it, and reads lighter than a filled panel would. */
        'text-outline-color': t['surface-canvas'] ?? '#0B0F10',
        'text-outline-width': 2.5,
        'text-outline-opacity': 1,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'background-color': t['run-bg'] ?? '#0E1F1E',
        'border-width': 1.5,
        'border-color': t['run-bc'] ?? '#2A6E68',
        color: t['state-running'] ?? '#3ECFC4',
        'transition-property': 'background-color, border-color, border-width, opacity',
        'transition-duration': 200,
      },
    },
    ...phaseRules,
    {
      selector: 'node.pod.terminating',
      style: { opacity: 0.75 },
    },
    /* 3+ restarts inverts the badge so it survives at low zoom. */
    {
      selector: 'node.pod.restarts-high',
      style: {
        'border-color': t['state-failed'] ?? '#E85F52',
        'border-width': 2,
      },
    },

    /* ---------------------------------------------------------- controllers */
    {
      selector: 'node.controller',
      style: {
        shape: 'round-rectangle',
        'corner-radius': 8,
        width: 156,
        height: 48,
        label: 'data(label)',
        'font-family': MONO,
        'font-size': 12,
        'min-zoomed-font-size': MIN_LABEL_PX,
        'text-wrap': 'wrap',
        'text-max-width': 140,
        'text-overflow-wrap': 'anywhere',
        'text-valign': 'center',
        'text-halign': 'center',
        'background-color': t['ctrl-dep-bg'] ?? '#101718',
        'border-width': 1,
        'border-color': t['ctrl-dep-bc'] ?? '#2A4B4A',
        color: t['text'] ?? '#DDE5E3',
      },
    },
    {
      selector: 'node.controller.kind-ReplicaSet',
      style: {
        width: 132,
        height: 40,
        'background-color': t['ctrl-rs-bg'] ?? '#0F1416',
        'border-color': t['ctrl-rs-bc'] ?? '#232D31',
        color: t['text-dim'] ?? '#8A9A9D',
        'font-size': 11,
      },
    },
    {
      selector: 'node.controller.kind-DaemonSet',
      style: {
        'background-color': t['ctrl-ds-bg'] ?? '#160F1C',
        'border-color': t['ctrl-ds-bc'] ?? '#4A3560',
      },
    },
    {
      selector: 'node.controller.kind-Job, node.controller.kind-CronJob',
      style: {
        'background-color': t['done-bg'] ?? '#0F151F',
        'border-color': t['done-bc'] ?? '#34486A',
      },
    },
    {
      selector: 'node.controller.kind-CronJob .kc-kind, node.controller.kind-CronJob',
      style: { 'border-style': 'dashed' },
    },
    {
      selector: 'node.controller.degraded',
      style: { 'border-color': t['state-degraded'] ?? '#E0A33C' },
    },

    /* ----------------------------------------------------------- autoscaler */
    {
      selector: 'node.autoscaler',
      style: {
        shape: 'round-diamond',
        width: 150,
        height: 74,
        label: 'data(label)',
        'font-family': MONO,
        'font-size': 11,
        'min-zoomed-font-size': MIN_LABEL_PX,
        'text-wrap': 'wrap',
        'text-max-width': 140,
        'text-valign': 'center',
        'text-halign': 'center',
        'background-color': t['surface-raised'] ?? '#151A1D',
        'border-width': 1,
        'border-color': t['line-strong'] ?? '#2C363B',
        color: t['text-dim'] ?? '#8A9A9D',
      },
    },
    {
      selector: 'node.autoscaler.degraded',
      style: { 'border-color': t['state-failed'] ?? '#E85F52' },
    },

    /* --------------------------------------------------------- control plane
       Infrastructure, not workload: a cooler fill and a dotted border so it
       reads as the floor the cluster stands on rather than something you
       deployed. */
    {
      selector: 'node.pod.control-plane',
      style: {
        'background-color': t['surface-raised'] ?? '#151A1D',
        'border-color': t['ctrl-ds-fg'] ?? '#C08FE0',
        'border-style': 'dotted',
        'border-width': 1.5,
        color: t['ctrl-ds-fg'] ?? '#C08FE0',
        shape: 'round-hexagon',
        'text-max-width': 112,
      },
    },

    /* ------------------------------------------------------------- services */
    {
      selector: 'node.service',
      style: {
        shape: 'round-rectangle',
        'corner-radius': 8,
        width: 168,
        height: 62,
        label: 'data(label)',
        'font-family': MONO,
        'font-size': 12,
        'min-zoomed-font-size': MIN_LABEL_PX,
        'text-wrap': 'wrap',
        'text-max-width': 152,
        'text-overflow-wrap': 'anywhere',
        'text-valign': 'center',
        'text-halign': 'center',
        'background-color': t['svc-bg'] ?? '#101820',
        'border-width': 1,
        'border-color': t['svc-bc'] ?? '#35506B',
        color: t['text'] ?? '#DDE5E3',
      },
    },
    {
      selector: 'node.service.short',
      style: { 'border-color': t['state-failed'] ?? '#E85F52' },
    },

    /* ---------------------------------------------------------------- edges */
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier',
        'target-arrow-shape': 'none',
        width: 1.5,
        opacity: 1,
        'transition-property': 'line-color, width, opacity',
        'transition-duration': 200,
      },
    },
    {
      selector: 'edge.ownership',
      style: {
        'line-color': t['edge-owns'] ?? '#37474E',
        'line-style': 'solid',
        width: 1.5,
        'curve-style': 'taxi',
        'taxi-direction': 'downward',
        'taxi-turn': 20,
        'taxi-turn-min-distance': 8,
      },
    },
    {
      selector: 'edge.selection',
      style: {
        'line-color': t['edge-selects'] ?? '#6E8FB8',
        'line-style': 'dashed',
        'line-dash-pattern': [5, 4],
        width: 1.5,
        'curve-style': 'unbundled-bezier',
        'control-point-distances': [-40],
        'control-point-weights': [0.5],
      },
    },
    {
      // matches the selector but is out of the endpoints list: thicker, red,
      // and marked at the midpoint — three signals, none of them only colour
      selector: 'edge.selection-stale',
      style: {
        'line-color': t['edge-broken'] ?? '#E85F52',
        'line-style': 'dashed',
        'line-dash-pattern': [6, 5],
        width: 2,
        label: '✕',
        'font-family': MONO,
        'font-size': 11,
        color: t['edge-broken'] ?? '#E85F52',
        'text-background-color': t['surface-canvas'] ?? '#0E1113',
        'text-background-opacity': 1,
        'text-background-padding': 2,
        'text-background-shape': 'roundrectangle',
      },
    },

    /* An autoscaler owns nothing, so its edge must not look like ownership. */
    {
      selector: 'edge.reference',
      style: {
        'line-color': t['ctrl-ds-fg'] ?? '#C08FE0',
        'line-style': 'dotted',
        width: 1.5,
        'curve-style': 'unbundled-bezier',
        'control-point-distances': [30],
        'control-point-weights': [0.5],
      },
    },
    {
      selector: 'edge.reference.hot',
      style: { 'line-color': t['state-terminating'] ?? '#B58BE0' },
    },

    /* Cytoscape hides an element's edges with it, so nothing is left dangling. */
    { selector: '.kc-hidden', style: { display: 'none' } },

    /* -------------------------------------------------------- interactions */
    {
      selector: 'node:selected',
      style: {
        'border-color': t['accent-soft'] ?? '#7FE3DA',
        'border-width': 2.5,
      },
    },
    {
      selector: '.dimmed',
      style: { opacity: 0.14 },
    },
    {
      selector: 'edge.hot',
      style: {
        width: 3,
        'line-color': t['accent-soft'] ?? '#7FE3DA',
        opacity: 1,
        'z-index': 20,
      },
    },
    {
      selector: 'edge.selection.hot',
      style: { 'line-color': t['edge-selects-hot'] ?? '#A9CBF0' },
    },
    {
      selector: 'edge.selection-stale.hot',
      style: { 'line-color': t['edge-broken-hot'] ?? '#FF8B7E' },
    },
    {
      selector: '.entering',
      style: { opacity: 0 },
    },

    /* ------------------------------------------------------- trace overlay */
    {
      selector: 'edge.trace-path',
      style: {
        'line-color': t['accent'] ?? '#3ECFC4',
        width: 3,
        opacity: 0.9,
        'z-index': 30,
        'line-style': 'solid',
      },
    },
    {
      selector: 'edge.trace-blocked',
      style: { 'line-color': t['state-failed'] ?? '#E85F52' },
    },
  ] as Stylesheet[];
}
