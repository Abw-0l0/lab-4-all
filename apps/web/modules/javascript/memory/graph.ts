import type { DetailStep, HeapView, ScopeView } from "../runtime";

/** Turns the simulator's snapshots into the picture of this lab: roots, objects and the arrows between them. */

export interface Row {
  key: string;
  text: string;
  /** node this row points at */
  ref?: string;
  weak?: boolean;
}

export interface GraphNode {
  id: string;
  kind: HeapView["kind"] | "scope";
  title: string;
  /** what is inside, on one line (for tiny cards and labels) */
  text: string;
  /** 0 for scopes: their size is not measured */
  size: number;
  rows: Row[];
  live: boolean;
  path: string[] | null;
  /** arrows from the nearest root, 0 when nothing reaches it */
  depth: number;
}

export interface RootRow {
  id: string;
  key: string;
  text: string;
  refs: string[];
  /** its line has not run yet */
  idle?: boolean;
}

export interface Frame {
  id: string;
  title: string;
  rows: RootRow[];
}

export interface Edge {
  id: string;
  /** root row or node */
  from: string;
  /** row inside `from` when it is a node */
  row: number;
  to: string;
  weak: boolean;
  /** how the arrow is called: variable or property name */
  label: string;
  /** starts at something that is alive */
  live: boolean;
}

export interface Graph {
  globals: RootRow[];
  frames: Frame[];
  waiting: RootRow[];
  nodes: GraphNode[];
  edges: Edge[];
  /** rough bytes: everything drawn, and the part no root reaches */
  used: number;
  garbage: number;
}

const FN = new Set(["function", "class"]);
const WAITING = new Set(["pending timer", "pending request", "microtask queue", "macrotask queue"]);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const isOuter = (s: ScopeView | undefined) => !s || s.kind === "global" || s.kind === "module";

export const bytes = (n: number) => (n < 1000 ? `${n} bytes` : `${n < 9950 ? (n / 1000).toFixed(1).replace(".0", "") : Math.round(n / 1000)} KB`);

/** scopes from `id` outward, without the global one */
function chain(step: Pick<DetailStep, "scopes">, id: string | null | undefined) {
  const by = new Map(step.scopes.map((s) => [s.id, s]));
  const out: ScopeView[] = [];
  for (let s = id ? by.get(id) : undefined; s && !isOuter(s) && !out.includes(s); s = s.parent ? by.get(s.parent) : undefined) out.push(s);
  return out;
}

/** What stays the same for the whole run: which functions are worth drawing, which scopes are shared, which variables ever hold an object. */
function survey(steps: DetailStep[]) {
  const shown = new Set<string>(),
    holders = new Map<string, Set<string>>(),
    vars = new Set<string>();
  const isData = (h: HeapView | undefined) => !!h && !h.builtin && !h.isPrototype && !FN.has(h.kind);
  // two passes: a function can be worth drawing because of another function
  for (let pass = 0; pass < 2; pass++)
    for (const s of steps) {
      const by = new Map(s.heap.map((h) => [h.id, h]));
      const waits = new Set([...s.webapis, ...s.micro, ...s.macro].flatMap((c) => c.refs ?? []));
      const matters = (ref: string | undefined) => !!ref && (isData(by.get(ref)) || shown.has(ref));
      const loose = new Set(s.scopes.flatMap((x) => (isOuter(x) ? x.vars.filter((v) => (v.kind === "let" || v.kind === "var") && v.value.ref).map((v) => v.value.ref!) : [])));
      const listed = new Set(s.heap.flatMap((h) => (["array", "map", "set", "weakmap", "weakset", "weakref"].includes(h.kind) ? h.entries.flatMap((e) => [e.value.ref, e.keyRef]) : [])));
      for (const h of s.heap) {
        if (h.builtin || h.isPrototype || shown.has(h.id)) continue;
        if (isData(h)) shown.add(h.id);
        else if (h.entries.some((e) => !e.internal && !e.hidden && !e.accessor && matters(e.value.ref))) shown.add(h.id);
        else if (h.kind === "class") continue;
        else if (waits.has(h.id) || loose.has(h.id) || listed.has(h.id)) shown.add(h.id);
        else if (s.scopes.some((x) => x.vars.some((v) => v.value.ref === h.id && v.kind !== "function")) || s.heap.some((o) => !o.isPrototype && o.kind !== "class" && o.entries.some((e) => e.value.ref === h.id && !e.internal)))
          if (chain(s, h.scope).some((x) => x.vars.some((v) => v.captured && !v.tdz && (!v.value.ref || matters(v.value.ref))))) shown.add(h.id);
      }
    }
  for (const s of steps) {
    for (const h of s.heap)
      if (FN.has(h.kind) && shown.has(h.id))
        for (const x of chain(s, h.scope)) if (x.vars.some((v) => v.captured && v.value.ref && shown.has(v.value.ref) && v.value.ref !== h.id)) holders.set(x.id, (holders.get(x.id) ?? new Set()).add(h.id));
    for (const x of s.scopes) for (const v of x.vars) if (v.value.ref && shown.has(v.value.ref)) vars.add(`${x.id}:${v.name}`);
  }
  return { shown, vars, shared: new Set([...holders].filter(([, f]) => f.size > 1).map(([id]) => id)) };
}
type Survey = ReturnType<typeof survey>;

