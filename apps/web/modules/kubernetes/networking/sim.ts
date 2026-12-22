/**
 * Simulated cluster networking. Pure functions: every call returns a new state, so the lab can replay it
 * and tests can run it in Node. `trace` follows one connection hop by hop with the addresses on the packet.
 *
 * Simplified on purpose: DNS also goes through a Service (kube-dns) and that rewrite is not shown, the
 * client's own port number is left out, and the "random" pod pick is a repeatable pseudo-random sequence.
 */
import { matches, suffix } from "../cluster-graph/sim.ts";

export type NodeName = "node-1" | "node-2";
export type App = "client" | "coredns" | "ingress" | "web" | "api";
export type ServiceType = "ClusterIP" | "NodePort" | "LoadBalancer";

export interface Pod {
  name: string;
  app: App;
  node: NodeName;
  ip: string;
  /** passes its readiness check */
  ready: boolean;
  /** just created: not ready yet, becomes ready on the next tick */
  starting: boolean;
  /** connections this pod answered */
  hits: number;
}
export interface Service {
  name: string;
  type: ServiceType;
  clusterIP: string;
  port: number;
  targetPort: number;
  /** only NodePort and LoadBalancer Services have one */
  nodePort?: number;
  selector: Record<string, string>;
}
export interface Net {
  pods: Pod[];
  services: Service[];
  replicas: { web: number; api: number };
  /** connections made so far: drives the repeatable pod pick */
  conn: number;
  /** counter that keeps generated pod names unique */
  seq: number;
  /** last host number given out in each node's pod range */
  lastIp: Record<NodeName, number>;
}

export const NODES: { name: NodeName; ip: string; podRange: string }[] = [
  { name: "node-1", ip: "192.168.1.11", podRange: "10.244.1" },
  { name: "node-2", ip: "192.168.1.12", podRange: "10.244.2" },
];
export const LAPTOP_IP = "192.168.1.50";
export const DNS_IP = "10.96.0.10";
/** the address svc/web gets when it becomes a LoadBalancer */
export const WEB_LB_IP = "192.168.1.201";
export const NODE_PORT_RANGE = [30000, 32767] as const;
export const INGRESS = {
  host: "shop.example.com",
  lbIP: "192.168.1.200",
  nodePort: 31080,
  /** first match wins, longest path first */
  rules: [
    { path: "/api", service: "api" },
    { path: "/", service: "web" },
  ],
};
/** the port each app really listens on, whatever a Service says */
const LISTENS: Record<App, number | undefined> = { client: undefined, coredns: 53, ingress: 80, web: 8080, api: 8080 };
const MAX_WEB = 4;
export const PODS_PER_NODE = 4;

export const nodeOf = (name: NodeName) => NODES.find((n) => n.name === name)!;
export const labelText = (labels: Record<string, string>) => Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",");
/** pods whose labels match the selector, ready or not */
export const selected = (s: Net, svc: Service) => s.pods.filter((p) => matches(svc.selector, { app: p.app }));
/** what kube-proxy may send traffic to: pods that match the selector AND are ready */
export const endpoints = (s: Net, svc: Service) => selected(s, svc).filter((p) => p.ready);

/* ---------- the cluster ---------- */

/** adds pods until every app has the replicas it wants. A new pod goes to the node with fewer pods of its app, then to the emptier node. */
function reconcile(s: Net, starting: boolean): Net {
  let { seq } = s;
  const lastIp = { ...s.lastIp };
  const pods = [...s.pods];
  for (const app of ["web", "api"] as const) {
    for (let have = pods.filter((p) => p.app === app).length; have < s.replicas[app]; have++) {
      const load = (n: NodeName) => {
        const here = pods.filter((p) => p.node === n);
        return (here.length >= PODS_PER_NODE ? 1000 : 0) + here.filter((p) => p.app === app).length * 100 + here.length;
      };
      const node: NodeName = load("node-2") < load("node-1") ? "node-2" : "node-1";
      const used = new Set(pods.map((p) => p.ip));
      let ip = "";
      do {
        lastIp[node] = lastIp[node] >= 254 ? 2 : lastIp[node] + 1;
        ip = `${nodeOf(node).podRange}.${lastIp[node]}`;
      } while (used.has(ip));
      seq += 1;
      pods.push({ name: `${app}-${suffix(app === "web" ? 41 : 42, 7)}-${suffix(seq, 5)}`, app, node, ip, ready: !starting, starting, hits: 0 });
    }
  }
  return { ...s, pods, seq, lastIp };
}

export function initial(): Net {
  const fixed = (name: string, app: App, ip: string): Pod => ({ name, app, node: "node-1", ip, ready: true, starting: false, hits: 0 });
  return reconcile(
    {
      pods: [fixed("client", "client", "10.244.1.4"), fixed("coredns", "coredns", "10.244.1.2"), fixed("ingress", "ingress", "10.244.1.3")],
      services: [
        { name: "web", type: "ClusterIP", clusterIP: "10.96.40.12", port: 80, targetPort: 8080, selector: { app: "web" } },
        { name: "api", type: "ClusterIP", clusterIP: "10.96.71.3", port: 80, targetPort: 8080, selector: { app: "api" } },
      ],
      replicas: { web: 3, api: 1 },
      conn: 0,
      seq: 0,
      lastIp: { "node-1": 4, "node-2": 6 },
    },
    false,
  );
}

/** time passes: new pods pass their readiness check. Returns the same object when nothing changed. */
export const tick = (s: Net): Net => (s.pods.some((p) => p.starting) ? { ...s, pods: s.pods.map((p) => (p.starting ? { ...p, starting: false, ready: true } : p)) } : s);

/** repeatable stand-in for the random pick in kube-proxy's iptables rules */
export function pick(conn: number, of: number): number {
  let x = Math.imul(conn + 80, 0x9e3779b1) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0;
  return ((x ^ (x >>> 13)) >>> 0) % of;
}

/* ---------- following one connection ---------- */

/** where the packet is: a box in the picture */
export type Place = "laptop" | "lb" | "lost" | `rules:${NodeName}` | `pod:${string}`;

export interface Hop {
  at: Place;
  /** two or three words for the hop list */
  title: string;
  /** addresses on the packet when it leaves this place */
  src: string;
  dst: string;
  /** the address before this place rewrote it */
  wasSrc?: string;
  wasDst?: string;
  /** what happened here and why, in plain words */
  why: string;
  /** the answer on its way back */
  reply: boolean;
  /** false where the connection fails */
  ok: boolean;
  /** the Service whose rule or endpoints matter here */
  service?: string;
  /** places passed on the way here without a change worth its own hop */
  via?: Place[];
}

