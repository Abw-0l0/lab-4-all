/**
 * A simulated Deployment controller for one Deployment called "web". Pure functions: every call returns a new state.
 * The arithmetic follows pkg/controller/deployment in Kubernetes (rolling.go, recreate.go, sync.go, progress.go).
 *
 * Simplified on purpose:
 * - one tick is one pass of the kubelets, the Deployment controller and the ReplicaSet controllers, in that order
 * - creating a ReplicaSet is a pass of its own (the real controller may scale the old one down in the same pass)
 * - ready means available (minReadySeconds is 0) and a stopped pod is gone one tick later
 * - the progress deadline is counted in ticks, not in the default 600 seconds
 */
import { suffix } from "../cluster-graph/sim.ts";

export type PodPhase = "creating" | "starting" | "ready" | "pullerr" | "probefail" | "terminating";
/** a number of pods, or a percentage of replicas such as "25%" */
export type IntOrPercent = number | string;

export interface Pod {
  name: string;
  owner: string; // ReplicaSet name
  image: string;
  phase: PodPhase;
}
export interface ReplicaSet {
  name: string;
  image: string;
  revision: number;
  /** revision numbers this ReplicaSet had before it was used again */
  past: number[];
  replicas: number;
  /** the size of the Deployment when this ReplicaSet was last scaled: how the controller notices a scaling event */
  sizedFor: { replicas: number; max: number };
}
export interface Strategy {
  type: "RollingUpdate" | "Recreate";
  maxSurge: IntOrPercent;
  maxUnavailable: IntOrPercent;
}
/** the requests sent during one tick: the version that answered each one, or null for no answer */
export interface Traffic {
  step: number;
  answers: (string | null)[];
}
export interface Rollout {
  replicas: number;
  image: string;
  strategy: Strategy;
  paused: boolean;
  replicaSets: ReplicaSet[]; // in order of creation
  pods: Pod[];
  /** the Deployment's Progressing condition */
  progress: "available" | "progressing" | "exceeded";
  /** ticks since the rollout last moved forward */
  idle: number;
  step: number;
  seq: number;
  traffic: Traffic[];
  /** requests since the pod template last changed */
  answered: number;
  failed: number;
  /** what just happened and why, in plain words */
  note: string;
}

export const DEADLINE = 10;
export const MAX_REPLICAS = 10;
const HISTORY_LIMIT = 10;
const REQUESTS = 4;
const TRAFFIC_KEPT = 60;

/** the pretend registry: web:v1 to web:v9 work, web:bug starts but never passes its readiness probe, the rest cannot be pulled */
const works = (image: string) => /^web:v[1-9]$/.test(image);
const pulls = (image: string) => works(image) || image === "web:bug";

/** short version label: "web:v2" -> "v2" */
export const tagOf = (image: string) => (image.startsWith("web:") ? image.slice(4) : image === "web" ? "latest" : image);

const pods = (n: number) => `${n} pod${n === 1 ? "" : "s"}`;
const sizeOf = (rs: ReplicaSet[]) => rs.reduce((n, r) => n + r.replicas, 0);
const readyIn = (s: Rollout, r: ReplicaSet) => s.pods.filter((p) => p.owner === r.name && p.phase === "ready").length;

/** the ReplicaSet whose template matches the Deployment's template, if there is one */
export const currentSet = (s: Rollout) => s.replicaSets.find((r) => r.image === s.image);

export interface Bounds {
  surge: number;
  unavailable: number;
  /** most pods allowed at once, not counting the ones that are shutting down */
  max: number;
  /** ready pods the rollout must keep */
  min: number;
}
/** percentages: surge rounds up, unavailable rounds down; if both end up 0, one pod may be unavailable */
export function bounds(s: Pick<Rollout, "replicas" | "strategy">): Bounds {
  if (s.strategy.type === "Recreate") return { surge: 0, unavailable: s.replicas, max: s.replicas, min: 0 };
  const scaled = (v: IntOrPercent, round: (n: number) => number) => (typeof v === "number" ? v : round((parseInt(v, 10) * s.replicas) / 100));
  const surge = scaled(s.strategy.maxSurge, Math.ceil);
  let unavailable = scaled(s.strategy.maxUnavailable, Math.floor);
  if (surge === 0 && unavailable === 0) unavailable = 1;
  unavailable = Math.min(unavailable, s.replicas);
  return { surge, unavailable, max: s.replicas + surge, min: s.replicas - unavailable };
}

export interface Status {
  total: number;
  /** pods made from the current template */
  updated: number;
  ready: number;
}
export function status(s: Rollout): Status {
  const live = s.pods.filter((p) => p.phase !== "terminating");
  return { total: live.length, updated: live.filter((p) => p.image === s.image).length, ready: live.filter((p) => p.phase === "ready").length };
}

/* ---------- Deployment controller ---------- */

interface Pass {
  replicaSets: ReplicaSet[];
  note?: string;
  /** a ReplicaSet was created or got a new revision */
  found?: boolean;
}

