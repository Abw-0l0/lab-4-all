/**
 * A tiny simulated kube-scheduler. Pure functions: every call returns a new state, so the lab can step through it
 * and tests can run it in Node. tick() advances one phase: pick -> filter -> score -> bind -> run.
 *
 * Filters run in the real order (NodeUnschedulable, TaintToleration, NodeAffinity/selector, NodeResourcesFit) and stop at
 * the first plugin that fails. Scoring is NodeResourcesFit/LeastAllocated only.
 */
import { suffix } from "../cluster-graph/sim.ts";

export type PodPhase = "Pending" | "Creating" | "Running" | "Terminating";
export type Effect = "NoSchedule" | "NoExecute";

export interface Taint {
  key: string;
  value: string;
  effect: Effect;
}
/** operator Equal; no effect means "any effect" */
export interface Toleration {
  key: string;
  value: string;
  effect?: Effect;
}
/** cpu in millicores, memory in Mi */
export interface PodSpec {
  cpu: number;
  mem: number;
  /** live use: shown in the lab, never read by the scheduler */
  use: { cpu: number; mem: number };
  selector: Record<string, string>;
  tolerations: Toleration[];
}
export interface Pod extends PodSpec {
  name: string;
  /** Deployment name, or null for a pod nobody will replace */
  owner: string | null;
  node: string | null;
  phase: PodPhase;
  /** last FailedScheduling message, kept until the pod gets a node */
  failed: string | null;
}
export interface Node {
  name: string;
  cpu: number;
  mem: number;
  labels: Record<string, string>;
  taints: Taint[];
  cordoned: boolean;
}
export interface Deployment {
  name: string;
  replicas: number;
  spec: PodSpec;
}

export interface Reason {
  /** the scheduler's own wording, used in FailedScheduling */
  text: string;
  short: string;
  detail: string;
}
export interface Score {
  cpu: number;
  mem: number;
  total: number;
}
export interface Verdict {
  node: string;
  /** empty = the node is feasible */
  reasons: Reason[];
  score: Score | null;
}
export type CyclePhase = "pick" | "filter" | "score" | "bind" | "run" | "failed";
export interface Cycle {
  pod: string;
  phase: CyclePhase;
  verdicts: Verdict[];
  winner: string | null;
}
export interface Event {
  pod: string;
  type: "Normal" | "Warning";
  reason: string;
  message: string;
}
export interface State {
  nodes: Node[];
  deployments: Deployment[];
  pods: Pod[];
  /** names of pods the scheduler will look at, oldest first; a failed pod leaves it until something changes */
  queue: string[];
  cycle: Cycle | null;
  events: Event[];
  /** one or two plain sentences about what just happened */
  note: string;
  /** counter that keeps generated pod names unique */
  seq: number;
}

const MAX_NODES = 6;
const MAX_PODS = 24;

/* ---------- small helpers ---------- */

export const fmtCpu = (m: number) => `${m}m`;
export const fmtMem = (mi: number) => (mi >= 1024 ? `${Number((mi / 1024).toFixed(2))}Gi` : `${mi}Mi`);
const asks = (p: PodSpec) => (p.cpu || p.mem ? `${fmtCpu(p.cpu)} cpu and ${fmtMem(p.mem)} memory` : "nothing");
const join = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const pairs = (r: Record<string, string>) => Object.entries(r).map(([k, v]) => `${k}=${v}`);
export const taintText = (t: Taint) => `${t.key}${t.value ? `=${t.value}` : ""}:${t.effect}`;
const who = (p: Pod) => (p.owner ? `the ${p.owner} pod` : p.name);
/** who() at the start of a sentence; pod names keep their lower case */
const Who = (p: Pod) => (p.owner ? `The ${p.owner} pod` : p.name);

export const podsOn = (s: State, node: string) => s.pods.filter((p) => p.node === node);
/** pods that failed and now wait for the cluster to change */
export const parked = (s: State) => s.pods.filter((p) => !p.node && !s.queue.includes(p.name));

/** sum of requests on a node. Terminating pods still count until they are gone. */
export function requested(s: State, node: string) {
  const on = podsOn(s, node);
  return { cpu: on.reduce((a, p) => a + p.cpu, 0), mem: on.reduce((a, p) => a + p.mem, 0) };
}
export function liveUse(s: State, node: string) {
  const on = podsOn(s, node).filter((p) => p.phase === "Running");
  return { cpu: on.reduce((a, p) => a + p.use.cpu, 0), mem: on.reduce((a, p) => a + p.use.mem, 0) };
}

/* ---------- filter and score ---------- */

const tolerates = (p: PodSpec, t: Taint) => p.tolerations.some((x) => x.key === t.key && x.value === t.value && (!x.effect || x.effect === t.effect));

/** why this node cannot take the pod; an empty list means it can */
export function filterNode(s: State, pod: Pod, node: Node): Reason[] {
  if (node.cordoned) return [{ text: "node(s) were unschedulable", short: "Unschedulable", detail: "the node is cordoned" }];

  const taint = node.taints.find((t) => !tolerates(pod, t));
  if (taint) return [{ text: `node(s) had untolerated taint {${taint.key}: ${taint.value}}`, short: "Untolerated taint", detail: taintText(taint) }];

  const miss = Object.entries(pod.selector).filter(([k, v]) => node.labels[k] !== v);
  if (miss.length) return [{ text: "node(s) didn't match Pod's node affinity/selector", short: "Node selector mismatch", detail: `no label ${pairs(Object.fromEntries(miss)).join(", ")}` }];

  const used = requested(s, node.name);
  const out: Reason[] = [];
  if (pod.cpu > 0 && pod.cpu > node.cpu - used.cpu) out.push({ text: "Insufficient cpu", short: "Insufficient cpu", detail: `needs ${fmtCpu(pod.cpu)}, ${fmtCpu(node.cpu - used.cpu)} free` });
  if (pod.mem > 0 && pod.mem > node.mem - used.mem) out.push({ text: "Insufficient memory", short: "Insufficient memory", detail: `needs ${fmtMem(pod.mem)}, ${fmtMem(node.mem - used.mem)} free` });
  return out;
}

