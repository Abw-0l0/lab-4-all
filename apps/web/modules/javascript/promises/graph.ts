import type { Card, DetailStep, PromiseView } from "../runtime";

/**
 * The simulator records every promise and every queued microtask. This file works out, once per run, what the picture
 * needs on top of that: where each promise card sits, how far each callback has come, and which steps change the board.
 */

export type JobState = "stored" | "queued" | "running" | "done" | "skipped";

/** the callback given to .then(), .catch() or .finally(), seen from the promise that call returned */
export interface Job {
  state: JobState;
  /** source of the callback */
  label: string;
}

export interface View {
  jobs: Map<string, Job>;
  /** promises that changed state since the last step shown */
  settled: string[];
  /** promises that are new since the last step shown */
  created: string[];
}

export interface Place {
  row: number;
  /** in half columns, so a card can sit between two others */
  col: number;
}

export interface Graph {
  rows: number;
  /** number of half columns */
  cols: number;
  place: Map<string, Place>;
  title: Map<string, string>;
  /** a promise that was resolved with another promise → that other promise */
  adopts: Map<string, string>;
  /** promise → the .then() whose callback made it */
  madeIn: Map<string, string>;
  /** timer or request id → the promise it will settle */
  feeds: Map<string, string>;
}

interface Run {
  keep: Set<DetailStep>;
}

export const isLink = (p: PromiseView) => p.origin === "then" || p.origin === "catch" || p.origin === "finally";
export const isGroup = (p: PromiseView) => p.origin === "all" || p.origin === "allSettled" || p.origin === "race" || p.origin === "any";
/** the promise that gets the result of a queued microtask */
export const targetOf = (task: Card) => task.refs?.at(-1) ?? "";

const runs = new WeakMap<DetailStep[], Run>();
// keyed by the promise list, because the shell may show a copy of a step
const views = new WeakMap<PromiseView[], { view: View; graph: Graph }>();

export const viewOf = (step: DetailStep) => views.get(step.promises)!;
export const keepStep = (step: DetailStep, _i: number, all: DetailStep[]) => analyse(all).keep.has(step);

function analyse(all: DetailStep[]): Run {
  const known = runs.get(all);
  if (known) return known;

  const label = new Map<string, string>(),
    /** link promise → its microtask, and back */
    task = new Map<string, Card>(),
    owner = new Map<string, string>(),
    adopts = new Map<string, string>(),
    madeIn = new Map<string, string>(),
    feeds = new Map<string, string>(),
    keep = new Set<DetailStep>();
  let shown = new Map<string, string>(),
    last = "||0|";
  const graph = {} as Graph;

  all.forEach((step, at) => {
    const byId = new Map(step.promises.map((p) => [p.id, p]));
    const caller = step.stack.findLast((f) => owner.has(f.id));
    for (const p of step.promises) {
      if (p.adopts && !adopts.has(p.id)) adopts.set(p.id, p.adopts);
      if (label.has(p.id)) continue;
      // first time we see it
      if (caller) madeIn.set(p.id, owner.get(caller.id)!);
      const stored = isLink(p) ? byId.get(p.parents[0])?.waiting.at(-1) : undefined;
      label.set(p.id, stored?.startsWith(`.${p.origin}(`) ? stored.slice(p.origin.length + 2, -1) : "");
    }
    for (const m of step.micro) {
      const to = byId.get(targetOf(m));
      if (!to || !isLink(to) || task.has(to.id)) continue;
      task.set(to.id, m);
      owner.set(m.id, to.id);
      if (m.sub !== "internal job") label.set(to.id, m.label);
    }
    for (const w of step.webapis) {
      if (feeds.has(w.id)) continue;
      const to = w.kind === "net" ? targetOf(w) : step.stack.some((f) => f.label === "new Promise()") ? step.promises.findLast((p) => p.origin === "new")?.id : "";
      feeds.set(w.id, to ?? "");
    }

    const queue = new Set(step.micro.map((m) => m.id));
    const jobs = new Map<string, Job>();
    for (const p of step.promises) {
      if (!isLink(p)) continue;
      const job = task.get(p.id),
        pass = job?.sub === "internal job";
      const state: JobState = p.state !== "pending" ? (pass ? "skipped" : "done") : !job || pass ? "stored" : queue.has(job.id) ? "queued" : p.adopts ? "done" : "running";
      jobs.set(p.id, { state, label: label.get(p.id)! });
    }

    const view: View = {
      jobs,
      settled: step.promises.filter((p) => p.state !== "pending" && shown.get(p.id) !== p.state).map((p) => p.id),
      created: step.promises.filter((p) => !shown.has(p.id)).map((p) => p.id),
    };
    views.set(step.promises, { view, graph });

    // keep a step when the picture or the console changed
    const picture = [step.promises.map((p) => p.id + p.state + (p.adopts ?? "") + (jobs.get(p.id)?.state ?? "")), step.webapis.map((w) => w.id), step.out.length, step.micro.filter((m) => m.sub !== "internal job").map((m) => m.id)].join("|");
    // new Promise(…) whose function starts a timer right away is one step: the promise and its timer
    const newest = step.promises.at(-1);
    if (newest?.origin === "new" && !shown.has(newest.id)) {
      const soon = all.slice(at + 1).find((s) => !/^(call|hoist|lookup|prop)/.test(s.tag));
      if (soon?.tag === "timer" && soon.webapis.length > step.webapis.length && soon.promises.length === step.promises.length && soon.stack.some((f) => f.label === "new Promise()")) return;
    }
    const again = step.tag === "promise" && step.note.includes("already settled"),
      handover = step.tag === "end" && step.micro.length > 0;
    if (step.tag === "done" || again || handover || picture !== last) {
      keep.add(step);
      shown = new Map(step.promises.map((p) => [p.id, p.state]));
    }
    last = picture;
  });

  Object.assign(graph, layout(all.at(-1)?.promises ?? [], adopts, madeIn), { adopts, madeIn, feeds });
  const run = { keep };
  runs.set(all, run);
  return run;
}

