import type { NodeName, Place } from "./sim";

/** Geometry of the network drawing: boxes are measured from the page, wires run between them. */

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** the node it is drawn in, if any */
  node?: NodeName;
}
export interface Geometry {
  width: number;
  height: number;
  /** boxes by place: laptop, lb, rules:<node>, pod:<name> */
  at: Record<string, Box>;
  nodes: Record<NodeName, Box>;
}

const midX = (b: Box) => (b.left + b.right) / 2;
const midY = (b: Box) => (b.top + b.bottom) / 2;
const isOutside = (p: Place) => p === "laptop" || p === "lb" || p === "lost";

/** on phones the outside boxes sit above the nodes, on wide screens beside them */
const stacked = (g: Geometry) => (g.at.laptop?.bottom ?? 0) <= g.nodes["node-1"].top;

/** each node's own network: a vertical wire next to its pods, on the side that faces the other node */
const busX = (g: Geometry, n: NodeName) => (n === "node-1" ? (g.at["rules:node-1"]!.right + g.nodes["node-1"].right) / 2 : (g.at["rules:node-2"]!.left + g.nodes["node-2"].left) / 2);
/** where a pod or the rules box plugs into that wire */
const plug = (b: Box): Point => ({ x: b.node === "node-1" ? b.right : b.left, y: midY(b) });
/** the wire that joins the nodes */
const linkY = (g: Geometry) => midY(g.at["rules:node-1"]!);

const laneX = (g: Geometry) => (g.at.laptop!.right + g.nodes["node-1"].left) / 2;
const laneY = (g: Geometry) => (stacked(g) ? (g.at.laptop!.bottom + g.nodes["node-1"].top) / 2 : g.nodes["node-1"].top - 10);
/** outside traffic enters a node from above */
const door = (g: Geometry, n: NodeName): Point => ({ x: g.at[`rules:${n}`]!.right - (stacked(g) ? 10 : 22), y: g.at[`rules:${n}`]!.top });

/** from an outside box to the shared lane above the nodes */
const toLane = (g: Geometry, b: Box): Point[] =>
  stacked(g)
    ? [{ x: midX(b), y: b.bottom }, { x: midX(b), y: laneY(g) }]
    : [{ x: b.right, y: midY(b) }, { x: laneX(g), y: midY(b) }, { x: laneX(g), y: laneY(g) }];

const lostPoint = (g: Geometry): Point => (stacked(g) ? { x: midX(g.at.laptop!) + 60, y: laneY(g) } : { x: laneX(g), y: laneY(g) });

/** where a packet first shows up, before it has moved: just outside its box, on the wire */
export function rest(g: Geometry, p: Place): Point | undefined {
  if (p === "lost") return lostPoint(g);
  const b = g.at[p];
  if (!b) return undefined;
  if (isOutside(p)) return settle(toLane(g, b).reverse()).at(-1);
  const q = plug(b);
  return settle([{ x: busX(g, b.node!), y: q.y }, q]).at(-1);
}

/** pulls both ends of a path off the boxes, so the packet sits on the wire and never covers text */
export function settle(pts: Point[], gap = 8): Point[] {
  const pull = (end: Point, next: Point): Point => {
    const d = Math.hypot(next.x - end.x, next.y - end.y);
    return d ? { x: end.x + ((next.x - end.x) * Math.min(gap, d)) / d, y: end.y + ((next.y - end.y) * Math.min(gap, d)) / d } : end;
  };
  if (pts.length < 2) return pts;
  return [pull(pts[0]!, pts[1]!), ...pts.slice(1, -1), pull(pts.at(-1)!, pts.at(-2)!)];
}

function outsideRoute(g: Geometry, a: Place, b: Place): Point[] | undefined {
  if (b === "lost") return a === "laptop" ? [...toLane(g, g.at.laptop!), lostPoint(g)] : undefined;
  if (isOutside(a) && isOutside(b)) {
    const [from, to] = [toLane(g, g.at[a]!)[0]!, toLane(g, g.at[b]!)[0]!];
    return stacked(g) ? [from, { x: from.x, y: laneY(g) }, { x: to.x, y: laneY(g) }, to] : [from, { x: laneX(g), y: from.y }, { x: laneX(g), y: to.y }, to];
  }
  const box = g.at[a];
  const inner = g.at[b];
  if (!box || !inner) return undefined;
  const d = door(g, inner.node!);
  return [...toLane(g, box), { x: d.x, y: laneY(g) }, d];
}

/** the wires a packet follows from one place to the next */
export function route(g: Geometry, a: Place, b: Place): Point[] | undefined {
  if (isOutside(a)) return outsideRoute(g, a, b);
  if (isOutside(b)) return outsideRoute(g, b, a)?.reverse();
  const from = g.at[a];
  const to = g.at[b];
  if (!from || !to) return undefined;
  const [n1, n2] = [from.node!, to.node!];
  const [p, q] = [plug(from), plug(to)];
  if (n1 === n2) return [p, { x: busX(g, n1), y: p.y }, { x: busX(g, n1), y: q.y }, q];
  return [p, { x: busX(g, n1), y: p.y }, { x: busX(g, n1), y: linkY(g) }, { x: busX(g, n2), y: linkY(g) }, { x: busX(g, n2), y: q.y }, q];
}

export const line = (pts: Point[]) => pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

/** every wire in the picture, drawn once in grey */
export function wiring(g: Geometry): string {
  const d: string[] = [];
  for (const n of ["node-1", "node-2"] as const) {
    const plugs = Object.values(g.at).filter((b) => b.node === n).map(plug);
    const x = busX(g, n);
    const ys = plugs.map((p) => p.y);
    d.push(line([{ x, y: Math.min(...ys) }, { x, y: Math.max(...ys) }]), ...plugs.map((p) => line([{ x, y: p.y }, p])));
    d.push(line(outsideRoute(g, "laptop", `rules:${n}`)!));
  }
  d.push(line([{ x: busX(g, "node-1"), y: linkY(g) }, { x: busX(g, "node-2"), y: linkY(g) }]));
  if (g.at.lb) d.push(line(outsideRoute(g, "lb", "rules:node-1")!));
  return d.join(" ");
}