/** when scoring, a pod without requests counts as 100m cpu and 200Mi, like in the real scheduler */
const nonZero = (p: PodSpec) => ({ cpu: p.cpu || 100, mem: p.mem || 200 });

/** LeastAllocated: the percentage of cpu and of memory still free with the pod on the node, then the average of the two */
export function scoreNode(s: State, pod: Pod, node: Node): Score {
  const all = [...podsOn(s, node.name), pod].map(nonZero);
  const left = (used: number, total: number) => (used > total ? 0 : Math.floor(((total - used) * 100) / total));
  const cpu = left(all.reduce((a, p) => a + p.cpu, 0), node.cpu);
  const mem = left(all.reduce((a, p) => a + p.mem, 0), node.mem);
  return { cpu, mem, total: Math.floor((cpu + mem) / 2) };
}

/** "0/3 nodes are available: 1 node(s) had untolerated taint {dedicated: batch}, 2 Insufficient cpu." */
export function failMessage(verdicts: Verdict[]): string {
  if (!verdicts.length) return "no nodes available to schedule pods";
  const count = new Map<string, number>();
  for (const v of verdicts) for (const r of v.reasons) count.set(r.text, (count.get(r.text) ?? 0) + 1);
  const parts = [...count].map(([text, n]) => `${n} ${text}`).sort();
  return `0/${verdicts.length} nodes are available: ${parts.join(", ")}.`;
}

/* ---------- state changes shared by tick and exec ---------- */

const log = (s: State, e: Event): State => ({ ...s, events: [...s.events, e].slice(-60) });

/** something that can help changed: every failed pod goes back in the queue */
const wake = (s: State): State => {
  const again = parked(s).map((p) => p.name);
  return again.length ? { ...s, queue: [...s.queue, ...again] } : s;
};
const retryNote = (s: State) => (parked(s).length ? " Waiting pods get another try." : "");

/** delete pods: bound ones shut down first, ones without a node just go */
function removePods(s: State, names: Set<string>): State {
  return {
    ...s,
    cycle: null,
    pods: s.pods.filter((p) => p.node || !names.has(p.name)).map((p) => (names.has(p.name) ? { ...p, phase: "Terminating" as const } : p)),
    queue: s.queue.filter((n) => !names.has(n)),
  };
}

function addPod(s: State, spec: PodSpec, name: string, owner: string | null): State {
  const pod: Pod = { ...spec, name, owner, node: null, phase: "Pending", failed: null };
  return { ...s, pods: [...s.pods, pod], queue: [...s.queue, name] };
}

const rsName = (deploy: string) => `${deploy}-${suffix([...deploy].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7), 4)}`;

/** the ReplicaSet controllers: create missing pods, delete extras */
function reconcile(s: State): State {
  let cur = s;
  for (const d of s.deployments) {
    const live = cur.pods.filter((p) => p.owner === d.name && p.phase !== "Terminating");
    for (let i = live.length; i < d.replicas; i++) {
      cur = { ...cur, seq: cur.seq + 1 };
      cur = addPod(cur, d.spec, `${rsName(d.name)}-${suffix(cur.seq, 5)}`, d.name);
    }
    if (live.length > d.replicas) {
      // like the real controller: pods without a node go first, then the ones sharing a node, then the newest
      const shared = (p: Pod) => live.filter((x) => x.node === p.node).length;
      const order = [...live].sort((a, b) => Number(!!a.node) - Number(!!b.node) || shared(b) - shared(a) || live.indexOf(b) - live.indexOf(a));
      cur = removePods(cur, new Set(order.slice(0, live.length - d.replicas).map((p) => p.name)));
    }
  }
  const orphans = cur.pods.filter((p) => p.owner && p.phase !== "Terminating" && !cur.deployments.some((d) => d.name === p.owner));
  return orphans.length ? removePods(cur, new Set(orphans.map((p) => p.name))) : cur;
}

/* ---------- tick: one phase at a time ---------- */

export function tick(s: State): State {
  const c = s.cycle;
  if (c && c.phase !== "run" && c.phase !== "failed") return advance(s, c);

  const dying = s.pods.filter((p) => p.phase === "Terminating");
  if (dying.length) {
    const next: State = { ...s, cycle: null, pods: s.pods.filter((p) => p.phase !== "Terminating") };
    const what = dying.length === 1 ? `${Who(dying[0]!)} is gone, so its requests are free again.` : `${dying.length} pods are gone, so their requests are free again.`;
    return { ...wake(next), note: what + retryNote(next) };
  }

  const starting = s.pods.filter((p) => p.phase === "Creating");
  if (starting.length) {
    return {
      ...s,
      cycle: null,
      pods: s.pods.map((p) => (p.phase === "Creating" ? { ...p, phase: "Running" as const } : p)),
      note: `The kubelet on ${starting[0]!.node} started ${who(starting[0]!)}.`,
    };
  }

  const pod = s.pods.find((p) => p.name === s.queue[0]);
  if (!pod) return s;
  const selector = pairs(pod.selector);
  const retry = pod.failed ? " again" : "";
  return {
    ...s,
    cycle: { pod: pod.name, phase: "pick", verdicts: [], winner: null },
    note: `The scheduler takes ${who(pod)} from the queue${retry}. It requests ${asks(pod)}${selector.length ? `, on a node with ${join(selector)}` : ""}.`,
  };
}

