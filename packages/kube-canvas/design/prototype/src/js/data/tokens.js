/* The visual language, in code. Section 04 plus the geometry scale from 07.
 *
 * Every meaning here carries shape or line style as well as hue: the glyph and
 * the border style are the signal, the colour is reinforcement. Nothing in this
 * file may be reduced to colour alone.
 */

export const PHASE = {
  Running:     { glyph: '●', cls: 'ph-Running',     label: 'Running · ready',     tone: 'running' },
  NotReady:    { glyph: '◐', cls: 'ph-NotReady',    label: 'Running · not ready', tone: 'degraded' },
  Pending:     { glyph: '○', cls: 'ph-Pending',     label: 'Pending',                  tone: 'idle' },
  Succeeded:   { glyph: '✓', cls: 'ph-Succeeded',   label: 'Succeeded',                tone: 'done' },
  Failed:      { glyph: '✕', cls: 'ph-Failed',      label: 'Failed',                   tone: 'failed' },
  Terminating: { glyph: '◌', cls: 'ph-Terminating', label: 'Terminating',              tone: 'terminating' },
};

/** Phase order as shown in the legend. */
export const PHASE_ORDER = ['Running', 'NotReady', 'Pending', 'Succeeded', 'Failed', 'Terminating'];

/** What each phase means, for the drawer and the legend tooltip. */
export const PHASE_NOTE = {
  Running:     'Filled dot, solid border. The only phase with a solid border, so ready reads as closed and complete even in greyscale.',
  NotReady:    'Half-filled glyph, dashed border. The container is up but the readiness probe is failing, so the Service edge breaks at the same moment.',
  Pending:     'Hollow ring, dotted border. Lives in the holding area outside every node until a scheduling decision arrives.',
  Succeeded:   'Check glyph, muted fill. Jobs that finished. Stays visible for 60s, then fades to a ghost slot rather than vanishing.',
  Failed:      'Cross glyph, 2px border — the only 2px stroke in the pod set, so failure has weight at any zoom level.',
  Terminating: 'Dotted-circle glyph, name struck through, dashed border. Applied the instant deletionTimestamp is set.',
};

export const EDGE = {
  own: { cls: 'edge--own', hot: 'var(--edge-owns-hot)',    width: 2.5, dash: 'solid',  label: 'owns' },
  sel: { cls: 'edge--sel', hot: 'var(--edge-selects-hot)', width: 2.5, dash: 'dashed', label: 'selects' },
  bad: { cls: 'edge--bad', hot: 'var(--edge-broken-hot)',  width: 3,   dash: 'dashed', label: 'selects · no endpoint' },
};

/** Graph geometry is its own scale, separate from the 2px spacing base. */
export const GEO = {
  pod: 58,
  pitch: 68,          // slot pitch across a node
  row: 66,            // slot pitch down a node
  cols: 4,            // slots per row inside a node container
  nodeW: 300,
  nodeH: 186,
  nodeGap: 30,
  nodeY: 170,
  nodePadX: 14,
  nodePadY: 46,
  ctrlBandY: 14,
  ctrlPitch: 210,
  ctrlX0: 52,
  depW: 150, depH: 46,
  rsW: 120,  rsH: 36,  rsY: 84,
  dsW: 170,  dsH: 46,  dsY: 44,
  svcW: 152, svcH: 70, svcY: 176, svcGap: 86, svcInset: 176,
  holdX: 40, holdW: 430, holdH: 104, holdGap: 22, holdPadX: 14, holdPadY: 24,
  /* 1200 is the canvas width at the specified 1440x900 frame, and the width at
     which three node containers sit in one row. Below it the world narrows and
     the node row wraps rather than forcing a horizontal scroll — vertical is the
     one direction people already expect to scroll. */
  worldMinW: 900, worldMinH: 530,
};

/** Motion values that JavaScript needs to agree with the stylesheet. */
export const MOTION = {
  tick: 120,
  state: 200,
  retract: 420,
  move: 520,
  drawer: 260,
  stagger: 200,
};

/** Compact mode engages above this many pods in the namespace. */
export const COMPACT_AT = 60;