const resize = (s: Rollout, r: ReplicaSet, replicas: number): ReplicaSet => ({ ...r, replicas, sizedFor: { replicas: s.replicas, max: s.replicas + bounds(s).surge } });

/** "v1 goes from 3 to 2 and v2 goes from 1 to 0", or undefined when no size changed */
const moves = (before: ReplicaSet[], after: ReplicaSet[]) => {
  const parts = after.flatMap((r) => {
    const old = before.find((x) => x.name === r.name);
    return old && old.replicas !== r.replicas ? [`${tagOf(r.image)} goes from ${old.replicas} to ${r.replicas}`] : [];
  });
  return parts.length ? parts.join(" and ") : undefined;
};

/** getNewReplicaSet for a template that was used before: the old ReplicaSet moves to the newest revision number */
function reuse(s: Rollout): Rollout {
  const cur = currentSet(s);
  if (!cur) return s;
  const next = Math.max(0, ...s.replicaSets.filter((r) => r !== cur).map((r) => r.revision)) + 1;
  if (cur.revision >= next) return s;
  return { ...s, replicaSets: s.replicaSets.map((r) => (r === cur ? { ...r, revision: next, past: [...r.past, r.revision] } : r)) };
}

function create(s: Rollout): Pass {
  const { max } = bounds(s);
  const total = sizeOf(s.replicaSets);
  const recreate = s.strategy.type === "Recreate";
  const replicas = recreate ? s.replicas : Math.min(Math.max(0, max - total), s.replicas);
  const revision = Math.max(0, ...s.replicaSets.map((r) => r.revision)) + 1;
  const hash = suffix([...s.image].reduce((a, ch) => Math.imul(a, 31) + ch.charCodeAt(0), 7) >>> 0, 9);
  const rs = resize(s, { name: `web-${hash}`, image: s.image, revision, past: [], replicas: 0, sizedFor: { replicas: 0, max: 0 } }, replicas);
  const made = `a new ReplicaSet for ${tagOf(s.image)} (revision ${revision})`;
  const note = !s.replicas
    ? `New pod template, so the controller creates ${made}. It has 0 pods, because you asked for 0 replicas.`
    : recreate
      ? `The old pods are gone, so the controller creates ${made} with ${pods(replicas)} at once.`
      : replicas
        ? `New pod template, so the controller creates ${made}. It starts with ${pods(replicas)}: ${total} exist and at most ${max} are allowed.`
        : `New pod template, so the controller creates ${made}. It starts at 0, because ${total} of ${max} allowed pods exist already.`;
  return { replicaSets: [...s.replicaSets, rs], note, found: true };
}

/** sync.go scale(): runs when replicas changed or the Deployment is paused */
function scale(s: Rollout): Pass {
  const cur = currentSet(s);
  const active = s.replicaSets.filter((r) => r.replicas > 0);
  const { max, surge } = bounds(s);
  const sizes = new Map(active.map((r) => [r.name, r.replicas]));
  let why: "size" | "share" | "top" = "size";

  if (active.length <= 1) {
    const only = active[0] ?? cur ?? s.replicaSets[s.replicaSets.length - 1];
    if (!only) return { replicaSets: s.replicaSets };
    sizes.set(only.name, s.replicas);
  } else if (cur && cur.replicas === s.replicas && cur.sizedFor.replicas === s.replicas && readyIn(s, cur) === s.replicas) {
    for (const r of active) if (r !== cur) sizes.set(r.name, 0);
  } else if (s.strategy.type === "RollingUpdate") {
    // share the difference between the active ReplicaSets, in proportion to their size
    why = active.some((r) => r.sizedFor.replicas !== s.replicas) ? "share" : "top";
    const toAdd = (s.replicas > 0 ? max : 0) - sizeOf(active);
    const newest = (r: ReplicaSet) => s.replicaSets.indexOf(r);
    const order = [...active].sort((a, b) => b.replicas - a.replicas || (toAdd > 0 ? newest(b) - newest(a) : newest(a) - newest(b)));
    let added = 0;
    for (const r of order) {
      if (toAdd === added) break;
      const share = s.replicas === 0 ? -r.replicas : Math.round((r.replicas * (s.replicas + surge)) / (r.sizedFor.max || sizeOf(active))) - r.replicas;
      const part = toAdd > 0 ? Math.min(share, toAdd - added) : Math.max(share, toAdd - added);
      sizes.set(r.name, r.replicas + part);
      added += part;
    }
    const biggest = order[0]!;
    if (toAdd !== 0) sizes.set(biggest.name, Math.max(0, sizes.get(biggest.name)! + toAdd - added));
  }

  const replicaSets = s.replicaSets.map((r) => {
    const size = sizes.get(r.name) ?? r.replicas;
    return size !== r.replicas || (r.replicas > 0 && r.sizedFor.replicas !== s.replicas) ? resize(s, r, size) : r;
  });
  if (replicaSets.every((r, i) => r === s.replicaSets[i])) return { replicaSets: s.replicaSets };
  const what = moves(s.replicaSets, replicaSets);
  const note =
    what &&
    {
      size: `You want ${pods(s.replicas)} now, so ReplicaSet ${what}. Scaling never makes a new revision.`,
      share: `The size changed in the middle of a rollout, so the controller shares the difference: ${what}.`,
      top: `The rollout is paused, so no pod is replaced. The controller only fills up to the limit of ${max} pods: ${what}.`,
    }[why];
  return { replicaSets, note: note || undefined };
}