function advance(s: State, c: Cycle): State {
  const pod = s.pods.find((p) => p.name === c.pod)!;
  const feasible = c.verdicts.filter((v) => !v.reasons.length);

  if (c.phase === "pick") {
    const verdicts = s.nodes.map((n): Verdict => ({ node: n.name, reasons: filterNode(s, pod, n), score: null }));
    return { ...s, cycle: { ...c, phase: "filter", verdicts }, note: filterNote(s, pod, verdicts) };
  }

  if (c.phase === "filter" && feasible.length === 0) {
    const message = failMessage(c.verdicts);
    const next: State = {
      ...s,
      cycle: { ...c, phase: "failed" },
      queue: s.queue.filter((n) => n !== pod.name),
      pods: s.pods.map((p) => (p === pod ? { ...p, failed: message } : p)),
      note: `${Who(pod)} stays Pending. The scheduler tries it again when a node changes or a pod goes away.`,
    };
    return log(next, { pod: pod.name, type: "Warning", reason: "FailedScheduling", message });
  }

  if (c.phase === "filter" && feasible.length > 1) {
    const verdicts = c.verdicts.map((v) => (v.reasons.length ? v : { ...v, score: scoreNode(s, pod, s.nodes.find((n) => n.name === v.node)!) }));
    const ranked = verdicts.filter((v) => v.score).sort((a, b) => b.score!.total - a.score!.total); // stable: ties keep node order
    const best = ranked[0]!;
    const tied = ranked.filter((v) => v.score!.total === best.score!.total);
    const why =
      tied.length > 1
        ? `${join(tied.map((v) => v.node))} tie at ${best.score!.total}. The real scheduler picks one at random; this lab takes the first.`
        : `The score is how much cpu and memory would stay free, in percent. ${best.node} wins with ${best.score!.total} against ${ranked[1]!.score!.total}.`;
    return { ...s, cycle: { ...c, phase: "score", verdicts, winner: best.node }, note: why };
  }

  if (c.phase === "filter" || c.phase === "score") {
    const winner = c.winner ?? feasible[0]!.node;
    const next: State = {
      ...s,
      cycle: { ...c, phase: "bind", winner },
      queue: s.queue.filter((n) => n !== pod.name),
      pods: s.pods.map((p) => (p === pod ? { ...p, node: winner, phase: "Creating" as const, failed: null } : p)),
      note:
        c.phase === "filter"
          ? `Only ${winner} is left, so scoring is skipped. The scheduler binds the pod to ${winner}.`
          : `The scheduler binds the pod: it writes ${winner} into it. It does not start any container itself.`,
    };
    return log(next, { pod: pod.name, type: "Normal", reason: "Scheduled", message: `Successfully assigned default/${pod.name} to ${winner}` });
  }

  // bind -> run
  return {
    ...s,
    cycle: { ...c, phase: "run" },
    pods: s.pods.map((p) => (p === pod ? { ...p, phase: "Running" as const } : p)),
    note: `The kubelet on ${c.winner} sees its new pod and starts it. ${Who(pod)} is Running.`,
  };
}

function filterNote(s: State, pod: Pod, verdicts: Verdict[]): string {
  const ok = verdicts.filter((v) => !v.reasons.length).map((v) => v.node);
  const out = verdicts.filter((v) => v.reasons.length);
  if (!verdicts.length) return "There is no node at all, so nothing can take it.";
  if (!ok.length) return `No node can take ${pod.owner ? "it" : pod.name}. Each one shows its reason.`;
  const invited = s.nodes.find((n) => ok.includes(n.name) && n.taints.length);
  if (invited) return `The pod tolerates the taint, so ${invited.name} is allowed too. A toleration only opens the door; the score still decides.`;
  const head = ok.length === verdicts.length ? "Every node can take it." : `${join(ok)} can take it.`;
  if (!out.length) return head;
  return out.length === 1 ? `${head} ${out[0]!.node} is out: ${out[0]!.reasons.map((r) => `${r.short.toLowerCase()} (${r.detail})`).join(", ")}.` : `${head} ${join(out.map((v) => v.node))} are out.`;
}

/** run until nothing is left to do */
export function settle(s: State, max = 400): State {
  let cur = s;
  for (let i = 0; i < max; i++) {
    const next = tick(cur);
    if (next === cur) return cur;
    cur = next;
  }
  return cur;
}

/* ---------- the starting cluster and the files in the lab's folder ---------- */

const spec = (cpu: number, mem: number, use: [number, number], more: Partial<PodSpec> = {}): PodSpec => ({
  cpu,
  mem,
  use: { cpu: use[0], mem: use[1] },
  selector: {},
  tolerations: [],
  ...more,
});

const BATCH: Toleration = { key: "dedicated", value: "batch", effect: "NoSchedule" };

export const FILES: Record<string, { pod: string; spec: PodSpec }> = {
  "big.yaml": { pod: "big", spec: spec(1500, 1024, [200, 300]) },
  "ssd.yaml": { pod: "db", spec: spec(250, 512, [60, 280], { selector: { disk: "ssd" } }) },
  "batch.yaml": { pod: "etl", spec: spec(500, 1024, [300, 500], { tolerations: [BATCH] }) },
};

