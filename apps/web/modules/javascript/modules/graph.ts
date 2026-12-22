import type { DetailStep, ModuleView, ValueView } from "../runtime";

/** Which file needs which, and where each file sits: the entry on top, everything it needs below it. */

export interface Edge {
  from: string;
  to: string;
  /** import() while the program runs, instead of an import line */
  dynamic: boolean;
  /** points back up to a file that is already on the way here */
  back: boolean;
  /** invisible stops in the rows between, so a long arrow goes around the cards */
  via: string[];
}

export interface Graph {
  /** rows of file names; names starting with "~" are stops of a long arrow */
  rows: string[][];
  edges: Edge[];
}

/** the module whose code is running, found through the scope chain of the top frame */
export function runningModule(step: DetailStep): string | null {
  const scopes = new Map(step.scopes.map((s) => [s.id, s]));
  for (let s = scopes.get(step.frames.at(-1)?.scope ?? ""); s; s = scopes.get(s.parent ?? "")) {
    if (s.kind === "module") return step.modules.find((m) => m.scope === s!.id)?.name ?? null;
  }
  return null;
}

export const isImportCall = (step: DetailStep) => step.tag === "module" && step.note.startsWith("import() asks");

/** the file that the highlighted line belongs to */
export const fileAt = (step: DetailStep) => [...step.modules].filter((m) => m.line && m.line <= step.line).sort((a, b) => b.line - a.line)[0]?.name;

export const importsOf = (m: ModuleView) => [...new Set(m.imports.map((i) => i.from))];

export function buildGraph(steps: DetailStep[]): Graph {
  const mods = steps.at(-1)?.modules ?? [];
  const order = mods.map((m) => m.name);
  const edges: Edge[] = mods.flatMap((m) => importsOf(m).map((to) => ({ from: m.name, to, dynamic: false, back: false, via: [] })));
  for (const s of steps) {
    if (!isImportCall(s) || s.focus?.type !== "module") continue;
    const from = runningModule(s),
      to = s.focus.name;
    if (!from || edges.some((e) => e.from === from && e.to === to)) continue;
    edges.push({ from, to, dynamic: true, back: false, via: [] });
    if (!order.includes(to)) order.push(to);
  }

  // an arrow back to a file we came through closes a circle; without those, the longest way down gives the row
  const state = new Map<string, "open" | "closed">();
  const sorted: string[] = [];
  const visit = (name: string) => {
    state.set(name, "open");
    for (const e of edges) {
      if (e.from !== name) continue;
      if (state.get(e.to) === "open") e.back = true;
      else if (!state.has(e.to)) visit(e.to);
    }
    state.set(name, "closed");
    sorted.unshift(name);
  };
  for (const name of order) if (!state.has(name)) visit(name);
  const depth = new Map<string, number>(sorted.map((n) => [n, 0]));
  for (const name of sorted) for (const e of edges) if (e.from === name && !e.back) depth.set(e.to, Math.max(depth.get(e.to) ?? 0, depth.get(name)! + 1));

  const rows: string[][] = [];
  for (const name of order) (rows[depth.get(name) ?? 0] ??= []).push(name);
  // files sit under the ones that need them; long arrows pass through the middle of a row
  const place = new Map<string, number>();
  rows.forEach((row, r) => {
    if (r > 0) {
      const wish = (n: string) => {
        const from = edges.filter((e) => e.to === n && !e.back).map((e) => place.get(e.from) ?? 0.5);
        return from.length ? from.reduce((a, b) => a + b, 0) / from.length : 0.5;
      };
      row.sort((a, b) => wish(a) - wish(b));
    }
    const stops: string[] = [];
    for (const e of edges) {
      if (e.back || depth.get(e.from)! >= r || depth.get(e.to)! <= r) continue;
      const id = `~${e.from}>${e.to}@${r}`;
      e.via.push(id);
      stops.push(id);
    }
    row.splice(Math.ceil(row.length / 2), 0, ...stops);
    row.forEach((n, i) => place.set(n, (i + 0.5) / row.length));
  });
  return { rows, edges };
}

/** follows an imported name to its value, through files that only re-export it */
export function lookUp(mods: ModuleView[], from: string, name: string, seen: string[] = []): { value: ValueView | null; tdz: boolean } | null {
  const mod = mods.find((m) => m.name === from);
  if (!mod || seen.includes(from)) return null;
  const own = mod.exports.find((e) => e.name === name);
  if (own) return own;
  for (const i of mod.imports) {
    if (!i.names.some((n) => n.imported === "*" && n.local === "*")) continue;
    const r = lookUp(mods, i.from, name, [...seen, from]);
    if (r) return r;
  }
  return null;
}

/** exports whose value is different from one step earlier */
export function changedExports(step: DetailStep, prev: DetailStep | undefined) {
  return step.modules.flatMap((m) => {
    const old = prev?.modules.find((x) => x.name === m.name);
    if (!old || old.status === "fetching" || old.status === "parsed") return [];
    return m.exports.filter((e) => {
      const o = old.exports.find((x) => x.name === e.name);
      return !e.from && o && (o.tdz !== e.tdz || o.value?.text !== e.value?.text);
    }).map((e) => ({ file: m.name, name: e.name, text: e.value?.text ?? "", first: !!old.exports.find((x) => x.name === e.name)?.tdz }));
  });
}

export type Phase = 1 | 2 | 3 | 4;

/** 1 load, 2 link, 3 run, 4 everything has finished */
export function phaseOf(step: DetailStep): Phase {
  if (step.tag === "done") return step.modules.some((m) => m.order) ? 4 : step.modules.some((m) => m.status === "linked") ? 2 : 1;
  if (step.tag === "link") return 2;
  const open = step.modules.some((m) => m.status === "fetching" || m.status === "parsed");
  const linked = step.modules.some((m) => m.status === "linked");
  if (step.tag === "error" && !step.modules.some((m) => m.order)) return linked ? 2 : 1;
  return open ? 1 : 3;
}