/** why nothing can move right now */
function waiting(s: Rollout, cur: ReplicaSet): string | undefined {
  const fresh = s.pods.filter((p) => p.owner === cur.name && p.phase !== "terminating" && p.phase !== "ready");
  if (!fresh.length) return undefined;
  const { min } = bounds(s);
  const tag = tagOf(s.image);
  const { ready, total, updated } = status(s);
  const one = fresh.length === 1;
  const rest = ready ? `The rollout stops here, and ${ready === 1 ? "the 1 ready pod keeps" : `the ${ready} ready pods keep`} answering.` : "No pod is ready, so nobody answers.";
  if (fresh.some((p) => p.phase === "pullerr")) return `The image ${s.image} cannot be pulled, so the new ${one ? "pod" : "pods"} can never start. ${rest}`;
  if (fresh.some((p) => p.phase === "probefail")) return `The new ${tag} ${one ? "pod runs but fails its" : "pods run but fail their"} readiness check. ${rest}`;
  if (s.strategy.type === "Recreate" && !ready) return `The new ${one ? "pod is" : "pods are"} starting and none is ready. Until then every request fails.`;
  if (total === updated) return `The new ${tag} ${one ? "pod is" : "pods are"} starting. ${one ? "It gets" : "They get"} requests as soon as ${one ? "it is" : "they are"} ready.`;
  return `The new ${tag} ${one ? "pod is" : "pods are"} not ready yet, so the controller waits. ${pods(min)} must stay ready and ${ready === 1 ? "1 is" : `${ready} are`}.`;
}

/** rolling.go and recreate.go: at most one scaling decision per pass, up before down */
function reconcile(state: Rollout): Pass {
  const s = reuse(state);
  const cur = currentSet(s);
  if (s.paused || s.replicaSets.some((r) => r.replicas > 0 && r.sizedFor.replicas !== s.replicas)) {
    const pass = scale(s);
    return s === state ? pass : { ...pass, found: true };
  }
  const found = s !== state;
  const again = found && cur ? `ReplicaSet ${tagOf(s.image)} still exists, so it is used again as revision ${cur.revision}. ` : "";
  const old = s.replicaSets.filter((r) => r !== cur);
  const { max, min } = bounds(s);
  const put = (changes: Map<string, number>) => s.replicaSets.map((r) => (changes.has(r.name) ? resize(s, r, changes.get(r.name)!) : r));

  if (s.strategy.type === "Recreate") {
    if (sizeOf(old) > 0) {
      const replicaSets = put(new Map(old.filter((r) => r.replicas > 0).map((r) => [r.name, 0])));
      return { replicaSets, found, note: `Recreate stops every old pod first: ${moves(s.replicaSets, replicaSets)}. Nobody answers until the new pods are ready.` };
    }
    // pods that were shutting down left at the start of this tick, so no old pod is running here
    if (!cur) return create(s);
    if (cur.replicas !== s.replicas) {
      const replicaSets = put(new Map([[cur.name, s.replicas]]));
      return { replicaSets, found, note: `The old pods are gone, so ReplicaSet ${moves(s.replicaSets, replicaSets)} at once. Its revision is now ${cur.revision}.` };
    }
    return finish(s, cur, found);
  }

  if (!cur) return create(s);

  // scale the new ReplicaSet up, as far as maxSurge allows
  const total = sizeOf(s.replicaSets);
  if (cur.replicas !== s.replicas) {
    const target = cur.replicas > s.replicas ? s.replicas : total >= max ? cur.replicas : cur.replicas + Math.min(max - total, s.replicas - cur.replicas);
    if (target !== cur.replicas) {
      const replicaSets = put(new Map([[cur.name, target]]));
      const what = moves(s.replicaSets, replicaSets);
      const need = s.replicas - cur.replicas;
      const note =
        cur.replicas > s.replicas
          ? `Only ${pods(s.replicas)} ${s.replicas === 1 ? "is" : "are"} wanted, so ReplicaSet ${what}.`
          : `${pods(total)} exist${total === 1 ? "s" : ""} and ${max} are allowed, so there is room for ${max - total} more${need < max - total ? ` and ${need} ${need === 1 ? "is" : "are"} needed` : ""}. ReplicaSet ${what}.`;
      return { replicaSets, found, note: again + note };
    }
  }

  // scale the old ReplicaSets down, as far as maxUnavailable allows
  const spare = total - min - (cur.replicas - readyIn(s, cur));
  if (sizeOf(old) > 0 && spare > 0) {
    const sizes = new Map(old.map((r) => [r.name, r.replicas]));
    // unhealthy old pods go first: they serve nobody
    let cleaned = 0;
    for (const r of old) {
      const drop = Math.min(spare - cleaned, r.replicas - readyIn(s, r));
      if (drop > 0) sizes.set(r.name, r.replicas - drop);
      cleaned += Math.max(0, drop);
    }
    const ready = status(s).ready;
    let left = ready - min;
    for (const r of old) {
      const drop = Math.min(sizes.get(r.name)!, Math.max(0, left));
      sizes.set(r.name, sizes.get(r.name)! - drop);
      left -= drop;
    }
    for (const r of old) if (sizes.get(r.name) === r.replicas) sizes.delete(r.name);
    if (sizes.size) {
      const replicaSets = put(sizes);
      const what = moves(s.replicaSets, replicaSets);
      const note =
        cleaned && ready <= min
          ? `Old pods that are not ready serve nobody, so they are removed first. ReplicaSet ${what}.`
          : `${pods(ready)} ${ready === 1 ? "is" : "are"} ready and only ${min} must stay ready, so ${ready - min === 1 ? "an old pod" : "old pods"} can go. ReplicaSet ${what}.`;
      return { replicaSets, found, note: again + note };
    }
  }
  return finish(s, cur, found);
}