/** three nodes, a few apps already running, and two new api pods waiting for a node */
export function start(): State {
  const node = (name: string, cpu: number, mem: number, more: Partial<Node> = {}): Node => ({ name, cpu, mem, labels: {}, taints: [], cordoned: false, ...more });
  const deployments: Deployment[] = [
    { name: "web", replicas: 3, spec: spec(250, 512, [40, 120]) },
    { name: "cache", replicas: 1, spec: spec(250, 1024, [30, 400]) },
    { name: "stats", replicas: 1, spec: spec(1000, 2048, [150, 600], { tolerations: [BATCH] }) },
  ];
  const s = reconcile({
    nodes: [node("node-1", 2000, 4096), node("node-2", 2000, 4096, { labels: { disk: "ssd" } }), node("node-3", 4000, 8192, { taints: [{ key: "dedicated", value: "batch", effect: "NoSchedule" }] })],
    deployments,
    pods: [],
    queue: [],
    cycle: null,
    events: [],
    note: "",
    seq: 0,
  });
  const home = ["node-1", "node-1", "node-2", "node-2", "node-3"];
  const placed: State = { ...s, queue: [], pods: s.pods.map((p, i) => ({ ...p, node: home[i]!, phase: "Running" as const })) };
  return reconcile({
    ...placed,
    deployments: [...deployments, { name: "api", replicas: 2, spec: spec(500, 512, [70, 150]) }],
    note: "Two new api pods wait for a node.",
  });
}

const yaml = (name: string, p: PodSpec): string[] => [
  "apiVersion: v1",
  "kind: Pod",
  `metadata: { name: ${name} }`,
  "spec:",
  ...(pairs(p.selector).length ? ["  nodeSelector:", ...Object.entries(p.selector).map(([k, v]) => `    ${k}: ${v}`)] : []),
  ...(p.tolerations.length ? ["  tolerations:", ...p.tolerations.map((t) => `    - { key: ${t.key}, value: ${t.value}, effect: ${t.effect} }`)] : []),
  "  containers:",
  `    - name: ${name}`,
  `      image: example/${name}`,
  "      resources:",
  `        requests: { cpu: ${fmtCpu(p.cpu)}, memory: ${fmtMem(p.mem)} }`,
];

/* ---------- kubectl ---------- */

export interface ExecResult {
  state: State;
  /** lines printed to the terminal */
  out: string[];
  ok: boolean;
}

export const HELP = [
  "# pods",
  "kubectl apply -f big.yaml",
  "kubectl apply -f ssd.yaml",
  "kubectl apply -f batch.yaml",
  "kubectl run x --image=nginx --requests=cpu=1",
  "kubectl scale deploy/api --replicas=4",
  "kubectl delete pod <name>",
  "# nodes",
  "kubectl cordon node-1",
  "kubectl uncordon node-1",
  "kubectl drain node-1",
  "kubectl taint node node-1 a=b:NoSchedule",
  "kubectl taint node node-1 a-",
  "kubectl label node node-1 disk=ssd",
  "# look around",
  "kubectl get pods -o wide",
  "kubectl describe pod <name>",
  "kubectl top nodes",
  "cat big.yaml",
  "# only in this lab: add-node, reset, and --requests on kubectl run",
  "add-node",
  "reset",
];

const KINDS: Record<string, "pod" | "node" | "deploy" | "event"> = {
  pod: "pod", pods: "pod", po: "pod",
  node: "node", nodes: "node", no: "node",
  deploy: "deploy", deployment: "deploy", deployments: "deploy", "deployment.apps": "deploy", "deployments.apps": "deploy",
  event: "event", events: "event", ev: "event",
};

/** flags each verb takes; true = needs a value */
const FLAGS: Record<string, Record<string, boolean>> = {
  apply: { "-f": true, "--filename": true },
  delete: { "-f": true, "--filename": true, "--force": false },
  run: { "--image": true, "--requests": true },
  create: { "--image": true, "--replicas": true },
  scale: { "--replicas": true },
  get: { "-o": true, "--output": true, "--show-labels": false },
  drain: { "--force": false, "--ignore-daemonsets": false, "--delete-emptydir-data": false },
  taint: { "--overwrite": false },
  label: { "--overwrite": false },
};

const CPU = /^(\d+(?:\.\d+)?)(m?)$/;
const MEM = /^(\d+(?:\.\d+)?)(Mi|Gi|M|G)$/;
const parseCpu = (q: string) => {
  const m = CPU.exec(q);
  return m ? Math.round(Number(m[1]) * (m[2] ? 1 : 1000)) : NaN;
};
const MI: Record<string, number> = { Mi: 1, Gi: 1024, M: 1e6 / 1048576, G: 1e9 / 1048576 };
const parseMem = (q: string) => {
  const m = MEM.exec(q);
  return m ? Math.round(Number(m[1]) * MI[m[2]!]!) : NaN;
};
const NAME = /^[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?$/;
const KEY = /^[A-Za-z0-9]([-A-Za-z0-9_./]*[A-Za-z0-9])?$/;
const VALUE = /^([A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?)?$/;

const table = (rows: string[][]) => {
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)) + 2);
  return rows.map((r) => r.map((x, i) => x.padEnd(w[i]!)).join("").trimEnd());
};
const STATUS: Record<PodPhase, string> = { Pending: "Pending", Creating: "ContainerCreating", Running: "Running", Terminating: "Terminating" };
const pct = (a: number, b: number) => `${Math.floor((a * 100) / b)}%`;

