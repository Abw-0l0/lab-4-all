import type { DetailStep, FrameView, HeapView, VarView } from "../runtime";

/**
 * Turns the recording into the picture of this lab: a caller, the generators (or hand-written iterators) it talks to,
 * and the last thing said on the wire between them. It reads every step, also the ones the lab later leaves out.
 */

export interface Side {
  id: string;
  kind: "generator" | "iterator";
  label: string;
  /** variable it is stored in, to tell two generators of the same function apart */
  name?: string;
  /** running: has control. waiting: asked another one and waits for the answer. idle: a finished next() call of an iterator */
  state: "ready" | "running" | "waiting" | "paused" | "idle" | "done";
  /** where its code stands (0: nowhere) */
  line: number;
  /** first line of its function */
  start: number;
  vars: VarView[];
  /** the last call that woke it, and the answer it gave to that call */
  asked?: { mode: "next" | "return" | "throw"; sent?: string; first?: boolean };
  answer?: { value: string; done: boolean };
}

export interface Received {
  id: string;
  from: string;
  value: string;
  done: boolean;
}

export interface Moment {
  caller: { label: string; line: number; state: "running" | "waiting" | "finished"; inFunction: boolean };
  sides: Side[];
  /** the side that has control, or null when the caller has it */
  active: string | null;
  /** a message on the wire in this very step */
  event: { id: string; dir: "in" | "out" } | null;
  /** the call came from for...of, spread or destructuring, not from code that says next() */
  implicit: boolean;
  /** this value came from another iterator through yield* and is only passed on */
  passedOn: boolean;
  /** everything the caller got back so far */
  received: Received[];
  /** who calls whom, for the whole run: missing or null means the caller */
  parents: Map<string, string | null>;
}

const moments = new WeakMap<DetailStep, Moment>();
export const momentOf = (step: DetailStep | null | undefined) => (step ? moments.get(step) : undefined);

const num = (id: string) => Number(id.replace(/\D/g, ""));
const entry = (obj: HeapView, key: string) => obj.entries.find((e) => e.key === key);