/** nothing to scale: drop ReplicaSets beyond the history limit once the rollout is complete, or say what we wait for */
function finish(s: Rollout, cur: ReplicaSet, found: boolean): Pass {
  const st = status(s);
  const old = s.replicaSets.filter((r) => r !== cur);
  if (old.length > HISTORY_LIMIT && st.updated === s.replicas && st.total === s.replicas && st.ready === s.replicas) {
    const drop = [...old].sort((a, b) => a.revision - b.revision).slice(0, old.length - HISTORY_LIMIT).filter((r) => r.replicas === 0);
    if (drop.length) return { replicaSets: s.replicaSets.filter((r) => !drop.includes(r)), found };
  }
  return { replicaSets: s.replicaSets, found, note: waiting(s, cur) };
}

/* ---------- one step ---------- */

/** what the kubelet makes of a pod after one tick; null when the pod is gone */
const nextPhase = (p: Pod): PodPhase | null => {
  if (p.phase === "terminating") return null;
  if (p.phase === "creating") return pulls(p.image) ? "starting" : "pullerr";
  if (p.phase === "starting") return works(p.image) ? "ready" : "probefail";
  return p.phase;
};

/** one pass of the control plane; returns the same object when nothing is left to do */
export function tick(s: Rollout): Rollout {
  // kubelets: pods start, become ready, fail or disappear
  let moved = false;
  const running: Pod[] = [];
  for (const p of s.pods) {
    const phase = nextPhase(p);
    if (phase !== p.phase) moved = true;
    if (phase) running.push(phase === p.phase ? p : { ...p, phase });
  }
  const seen: Rollout = moved ? { ...s, pods: running } : s;

  // Deployment controller: sizes the ReplicaSets
  const pass = reconcile(seen);

  // ReplicaSet controllers: create missing pods; remove extras, pods that are not ready first, then the newest
  let seq = s.seq;
  let list = running;
  for (const rs of pass.replicaSets) {
    const own = list.filter((p) => p.owner === rs.name && p.phase !== "terminating");
    if (own.length > rs.replicas) {
      const rank = (p: Pod) => ["creating", "pullerr", "starting", "probefail", "ready"].indexOf(p.phase);
      const drop = new Set([...own].reverse().sort((a, b) => rank(a) - rank(b)).slice(0, own.length - rs.replicas));
      list = list.map((p) => (drop.has(p) ? { ...p, phase: "terminating" as const } : p));
    }
    for (let i = own.length; i < rs.replicas; i++) {
      seq += 1;
      list = [...list, { name: `${rs.name}-${suffix(seq, 5)}`, owner: rs.name, image: rs.image, phase: "creating" }];
    }
  }
  const next: Rollout = { ...s, replicaSets: pass.replicaSets, pods: list, seq };

  // the Progressing condition
  const before = status(s);
  const after = status(next);
  let note = pass.note;
  let { progress, idle } = s;
  const over = s.progress === "available" && !pass.found && after.total === after.updated;
  if (over) {
    if (after.ready === s.replicas && before.ready !== s.replicas && s.replicas > 0) note = `${s.replicas === 1 ? "The pod is" : `All ${s.replicas} pods are`} ready and get requests.`;
  } else if (!s.paused) {
    const forward = pass.found || after.updated > before.updated || after.total - after.updated < before.total - before.updated || after.ready > before.ready;
    if (after.updated === s.replicas && after.total === s.replicas && after.ready === s.replicas) {
      progress = "available";
      idle = 0;
      const kept = pass.replicaSets.filter((r) => r.image !== s.image && r.replicas === 0).map((r) => tagOf(r.image));
      const what = moves(s.replicaSets, pass.replicaSets);
      const last = kept.length ? ` ReplicaSet ${kept[kept.length - 1]} is kept at 0 pods, for history and undo.` : "";
      note = s.replicas
        ? `${what ? `ReplicaSet ${what}. ` : ""}Rollout complete: ${s.replicas === 1 ? "the only pod runs" : `all ${s.replicas} pods run`} ${tagOf(s.image)}.${last}`
        : `Rollout complete. You asked for 0 replicas, so no pod runs ${tagOf(s.image)}.`;
    } else if (forward) {
      progress = "progressing";
      idle = 0;
    } else if (progress !== "exceeded") {
      idle += 1;
      if (idle >= DEADLINE) {
        progress = "exceeded";
        note = `No progress for too long, so the Deployment is marked ProgressDeadlineExceeded. Kubernetes does not roll back by itself. Run kubectl rollout undo.`;
      }
    } else if (pass.replicaSets === s.replicaSets) {
      note = undefined; // keep the deadline message on screen
    }
  }

  const settled = !moved && list === running && progress === s.progress && idle === s.idle && pass.replicaSets === s.replicaSets;
  if (settled) return s;

  // users keep sending requests; the Service passes them to the ready pods in turn
  const serving = list.filter((p) => p.phase === "ready");
  const answers = Array.from({ length: REQUESTS }, (_, i) => (serving.length ? tagOf(serving[(s.step * REQUESTS + i) % serving.length]!.image) : null));
  const lost = answers.filter((a) => a === null).length;
  return {
    ...next,
    progress,
    idle,
    step: s.step + 1,
    traffic: [...s.traffic, { step: s.step + 1, answers }].slice(-TRAFFIC_KEPT),
    answered: s.answered + REQUESTS - lost,
    failed: s.failed + lost,
    note: note ?? s.note,
  };
}