export function exec(s: State, input: string): ExecResult {
  const fail = (...out: string[]): ExecResult => ({ state: s, out, ok: false });
  const show = (out: string[]): ExecResult => ({ state: s, out, ok: true });
  const done = (state: State, ...out: string[]): ExecResult => ({ state, out, ok: true });

  const words = input.trim().split(/\s+/).filter(Boolean);
  const head = words[0];
  if (!head) return show([]);
  if (head === "help") return show(HELP);
  if (head === "ls") return show([Object.keys(FILES).join("  ")]);
  if (head === "cat") {
    const f = Object.hasOwn(FILES, words[1] ?? "") ? FILES[words[1]!] : undefined;
    return f ? show(yaml(f.pod, f.spec)) : fail(`cat: ${words[1] ?? ""}: No such file or directory`);
  }
  if (head === "add-node") return addNode(s);
  if (head !== "kubectl" && head !== "k") return fail(`${head}: command not found. Type help.`);

  const verb = words[1];
  if (!verb) return show(HELP);
  const args: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 2; i < words.length; i++) {
    const w = words[i]!;
    if (!w.startsWith("-") || w === "-") {
      args.push(w);
      continue;
    }
    const eq = w.indexOf("=");
    const flag = eq > 0 ? w.slice(0, eq) : w;
    const known = FLAGS[verb]?.[flag];
    if (known === undefined) return fail(flag.startsWith("--") ? `error: unknown flag: ${flag}` : `error: unknown shorthand flag: '${flag[1]}' in ${flag}`);
    if (eq > 0) flags[flag] = w.slice(eq + 1);
    else if (!known) flags[flag] = "true";
    else {
      const v = words[++i];
      if (v === undefined) return fail(`error: flag needs an argument: ${flag}`);
      flags[flag] = v;
    }
  }
  const file = flags["-f"] ?? flags["--filename"];
  const force = "--force" in flags;
  const overwrite = "--overwrite" in flags;

  /** "pod x", "pod/x" and "pods x" all work; the rest of the arguments follow */
  const [first = "", ...others] = args;
  const slash = first.indexOf("/");
  const kindWord = slash > 0 ? first.slice(0, slash) : first;
  const kind = KINDS[kindWord];
  const rest = slash > 0 ? [first.slice(slash + 1), ...others] : others;
  const name = rest[0];
  const noKind = () => fail(first ? `error: the server doesn't have a resource type "${kindWord}"` : "error: you must specify the type of resource, for example: node node-1");
  const noNode = (n = "") => fail(`Error from server (NotFound): nodes "${n}" not found`);
  const setNode = (n: Node, patch: Partial<Node>): State => ({ ...s, cycle: null, nodes: s.nodes.map((x) => (x === n ? { ...x, ...patch } : x)) });

  switch (verb) {
    case "apply": {
      if (!file) return fail("error: must specify one of -f and -k");
      const f = Object.hasOwn(FILES, file) ? FILES[file] : undefined;
      if (!f) return fail(`error: the path "${file}" does not exist. Type ls to see the files.`);
      if (s.pods.some((p) => p.name === f.pod)) return show([`pod/${f.pod} unchanged`]);
      return createPod(s, f.pod, f.spec);
    }

    case "run": {
      if (!first) return fail("error: NAME is required for run");
      if (!flags["--image"]) return fail('error: required flag(s) "image" not set');
      if (!NAME.test(first)) return fail(`The Pod "${first}" is invalid: metadata.name: use lower case letters, numbers and dashes`);
      if (s.pods.some((p) => p.name === first)) return fail(`Error from server (AlreadyExists): pods "${first}" already exists`);
      let cpu = 0;
      let mem = 0;
      for (const part of flags["--requests"]?.split(",") ?? []) {
        const [res, q = ""] = part.split("=");
        if (res === "cpu") cpu = parseCpu(q);
        else if (res === "memory") mem = parseMem(q);
        else return fail(`error: unknown resource "${res}" (use cpu and memory)`);
        if (Number.isNaN(cpu + mem)) return fail(`error: invalid quantity "${q}" (cpu like 500m or 1, memory like 512Mi or 1Gi)`);
      }
      return createPod(s, first, spec(cpu, mem, [Math.round(cpu * 0.2) || 50, Math.round(mem * 0.4) || 100]));
    }

    case "create": {
      if (kind !== "deploy") return fail("usage: kubectl create deployment <name> --image=nginx --replicas=<1-12>");
      if (!name) return fail("error: exactly one NAME is required, got 0");
      if (!flags["--image"]) return fail('error: required flag(s) "image" not set');
      if (!NAME.test(name)) return fail(`The Deployment "${name}" is invalid: metadata.name: use lower case letters, numbers and dashes`);
      if (s.deployments.some((d) => d.name === name)) return fail(`error: failed to create deployment: deployments.apps "${name}" already exists`);
      const n = Number(flags["--replicas"] ?? 1);
      if (!Number.isInteger(n) || n < 0 || n > 12) return fail("error: this lab takes 0 to 12 replicas");
      if (s.pods.length + n > MAX_PODS) return fail(`error: this lab stops at ${MAX_PODS} pods`);
      const next = reconcile({ ...s, deployments: [...s.deployments, { name, replicas: n, spec: spec(0, 0, [50, 100]) }] });
      return done({ ...next, note: `${name} has no requests, so its pods count as zero in the filter. They fit even on a full node.` }, `deployment.apps/${name} created`);
    }

    case "scale": {
      const n = flags["--replicas"] === undefined ? NaN : Number(flags["--replicas"]);
      if (kind !== "deploy" || !name || !Number.isInteger(n) || n < 0 || n > 12) return fail("usage: kubectl scale deploy/<name> --replicas=<0-12>");
      const d = s.deployments.find((x) => x.name === name);
      if (!d) return fail(`Error from server (NotFound): deployments.apps "${name}" not found`);
      const diff = n - d.replicas;
      if (s.pods.length + diff > MAX_PODS) return fail(`error: this lab stops at ${MAX_PODS} pods`);
      const next = reconcile({ ...s, deployments: s.deployments.map((x) => (x === d ? { ...x, replicas: n } : x)) });
      const note =
        diff > 0
          ? `The ReplicaSet of ${name} made ${diff} new pod${diff === 1 ? "" : "s"}. They start Pending and join the queue.`
          : diff < 0
            ? `${name} needs fewer pods, so ${-diff} shut${diff === -1 ? "s" : ""} down and the requests are given back.`
            : s.note;
      return done({ ...next, note }, `deployment.apps/${name} scaled`);
    }

    case "delete": {
      if (file) {
        const f = Object.hasOwn(FILES, file) ? FILES[file] : undefined;
        return f ? deletePod(s, f.pod) : fail(`error: the path "${file}" does not exist. Type ls to see the files.`);
      }
      if (!kind || kind === "event") return noKind();
      if (!name) return fail("error: resource(s) were provided, but no name was specified");
      if (kind === "pod") return deletePod(s, name);
      if (kind === "deploy") {
        if (!s.deployments.some((d) => d.name === name)) return fail(`Error from server (NotFound): deployments.apps "${name}" not found`);
        const next = reconcile({ ...s, deployments: s.deployments.filter((d) => d.name !== name) });
        return done({ ...next, note: `${name} is deleted, so its pods shut down and nobody replaces them.` }, `deployment.apps "${name}" deleted`);
      }
      const node = s.nodes.find((n) => n.name === name);
      if (!node) return noNode(name);
      const lost = new Set(podsOn(s, name).map((p) => p.name));
      const next = reconcile({ ...s, cycle: null, nodes: s.nodes.filter((n) => n !== node), pods: s.pods.filter((p) => !lost.has(p.name)) });
      return done({ ...next, note: `${name} left the cluster and its pods are lost. ReplicaSets make new ones; other pods do not come back.` }, `node "${name}" deleted`);
    }

    case "cordon":
    case "uncordon": {
      const target = kind === "node" && name ? name : first;
      const node = s.nodes.find((n) => n.name === target);
      if (!target) return fail(`error: USAGE: ${verb} NODE [flags]`);
      if (!node) return noNode(target);
      const on = verb === "cordon";
      if (node.cordoned === on) return show([`node/${target} already ${verb}ed`]);
      const next = setNode(node, { cordoned: on });
      return on
        ? done({ ...next, note: `${target} is cordoned: new pods skip it. Pods already on it keep running.` }, `node/${target} cordoned`)
        : done({ ...wake(next), note: `${target} takes new pods again. Nothing moves back to it by itself.${retryNote(next)}` }, `node/${target} uncordoned`);
    }

    case "drain":
      return drain(s, kind === "node" && name ? name : first, force);

    case "taint": {
      if (kind !== "node") return noKind();
      const node = s.nodes.find((n) => n.name === name);
      if (!node) return noNode(name);
      const arg = rest[1];
      if (!arg) return fail("error: at least one taint update is required");
      const removing = arg.endsWith("-");
      const m = /^([^=:]+)(?:=([^=:]*))?(?::([^=:]+))?$/.exec(removing ? arg.slice(0, -1) : arg);
      if (!m || !KEY.test(m[1]!) || !VALUE.test(m[2] ?? "") || (!removing && !m[3])) return fail(`error: invalid taint spec: ${arg} (use key=value:NoSchedule, or key- to remove)`);
      const [, key = "", value = "", effect] = m;
      if (effect === "PreferNoSchedule") return fail("error: PreferNoSchedule only lowers a score, and this lab does not simulate it");
      if (effect && effect !== "NoSchedule" && effect !== "NoExecute") return fail(`error: invalid taint effect: ${effect}, unsupported taint effect`);

      if (removing) {
        const keep = node.taints.filter((t) => t.key !== key || (effect && t.effect !== effect));
        if (keep.length === node.taints.length) return fail(`error: taint "${key}${effect ? `:${effect}` : ""}" not found`);
        const next = setNode(node, { taints: keep });
        return done({ ...wake(next), note: `${name} no longer has the ${key} taint, so it is open to pods without a toleration.${retryNote(next)}` }, `node/${name} untainted`);
      }

      const taint: Taint = { key, value, effect: effect as Effect };
      const same = node.taints.find((t) => t.key === key && t.effect === effect);
      if (same && !overwrite) return fail(`error: node ${name} already has ${key} taint(s) with same effect(s) and --overwrite is false`);
      let next = setNode(node, { taints: [...node.taints.filter((t) => t !== same), taint] });
      let note = `New pods now need a toleration to land on ${name}. NoSchedule leaves running pods alone.`;
      if (taint.effect === "NoExecute") {
        const evict = podsOn(next, name!).filter((p) => p.phase !== "Terminating" && !tolerates(p, taint));
        next = reconcile(removePods(next, new Set(evict.map((p) => p.name))));
        note = evict.length
          ? `NoExecute also throws out running pods that do not tolerate it: ${evict.length} on ${name}. Their ReplicaSets make new ones.`
          : `NoExecute keeps new pods away and throws out running ones. ${name} had none to throw out.`;
      }
      return done({ ...next, note }, `node/${name} ${same ? "modified" : "tainted"}`);
    }

    case "label": {
      if (kind !== "node") return kind ? fail("error: this lab only labels nodes") : noKind();
      const node = s.nodes.find((n) => n.name === name);
      if (!node) return noNode(name);
      const arg = rest[1];
      if (!arg) return fail("error: at least one label update is required");
      if (arg.endsWith("-") && !arg.includes("=")) {
        const key = arg.slice(0, -1);
        if (!Object.hasOwn(node.labels, key)) return show([`label "${key}" not found.`, `node/${name} not labeled`]);
        const { [key]: _gone, ...labels } = node.labels;
        return done({ ...setNode(node, { labels }), note: `${name} lost its ${key} label. Pods already on it stay: a nodeSelector is only checked when a pod is placed.` }, `node/${name} unlabeled`);
      }
      const [key = "", value, extra] = arg.split("=");
      if (value === undefined || extra !== undefined || !KEY.test(key) || !VALUE.test(value)) return fail(`error: invalid label spec: ${arg} (use key=value, or key- to remove)`);
      const old = Object.hasOwn(node.labels, key) ? node.labels[key] : undefined;
      if (old === value) return show([`node/${name} not labeled`]);
      if (old !== undefined && !overwrite) return fail(`error: '${key}' already has a value (${old}), and --overwrite is false`);
      const next = setNode(node, { labels: { ...node.labels, [key]: value } });
      return done({ ...wake(next), note: `${name} now has the label ${key}=${value}. Pods with that nodeSelector can go there.${retryNote(next)}` }, `node/${name} labeled`);
    }

    case "get": {
      if (!kind) return noKind();
      const wide = (flags["-o"] ?? flags["--output"]) === "wide";
      if (kind === "node") {
        if (name && !s.nodes.some((n) => n.name === name)) return noNode(name);
        const labels = "--show-labels" in flags;
        const rows = s.nodes.filter((n) => !name || n.name === name).map((n) => [n.name, `Ready${n.cordoned ? ",SchedulingDisabled" : ""}`, ...(labels ? [pairs(n.labels).join(",") || "<none>"] : [])]);
        return show(rows.length ? table([["NAME", "STATUS", ...(labels ? ["LABELS"] : [])], ...rows]) : ["No resources found"]);
      }
      if (kind === "deploy") {
        const rows = s.deployments.map((d) => [d.name, `${s.pods.filter((p) => p.owner === d.name && p.phase === "Running").length}/${d.replicas}`]);
        return show(rows.length ? table([["NAME", "READY"], ...rows]) : ["No resources found in default namespace."]);
      }
      if (kind === "event") return show(s.events.length ? s.events.slice(-8).map((e) => `${e.type}  ${e.reason}  pod/${e.pod}  ${e.message}`) : ["No resources found in default namespace."]);
      if (name && !s.pods.some((p) => p.name === name)) return fail(`Error from server (NotFound): pods "${name}" not found`);
      const rows = s.pods.filter((p) => !name || p.name === name).map((p) => (wide ? [p.name, STATUS[p.phase], p.node ?? "<none>"] : [p.name, p.phase === "Running" ? "1/1" : "0/1", STATUS[p.phase]]));
      return show(rows.length ? table([wide ? ["NAME", "STATUS", "NODE"] : ["NAME", "READY", "STATUS"], ...rows]) : ["No resources found in default namespace."]);
    }

    case "describe": {
      if (kind === "node") {
        const n = s.nodes.find((x) => x.name === name);
        if (!n) return noNode(name);
        const used = requested(s, n.name);
        return show([
          `Name:           ${n.name}`,
          `Labels:         ${pairs(n.labels).join(",") || "<none>"}`,
          `Taints:         ${n.taints.map(taintText).join(",") || "<none>"}`,
          `Unschedulable:  ${n.cordoned}`,
          `Allocatable:    cpu ${fmtCpu(n.cpu)}, memory ${fmtMem(n.mem)}`,
          "Allocated resources (requests):",
          `  cpu     ${fmtCpu(used.cpu)} (${pct(used.cpu, n.cpu)})`,
          `  memory  ${fmtMem(used.mem)} (${pct(used.mem, n.mem)})`,
          `Pods:           ${podsOn(s, n.name).length}`,
        ]);
      }
      if (kind !== "pod") return kind ? fail("error: this lab describes pods and nodes") : noKind();
      const p = s.pods.find((x) => x.name === name);
      if (!p) return fail(`Error from server (NotFound): pods "${name ?? ""}" not found`);
      const events = s.events.filter((e) => e.pod === p.name);
      return show([
        `Name:            ${p.name}`,
        `Node:            ${p.node ?? "<none>"}`,
        `Status:          ${p.phase === "Creating" ? "Pending" : p.phase}`,
        `Controlled By:   ${p.owner ? `ReplicaSet/${rsName(p.owner)}` : "<none>"}`,
        `Requests:        ${p.cpu || p.mem ? `cpu ${fmtCpu(p.cpu)}, memory ${fmtMem(p.mem)}` : "<none>"}`,
        `Node-Selectors:  ${pairs(p.selector).join(",") || "<none>"}`,
        `Tolerations:     ${p.tolerations.map((t) => `${t.key}=${t.value}:${t.effect}`).join(",") || "<none>"}`,
        ...(events.length ? ["Events:", ...events.map((e) => `  ${e.type}  ${e.reason}  ${e.message}`)] : ["Events:          <none>"]),
      ]);
    }

    case "top": {
      if (kind === "node") {
        const rows = s.nodes.map((n) => {
          const u = liveUse(s, n.name);
          return [n.name, fmtCpu(u.cpu), pct(u.cpu, n.cpu), `${u.mem}Mi`, pct(u.mem, n.mem)];
        });
        const note = "Live use is far below the requests, but the scheduler only adds up requests. A node can be full and idle at once.";
        return done({ ...s, note }, ...table([["NAME", "CPU", "CPU%", "MEMORY", "MEMORY%"], ...rows]));
      }
      if (kind === "pod") return show(table([["NAME", "CPU", "MEMORY"], ...s.pods.filter((p) => p.phase === "Running").map((p) => [p.name, fmtCpu(p.use.cpu), `${p.use.mem}Mi`])]));
      return noKind();
    }

    default:
      return fail(`error: unknown command "${verb}" for "kubectl". Type help.`);
  }
}