export type OutcomeKind =
  | "ok"
  | "dns" // the name does not exist
  | "no-endpoints" // the Service has no ready pod
  | "pod-refused" // the pod does not listen on targetPort
  | "no-port" // the Service has no such port
  | "no-route" // the address means nothing on this network
  | "node-refused" // the node has nothing open on that port
  | "http-404"
  | "http-502"
  | "http-503";

export interface Outcome {
  ok: boolean;
  kind: OutcomeKind;
  /** short text for the status light */
  label: string;
  /** what curl prints */
  out: string[];
}

export interface Request {
  from: "client" | "outside";
  /** name or IP */
  host: string;
  port: number;
  path: string;
  /** Host header when it differs from the address (curl -H "Host: ...") */
  hostHeader?: string;
  /** seconds before curl gives up (curl -m) */
  maxTime?: number;
}
export interface Trace {
  request: Request;
  hops: Hop[];
  outcome: Outcome;
  /** the pod that answered */
  pod?: string;
  /** a pod was picked, so the next connection gets the next roll */
  picked: boolean;
}

const LABELS: Record<OutcomeKind, string> = {
  ok: "Answered",
  dns: "Name not found",
  "no-endpoints": "Refused by node",
  "pod-refused": "Refused by pod",
  "no-port": "Timed out",
  "no-route": "Timed out",
  "node-refused": "Refused by node",
  "http-404": "404 from Ingress",
  "http-502": "502 from Ingress",
  "http-503": "503 from Ingress",
};

const isIP = (host: string) => /^\d+\.\d+\.\d+\.\d+$/.test(host);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** the Service a cluster DNS name points to: web, web.default, web.default.svc, web.default.svc.cluster.local */
const byName = (s: Net, host: string) => {
  const m = /^([a-z0-9-]+)(\.default(\.svc(\.cluster\.local)?)?)?\.?$/.exec(host);
  return m ? s.services.find((x) => x.name === m[1]) : undefined;
};

/** why a Service has nothing to send traffic to */
const whyEmpty = (s: Net, svc: Service) => {
  const n = selected(s, svc).length;
  return n === 0 ? `No pod has the label ${labelText(svc.selector)}` : `${plural(n, "pod")} ${n === 1 ? "matches" : "match"} ${labelText(svc.selector)}, but none is ready`;
};

