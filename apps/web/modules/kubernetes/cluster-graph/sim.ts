/**
 * A tiny simulated Kubernetes control plane. Pure functions: every call returns a new state,
 * so the lab can replay it and tests can run it in Node. It models only what the graph shows:
 * Deployment -> ReplicaSet -> Pod ownership, and Service label selection.
 */

export type PodPhase = "Pending" | "Running" | "CrashLoop" | "Terminating";

export interface Pod {
  name: string;
  owner: string; // ReplicaSet name
  labels: Record<string, string>;
  phase: PodPhase;
}
export interface ReplicaSet {
  name: string;
  owner: string; // Deployment name
}
export interface Deployment {
  name: string;
  replicas: number;
  labels: Record<string, string>;
  /** pods of a broken deployment never become ready */
  broken: boolean;
}
export interface Service {
  name: string;
  selector: Record<string, string>;
}
export interface Cluster {
  deployments: Deployment[];
  replicaSets: ReplicaSet[];
  pods: Pod[];
  services: Service[];
  /** counter that keeps generated pod names unique */
  seq: number;
}

export const emptyCluster = (): Cluster => ({ deployments: [], replicaSets: [], pods: [], services: [], seq: 0 });

const ALPHABET = "bcdfghjklmnpqrstvwxz2456789";
/** deterministic short suffix, like the random one Kubernetes appends */
export const suffix = (n: number, len: number) => {
  let s = "";
  let x = n * 2654435761 + 97;
  for (let i = 0; i < len; i++) {
    x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0;
    s += ALPHABET[x % ALPHABET.length];
  }
  return s;
};

export const matches = (selector: Record<string, string>, labels: Record<string, string>) => {
  const keys = Object.keys(selector);
  return keys.length > 0 && keys.every((k) => labels[k] === selector[k]);
};

/** pods a Service currently sends traffic to */
export const endpoints = (c: Cluster, svc: Service) => c.pods.filter((p) => p.phase === "Running" && matches(svc.selector, p.labels));

/** one controller pass: returns the next cluster state, or the same object when nothing changed */
export function tick(c: Cluster): Cluster {
  let seq = c.seq;
  let changed = false;

  const deployments = c.deployments;
  const deployNames = new Set(deployments.map((d) => d.name));

  // a Deployment owns exactly one ReplicaSet; ReplicaSets of deleted Deployments go away
  let replicaSets = c.replicaSets.filter((r) => deployNames.has(r.owner));
  if (replicaSets.length !== c.replicaSets.length) changed = true;
  for (const d of deployments) {
    if (!replicaSets.some((r) => r.owner === d.name)) {
      replicaSets = [...replicaSets, { name: `${d.name}-${suffix([...d.name].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7) + seq, 9)}`, owner: d.name }];
      changed = true;
    }
  }
  const rsByName = new Map(replicaSets.map((r) => [r.name, r]));

  let pods: Pod[] = [];
  for (const p of c.pods) {
    if (p.phase === "Terminating") {
      changed = true; // removed this pass
      continue;
    }
    const rs = rsByName.get(p.owner);
    if (!rs) {
      pods.push({ ...p, phase: "Terminating" });
      changed = true;
      continue;
    }
    if (p.phase === "Pending") {
      const owner = deployments.find((d) => d.name === rs.owner);
      pods.push({ ...p, phase: owner?.broken ? "CrashLoop" : "Running" });
      changed = true;
      continue;
    }
    pods.push(p);
  }

  // each ReplicaSet creates missing pods and removes extras
  for (const rs of replicaSets) {
    const d = deployments.find((x) => x.name === rs.owner);
    if (!d) continue;
    const live = pods.filter((p) => p.owner === rs.name && p.phase !== "Terminating");
    if (live.length < d.replicas) {
      for (let i = live.length; i < d.replicas; i++) {
        seq += 1;
        pods.push({ name: `${rs.name}-${suffix(seq, 5)}`, owner: rs.name, labels: d.labels, phase: "Pending" });
      }
      changed = true;
    } else if (live.length > d.replicas) {
      const drop = new Set(live.slice(d.replicas).map((p) => p.name));
      pods = pods.map((p) => (drop.has(p.name) ? { ...p, phase: "Terminating" as const } : p));
      changed = true;
    }
  }

  return changed ? { ...c, replicaSets, pods, seq } : c;
}

/** run controller passes until nothing changes (used by tests) */
export function settle(c: Cluster, max = 50): Cluster {
  let cur = c;
  for (let i = 0; i < max; i++) {
    const next = tick(cur);
    if (next === cur) return cur;
    cur = next;
  }
  return cur;
}

/** the example from kube-canvas: a healthy web app, a broken api, and a Service that selects nothing */
export function shop(): Cluster {
  return {
    ...emptyCluster(),
    deployments: [
      { name: "web", replicas: 3, labels: { app: "web" }, broken: false },
      { name: "api", replicas: 2, labels: { app: "api" }, broken: true },
    ],
    services: [
      { name: "web", selector: { app: "web" } },
      { name: "ghost", selector: { app: "nope" } },
    ],
  };
}