function createPod(s: State, name: string, p: PodSpec): ExecResult {
  if (s.pods.length >= MAX_PODS) return { state: s, out: [`error: this lab stops at ${MAX_PODS} pods`], ok: false };
  const wants = pairs(p.selector);
  const note =
    p.cpu || p.mem
      ? `${name} requests ${asks(p)}${wants.length ? `, on a node with ${join(wants)}` : ""}. It starts Pending and joins the queue.`
      : `${name} has no requests, so the filter counts it as zero. It fits even on a full node.`;
  return { state: { ...addPod(s, p, name, null), note }, out: [`pod/${name} created`], ok: true };
}

function deletePod(s: State, name: string): ExecResult {
  const pod = s.pods.find((p) => p.name === name);
  if (!pod) return { state: s, out: [`Error from server (NotFound): pods "${name}" not found`], ok: false };
  if (pod.phase === "Terminating") return { state: s, out: [`pod "${name}" deleted`], ok: true };
  const next = reconcile(removePods(s, new Set([name])));
  const note = pod.owner
    ? `The ReplicaSet of ${pod.owner} saw one pod missing and made a new one. It goes through the queue like any other pod.`
    : `${name} is deleted. No ReplicaSet owns it, so nothing replaces it.`;
  return { state: { ...next, note }, out: [`pod "${name}" deleted`], ok: true };
}