export function trace(s: Net, req: Request): Trace {
  const hops: Hop[] = [];
  let picked = false;
  const add = (h: Pick<Hop, "at" | "title" | "src" | "dst" | "why"> & Partial<Hop>) => hops.push({ reply: false, ok: true, ...h });
  const url = isIP(req.host) || req.port !== 80 ? `${req.host}:${req.port}` : req.host;
  const timeout = req.maxTime ? `curl: (28) Connection timed out after ${req.maxTime * 1000 + 2} milliseconds` : `curl: (28) Failed to connect to ${req.host} port ${req.port} after 134563 ms: Connection timed out`;
  const curlSays: Partial<Record<OutcomeKind, string>> = {
    dns: `curl: (6) Could not resolve host: ${req.host}`,
    "no-endpoints": `curl: (7) Failed to connect to ${req.host} port ${req.port} after 1 ms: Connection refused`,
    "pod-refused": `curl: (7) Failed to connect to ${req.host} port ${req.port} after 1 ms: Connection refused`,
    "node-refused": `curl: (7) Failed to connect to ${req.host} port ${req.port} after 1 ms: Connection refused`,
    "no-port": timeout,
    "no-route": timeout,
    "http-404": "404 page not found",
    "http-502": "502 Bad Gateway",
    "http-503": "503 Service Unavailable",
  };
  const end = (kind: OutcomeKind, pod?: Pod): Trace => ({
    request: req,
    hops,
    outcome: { ok: kind === "ok", kind, label: LABELS[kind], out: [kind === "ok" && pod ? `Hello from ${pod.name} (${pod.ip})` : curlSays[kind]!] },
    pod: kind === "ok" ? pod?.name : undefined,
    picked,
  });
  const choose = (svc: Service) => {
    const eps = endpoints(s, svc);
    if (!eps.length) return undefined;
    picked = true;
    return eps[pick(s.conn, eps.length)]!;
  };
  /** the packet lands on a pod: it answers, or refuses because nothing listens on that port */
  const land = (pod: Pod, port: number, src: string, svc: Service | undefined, seen: string): boolean => {
    const dst = `${pod.ip}:${port}`;
    if (LISTENS[pod.app] === port) {
      add({ at: `pod:${pod.name}`, title: "Pod answers", src, dst, service: svc?.name, why: seen });
      return true;
    }
    const listens = LISTENS[pod.app];
    add({
      at: `pod:${pod.name}`,
      title: "Pod refuses",
      src,
      dst,
      service: svc?.name,
      ok: false,
      why: `The packet reached a real pod, but nothing listens on port ${port} there. ${listens ? `The app listens on ${listens}. ` : ""}${svc ? "The endpoints are fine. The targetPort is wrong." : "So the pod refuses."}`,
    });
    return false;
  };

  const client = s.pods.find((p) => p.app === "client")!;
  const dns = s.pods.find((p) => p.app === "coredns")!;
  const controller = s.pods.find((p) => p.app === "ingress")!;

  /* ---------- from the client pod ---------- */
  if (req.from === "client") {
    const me: Place = `pod:${client.name}`;
    const rules: Place = `rules:${client.node}`;
    let svc = s.services.find((x) => x.clusterIP === req.host);

    if (!isIP(req.host)) {
      add({ at: me, title: "Client asks DNS", src: client.ip, dst: `${DNS_IP}:53`, why: `The client only knows the name ${req.host}, and it needs an IP address. So it first asks the cluster DNS server at ${DNS_IP}.` });
      svc = byName(s, req.host);
      if (!svc) {
        add({
          at: `pod:${dns.name}`,
          title: "No such name",
          src: `${DNS_IP}:53`,
          dst: client.ip,
          reply: true,
          ok: false,
          why: `CoreDNS has no Service called ${req.host}, so it answers "no such name". The request stops here. Nothing was sent to any pod. Check the spelling or the namespace.`,
        });
        return end("dns");
      }
      add({ at: `pod:${dns.name}`, title: "DNS answers", src: `${DNS_IP}:53`, dst: client.ip, reply: true, service: svc.name, why: `CoreDNS knows every Service by name. It answers: ${req.host} is ${svc.clusterIP}. That is the ClusterIP of the Service, not the address of a pod.` });
    }

    if (svc) {
      const vip = `${svc.clusterIP}:${req.port}`;
      add({ at: me, title: "Client sends", src: client.ip, dst: vip, service: svc.name, why: `The client sends its request to ${vip}. The address is virtual: no pod and no machine has it, and nothing listens there. It only exists in rules on each node.` });
      if (req.port !== svc.port) {
        add({
          at: rules,
          title: "No rule matches",
          src: client.ip,
          dst: vip,
          service: svc.name,
          ok: false,
          why: `The rules on ${client.node} know ${svc.clusterIP} only on port ${svc.port}. Nothing rewrites port ${req.port}, so the packet goes nowhere and curl waits until it gives up. Clients use port, not targetPort.`,
        });
        return end("no-port");
      }
      const pod = choose(svc);
      if (!pod) {
        add({
          at: rules,
          title: "No endpoints",
          src: client.ip,
          dst: vip,
          service: svc.name,
          ok: false,
          why: `The name and the ClusterIP are fine, but the rule has no pod to pick. ${whyEmpty(s, svc)}. So ${client.node} refuses the connection at once.`,
        });
        return end("no-endpoints");
      }
      const target = `${pod.ip}:${svc.targetPort}`;
      add({
        at: rules,
        title: "Node rewrites it",
        src: client.ip,
        dst: target,
        wasDst: vip,
        service: svc.name,
        why: `kube-proxy wrote the rules on ${client.node}. They match ${vip}, pick one of ${plural(endpoints(s, svc).length, "ready pod")}, and swap the destination for ${target}.`,
      });
      const where = pod.node === client.node ? `The pod is on the same node.` : `The pod is on ${pod.node}, so the packet crosses to that node.`;
      if (!land(pod, svc.targetPort, client.ip, svc, `${where} It sees a normal request to its own address on targetPort ${svc.targetPort}, and answers.`)) return end("pod-refused");
      add({
        at: rules,
        title: "Node undoes it",
        src: vip,
        wasSrc: target,
        dst: client.ip,
        reply: true,
        service: svc.name,
        why: `The answer comes back through ${client.node}. The node remembers the swap and puts ${vip} back as the sender.`,
      });
      add({ at: me, title: "Client gets it", src: vip, dst: client.ip, reply: true, service: svc.name, why: `The client gets its answer from the address it called. It never learns which pod did the work. Curl again and another pod may answer.` });
      return end("ok", pod);
    }

    // straight to a pod: no Service, no rewrite
    const pod = s.pods.find((p) => p.ip === req.host);
    if (pod) {
      const dst = `${pod.ip}:${req.port}`;
      add({ at: me, title: "Client sends", src: client.ip, dst, why: `This is a pod address, so no Service is involved and nothing gets rewritten. It works only as long as this exact pod exists.` });
      if (!land(pod, req.port, client.ip, undefined, `Every pod can reach every other pod directly.${pod.ready ? "" : " This pod is not ready, but readiness only controls Service traffic."} It answers.`)) return end("pod-refused");
      add({ at: me, title: "Client gets it", src: dst, dst: client.ip, reply: true, why: `The answer comes straight from the pod. Replace the pod and this address stops working. That is the problem a Service solves.` });
      return end("ok", pod);
    }
    const node = NODES.find((n) => n.ip === req.host);
    if (!node) {
      add({ at: me, title: "Nobody there", src: client.ip, dst: `${req.host}:${req.port}`, ok: false, why: `No pod or Service has the address ${req.host}${req.host.startsWith("10.244.") ? " now. Pod addresses go away with their pod" : ""}. The packet is lost and curl gives up.` });
      return end("no-route");
    }
  }

  /* ---------- through a port on a node ---------- */
  const inside = req.from === "client";
  const start: Place = inside ? `pod:${client.name}` : "laptop";
  const caller = inside ? client.ip : LAPTOP_IP;
  const called = `${req.host}:${req.port}`;

  /** node rewrites, pod answers, node undoes it. The caller's own address is hidden behind the node's. */
  const throughNode = (node: (typeof NODES)[number], svc: Service, entry: string): Pod | OutcomeKind => {
    const at: Place = `rules:${node.name}`;
    const pod = choose(svc);
    if (!pod) {
      add({ at, title: "No endpoints", src: caller, dst: entry, service: svc.name, ok: false, why: `${node.name} knows port ${svc.nodePort}, but the Service has no pod to pick. ${whyEmpty(s, svc)}. So the node refuses the connection.` });
      return "no-endpoints";
    }
    const target = `${pod.ip}:${svc.targetPort}`;
    add({
      at,
      title: "Node rewrites it",
      src: node.ip,
      wasSrc: caller,
      dst: target,
      wasDst: entry,
      service: svc.name,
      why: `${node.name} swaps the destination for a ready pod, ${target}. It also puts its own address as the sender, so the answer comes back the same way.`,
    });
    const where = pod.node === node.name ? "The pod is on this node." : `The pod is on ${pod.node}. Any node can take the request and pass it on.`;
    if (!land(pod, svc.targetPort, node.ip, svc, `${where} It answers, but it sees ${node.name} as the sender, not ${inside ? "the client" : "your laptop"}.`)) return "pod-refused";
    add({ at, title: "Node undoes it", src: entry, wasSrc: target, dst: caller, wasDst: node.ip, reply: true, service: svc.name, why: `The answer returns to ${node.name}, which puts both original addresses back.` });
    return pod;
  };

  const node = NODES.find((n) => n.ip === req.host);
  const exposed = s.services.find((x) => x.nodePort !== undefined && x.nodePort === req.port);
  if (node && exposed) {
    add({ at: start, title: inside ? "Client sends" : "Laptop sends", src: caller, dst: called, service: exposed.name, why: `${inside ? "The client" : "Your laptop is outside the cluster, but it can reach the nodes. It"} calls ${node.name} on nodePort ${req.port}. Every node opens that same port for svc/${exposed.name}.` });
    const res = throughNode(node, exposed, called);
    if (typeof res === "string") return end(res);
    add({ at: start, title: inside ? "Client gets it" : "Laptop gets it", src: called, dst: caller, reply: true, service: exposed.name, why: `The answer arrives from the address that was called. The other node would work too, even with no ${exposed.name} pod on it.` });
    return end("ok", res);
  }
  if (node && req.port !== INGRESS.nodePort) {
    const range = req.port >= NODE_PORT_RANGE[0] && req.port <= NODE_PORT_RANGE[1];
    add({ at: start, title: inside ? "Client sends" : "Laptop sends", src: caller, dst: called, why: `${node.name} is a real machine, so the packet can reach it. What matters is whether something is open on port ${req.port}.` });
    add({
      at: `rules:${node.name}`,
      title: "Port is closed",
      src: caller,
      dst: called,
      ok: false,
      why: range
        ? `No Service has nodePort ${req.port}, so ${node.name} refuses. A ClusterIP Service opens nothing on the nodes. Change its type to NodePort first.`
        : `Nothing is open on port ${req.port}, so ${node.name} refuses. A nodePort is always between ${NODE_PORT_RANGE[0]} and ${NODE_PORT_RANGE[1]}.`,
    });
    return end("node-refused");
  }

  /* ---------- LoadBalancer Service ---------- */
  const web = s.services.find((x) => x.type === "LoadBalancer");
  if (web && req.host === WEB_LB_IP && req.port === web.port) {
    const via = NODES[pick(s.conn + 5, NODES.length)]!;
    const entry = `${via.ip}:${web.nodePort}`;
    add({ at: "laptop", title: "Laptop sends", src: caller, dst: called, service: web.name, why: `svc/${web.name} has type LoadBalancer, so it has one stable address for the outside: ${WEB_LB_IP}. Your laptop calls that.` });
    add({ at: "lb", title: "Sent to a node", src: caller, dst: entry, wasDst: called, service: web.name, why: `The load balancer picks a node, here ${via.name}, and forwards to nodePort ${web.nodePort}. A LoadBalancer is a NodePort with one address in front.` });
    const res = throughNode(via, web, entry);
    if (typeof res === "string") return end(res);
    add({ at: "lb", title: "Passed back", src: called, wasSrc: entry, dst: caller, reply: true, service: web.name, why: `The load balancer passes the answer back and shows its own address as the sender.` });
    add({ at: "laptop", title: "Laptop gets it", src: called, dst: caller, reply: true, service: web.name, why: `Your laptop only ever saw ${WEB_LB_IP}. Nodes and pods can change behind it.` });
    return end("ok", res);
  }

  /* ---------- Ingress ---------- */
  const viaName = req.host === INGRESS.host;
  const viaNode = node && req.port === INGRESS.nodePort ? node : undefined;
  if (viaNode || ((viaName || req.host === INGRESS.lbIP) && req.port === 80)) {
    const front = viaNode ? called : `${INGRESS.lbIP}:80`;
    const door = viaNode ?? nodeOf(controller.node);
    const entry = `${door.ip}:${INGRESS.nodePort}`;
    const me: Place = `pod:${controller.name}`;
    add({ at: start, title: inside ? "Client sends" : "Laptop sends", src: caller, dst: front, why: viaName ? `Normal DNS says ${INGRESS.host} is ${INGRESS.lbIP}, the load balancer in front of the ingress controller. Your laptop sends the request there.` : `This address leads to the ingress controller.` });
    if (!viaNode) add({ at: "lb", title: "Sent to a node", src: caller, dst: entry, wasDst: front, why: `The load balancer forwards to a node, on the nodePort of the ingress controller. So far nobody has looked at the host or the path.` });
    add({ at: `rules:${door.name}`, title: "Node rewrites it", src: door.ip, wasSrc: caller, dst: `${controller.ip}:80`, wasDst: entry, why: `${door.name} swaps the destination for the ingress controller pod. The controller sits behind a Service like any other app.` });

    const host = req.hostHeader ?? req.host;
    const rule = host === INGRESS.host ? INGRESS.rules.find((r) => r.path === "/" || req.path === r.path || req.path.startsWith(`${r.path}/`)) : undefined;
    if (!rule) {
      add({ at: me, title: "No rule matches", src: `${controller.ip}:80`, dst: door.ip, reply: true, ok: false, why: `The network part worked. But the Ingress only has rules for the host ${INGRESS.host}, and this request says ${host}. So the controller answers 404 itself.` });
      return end("http-404");
    }
    const svc = s.services.find((x) => x.name === rule.service)!;
    const pod = choose(svc);
    if (!pod) {
      add({ at: me, title: "No endpoints", src: `${controller.ip}:80`, dst: door.ip, reply: true, ok: false, service: svc.name, why: `Path ${req.path} goes to svc/${svc.name}, but it has no pod to pick. ${whyEmpty(s, svc)}. So the controller answers 503 itself.` });
      return end("http-503");
    }
    const target = `${pod.ip}:${svc.targetPort}`;
    add({
      at: me,
      title: "Ingress picks",
      src: controller.ip,
      wasSrc: door.ip,
      dst: target,
      wasDst: `${controller.ip}:80`,
      service: svc.name,
      why: `The controller reads host ${host} and path ${req.path}. The rule says svc/${svc.name}. It opens its own connection to a ready pod, and most controllers skip the ClusterIP.`,
    });
    if (!land(pod, svc.targetPort, controller.ip, svc, `The ${svc.name} pod on ${pod.node} gets a request from the ingress controller, and answers it.`)) {
      add({ at: me, title: "Ingress says 502", src: `${controller.ip}:80`, dst: door.ip, reply: true, ok: false, service: svc.name, why: `The controller could not get an answer from the pod. It answers 502 Bad Gateway itself.` });
      return end("http-502");
    }
    add({ at: me, title: "Ingress returns", src: `${controller.ip}:80`, wasSrc: target, dst: door.ip, wasDst: controller.ip, reply: true, service: svc.name, why: `The controller copies the pod's answer onto the first connection and sends it back through ${door.name}.` });
    add({ at: start, title: inside ? "Client gets it" : "Laptop gets it", src: front, dst: caller, reply: true, service: svc.name, via: viaNode ? [`rules:${door.name}`] : [`rules:${door.name}`, "lb"], why: `One address and one Ingress serve many Services. The path decides: /api goes to svc/api, everything else to svc/web.` });
    return end("ok", pod);
  }

  /* ---------- outside, and the address means nothing there ---------- */
  if (!isIP(req.host)) {
    const known = byName(s, req.host);
    add({
      at: "laptop",
      title: "No such name",
      src: LAPTOP_IP,
      dst: "normal DNS",
      ok: false,
      service: known?.name,
      why: known ? `Your laptop does not use the cluster's DNS, so it has never heard of ${req.host}. Service names only work inside the cluster. Try it from the client pod.` : `Normal DNS has no address for ${req.host}, so curl stops before it sends anything.`,
    });
    return end("dns");
  }
  const svc = s.services.find((x) => x.clusterIP === req.host);
  const pod = s.pods.find((p) => p.ip === req.host);
  add({ at: "laptop", title: "Laptop sends", src: LAPTOP_IP, dst: called, service: svc?.name, why: `Your laptop tries ${url} directly.${svc ? ` That is the ClusterIP of svc/${svc.name}.` : pod ? " That is a pod address." : ""}` });
  add({
    at: "lost",
    title: "Packet is lost",
    src: LAPTOP_IP,
    dst: called,
    ok: false,
    service: svc?.name,
    why: svc
      ? `Only the rules on the nodes know ${svc.clusterIP}. Your network has no route to it, so nobody answers and curl times out. From outside, use a NodePort, a LoadBalancer or an Ingress.`
      : pod
        ? "Pod addresses only work inside the cluster network. Nobody out here answers, so curl times out."
        : "Nobody on this network has that address, so curl times out.",
  });
  return end("no-route");
}