export interface ExecResult {
  cluster: Cluster;
  /** lines printed to the terminal */
  out: string[];
  ok: boolean;
}

export const HELP = [
  "kubectl apply -f shop.yaml",
  "kubectl get pods",
  "kubectl scale deploy/web --replicas=5",
  "kubectl delete pod <name>",
  "kubectl delete deploy <name>",
  "kubectl set selector svc/web app=api",
  "reset",
];

/** accepts both "deploy/web" and "deploy web"; returns [kind, name] */
const target = (args: string[]): [string, string] | undefined => {
  const first = args[0];
  if (!first) return undefined;
  if (first.includes("/")) {
    const [kind, name] = first.split("/");
    return kind && name ? [kind, name] : undefined;
  }
  return args[1] ? [first, args[1]] : undefined;
};

const isDeploy = (kind: string) => kind === "deploy" || kind === "deployment" || kind === "deployments";
const isPod = (kind: string) => kind === "pod" || kind === "pods";
const isService = (kind: string) => kind === "svc" || kind === "service" || kind === "services";

export function exec(c: Cluster, input: string): ExecResult {
  const fail = (msg: string): ExecResult => ({ cluster: c, out: [msg], ok: false });
  const words = input.trim().split(/\s+/).filter(Boolean);
  if (words[0] === "kubectl") words.shift();
  const [verb, ...rest] = words;
  if (!verb) return { cluster: c, out: [], ok: true };

  if (verb === "help") return { cluster: c, out: HELP, ok: true };

  if (verb === "apply") {
    if (!rest.includes("-f")) return fail("error: must specify one of -f and -k");
    return {
      cluster: shop(),
      out: ["deployment.apps/web created", "deployment.apps/api created", "service/web created", "service/ghost created"],
      ok: true,
    };
  }

  if (verb === "get") {
    const rows = ["NAME".padEnd(30) + "READY".padEnd(8) + "STATUS"];
    for (const p of c.pods) {
      rows.push(p.name.padEnd(30) + (p.phase === "Running" ? "1/1" : "0/1").padEnd(8) + (p.phase === "CrashLoop" ? "CrashLoopBackOff" : p.phase));
    }
    return { cluster: c, out: c.pods.length ? rows : ["No resources found."], ok: true };
  }

  if (verb === "scale") {
    const positional = rest.filter((a) => !a.startsWith("--"));
    const t = target(positional);
    const flag = rest.find((a) => a.startsWith("--replicas="));
    const n = flag ? Number(flag.split("=")[1]) : NaN;
    if (!t || !isDeploy(t[0]) || !Number.isInteger(n) || n < 0 || n > 12) return fail("usage: kubectl scale deploy/<name> --replicas=<0-12>");
    const name = t[1];
    if (!c.deployments.some((d) => d.name === name)) return fail(`Error from server (NotFound): deployments.apps "${name}" not found`);
    return {
      cluster: { ...c, deployments: c.deployments.map((d) => (d.name === name ? { ...d, replicas: n } : d)) },
      out: [`deployment.apps/${name} scaled`],
      ok: true,
    };
  }

  if (verb === "delete") {
    const t = target(rest);
    if (!t) return fail("usage: kubectl delete pod|deploy <name>");
    const [kind, name] = t;
    if (isPod(kind)) {
      const pod = c.pods.find((p) => p.name === name && p.phase !== "Terminating");
      if (!pod) return fail(`Error from server (NotFound): pods "${name}" not found`);
      return { cluster: { ...c, pods: c.pods.map((p) => (p === pod ? { ...p, phase: "Terminating" as const } : p)) }, out: [`pod "${name}" deleted`], ok: true };
    }
    if (isDeploy(kind)) {
      if (!c.deployments.some((d) => d.name === name)) return fail(`Error from server (NotFound): deployments.apps "${name}" not found`);
      return { cluster: { ...c, deployments: c.deployments.filter((d) => d.name !== name) }, out: [`deployment.apps "${name}" deleted`], ok: true };
    }
    return fail(`error: unsupported resource "${kind}" (try pod or deploy)`);
  }

  if (verb === "set" && rest[0] === "selector") {
    const t = target(rest.slice(1));
    const pairArg = rest.slice(1).find((a) => a.includes("=") && !a.includes("/"));
    const pair = pairArg?.split("=");
    if (!t || !isService(t[0]) || !pair || pair.length !== 2 || !pair[0] || !pair[1]) return fail("usage: kubectl set selector svc/<name> key=value");
    const name = t[1];
    if (!c.services.some((s) => s.name === name)) return fail(`Error from server (NotFound): services "${name}" not found`);
    return {
      cluster: { ...c, services: c.services.map((s) => (s.name === name ? { ...s, selector: { [pair[0]!]: pair[1]! } } : s)) },
      out: [`service/${name} selector updated`],
      ok: true,
    };
  }

  return fail(`error: unknown command "${input.trim()}". Type help.`);
}
