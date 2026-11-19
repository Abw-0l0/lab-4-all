/**
 * Graph geometry, straight from section 07 of the design spec.
 *
 * Pods sit on a deterministic slot grid inside their Node container — pod 58px,
 * slot pitch 68px, four to a row. That is a *specified* layout, and it is also
 * the only kind dagre cannot express: cytoscape-dagre lays out a DAG and has no
 * notion of compound containment, so asking it to place pods inside Node boxes
 * produces parents that stretch across each other.
 *
 * So the work is split where each tool is actually good:
 *   dagre  → the controller ownership DAG (Deployment → ReplicaSet), which is a
 *            real DAG of unknown depth and exactly what dagre is for.
 *   slots  → containment, which is a grid the design already specifies.
 *
 * Both are incremental: a delta re-slots only the containers it touched and
 * re-runs dagre only when the controller DAG itself changed.
 */

export const GEO = {
  pod: 58,
  /* A generated pod name is ~20 monospace characters, which is about 110px at
     the label size. The pitch has to clear that, or two neighbours' names
     overlap and the one thing you came to read is the thing you cannot. */
  pitch: 126,
  /* Pod labels render below the box, so rows need clearance for a wrapped
     two-line name as well as the 58px pod itself. */
  row: 96,
  cols: 3,

  nodeMinW: 340,
  nodeMinH: 210,
  nodePadding: 20,
  nodeGapX: 46,
  nodeGapY: 44,

  /** y of the node-container band; the controller band sits above it. */
  nodeBandY: 360,
  controllerBandY: 90,

  serviceGapY: 96,
  serviceInset: 260,

  /* The holding area sits clearly below the node row, not tucked under the
     first container where it reads as a nested box. */
  unscheduledGapY: 130,
} as const;

/** Where a pod sits inside its container, by slot index. */
export function slotOffset(slot: number): { dx: number; dy: number } {
  return {
    dx: (slot % GEO.cols) * GEO.pitch,
    dy: Math.floor(slot / GEO.cols) * GEO.row,
  };
}

/** Width and height a container needs for `count` pods on the slot grid. */
export function containerSize(count: number): { width: number; height: number } {
  const columns = Math.max(1, Math.min(GEO.cols, count));
  const rows = Math.max(1, Math.ceil(count / GEO.cols));
  return {
    width: Math.max(GEO.nodeMinW, columns * GEO.pitch + GEO.nodePadding * 2),
    height: Math.max(GEO.nodeMinH, rows * GEO.row + GEO.nodePadding * 2 + 20),
  };
}