/** the text between the brackets of `.then(…)`, for a callback that never reached the queue */
export function sourceOf(code: string, p: PromiseView): string {
  const line = code.split("\n")[p.line - 1] ?? "",
    call = `.${p.origin}(`,
    at = line.indexOf(call);
  if (at < 0 || line.indexOf(call, at + 1) >= 0) return "";
  const from = at + call.length;
  let open = 1,
    to = from;
  for (; to < line.length && open; to++) open += "([{".includes(line[to]) ? 1 : ")]}".includes(line[to]) ? -1 : 0;
  return line.slice(from, open ? to : to - 1).trim();
}

/** one place per promise for the whole run, so cards never move: chains go down, branches and other promises go sideways */
function layout(list: PromiseView[], adopts: Map<string, string>, madeIn: Map<string, string>): Pick<Graph, "place" | "title" | "rows" | "cols"> {
  const place = new Map<string, Place>(),
    taken = new Set<string>(),
    title = new Map<string, string>(),
    used = new Map<string, number>(),
    adoptedBy = new Map([...adopts].map(([a, b]) => [b, a]));
  const put = (id: string, row: number, col: number) => {
    while (taken.has(`${row}:${col}`) || taken.has(`${row}:${col + 1}`)) col++;
    taken.add(`${row}:${col}`).add(`${row}:${col + 1}`);
    place.set(id, { row, col });
  };
  const right = () => Math.max(0, ...[...place.values()].map((p) => p.col + 2));

  for (const p of list) {
    if (isLink(p)) title.set(p.id, `.${p.origin}`);
    else if (p.name) title.set(p.id, p.name);
    else {
      const base = p.label.replace(/^(Promise\.\w+)\(\)$/, "$1") || "promise",
        n = (used.get(base) ?? 0) + 1;
      used.set(base, n);
      title.set(p.id, n > 1 ? `${base} #${n}` : base);
    }

    const parents = p.parents.flatMap((id) => place.get(id) ?? []);
    const beside = place.get(adoptedBy.get(p.id) ?? "") ?? place.get(madeIn.get(p.id) ?? "");
    if (parents.length) {
      // brothers share the space under their parents
      const key = p.parents.join(),
        brothers = list.filter((q) => q.parents.join() === key && isLink(q) === isLink(p));
      const centre = parents.reduce((n, x) => n + x.col, 0) / parents.length;
      put(p.id, Math.max(...parents.map((x) => x.row)) + 1, Math.round(centre) - (brothers.length - 1) + 2 * brothers.indexOf(p));
    } else if (beside) put(p.id, beside.row, beside.col + 2);
    else put(p.id, 0, right());
  }

  const left = Math.min(0, ...[...place.values()].map((p) => p.col));
  for (const p of place.values()) p.col -= left;
  return { place, title, rows: Math.max(0, ...[...place.values()].map((p) => p.row + 1)), cols: right() };
}