/** run ticks until nothing changes */
export function settle(s: Rollout, max = 200): Rollout {
  let cur = s;
  for (let i = 0; i < max; i++) {
    const next = tick(cur);
    if (next === cur) return cur;
    cur = next;
  }
  return cur;
}

/** four healthy v1 pods that have answered requests for a while */
export function start(): Rollout {
  const empty: Rollout = {
    replicas: 4,
    image: "web:v1",
    strategy: { type: "RollingUpdate", maxSurge: "25%", maxUnavailable: "25%" },
    paused: false,
    replicaSets: [],
    pods: [],
    progress: "progressing",
    idle: 0,
    step: 0,
    seq: 0,
    traffic: [],
    answered: 0,
    failed: 0,
    note: "",
  };
  const up = settle(empty);
  return {
    ...up,
    step: 40,
    traffic: Array.from({ length: 40 }, (_, i) => ({ step: i + 1, answers: Array.from({ length: REQUESTS }, () => "v1") })),
    answered: 0,
    failed: 0,
    note: "Four v1 pods are ready and share the requests. Change the image to start a rollout.",
  };
}

/** what the lab opens with: an update to v2 that is half way */
export function demo(): Rollout {
  let s = exec(start(), "kubectl set image deploy/web web=web:v2").state;
  for (let i = 0; i < 4; i++) s = tick(s);
  return s;
}

/* ---------- kubectl ---------- */

export interface ExecResult {
  state: Rollout;
  /** lines printed to the terminal */
  out: string[];
  ok: boolean;
}

export const HELP = [
  "kubectl set image deploy/web web=web:v3",
  "kubectl rollout status deploy/web",
  "kubectl rollout history deploy/web",
  "kubectl rollout undo deploy/web [--to-revision=1]",
  "kubectl rollout pause deploy/web",
  "kubectl rollout resume deploy/web",
  "kubectl scale deploy/web --replicas=6",
  "kubectl get deploy | rs | pods",
  `kubectl patch deploy/web -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":2}}}}'`,
  "reset",
  "Images: web:v1 to web:v9 work. web:bug never gets ready. Any other image cannot be pulled.",
];

const STATUS_TEXT: Record<PodPhase, string> = {
  creating: "ContainerCreating",
  starting: "Running",
  ready: "Running",
  pullerr: "ImagePullBackOff",
  probefail: "Running",
  terminating: "Terminating",
};

/** splits like a shell: quotes keep spaces together; undefined when a quote is left open */
function split(input: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  let quote = "";
  for (const ch of input) {
    if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word ??= "";
    } else if (/\s/.test(ch)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + ch;
  }
  if (quote) return undefined;
  if (word !== undefined) words.push(word);
  return words;
}

const VALUE_FLAGS = ["--replicas", "--to-revision", "--revision", "-p", "--patch", "--type"];
const SWITCHES = ["-w", "--watch"];

/** separates "--flag=value", "--flag value" and plain words; a string is an error message */
function parse(words: string[]): { args: string[]; flags: Map<string, string> } | string {
  const args: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w.startsWith("-")) {
      args.push(w);
      continue;
    }
    const eq = w.indexOf("=");
    const name = eq > 0 ? w.slice(0, eq) : w;
    if (SWITCHES.includes(name)) continue;
    if (!VALUE_FLAGS.includes(name)) return name.startsWith("--") ? `error: unknown flag: ${name}` : `error: unknown shorthand flag: '${name.slice(1, 2)}' in ${name}`;
    const value = eq > 0 ? w.slice(eq + 1) : words[++i];
    if (value === undefined) return `error: flag needs an argument: ${name}`;
    flags.set(name === "-p" ? "--patch" : name, value);
  }
  return { args, flags };
}