/* ---------- the terminal: your laptop, outside the cluster ---------- */

export interface LogEntry {
  cmd: string;
  out: string[];
  ok: boolean;
}
export interface ExecResult {
  state: Net;
  /** lines printed to the terminal */
  out: string[];
  ok: boolean;
  /** the connection a curl made */
  trace?: Trace;
  /** what a change did, in plain words */
  note?: string;
  /** the Service that change touched */
  service?: string;
  /** the separate commands of "a && b" */
  log?: LogEntry[];
}

export const HELP = [
  "This terminal is outside the cluster.",
  "",
  "kubectl exec client -- curl web",
  "kubectl exec client -- curl web:8080",
  "kubectl exec client -- nslookup web",
  "curl http://192.168.1.11:30080",
  "curl http://shop.example.com/api",
  "kubectl get pods|svc|nodes|ingress [-o wide]",
  "kubectl get endpointslices",
  "kubectl describe svc web",
  "kubectl delete pod <name>",
  "kubectl scale deploy/web --replicas=<0-4>",
  "kubectl set selector svc web app=web",
  "kubectl exec <pod> -- rm /tmp/ready",
  "kubectl exec <pod> -- touch /tmp/ready",
  `kubectl patch svc web -p '{"spec":{"type":"NodePort"}}'`,
  `kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":8080}]}}'`,
  "for i in $(seq 20); do kubectl exec client -- curl -s web; done",
  "reset",
];