function addNode(s: State): ExecResult {
  if (s.nodes.length >= MAX_NODES) return { state: s, out: [`error: this lab stops at ${MAX_NODES} nodes`], ok: false };
  let i = 1;
  while (s.nodes.some((n) => n.name === `node-${i}`)) i++;
  const node: Node = { name: `node-${i}`, cpu: 2000, mem: 4096, labels: {}, taints: [], cordoned: false };
  const next: State = { ...s, cycle: null, nodes: [...s.nodes, node] };
  return {
    state: { ...wake(next), note: `${node.name} joined, empty, with ${fmtCpu(node.cpu)} cpu and ${fmtMem(node.mem)}. Running pods do not move to it.${retryNote(next)}` },
    out: [`node/${node.name} joined the cluster`],
    ok: true,
  };
}

/** cordon, then evict. Like kubectl, it refuses pods nobody would replace, but the node stays cordoned. */
function drain(s: State, name: string, force: boolean): ExecResult {
  const node = s.nodes.find((n) => n.name === name);
  if (!name) return { state: s, out: ["error: USAGE: drain NODE [flags]"], ok: false };
  if (!node) return { state: s, out: [`Error from server (NotFound): nodes "${name}" not found`], ok: false };
  const out = [`node/${name} ${node.cordoned ? "already cordoned" : "cordoned"}`];
  const closed: State = node.cordoned ? s : { ...s, cycle: null, nodes: s.nodes.map((n) => (n === node ? { ...n, cordoned: true } : n)) };
  const targets = podsOn(s, name).filter((p) => p.phase !== "Terminating");
  const bare = targets.filter((p) => !p.owner).map((p) => `default/${p.name}`);
  if (bare.length && !force) {
    const why = `cannot delete Pods that declare no controller (use --force to override): ${bare.join(", ")}`;
    return {
      state: { ...closed, note: `Drain stopped after the cordon: nothing would bring ${join(bare.map((b) => b.slice(8)))} back. Add --force to delete anyway.` },
      out: [...out, `error: unable to drain node "${name}" due to error: ${why}`],
      ok: false,
    };
  }
  if (bare.length) out.push(`Warning: deleting Pods that declare no controller: ${bare.join(", ")}`);
  for (const p of targets) out.push(`evicting pod default/${p.name}`);
  for (const p of targets) out.push(`pod/${p.name} evicted`);
  out.push(`node/${name} drained`);
  if (!targets.length) return { state: { ...closed, note: `${name} is cordoned and had no pods to evict.` }, out, ok: true };
  const next = reconcile(removePods(closed, new Set(targets.map((p) => p.name))));
  return {
    state: { ...next, note: `Drain cordons ${name}, then evicts its pods. Their ReplicaSets make new ones, which must find another node.` },
    out,
    ok: true,
  };
}

