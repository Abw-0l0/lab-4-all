import type { DetailStep, HeapView, ScopeView } from "../runtime";

/**
 * The picture as a tree: a scope holds the functions made in it, a function holds the scopes of its calls.
 * Every arrow points up, from a function to the scope it remembers, and from a call to the function that was called.
 */
export type State = "running" | "paused" | "kept" | "gone";

export interface Node {
  id: string;
  up: Node | null;
  kids: Node[];
  scope?: ScopeView;
  fn?: HeapView;
  /** functions: a call of it is on the stack */
  inUse?: boolean;
  state: State;
  /** functions that point straight at this scope and are still alive */
  keepers: HeapView[];
  /** "call 2", "pass 1": which of the scopes with this name it is, when there are several */
  nth: string;
}

export interface Tree {
  roots: Node[];
  nodes: Map<string, Node>;
}

export const isFunction = (h: HeapView) => h.kind === "function" && !h.builtin;

/** scopes of the calls on the stack: the innermost one up to the function's own */
function runningScopes(step: DetailStep, from: (string | null)[]) {
  const byId = new Map(step.scopes.map((s) => [s.id, s]));
  const out = new Set<string>();
  for (const id of from)
    for (let s = id ? byId.get(id) : undefined; s; s = s.parent ? byId.get(s.parent) : undefined) {
      if (out.has(s.id)) break;
      out.add(s.id);
      if (s.kind === "function") break;
    }
  return out;
}

export function buildTree(step: DetailStep, prev: DetailStep | undefined, last: DetailStep): Tree {
  const running = runningScopes(step, step.frames.map((f) => f.scope));
  const paused = runningScopes(step, step.coros.filter((c) => c.state === "suspended" || c.state === "ready").map((c) => c.scope));
  const wasScope = new Set(prev?.scopes.filter((s) => s.reachable).map((s) => s.id));
  const wasFn = new Set(prev?.heap.filter((h) => h.reachable).map((h) => h.id));
  const wasRunning = prev ? runningScopes(prev, prev.frames.map((f) => f.scope)) : new Set<string>();

  const nodes = new Map<string, Node>();
  const scopes = step.scopes.filter((s) => s.reachable || running.has(s.id) || wasScope.has(s.id));
  // a function that is running right now is in use, even when no variable holds it any more
  const inUse = new Set(step.scopes.filter((s) => running.has(s.id)).map((s) => s.fn));
  const wasInUse = new Set(prev?.scopes.filter((s) => wasRunning.has(s.id)).map((s) => s.fn));
  const fns = step.heap.filter((h) => isFunction(h) && h.scope && (h.reachable || inUse.has(h.id) || wasFn.has(h.id) || wasInUse.has(h.id)));

  // number the scopes that share a name, over the whole run, so a number never changes
  const groups = new Map<string, ScopeView[]>();
  for (const s of last.scopes) {
    const key = s.kind === "loop" ? `${s.parent}:${s.line}` : s.kind === "function" ? `${s.fn ?? s.label + s.line}` : s.id;
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  const nth = new Map<string, string>();
  for (const list of groups.values()) if (list.length > 1 || list[0].kind === "loop") list.forEach((s, i) => nth.set(s.id, `${s.kind === "loop" ? "pass" : "call"} ${i + 1}`));

  for (const s of scopes)
    nodes.set(s.id, {
      id: s.id,
      up: null,
      kids: [],
      scope: s,
      state: running.has(s.id) || !s.parent ? "running" : paused.has(s.id) ? "paused" : s.reachable ? "kept" : "gone",
      keepers: fns.filter((f) => f.scope === s.id && f.reachable),
      nth: nth.get(s.id) ?? "",
    });
  for (const f of fns) nodes.set(f.id, { id: f.id, up: null, kids: [], fn: f, inUse: inUse.has(f.id), state: f.reachable || inUse.has(f.id) ? "kept" : "gone", keepers: [], nth: "" });

  const roots: Node[] = [];
  // oldest first, so cards keep their place when new ones arrive
  for (const n of [...nodes.values()].sort((a, b) => +a.id.slice(1) - +b.id.slice(1))) {
    const up = n.fn ? nodes.get(n.fn.scope!) : (nodes.get(n.scope!.fn ?? "") ?? nodes.get(n.scope!.parent ?? ""));
    if (up) {
      n.up = up;
      up.kids.push(n);
    } else roots.push(n);
  }
  return { roots, nodes };
}

/** where a function value is stored, from the path that keeps it alive */
export function holder(f: HeapView): { text: string; code: boolean } {
  const path = f.path ?? [];
  const lastIs = (s: string) => path[path.length - 1] === s;
  if (!path.length) return { text: "nothing", code: false };
  if (path[0].startsWith("pending")) return { text: "held by the timer", code: false };
  if (path[0].endsWith("queue")) return { text: path[0] === "microtask queue" ? "waiting in the microtask queue" : "waiting in the task queue", code: false };
  if (path[0] === "return value") return { text: "being returned", code: false };
  if (lastIs("running function")) return { text: "running now", code: false };
  if (lastIs("value in use")) return { text: "in use right now", code: false };
  // drop the way to the variable (global, scope of x, call stack…) and keep the variable itself
  let from = 0;
  path.forEach((p, i) => {
    if (p === "global" || p === "closure" || p.startsWith("scope of ") || p === "return value" || p === "value in use" || p === "running function") from = i + 1;
  });
  const text = path
    .slice(from)
    .filter((p) => p !== "[[Prototype]]")
    .map((p, i) => (p.startsWith("[") || !i ? p : `.${p}`))
    .join("");
  return text ? { text, code: true } : { text: "in use right now", code: false };
}

/** the scopes and functions a name lookup passes, innermost first */
export function searchPath(tree: Tree, from: string | undefined, found: string | null): Node[] {
  const out: Node[] = [];
  for (let n = from ? tree.nodes.get(from) : undefined; n; n = n.up ?? undefined) {
    out.push(n);
    if (n.id === found) break;
  }
  return out;
}