/** splits like a shell: spaces separate, quotes keep text together */
function words(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let open = "";
  let started = false;
  for (const ch of input) {
    if (open) {
      if (ch === open) open = "";
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      open = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (cur || started) out.push(cur);
      cur = "";
      started = false;
    } else cur += ch;
  }
  if (cur || started) out.push(cur);
  return out;
}

/** cuts "a && b" into commands, ignoring && inside quotes. Undefined when a quote is left open. */
function splitAnd(input: string): string[] | undefined {
  const parts = [""];
  let open = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (!open && ch === "&" && input[i + 1] === "&") {
      parts.push("");
      i++;
      continue;
    }
    if (open ? ch === open : ch === "'" || ch === '"') open = open ? "" : ch;
    parts[parts.length - 1] += ch;
  }
  return open ? undefined : parts.map((p) => p.trim());
}

const table = (rows: string[][]) => {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd());
};

/** accepts "svc/web" and "svc web"; returns [kind, name, rest] */
const target = (args: string[]): [string, string, string[]] | undefined => {
  const [first, second, ...more] = args;
  if (first?.includes("/")) {
    const [kind, name] = first.split("/");
    return kind && name ? [kind, name, args.slice(1)] : undefined;
  }
  return first && second ? [first, second, more] : undefined;
};

const KIND: Record<string, string> = {
  po: "pods", pod: "pods", pods: "pods",
  svc: "services", service: "services", services: "services",
  no: "nodes", node: "nodes", nodes: "nodes",
  ing: "ingresses", ingress: "ingresses", ingresses: "ingresses",
  ep: "endpoints", endpoints: "endpoints",
  endpointslice: "endpointslices", endpointslices: "endpointslices",
  deploy: "deployments", deployment: "deployments", deployments: "deployments",
};

const curlFlags = new Set(["-s", "-S", "-sS", "-i", "-v", "-L", "-g", "--silent"]);

