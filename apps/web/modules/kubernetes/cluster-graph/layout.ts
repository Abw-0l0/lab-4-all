import { endpoints, type Cluster } from "./sim";

export const ROW = 54;
export const NODE_W = 196;
export const NODE_H = 38;
export const COL_X = { deployment: 0, replicaset: 250, pod: 500, service: 764 } as const;
export const WIDTH = COL_X.service + NODE_W;
const TOP = 34; // room for column headings

export interface Placed {
  key: string;
  label: string;
  sub?: string;
  x: number;
  y: number;
}
export interface Edge {
  key: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  kind: "owns" | "selects";
  faded: boolean;
}
export interface Layout {
  height: number;
  deployments: Placed[];
  replicaSets: Placed[];
  pods: (Placed & { phase: Cluster["pods"][number]["phase"] })[];
  services: (Placed & { endpoints: number; selector: string })[];
  edges: Edge[];
}

const mean = (ns: number[]) => ns.reduce((a, b) => a + b, 0) / ns.length;

/** columns left to right: Deployment -> ReplicaSet -> Pod -> Service. Rows are shared so ownership edges stay short. */
export function layout(c: Cluster): Layout {
  let row = 0;
  const podPlaced: Layout["pods"] = [];
  const rsPlaced: Placed[] = [];
  const rsY = new Map<string, number>();

  for (const rs of c.replicaSets) {
    const pods = c.pods.filter((p) => p.owner === rs.name);
    const start = row;
    for (const p of pods) {
      podPlaced.push({ key: p.name, label: p.name, x: COL_X.pod, y: TOP + row * ROW, phase: p.phase, sub: p.phase === "CrashLoop" ? "CrashLoopBackOff" : p.phase });
      row += 1;
    }
    if (pods.length === 0) row += 1;
    const y = TOP + ((start + row - 1) / 2) * ROW;
    rsY.set(rs.name, y);
    rsPlaced.push({ key: rs.name, label: rs.name, x: COL_X.replicaset, y });
  }

  const depPlaced: Placed[] = c.deployments.map((d) => {
    const ys = c.replicaSets.filter((r) => r.owner === d.name).map((r) => rsY.get(r.name)!);
    const y = ys.length ? mean(ys) : TOP + row * ROW;
    return { key: d.name, label: d.name, sub: `${d.replicas} replica${d.replicas === 1 ? "" : "s"}`, x: COL_X.deployment, y };
  });

  // Services sit next to the pods they select; unmatched ones go below and stay clearly unconnected
  const podY = new Map(podPlaced.map((p) => [p.key, p.y]));
  const svcWanted = c.services.map((s) => {
    const eps = endpoints(c, s);
    const ys = eps.map((p) => podY.get(p.name)!).filter((y) => y !== undefined);
    return { s, eps, y: ys.length ? mean(ys) : Infinity };
  });
  svcWanted.sort((a, b) => a.y - b.y);
  let floor = TOP - ROW;
  let tail = TOP + Math.max(row, 1) * ROW;
  const svcPlaced: Layout["services"] = svcWanted.map(({ s, eps, y }) => {
    const placedY = Number.isFinite(y) ? Math.max(y, floor + ROW) : Math.max(tail, floor + ROW);
    floor = placedY;
    if (!Number.isFinite(y)) tail = placedY + ROW;
    const selector = Object.entries(s.selector).map(([k, v]) => `${k}=${v}`).join(",");
    return { key: s.name, label: s.name, x: COL_X.service, y: placedY, endpoints: eps.length, selector, sub: selector };
  });

  const maxY = Math.max(0, ...depPlaced.map((n) => n.y), ...rsPlaced.map((n) => n.y), ...podPlaced.map((n) => n.y), ...svcPlaced.map((n) => n.y));

  const edges: Edge[] = [];
  const mid = (n: { x: number; y: number }, side: "l" | "r") => ({ x: n.x + (side === "r" ? NODE_W : 0), y: n.y + NODE_H / 2 });
  for (const rs of c.replicaSets) {
    const d = depPlaced.find((n) => n.key === rs.owner);
    const r = rsPlaced.find((n) => n.key === rs.name);
    if (d && r) edges.push({ key: `o:${d.key}>${r.key}`, from: mid(d, "r"), to: mid(r, "l"), kind: "owns", faded: false });
  }
  for (const p of podPlaced) {
    const rs = c.pods.find((x) => x.name === p.key)!.owner;
    const r = rsPlaced.find((n) => n.key === rs);
    if (r) edges.push({ key: `o:${r.key}>${p.key}`, from: mid(r, "r"), to: mid(p, "l"), kind: "owns", faded: p.phase === "Terminating" });
  }
  for (const svc of svcPlaced) {
    const s = c.services.find((x) => x.name === svc.key)!;
    for (const p of endpoints(c, s)) {
      const pp = podPlaced.find((n) => n.key === p.name);
      if (pp) edges.push({ key: `s:${pp.key}>${svc.key}`, from: mid(pp, "r"), to: mid(svc, "l"), kind: "selects", faded: false });
    }
  }

  return { height: maxY + NODE_H + 24, deployments: depPlaced, replicaSets: rsPlaced, pods: podPlaced, services: svcPlaced, edges };
}

export const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const dx = Math.max(24, (b.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
};