const DEPLOY = ["deploy", "deployment", "deployments", "deployment.apps", "deployments.apps"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** maxSurge and maxUnavailable as the API server checks them; a string is the reason it was refused */
function checkAmount(v: unknown, field: string, limit: string): { value: IntOrPercent } | string {
  const path = `spec.strategy.rollingUpdate.${field}: Invalid value: ${JSON.stringify(v)}`;
  if (v === null || v === undefined) return { value: "25%" };
  if (typeof v === "number" && Number.isInteger(v)) {
    if (v < 0) return `${path}: must be greater than or equal to 0`;
    return v > MAX_REPLICAS ? `${path}: this lab stops at ${MAX_REPLICAS}` : { value: v };
  }
  if (typeof v !== "string" || !/^\d{1,4}%$/.test(v)) return `${path}: must be a whole number or a percentage such as "25%"`;
  return parseInt(v, 10) > 100 ? `${path}: ${limit}` : { value: `${parseInt(v, 10)}%` };
}

function patchStrategy(cur: Strategy, patch: Record<string, unknown>): Strategy | string {
  const extra = Object.keys(patch).find((k) => k !== "type" && k !== "rollingUpdate");
  if (extra) return `spec.strategy.${extra}: unknown field`;
  const type = patch.type ?? cur.type;
  if (type !== "RollingUpdate" && type !== "Recreate") return `spec.strategy.type: Unsupported value: ${JSON.stringify(type)}: supported values: "Recreate", "RollingUpdate"`;
  const change = patch.rollingUpdate;
  if (change !== undefined && change !== null && !isRecord(change)) return "spec.strategy.rollingUpdate: must be an object";
  // a merge patch keeps the old rollingUpdate block unless it is set to null
  const kept = change === null || cur.type === "Recreate" ? {} : { maxSurge: cur.maxSurge, maxUnavailable: cur.maxUnavailable };
  const merged: Record<string, unknown> = { ...kept, ...change };
  const odd = Object.keys(merged).find((k) => k !== "maxSurge" && k !== "maxUnavailable");
  if (odd) return `spec.strategy.rollingUpdate.${odd}: unknown field`;
  if (type === "Recreate") {
    if (Object.keys(merged).length) return "spec.strategy.rollingUpdate: Forbidden: may not be specified when strategy `type` is 'Recreate'";
    return { type, maxSurge: "25%", maxUnavailable: "25%" };
  }
  const surge = checkAmount(merged.maxSurge, "maxSurge", "this lab stops at 100%");
  if (typeof surge === "string") return surge;
  const unavailable = checkAmount(merged.maxUnavailable, "maxUnavailable", "must not be greater than 100%");
  if (typeof unavailable === "string") return unavailable;
  if (parseInt(String(surge.value), 10) === 0 && parseInt(String(unavailable.value), 10) === 0)
    return `spec.strategy.rollingUpdate.maxUnavailable: Invalid value: ${JSON.stringify(unavailable.value)}: may not be 0 when \`maxSurge\` is 0`;
  return { type, maxSurge: surge.value, maxUnavailable: unavailable.value };
}

export function exec(s: Rollout, input: string): ExecResult {
  const fail = (...out: string[]): ExecResult => ({ state: s, out, ok: false });
  const say = (...out: string[]): ExecResult => ({ state: s, out, ok: true });
  const words = split(input);
  if (!words) return fail("error: a quote is not closed");
  const named = words[0] === "kubectl";
  if (named) words.shift();
  const verb = words.shift();
  if (!verb) return named ? say(...HELP) : say();
  if (verb === "help") return say(...HELP);
  if (verb === "reset") return { state: start(), out: ["cluster reset: 4 pods of web:v1"], ok: true };

  const parsed = parse(words);
  if (typeof parsed === "string") return fail(parsed);
  const { args, flags } = parsed;

  /** reads "deploy/web" or "deploy web" from args; an ExecResult is the error to print */
  const deploy = (from: string[], usage: string): string[] | ExecResult => {
    const slash = from[0]?.includes("/");
    const [kind, name] = slash ? from[0]!.split("/") : from;
    if (!kind || !name) return fail(`usage: ${usage}`);
    if (!DEPLOY.includes(kind)) return fail(`error: the server doesn't have a resource type "${kind}" (this lab has one Deployment: deploy/web)`);
    if (name !== "web") return fail(`Error from server (NotFound): deployments.apps "${name}" not found`);
    return from.slice(slash ? 1 : 2);
  };

  /** puts a template into the Deployment; the controller reacts on the next tick */
  const template = (image: string, note: string): Rollout => ({ ...s, image, progress: s.progress === "exceeded" ? "progressing" : s.progress, idle: 0, answered: 0, failed: 0, note });
  const waits = "The rollout is paused, so nothing happens until you resume it.";

  if (verb === "get") {
    const what = args[0] ?? "";
    const st = status(s);
    if (["pods", "pod", "po"].includes(what)) {
      if (!s.pods.length) return say("No resources found in default namespace.");
      return say("NAME".padEnd(21) + "READY".padEnd(7) + "STATUS", ...s.pods.map((p) => p.name.padEnd(21) + (p.phase === "ready" ? "1/1" : "0/1").padEnd(7) + STATUS_TEXT[p.phase]));
    }
    if (["rs", "replicaset", "replicasets"].includes(what)) {
      const count = (r: ReplicaSet) => s.pods.filter((p) => p.owner === r.name && p.phase !== "terminating").length;
      return say(
        "NAME".padEnd(15) + "DESIRED".padEnd(9) + "CURRENT".padEnd(9) + "READY",
        ...s.replicaSets.map((r) => r.name.padEnd(15) + String(r.replicas).padEnd(9) + String(count(r)).padEnd(9) + readyIn(s, r)),
      );
    }
    if (DEPLOY.includes(what) || what === "deploy/web") {
      return say("NAME".padEnd(6) + "READY".padEnd(7) + "UP-TO-DATE".padEnd(12) + "AVAILABLE", "web".padEnd(6) + `${st.ready}/${s.replicas}`.padEnd(7) + String(st.updated).padEnd(12) + st.ready);
    }
    return fail(what ? `error: the server doesn't have a resource type "${what}" (try deploy, rs or pods)` : "usage: kubectl get deploy|rs|pods");
  }

  if (verb === "set") {
    const usage = "kubectl set image deploy/web web=web:<tag>";
    if (args[0] !== "image") return fail(`usage: ${usage}`);
    const rest = deploy(args.slice(1), usage);
    if (!Array.isArray(rest)) return rest;
    const pair = rest.length === 1 ? /^([^=]+)=(.+)$/.exec(rest[0]!) : null;
    if (!pair) return fail(`usage: ${usage}`);
    const [, container, image] = pair as unknown as [string, string, string];
    if (container !== "web" && container !== "*") return fail(`error: unable to find container named "${container}"`);
    if (image.length > 40 || !/^[a-z0-9][a-z0-9._/-]*(:[\w][\w.-]*)?$/.test(image)) return fail(`error: "${image}" is not a valid image name`);
    if (image === s.image) return say(`(nothing printed: the template already uses ${image}, so there is no new revision)`);
    const known = s.replicaSets.some((r) => r.image === image);
    const note = s.paused
      ? `The pod template now says ${image}. ${waits}`
      : `You changed the pod template to ${image}. ${known ? "A ReplicaSet with this template still exists, so the controller will use it again." : "No ReplicaSet has this template, so the controller will create one."}`;
    return { state: template(image, note), out: ["deployment.apps/web image updated"], ok: true };
  }

  if (verb === "scale") {
    const usage = `kubectl scale deploy/web --replicas=<0-${MAX_REPLICAS}>`;
    const rest = deploy(args, usage);
    if (!Array.isArray(rest)) return rest;
    const raw = flags.get("--replicas");
    if (raw === undefined || rest.length || !/^\d+$/.test(raw)) return fail("error: The --replicas=COUNT flag is required, and COUNT must be greater than or equal to 0", `usage: ${usage}`);
    const replicas = Number(raw);
    if (replicas > MAX_REPLICAS) return fail(`error: this lab stops at ${MAX_REPLICAS} replicas`);
    if (replicas === s.replicas) return say("deployment.apps/web scaled");
    return { state: { ...s, replicas, note: `You asked for ${pods(replicas)}. Scaling does not touch the pod template, so it makes no new revision.` }, out: ["deployment.apps/web scaled"], ok: true };
  }

  if (verb === "patch") {
    const usage = `kubectl patch deploy/web -p '{"spec":{"strategy":{"type":"RollingUpdate"}}}'`;
    const rest = deploy(args, usage);
    if (!Array.isArray(rest)) return rest;
    const text = flags.get("--patch");
    if (text === undefined || rest.length) return fail("error: must specify --patch or --patch-file containing the contents of the patch", `usage: ${usage}`);
    let patch: unknown;
    try {
      patch = JSON.parse(text);
    } catch {
      return fail("error: unable to parse the patch: it is not valid JSON");
    }
    const spec = isRecord(patch) && Object.keys(patch).every((k) => k === "spec") ? patch.spec : undefined;
    if (!isRecord(spec) || !Object.keys(spec).length || !Object.keys(spec).every((k) => k === "strategy" || k === "replicas")) return fail("error: this lab can only patch spec.strategy and spec.replicas");
    const invalid = (why: string) => fail(`The Deployment "web" is invalid: ${why}`);
    let { replicas, strategy } = s;
    if ("replicas" in spec) {
      const n = spec.replicas;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return invalid(`spec.replicas: Invalid value: ${JSON.stringify(n)}: must be greater than or equal to 0`);
      if (n > MAX_REPLICAS) return invalid(`spec.replicas: Invalid value: ${n}: this lab stops at ${MAX_REPLICAS}`);
      replicas = n;
    }
    if ("strategy" in spec) {
      if (!isRecord(spec.strategy)) return invalid("spec.strategy: must be an object");
      const res = patchStrategy(strategy, spec.strategy);
      if (typeof res === "string") return invalid(res);
      strategy = res;
    }
    if (replicas === s.replicas && JSON.stringify(strategy) === JSON.stringify(s.strategy)) return say("deployment.apps/web patched (no change)");
    const { max, min } = bounds({ replicas, strategy });
    const note =
      strategy.type === "Recreate"
        ? "The strategy is now Recreate: the next update stops all old pods before it starts new ones. The pod template is the same, so no pod restarts now."
        : `Updates may now run up to ${pods(max)} and must keep ${min} ready. The pod template is the same, so no pod restarts now.`;
    return { state: { ...s, replicas, strategy, note }, out: ["deployment.apps/web patched"], ok: true };
  }

  if (verb === "rollout") {
    const [sub, ...more] = args;
    const subs = ["status", "history", "undo", "pause", "resume"];
    if (!sub || !subs.includes(sub)) return fail(`usage: kubectl rollout ${subs.join("|")} deploy/web`);
    const rest = deploy(more, `kubectl rollout ${sub} deploy/web`);
    if (!Array.isArray(rest)) return rest;
    if (rest.length) return fail(`usage: kubectl rollout ${sub} deploy/web`);
    const revisionFlag = (name: string): number | ExecResult => {
      const raw = flags.get(name) ?? "0";
      return /^\d+$/.test(raw) ? Number(raw) : fail(`error: invalid argument "${raw}" for "${name}" flag`);
    };

    if (sub === "status") {
      const st = status(s);
      const wait = (what: string) => say(`Waiting for deployment "web" rollout to finish: ${what}...`);
      if (s.progress === "exceeded") return fail('error: deployment "web" exceeded its progress deadline');
      if (st.updated < s.replicas) return wait(`${st.updated} out of ${s.replicas} new replicas have been updated`);
      if (st.total > st.updated) return wait(`${st.total - st.updated} old replicas are pending termination`);
      if (st.ready < st.updated) return wait(`${st.ready} of ${st.updated} updated replicas are available`);
      return say('deployment "web" successfully rolled out');
    }

    if (sub === "history") {
      const wanted = revisionFlag("--revision");
      if (typeof wanted !== "number") return wanted;
      if (wanted > 0) {
        const r = s.replicaSets.find((x) => x.revision === wanted);
        if (!r) return fail("error: unable to find the specified revision");
        return say(`deployment.apps/web with revision #${wanted}`, "Pod Template:", `  Labels: app=web, pod-template-hash=${r.name.slice(4)}`, "  Containers:", "   web:", `    Image: ${r.image}`);
      }
      const rows = [...s.replicaSets].sort((a, b) => a.revision - b.revision);
      return say("deployment.apps/web", "REVISION  CHANGE-CAUSE", ...rows.map((r) => `${String(r.revision).padEnd(10)}<none>`));
    }

    if (sub === "undo") {
      const to = revisionFlag("--to-revision");
      if (typeof to !== "number") return to;
      const sorted = [...s.replicaSets].sort((a, b) => b.revision - a.revision);
      const target = to > 0 ? sorted.find((r) => r.revision === to) : sorted[1];
      if (!target) return fail(to > 0 ? `error: unable to find specified revision ${to} in history` : 'error: no rollout history found for deployment "web"');
      if (s.paused) return fail("error: you cannot rollback a paused deployment; resume it first with 'kubectl rollout resume' and try again");
      if (target.image === s.image) return say(`deployment.apps/web skipped rollback (current template already matches revision ${to})`);
      const note = `Undo copies the template of revision ${target.revision} (${tagOf(target.image)}) back into the Deployment. That starts a normal rollout with the ReplicaSet that is still there.`;
      return { state: template(target.image, note), out: ["deployment.apps/web rolled back"], ok: true };
    }

    if (sub === "pause") {
      if (s.paused) return fail('error: deployments.apps "web" is already paused');
      return { state: { ...s, paused: true, note: "The rollout is paused. Pods that are starting may finish, but no more pods are replaced until you resume." }, out: ["deployment.apps/web paused"], ok: true };
    }
    if (!s.paused) return fail('error: deployments.apps "web" is not paused');
    const note = status(s).updated === s.replicas && status(s).total === s.replicas ? "The Deployment is resumed. Nothing is waiting to be rolled out." : "The rollout is resumed. The controller goes on from where it stopped, and the progress deadline starts again.";
    return { state: { ...s, paused: false, idle: 0, note }, out: ["deployment.apps/web resumed"], ok: true };
  }

  return fail(`error: unknown command "${verb}" for "kubectl". Type help.`);
}