function curl(s: Net, args: string[], from: Request["from"]): ExecResult {
  const fail = (msg: string): ExecResult => ({ state: s, out: [msg], ok: false });
  let raw: string | undefined;
  let hostHeader: string | undefined;
  let maxTime: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-H" || a === "--header") hostHeader = /^host:\s*(\S+)$/i.exec(args[++i] ?? "")?.[1] ?? hostHeader;
    else if (a === "-m" || a === "--max-time" || a === "--connect-timeout") {
      maxTime = Number(args[++i]);
      if (!(maxTime > 0 && maxTime <= 600)) return fail(`curl: option ${a}: expected a proper numerical parameter`);
    }
    else if (curlFlags.has(a)) continue;
    else if (a.startsWith("-")) return fail(`curl: option ${a}: is not simulated in this lab`);
    else if (raw === undefined) raw = a;
    else return fail("error: this lab sends one URL at a time");
  }
  if (!raw) return fail("curl: (2) no URL specified");
  const m = /^(?:(https?):\/\/)?([A-Za-z0-9.-]+)(?::(\d+))?(\/[^?#\s]*)?(?:[?#].*)?$/.exec(raw);
  const port = m?.[3] ? Number(m[3]) : m?.[1] === "https" ? 443 : 80;
  if (!m || port < 1 || port > 65535) return fail("curl: (3) URL rejected: Malformed input to a URL function");
  const host = m[2]!.toLowerCase();
  if (/^(kubernetes|kube-dns)(\.|$)/.test(host)) return fail("error: this lab only simulates the Services web and api");
  if (from === "client" && [INGRESS.host, INGRESS.lbIP, WEB_LB_IP].includes(host)) return fail(`error: this lab only follows ${host} from outside. Run curl without kubectl exec.`);

  const t = trace(s, { from, host, port, path: m[4] ?? "/", hostHeader, maxTime });
  const state: Net = t.picked ? { ...s, conn: s.conn + 1, pods: t.pod ? s.pods.map((p) => (p.name === t.pod ? { ...p, hits: p.hits + 1 } : p)) : s.pods } : s;
  const code = /^curl: \((\d+)\)/.exec(t.outcome.out[0]!)?.[1];
  return { state, out: code && from === "client" ? [...t.outcome.out, `command terminated with exit code ${code}`] : t.outcome.out, ok: t.outcome.ok, trace: t };
}

function get(s: Net, args: string[]): ExecResult {
  const say = (out: string[]): ExecResult => ({ state: s, out, ok: true });
  const wide = args.includes("wide") || args.includes("-owide");
  const all = args.includes("-A") || args.includes("--all-namespaces");
  const what = args.find((a) => !a.startsWith("-") && a !== "wide");
  if (!what) return { state: s, out: ["error: You must specify the type of resource to get."], ok: false };
  switch (KIND[what.toLowerCase()]) {
    case "pods": {
      const pods = s.pods.filter((p) => all || (p.app !== "coredns" && p.app !== "ingress"));
      const ready = (p: Pod) => (p.ready ? "1/1" : "0/1");
      return say(table(wide ? [["NAME", "READY", "IP", "NODE"], ...pods.map((p) => [p.name, ready(p), p.ip, p.node])] : [["NAME", "READY", "STATUS"], ...pods.map((p) => [p.name, ready(p), "Running"])]));
    }
    case "services":
      return say([
        ...table([["NAME", "TYPE", "CLUSTER-IP", "PORT(S)"], ...s.services.map((x) => [x.name, x.type, x.clusterIP, `${x.port}${x.nodePort ? `:${x.nodePort}` : ""}/TCP`])]),
        ...s.services.filter((x) => x.type === "LoadBalancer").map((x) => `# ${x.name} has EXTERNAL-IP ${WEB_LB_IP}`),
      ]);
    case "nodes":
      return say(table([["NAME", "STATUS", "INTERNAL-IP"], ...NODES.map((n) => [n.name, "Ready", n.ip])]));
    case "ingresses":
      return say([...table([["NAME", "HOSTS", "ADDRESS", "PORTS"], ["shop", INGRESS.host, INGRESS.lbIP, "80"]]), ...INGRESS.rules.map((r) => `# ${r.path} goes to svc/${r.service}`)]);
    case "endpoints":
      return say(table([["NAME", "ENDPOINTS"], ...s.services.map((x) => [x.name, endpoints(s, x).map((p) => `${p.ip}:${x.targetPort}`).join(",") || "<none>"])]));
    case "endpointslices": {
      const list = (ips: string[]) => (ips.length ? ips.slice(0, 3).join(",") + (ips.length > 3 ? ` + ${ips.length - 3} more...` : "") : "<unset>");
      const rows = s.services.map((x, i) => [`${x.name}-${suffix(i + 70, 5)}`, list(selected(s, x).map((p) => p.ip))]);
      const skipped = [...new Set(s.services.flatMap((x) => selected(s, x)).filter((p) => !p.ready))].map((p) => `# ${p.ip} has ready: false, no traffic`);
      return say([...table([["NAME", "ENDPOINTS"], ...rows]), ...skipped]);
    }
    default:
      return { state: s, out: [`error: the server doesn't have a resource type "${what}"`], ok: false };
  }
}

function patch(s: Net, args: string[]): ExecResult {
  const fail = (msg: string): ExecResult => ({ state: s, out: [msg], ok: false });
  const t = target(args.filter((a) => !a.startsWith("--type")));
  if (!t || KIND[t[0]] !== "services") return fail(`usage: kubectl patch svc <name> -p '{"spec":{"type":"NodePort"}}'`);
  const [, name, rest] = t;
  const old = s.services.find((x) => x.name === name);
  if (!old) return fail(`Error from server (NotFound): services "${name}" not found`);
  const flag = rest.findIndex((a) => a === "-p" || a === "--patch");
  const inline = rest.find((a) => a.startsWith("-p=") || a.startsWith("--patch="));
  const body = flag >= 0 ? rest[flag + 1] : inline?.slice(inline.indexOf("=") + 1);
  if (!body) return fail("error: must specify --patch or --patch-file containing the contents of the patch");

  let spec: Record<string, unknown>;
  try {
    const json: unknown = JSON.parse(body);
    const inner = (json as { spec?: unknown } | null)?.spec;
    if (!inner || typeof inner !== "object" || Array.isArray(inner)) return fail("error: this lab only patches spec.type, spec.selector and spec.ports");
    spec = inner as Record<string, unknown>;
  } catch {
    return fail("error: unable to parse the patch: it is not valid JSON");
  }
  const odd = Object.keys(spec).find((k) => !["type", "selector", "ports"].includes(k));
  if (odd) return fail(`error: this lab does not simulate spec.${odd}`);

  const next: Service = { ...old };
  const invalid = (field: string, why: string) => fail(`The Service "${name}" is invalid: spec.${field}: ${why}`);
  if (spec.type !== undefined) {
    if (spec.type !== "ClusterIP" && spec.type !== "NodePort" && spec.type !== "LoadBalancer") return invalid("type", `Unsupported value: ${JSON.stringify(spec.type)}: supported values: "ClusterIP", "LoadBalancer", "NodePort"`);
    if (spec.type === "LoadBalancer" && name !== "web") return fail("error: this lab has one spare external address, for svc/web");
    next.type = spec.type;
  }
  if (spec.selector !== undefined) {
    const sel = spec.selector as Record<string, unknown> | null;
    if (!sel || typeof sel !== "object" || Array.isArray(sel) || Object.values(sel).some((v) => typeof v !== "string")) return invalid("selector", "Invalid value: must be a map of strings");
    next.selector = { ...old.selector, ...(sel as Record<string, string>) };
  }
  if (spec.ports !== undefined) {
    const p = Array.isArray(spec.ports) && spec.ports.length === 1 ? (spec.ports[0] as Record<string, unknown> | null) : null;
    if (!p || typeof p !== "object") return fail("error: this lab gives each Service exactly one port");
    if (p.port === undefined) return invalid("ports[0].port", "Required value");
    for (const key of ["port", "targetPort", "nodePort"] as const) {
      const v = p[key];
      if (v === undefined) continue;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 65535) return invalid(`ports[0].${key}`, `Invalid value: ${JSON.stringify(v)}: must be between 1 and 65535, inclusive`);
      if (key === "nodePort") {
        if (next.type === "ClusterIP") return invalid("ports[0].nodePort", "Forbidden: may not be used when `type` is 'ClusterIP'");
        if (v < NODE_PORT_RANGE[0] || v > NODE_PORT_RANGE[1]) return invalid("ports[0].nodePort", `Invalid value: ${v}: provided port is not in the valid range. The range of valid ports is ${NODE_PORT_RANGE.join("-")}`);
        if (v === INGRESS.nodePort || s.services.some((x) => x !== old && x.nodePort === v)) return invalid("ports[0].nodePort", `Invalid value: ${v}: provided port is already allocated`);
      }
      next[key] = v;
    }
  }
  if (next.type === "ClusterIP") delete next.nodePort;
  else next.nodePort ??= name === "web" ? 30080 : 30081;

  if (JSON.stringify(next) === JSON.stringify(old)) return { state: s, out: [`service/${name} patched (no change)`], ok: true };
  const state = { ...s, services: s.services.map((x) => (x === old ? next : x)) };
  return { state, out: [`service/${name} patched`], ok: true, note: describeChange(state, old, next), service: name };
}