export function trace(all: DetailStep[]) {
  const owner = new Map<string, string>(); // call-stack frame → side
  const coroOf = new Map<string, string>(); // generator object → coroutine
  const parents = new Map<string, string | null>();
  const lines = new Map<string, number>();
  const wires = new Map<string, Pick<Side, "asked" | "answer">>();
  const starts = new Map<string, number>();
  const iterators = new Map<string, { label: string; done: boolean }>();
  const delegating = new Map<string, number>(); // side → line of its running yield*
  let received: Received[] = [];
  let before: DetailStep | undefined;

  const ownerBelow = (frames: FrameView[]) => {
    for (let i = frames.length - 1; i >= 0; i--) {
      const o = owner.get(frames[i].id);
      if (o) return o;
    }
    return null;
  };
  const answer = (id: string, value: string, done: boolean, from: string | null) => {
    wires.set(id, { ...wires.get(id), answer: { value, done } });
    if (!from && wires.get(id)?.asked?.mode !== "return") received = [...received, { id: `got${received.length}`, from: id, value, done }];
  };

  all.forEach((step, i) => {
    const top = step.frames.at(-1);
    let event: Moment["event"] = null;
    let implicit = false;
    let passedOn = false;

    for (const c of step.coros) if (c.kind === "generator" && !starts.has(c.id)) starts.set(c.id, c.line);

    if (step.tag === "resume" && step.focus?.type === "gen" && top) {
      const id = step.coros.find((c) => c.kind === "generator" && c.state === "running" && c.scope === top.scope)?.id;
      if (id) {
        const by = ownerBelow(step.frames.slice(0, -1));
        const mode = step.focus.mode ?? "next";
        owner.set(top.id, id);
        coroOf.set(step.focus.id, id);
        wires.set(id, { asked: { mode, sent: step.focus.sent?.text, first: !parents.has(id) } });
        if (!parents.has(id)) parents.set(id, by);
        lines.set(id, step.line);
        event = { id, dir: "in" };
        // was next() written in the code, or did for...of, spread or destructuring call it?
        const said = (s: DetailStep) => s.tag === "prop" && s.focus?.type === "prop" && s.focus.key === mode;
        let j = i - 1;
        while (j > 0 && !said(all[j]) && !["resume", "yield", "gen-done", "iter"].includes(all[j].tag)) j--;
        implicit = !(j >= 0 && said(all[j]));
        // a loop asks from its own line, not from the last line of its body
        if (implicit && mode === "next") {
          const depth = step.frames.length - 1;
          const next = all.slice(i + 1).find((s) => s.frames.length === depth && !["resume", "yield", "gen-done"].includes(s.tag));
          if (next?.line) lines.set(by ?? "caller", next.line);
        }
      }
    } else if ((step.tag === "yield" || step.tag === "gen-done") && step.focus?.type === "gen") {
      const id = coroOf.get(step.focus.id);
      const co = step.coros.find((c) => c.id === id);
      if (id && co) {
        const already = before?.coros.find((c) => c.id === id)?.state === "done";
        if (already) wires.set(id, { asked: { mode: "next" } });
        if (!already) lines.set(id, step.line);
        passedOn = step.tag === "yield" && delegating.get(id) === step.line;
        answer(id, already ? "undefined" : (co.last?.text ?? "undefined"), step.tag === "gen-done", ownerBelow(step.frames));
        event = { id, dir: "out" };
      }
    } else if (step.tag === "call" && top?.label === "next()" && top.this?.value.ref && !owner.has(top.id)) {
      // a hand-written iterator: an object whose next() returns { value, done }
      const back = all.slice(i + 1).find((s) => !s.frames.some((f) => f.id === top.id));
      const id = top.this.value.ref;
      if (back && result(back, step)) {
        const by = ownerBelow(step.frames);
        owner.set(top.id, id);
        if (!parents.has(id)) parents.set(id, by);
        if (!iterators.has(id)) iterators.set(id, { label: step.heap.find((h) => h.id === id)?.label || "the iterator", done: false });
        if (!starts.has(id)) starts.set(id, step.line);
        wires.set(id, { asked: { mode: "next" } });
        lines.set(id, step.line);
        event = { id, dir: "in" };
      }
    } else if (step.tag === "return" && before) {
      const gone = before.frames.find((f) => iterators.has(owner.get(f.id) ?? "") && !step.frames.some((x) => x.id === f.id));
      const id = gone && owner.get(gone.id);
      const res = id ? result(step, before) : null;
      if (id && res) {
        const done = !!entry(res, "done") && !["false", "undefined", "null", "0"].includes(entry(res, "done")!.value.text);
        iterators.get(id)!.done = done;
        lines.set(id, 0);
        answer(id, entry(res, "value")?.value.text ?? "undefined", done, ownerBelow(step.frames));
        event = { id, dir: "out" };
      }
    }

    const active = ownerBelow(step.frames);
    if (step.tag === "gen-delegate" && active) delegating.set(active, step.line);
    const topOwner = top ? owner.get(top.id) : undefined;
    if (step.line && !event) {
      if (topOwner) lines.set(topOwner, step.line);
      else if (!active && top) lines.set("caller", step.line);
    }

    const busy = new Set(step.frames.map((f) => owner.get(f.id)));
    const sides: Side[] = [];
    for (const c of step.coros) {
      if (c.kind !== "generator") continue;
      const state = c.state === "ready" ? "ready" : c.state === "suspended" ? "paused" : c.state === "running" ? (c.id === active ? "running" : "waiting") : "done";
      sides.push({ id: c.id, kind: "generator", label: c.label, name: c.name, state, line: state === "paused" ? c.line : (lines.get(c.id) ?? c.line), start: starts.get(c.id) ?? c.line, vars: state === "done" ? [] : localVars(step, c.scope), ...wires.get(c.id) });
    }
    for (const [id, it] of iterators) {
      const obj = step.heap.find((h) => h.id === id);
      const next = obj && step.heap.find((h) => h.id === entry(obj, "next")?.value.ref);
      const own = (obj?.entries ?? []).filter((e) => e.key !== "next" && !e.internal).map((e): VarView => ({ name: e.key, kind: "let", value: e.value, tdz: false, captured: false, kept: true }));
      sides.push({ id, kind: "iterator", label: it.label, state: busy.has(id) ? (active === id ? "running" : "waiting") : it.done ? "done" : "idle", line: lines.get(id) ?? 0, start: starts.get(id) ?? 0, vars: [...own, ...(next?.scope ? localVars(step, next.scope) : [])], ...wires.get(id) });
    }

    const firstOwned = step.frames.findIndex((f) => owner.has(f.id));
    const callerFrame = firstOwned > 0 ? step.frames[firstOwned - 1] : active ? undefined : top;
    const inFunction = !!callerFrame && callerFrame.kind !== "global";
    moments.set(step, {
      caller: { label: inFunction ? callerFrame.label : "Your code", line: lines.get("caller") ?? 0, state: !step.frames.length ? "finished" : active ? "waiting" : "running", inFunction },
      sides,
      active,
      event,
      implicit,
      passedOn,
      received,
      parents,
    });
    before = step;
  });
}

/** the { value, done } object that appeared between two steps */
function result(step: DetailStep, since: DetailStep) {
  const newest = Math.max(0, ...since.heap.map((h) => num(h.id)));
  return step.heap.filter((h) => h.kind === "object" && num(h.id) > newest && (entry(h, "done") || entry(h, "value"))).at(-1) ?? null;
}

/** variables of a function, from the innermost open block out to the function itself */
function localVars(step: DetailStep, scope: string): VarView[] {
  const out: VarView[] = [];
  for (let id: string | null = scope; id; ) {
    const s = step.scopes.find((x) => x.id === id);
    if (!s || s.kind === "global" || s.kind === "module") break;
    out.unshift(...s.vars.filter((v) => !out.some((o) => o.name === v.name)));
    if (s.kind === "function") break;
    id = s.parent;
  }
  return out;
}