/** single commands that would give a Pending pod a node, found by trying them on a copy of the cluster */
export function fixes(s: State, pod: Pod, max = 3): string[] {
  const works = (cmd: string) => {
    const r = exec(s, cmd);
    const after: State = { ...r.state, pods: r.state.pods.filter((p) => p.phase !== "Terminating") };
    return r.ok && after.nodes.some((n) => !filterNode(after, pod, n).length);
  };
  const tries: string[] = [];
  for (const n of s.nodes) if (n.cordoned) tries.push(`kubectl uncordon ${n.name}`);
  for (const n of s.nodes) for (const t of n.taints) if (!tolerates(pod, t)) tries.push(`kubectl taint node ${n.name} ${t.key}-`);
  for (const n of s.nodes) for (const [k, v] of Object.entries(pod.selector)) if (n.labels[k] === undefined) tries.push(`kubectl label node ${n.name} ${k}=${v}`);
  tries.push("add-node");
  // the smallest scale-down that makes enough room
  for (const d of s.deployments) {
    if (d.name === pod.owner) continue;
    for (let n = d.replicas - 1; n >= 0; n--) tries.push(`kubectl scale deploy/${d.name} --replicas=${n}`);
  }
  const good: string[] = [];
  for (const cmd of tries) {
    if (good.length === max) break;
    const verb = cmd.split("=")[0]!;
    if (!good.some((g) => g.split("=")[0] === verb) && works(cmd)) good.push(cmd);
  }
  return good;
}