/** what changing a Service means, in plain words */
function describeChange(s: Net, old: Service, next: Service): string {
  if (old.type !== next.type) {
    if (next.type === "NodePort") return `svc/${next.name} is now a NodePort. Every node opens port ${next.nodePort} for it. The ClusterIP ${next.clusterIP} still works inside.`;
    if (next.type === "LoadBalancer") return `svc/${next.name} is now a LoadBalancer. It got the outside address ${WEB_LB_IP}. It still has a nodePort and a ClusterIP underneath.`;
    return `svc/${next.name} is a ClusterIP again. The nodes closed its nodePort, so only the inside can reach it.`;
  }
  if (labelText(old.selector) !== labelText(next.selector)) {
    const n = endpoints(s, next).length;
    return n ? `The selector is now ${labelText(next.selector)}. ${plural(n, "ready pod")} ${n === 1 ? "has" : "have"} that label, so ${n === 1 ? "it is" : "they are"} the endpoints.` : `The selector is now ${labelText(next.selector)}. ${whyEmpty(s, next)}, so the endpoint list is empty. The pods are still running.`;
  }
  if (old.targetPort !== next.targetPort) return `The Service now sends traffic to port ${next.targetPort} on its pods. Kubernetes does not check whether the app listens there.`;
  if (old.port !== next.port) return `Clients must now call port ${next.port} on the Service. The pods did not change.`;
  return `Every node now opens port ${next.nodePort} for svc/${next.name} instead of ${old.nodePort}.`;
}