const titleOf = (h: HeapView) => {
  const own = h.label && h.label !== h.name ? h.label : "";
  if (h.kind === "function") return h.label && h.label !== "anonymous" ? `${h.label}()` : "function";
  if (h.kind === "class") return `class ${h.label}`;
  return own || { object: "Object", array: "Array", map: "Map", set: "Set", weakmap: "WeakMap", weakset: "WeakSet", weakref: "WeakRef", promise: "Promise", generator: "Generator", iterator: "Iterator", error: "Error", namespace: "Module" }[h.kind];
};

function build(step: DetailStep, { shown, vars, shared }: Survey): Graph {
  const scopeOf = new Map(step.scopes.map((s) => [s.id, s]));
  const onStack = new Set(step.frames.flatMap((f) => chain(step, f.scope).filter((s, i, all) => all.findIndex((x) => x.kind === "function") === -1 || i <= all.findIndex((x) => x.kind === "function")).map((s) => s.id)));
  const point = (ref: string | undefined) => (ref && (shown.has(ref) || shared.has(ref)) ? ref : undefined);

  const varRows = (s: ScopeView): RootRow[] =>
    s.vars.filter((v) => vars.has(`${s.id}:${v.name}`)).map((v) => ({ id: `r:${s.id}:${v.name}`, key: v.name, text: v.tdz ? "not set yet" : v.value.text, refs: !v.tdz && point(v.value.ref) ? [v.value.ref!] : [], idle: v.tdz || v.value.text === "undefined" }));

  /** what a function remembers from the scopes around it */
  const remembers = (scopes: ScopeView[]): Row[] => {
    const rows: Row[] = [];
    for (const s of scopes) {
      if (shared.has(s.id)) return [...rows, { key: "scope", text: `${s.label}()`, ref: s.id }];
      rows.push(...s.vars.filter((v) => v.captured && !v.tdz && (point(v.value.ref) || !v.value.ref)).map((v) => ({ key: v.name, text: v.value.text, ref: point(v.value.ref) })));
    }
    return rows;
  };

  const rowsOf = (h: HeapView): Row[] => {
    if (FN.has(h.kind)) return [...remembers(chain(step, h.scope)), ...h.entries.filter((e) => !e.internal && !e.hidden && point(e.value.ref)).map((e) => ({ key: `.${e.key}`, text: e.value.text, ref: e.value.ref }))];
    const weak = h.kind.startsWith("weak");
    if (h.kind === "map" || h.kind === "weakmap")
      return h.entries.flatMap((e) => [
        ...(e.keyRef ? [{ key: "key", text: e.key, ref: point(e.keyRef), weak }] : []),
        ...(!e.keyRef || point(e.value.ref) ? [{ key: e.keyRef ? "value" : e.key, text: e.value.text, ref: point(e.value.ref), weak }] : []),
      ]);
    const refs = h.entries.some((e) => point(e.value.ref));
    if (h.kind === "array" && !refs) return h.entries.length ? [{ key: "", text: h.text }] : [];
    return h.entries.filter((e) => !e.hidden && e.key !== "[[state]]" && !(FN.has(h.kind) && e.internal)).map((e) => ({ key: h.kind === "array" ? `[${e.key}]` : h.kind === "set" || h.kind === "weakset" ? "item" : e.key === "[[result]]" ? "result" : e.key, text: e.value.text, ref: point(e.value.ref), weak }));
  };

  const NOTHING: Row = { key: "", text: "empty" };
  const nodes: GraphNode[] = step.heap.filter((h) => shown.has(h.id)).map((h) => ({ id: h.id, kind: h.kind, title: titleOf(h), text: h.text, size: h.size, rows: rowsOf(h).concat(h.entries.length || !["object", "array", "map", "set", "weakmap", "weakset"].includes(h.kind) ? [] : NOTHING), live: h.reachable, path: h.path, depth: 0 }));
  // a scope that several functions share, or that a paused function still needs, lives on the heap too
  const paused = new Map(step.coros.filter((c) => c.state === "suspended" || c.state === "ready").map((c) => [c.scope, c]));
  for (const s of step.scopes) {
    const c = paused.get(s.id);
    if (onStack.has(s.id) || isOuter(s) || !(shared.has(s.id) || (c && s.vars.some((v) => point(v.value.ref))))) continue;
    const scopes = chain(step, s.id);
    nodes.push({
      id: s.id,
      kind: "scope",
      title: c ? `${s.label}() paused` : `${s.label}() scope`,
      text: "variables kept for its functions",
      size: 0,
      rows: [...s.vars.filter((v) => (v.kept || !s.reachable) && !v.tdz && (!v.value.ref || point(v.value.ref))).map((v) => ({ key: v.name, text: v.value.text, ref: point(v.value.ref) })), ...remembers(scopes.slice(1)).filter((r) => r.ref)],
      live: s.reachable,
      path: null,
      depth: 0,
    });
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // what holds a paused function: the promise it awaits, or its generator object
  const resumes = new Map<string, string>();
  for (const [id, c] of paused) {
    if (!byId.has(id)) continue;
    if (c.promise) resumes.set(c.promise, id);
    const inside = nodes.find((n) => n.path?.includes(`scope of ${scopeOf.get(id)!.label}`))?.path;
    const holder = c.awaiting?.promise ? byId.get(c.awaiting.promise) : nodes.find((n) => n.kind === "generator" && (inside ? n.path && same(n.path, inside.slice(0, n.path.length)) : !n.live && step.heap.find((h) => h.id === n.id)?.name === c.name));
    if (holder && holder.live === byId.get(id)!.live) holder.rows = [...holder.rows, { key: "paused", text: "", ref: id }];
  }

  /* ---------- roots ---------- */
  const globals = step.scopes.filter(isOuter).flatMap(varRows);
  const frames: Frame[] = step.frames
    .filter((f) => f.scope !== null)
    .map((f) => {
      const all = chain(step, f.scope),
        own = all.findIndex((s) => s.kind === "function");
      const seen = new Set<string>();
      const rows = (own < 0 ? all : all.slice(0, own + 1)).flatMap(varRows).filter((r) => !seen.has(r.key) && !!seen.add(r.key));
      return { id: f.id, title: f.label, rows };
    });
  const waiting: RootRow[] = [...step.webapis, ...step.macro, ...step.micro]
    .map((c) => ({ id: `r:${c.id}`, key: c.kind === "timer" ? "timer" : c.kind === "net" ? "request" : "microtask", text: c.kind === "timer" ? (c.sub ?? "").replace(/(\d+)ms timer/, "$1 ms") : c.label, refs: (c.refs ?? []).map((r) => (c.label.startsWith("resume") && resumes.get(r)) || r).filter((r) => byId.has(r)) }))
    .filter((r) => r.refs.length);

  /* ---------- arrows ---------- */
  const edges: Edge[] = [];
  const add = (from: string, row: number, to: string, label: string, weak: boolean, live: boolean) => {
    const id = `${from}#${row}>${to}`;
    if (byId.has(to) && !edges.some((e) => e.id === id)) edges.push({ id, from, row, to, weak, label, live });
  };
  const rootEdges = () => {
    for (const r of [...globals, ...frames.flatMap((f) => f.rows), ...waiting]) for (const to of r.refs) add(r.id, 0, to, r.key, false, true);
  };
  rootEdges();
  for (const n of nodes) n.rows.forEach((r, i) => r.ref && add(n.id, i, r.ref, r.key, !!r.weak, n.live));

  // Alive, but none of the arrows above explains it (a value being passed around, a promise callback…): the simulator's path says what holds it.
  for (const n of nodes) {
    if (!n.live || !n.path || edges.some((e) => e.to === n.id && e.live && !e.weak && e.from !== n.id)) continue;
    const p = n.path;
    let holder: GraphNode | undefined;
    for (let len = p.length - 1; len > 1 && !holder; len--) holder = nodes.find((m) => m !== n && m.live && m.path && same(m.path, p.slice(0, len)));
    if (holder) {
      if (edges.some((e) => e.from === holder.id && e.to === n.id)) continue;
      const label = p.slice(holder.path!.length).find((x) => x !== "closure" && !x.startsWith("scope of ")) ?? "";
      holder.rows = [...holder.rows, { key: label, text: "", ref: n.id }];
      add(holder.id, holder.rows.length - 1, n.id, label, false, true);
      continue;
    }
    const row = (list: RootRow[], id: string, key: string) => {
      let r = list.find((x) => x.id === id);
      if (!r) list.push((r = { id, key, text: "", refs: [] }));
      if (!r.refs.includes(n.id)) r.refs.push(n.id);
    };
    if (p[0] === "global" || p[0] === "window") row(globals, `r:${p[0]}:${p[1]}`, p[0] === "window" ? `window.${p[1]}` : (p[1] ?? "global"));
    else if (p[0] === "call stack") {
      const f = [...frames].reverse().find((x) => x.title === p[1]) ?? frames[frames.length - 1];
      if (f) row(f.rows, `r:${f.id}:${p[2]}`, p[2] === "running function" ? "running" : "in use");
    } else if (p[0] === "return value") {
      // between two callbacks the event loop itself is passing the value on
      if (frames.length) row(frames[frames.length - 1].rows, "r:return", "returned");
      else row(waiting, "r:return", "in use");
    } else row(waiting, `r:wait:${p[0]}`, WAITING.has(p[0]) ? p[0].replace("pending ", "").replace(" queue", "") : p[0]);
  }
  rootEdges();

  /* ---------- distance from the roots ---------- */
  let ring = [...new Set(edges.filter((e) => e.from.startsWith("r:")).map((e) => e.to))];
  for (let d = 1; ring.length; d++) {
    for (const id of ring) byId.get(id)!.depth = d;
    ring = [...new Set(edges.filter((e) => e.live && !e.weak && ring.includes(e.from)).map((e) => e.to))].filter((id) => !byId.get(id)!.depth);
  }
  for (const n of nodes) if (n.live && !n.depth) n.depth = 1 + (byId.get(edges.find((e) => e.to === n.id)?.from ?? "")?.depth ?? 1);

  const sum = (list: GraphNode[]) => list.reduce((t, n) => t + n.size, 0);
  const shownFrames = frames.filter((f) => f.title !== "main()" || f.rows.length).map((f) => (f.title.includes("=>") || f.title.startsWith("function") ? { ...f, title: "callback()" } : f));
  return { globals, frames: shownFrames, waiting, nodes, edges, used: sum(nodes), garbage: sum(nodes.filter((n) => !n.live)) };
}

export function buildGraphs(steps: DetailStep[]): Graph[] {
  const info = survey(steps);
  const graphs = steps.map((s) => build(s, info));
  // every global that ever holds an object keeps its line for the whole run
  const rows = new Map<string, RootRow>();
  for (const g of graphs) for (const r of g.globals) if (!rows.has(r.id)) rows.set(r.id, { ...r, text: "", refs: [], idle: true });
  for (const g of graphs) g.globals = [...rows.values()].map((r) => g.globals.find((x) => x.id === r.id) ?? r);
  return graphs;
}

/** the arrows from a root to this node, in order: the answer to "why is it still here?" */
export function route(g: Graph, id: string): Edge[] {
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const out: Edge[] = [];
  for (let at = id; !at.startsWith("r:"); ) {
    const n = nodes.get(at);
    if (!n?.live) return [];
    const into = g.edges.filter((e) => e.to === at && e.live && !out.includes(e));
    const nearer = into.filter((e) => e.from.startsWith("r:") || (nodes.get(e.from)?.depth ?? 99) < n.depth);
    // the simulator's own path first, then any arrow from something nearer to a root
    const onPath = nearer.find((e) => (e.from.startsWith("r:") ? n.path?.includes(e.label) : !!nodes.get(e.from)?.path?.every((x, i) => x === n.path?.[i])));
    const e = onPath ?? nearer.find((x) => !x.weak) ?? nearer[0] ?? into[0];
    if (!e || out.length > 50) return out;
    out.unshift(e);
    at = e.from;
  }
  return out;
}

export interface Change {
  /** rows that pointed at something before this step and don't any more: row → what it pointed at */
  cut: Map<string, string>;
  /** alive before, unreachable now */
  lost: string[];
  /** lost an arrow in this step but still reachable, biggest first */
  survived: string[];
  /** arrows that are new in this step */
  added: Set<string>;
}

export function compare(prev: Graph | undefined, now: Graph): Change {
  const out: Change = { cut: new Map(), lost: [], survived: [], added: new Set() };
  if (!prev) return out;
  const before = new Set(prev.edges.map((e) => e.id)),
    after = new Set(now.edges.map((e) => e.id)),
    nodes = new Map(now.nodes.map((n) => [n.id, n])),
    rows = new Set([...now.globals, ...now.frames.flatMap((f) => f.rows)].map((r) => r.id));
  for (const e of now.edges) if (!before.has(e.id)) out.added.add(e.id);
  const survived = new Set<string>();
  for (const e of prev.edges) {
    if (after.has(e.id) || !e.live) continue;
    if (rows.has(e.from) && /^r:s\d/.test(e.from)) out.cut.set(e.from, e.to);
    if (nodes.get(e.to)?.live && !/^(in use|returned|running)$/.test(e.label)) survived.add(e.to);
  }
  for (const n of prev.nodes) if (n.live && nodes.get(n.id)?.live === false) out.lost.push(n.id);
  out.survived = [...survived].sort((a, b) => nodes.get(b)!.size - nodes.get(a)!.size);
  return out;
}