function kubectlExec(s: Net, args: string[]): ExecResult {
  const fail = (...out: string[]): ExecResult => ({ state: s, out, ok: false });
  const split = args.indexOf("--");
  const named = (split < 0 ? args : args.slice(0, split)).filter((a) => !a.startsWith("-"));
  const name = named[0]?.replace(/^pods?\//, "");
  if (!name) return fail("error: pod, type/name or --filename must be specified");
  if (split < 0) return fail(named.length > 1 ? "error: exec [POD] [COMMAND] is not supported anymore. Use exec [POD] -- [COMMAND] instead" : "error: you must specify at least one command for the container");
  const pod = s.pods.find((p) => p.name === name);
  if (!pod) return fail(`Error from server (NotFound): pods "${name}" not found`);
  const [cmd, ...rest] = args.slice(split + 1);
  if (!cmd) return fail("error: you must specify at least one command for the container");

  if (pod.app === "client") {
    if (cmd === "curl") return curl(s, rest, "client");
    if (cmd === "nslookup") {
      const host = (rest[0] ?? "").toLowerCase();
      if (!host) return fail("usage: kubectl exec client -- nslookup <name>");
      const svc = byName(s, host);
      const t = trace(s, { from: "client", host, port: 80, path: "/" });
      const hops = t.hops.slice(0, 2);
      const head = [`Server:   ${DNS_IP}`, ""];
      if (!isIP(host) && svc) {
        return {
          state: s,
          out: [...head, `Name:     ${svc.name}.default.svc.cluster.local`, `Address:  ${svc.clusterIP}`],
          ok: true,
          trace: { ...t, hops, pod: undefined, picked: false, outcome: { ok: true, kind: "ok", label: "Name found", out: [] } },
        };
      }
      if (isIP(host)) return fail("error: this lab only looks up names");
      return { state: s, out: [...head, `** server can't find ${host}: NXDOMAIN`], ok: false, trace: { ...t, hops } };
    }
  }
  if ((cmd === "rm" || cmd === "touch") && (pod.app === "web" || pod.app === "api")) {
    if (rest.filter((a) => a !== "-f").join(" ") !== "/tmp/ready") return fail("error: in this lab the only file that matters is /tmp/ready");
    const on = cmd === "touch";
    if (pod.starting) return fail(`error: ${pod.name} is still starting`);
    if (pod.ready === on) return on ? { state: s, out: [], ok: true } : rest.includes("-f") ? { state: s, out: [], ok: true } : fail("rm: can't remove '/tmp/ready': No such file or directory", "command terminated with exit code 1");
    const state = { ...s, pods: s.pods.map((p) => (p === pod ? { ...p, ready: on } : p)) };
    return {
      state,
      out: [],
      ok: true,
      service: pod.app,
      note: on
        ? `The readiness check passes again, so ${pod.ip} is back in the list and gets new connections.`
        : `The readiness check on ${pod.name} looks for /tmp/ready, and now it fails. The pod keeps running, but ${pod.ip} is marked not ready and gets no new connections.`,
    };
  }
  return fail(`exec: "${cmd}": executable file not found in $PATH`, "command terminated with exit code 127");
}

function kubectl(s: Net, args: string[], input: string): ExecResult {
  const fail = (msg: string): ExecResult => ({ state: s, out: [msg], ok: false });
  const [verb, ...rest] = args;

  if (verb === "exec") return kubectlExec(s, rest);
  if (verb === "get") return get(s, rest);
  if (verb === "patch") return patch(s, rest);

  if (verb === "describe") {
    const t = target(rest);
    if (!t || KIND[t[0]] !== "services") return fail("usage: kubectl describe svc <name>");
    const svc = s.services.find((x) => x.name === t[1]);
    if (!svc) return fail(`Error from server (NotFound): services "${t[1]}" not found`);
    const eps = endpoints(s, svc).map((p) => `${p.ip}:${svc.targetPort}`);
    const rows = [
      ["Name", svc.name],
      ["Selector", labelText(svc.selector)],
      ["Type", svc.type],
      ["IP", svc.clusterIP],
      ...(svc.type === "LoadBalancer" ? [["Ingress IP", WEB_LB_IP]] : []),
      ["Port", `${svc.port}/TCP`],
      ["TargetPort", `${svc.targetPort}/TCP`],
      ...(svc.nodePort ? [["NodePort", `${svc.nodePort}/TCP`]] : []),
      ["Endpoints", eps[0] ?? "<none>"],
      ...eps.slice(1).map((e) => ["", e]),
    ];
    return { state: s, out: rows.map(([k, v]) => `${k ? `${k}:` : ""}`.padEnd(13) + v), ok: true };
  }

  if (verb === "delete") {
    const t = target(rest);
    if (!t) return fail("usage: kubectl delete pod <name>");
    if (KIND[t[0]] !== "pods") return fail(`error: this lab only deletes pods, not "${t[0]}"`);
    const pod = s.pods.find((p) => p.name === t[1]);
    if (!pod) return fail(`Error from server (NotFound): pods "${t[1]}" not found`);
    if (pod.app !== "web" && pod.app !== "api") return fail(`error: this lab needs ${pod.name}. Delete a web or api pod instead.`);
    const state = reconcile({ ...s, pods: s.pods.filter((p) => p !== pod) }, true);
    const fresh = state.pods[state.pods.length - 1]!;
    const svc = s.services.find((x) => x.name === pod.app)!;
    return {
      state,
      out: [`pod "${pod.name}" deleted`],
      ok: true,
      service: svc.name,
      note: `${pod.ip} is gone with its pod. The replacement on ${fresh.node} has a new name and a new address, ${fresh.ip}. The ClusterIP is still ${svc.clusterIP}, so clients change nothing.`,
    };
  }

  if (verb === "scale") {
    const t = target(rest.filter((a) => !a.startsWith("--")));
    const flag = rest.find((a) => a.startsWith("--replicas="));
    const n = flag ? Number(flag.slice("--replicas=".length) || NaN) : NaN;
    if (!t || KIND[t[0]] !== "deployments" || !Number.isInteger(n) || n < 0) return fail(`usage: kubectl scale deploy/web --replicas=<0-${MAX_WEB}>`);
    if (t[1] !== "web" && t[1] !== "api") return fail(`Error from server (NotFound): deployments.apps "${t[1]}" not found`);
    if (t[1] === "api") return fail("error: this lab only scales deploy/web");
    if (n > MAX_WEB) return fail(`error: this lab has room for ${MAX_WEB} web pods`);
    const keep = new Set(s.pods.filter((p) => p.app === "web").slice(0, n));
    const state = reconcile({ ...s, replicas: { ...s.replicas, web: n }, pods: s.pods.filter((p) => p.app !== "web" || keep.has(p)) }, true);
    const now = `There ${n === 1 ? "is" : "are"} now ${plural(n, "web pod")}.`;
    const scaled =
      n === s.replicas.web
        ? undefined
        : n === 0
          ? `${now} The endpoint list is empty, but the Service and its ClusterIP are still there. Curl it and the node refuses.`
          : n > s.replicas.web
            ? `${now} A new pod joins the endpoint list as soon as its readiness check passes. Nobody has to tell the Service.`
            : `${now} The deleted ones left the endpoint list, so they get no new connections.`;
    return { state, out: ["deployment.apps/web scaled"], ok: true, note: scaled, service: "web" };
  }

  if (verb === "set" && rest[0] === "selector") {
    const t = target(rest.slice(1));
    const pair = /^([^=\s]+)=([^=\s]+)$/.exec(t?.[2].find((a) => !a.startsWith("--")) ?? "");
    if (!t || KIND[t[0]] !== "services" || !pair) return fail("usage: kubectl set selector svc <name> key=value");
    const old = s.services.find((x) => x.name === t[1]);
    if (!old) return fail(`Error from server (NotFound): services "${t[1]}" not found`);
    const next = { ...old, selector: { [pair[1]!]: pair[2]! } };
    if (labelText(next.selector) === labelText(old.selector)) return { state: s, out: [`service/${old.name} selector updated`], ok: true };
    const state = { ...s, services: s.services.map((x) => (x === old ? next : x)) };
    return { state, out: [`service/${old.name} selector updated`], ok: true, note: describeChange(state, old, next), service: old.name };
  }

  return fail(`error: unknown command "${input.trim()}". Type help.`);
}

const LOOP = /^for\s+\w+\s+in\s+(?:\$\(seq\s+(\d+)\)|\{1\.\.(\d+)\})\s*;\s*do\s+(.+?)\s*;\s*done(\s*\|\s*sort\s*\|\s*uniq\s+-c)?$/;

/** repeats one curl, like a shell loop. Shows how connections spread over the pods. */
function loop(s: Net, m: RegExpExecArray): ExecResult {
  const n = Number(m[1] ?? m[2]);
  if (n < 1 || n > 50) return { state: s, out: ["error: this lab repeats a command 1 to 50 times"], ok: false };
  if (!splitAnd(m[3]!) || !words(m[3]!).includes("curl") || m[3]!.includes("&&")) return { state: s, out: ["error: this lab only repeats curl"], ok: false };
  let state = s;
  const lines: string[] = [];
  let last: ExecResult | undefined;
  for (let i = 0; i < n; i++) {
    last = exec(state, m[3]!);
    state = last.state;
    if (!last.ok) return n === 1 ? last : { ...last, state, out: [...last.out, `# stopped at request ${i + 1} of ${n}`] };
    lines.push(...last.out);
  }
  const count = new Map<string, number>();
  for (const l of lines) count.set(l, (count.get(l) ?? 0) + 1);
  const tally = [...count].sort(([a], [b]) => (a < b ? -1 : 1));
  const counts = tally.map(([, c]) => c);
  const spread = `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}`;
  return {
    state,
    out: m[4] ? tally.map(([l, c]) => `${String(c).padStart(3)} ${l}`) : lines,
    ok: true,
    note:
      count.size > 1
        ? `${n} connections split ${spread}. Each new connection gets a random pick, so the split is rarely even. The rules do not know which pod is busy. In this lab the picks repeat after a reset.`
        : `All ${n} connections went to the same pod, because it is the only one to pick from.`,
  };
}

export function exec(s: Net, input: string): ExecResult {
  const line = input.trim();
  const looped = LOOP.exec(line);
  if (looped) return loop(s, looped);
  const parts = splitAnd(line);
  if (!parts) return { state: s, out: ["error: a quote is not closed"], ok: false };
  if (parts.length === 1) return run(s, words(line), line);
  if (parts.some((p) => !p)) return { state: s, out: ["error: a command is missing next to &&"], ok: false };

  // "a && b": one after the other, stop at the first failure
  const all: ExecResult & { log: LogEntry[] } = { state: s, out: [], ok: true, log: [] };
  for (const cmd of parts) {
    const r = run(all.state, words(cmd), cmd);
    all.state = r.state;
    all.ok = r.ok;
    all.out.push(...r.out);
    all.log.push({ cmd, out: r.out, ok: r.ok });
    // a change after a request makes that request old news
    all.trace = r.trace ?? (r.note ? undefined : all.trace);
    all.service = r.service ?? all.service;
    all.note = [all.note, r.note].filter(Boolean).join(" ") || undefined;
    if (!r.ok) break;
  }
  return all;
}

function run(s: Net, args: string[], input: string): ExecResult {
  const [cmd, ...rest] = args;
  if (!cmd) return { state: s, out: [], ok: true };
  if (cmd === "help") return { state: s, out: HELP, ok: true };
  if (cmd === "curl") return curl(s, rest, "outside");
  if (cmd === "kubectl" || cmd === "k") return kubectl(s, rest, input);
  return { state: s, out: [`error: unknown command "${input.trim()}". Type help.`], ok: false };
}
