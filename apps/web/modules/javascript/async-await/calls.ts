import type { CoroutineView, DetailStep, FrameView, PromiseView, VarView } from "../runtime";

/** What the board needs on top of the simulator's steps: which steps to show, where every call stopped, and who ran when. */

export const SCRIPT = "main";

/** one uninterrupted stretch of running code */
export interface Turn {
  who: string;
  from: number;
  to: number;
  /** number of the step in which it starts, in the full recording */
  at: number;
}

export interface Pause {
  who: string;
  line: number;
  from: number;
  /** null: it never went on */
  to: number | null;
  at: number;
  until: number;
}

export interface Timeline {
  /** total width in units; positions below are in the same units */
  width: number;
  /** total simulated time in ms */
  ms: number;
  rows: { who: string; label: string }[];
  turns: Turn[];
  pauses: Pause[];
  marks: { x: number; ms: number; at: number }[];
}

export interface Snapshot {
  /** position in the full recording */
  at: number;
  /** where the clock hand stands on the timeline */
  x: number;
  /** the line each frame on the stack is at, by frame id */
  lines: Map<string, number>;
  timeline: Timeline;
  /** the step shown before this one */
  prev: DetailStep | undefined;
  /** call → when it started, and which call started it */
  born: Map<string, { ms: number; by: string }>;
}

const LEAVING = new Set(["await", "return", "settle", "queue", "throw"]);
const runs = new WeakMap<DetailStep[], Set<DetailStep>>();
// keyed by the promise list, because the shell may show a copy of a step
const snapshots = new WeakMap<PromiseView[], Snapshot>();

export const snapshotOf = (step: DetailStep) => snapshots.get(step.promises)!;
export const keepStep = (step: DetailStep, _i: number, all: DetailStep[]) => analyse(all).has(step);

export const asyncCalls = (step: DetailStep) => step.coros.filter((c) => c.kind === "async");
/** the async call a stack frame belongs to */
export const callOf = (step: DetailStep, frame: FrameView) => step.coros.findLast((c) => c.kind === "async" && c.state === "running" && c.scope === frame.scope && c.label === frame.label);
export const awaited = (step: DetailStep, call: CoroutineView) => step.promises.find((p) => p.id === call.awaiting?.promise);
/** paused, but the value is there: it only waits for its turn */
export const isReady = (step: DetailStep, call: CoroutineView) => call.state === "suspended" && awaited(step, call)?.state !== "pending";
export const resultOf = (step: DetailStep, call: CoroutineView) => step.promises.find((p) => p.id === call.promise);

/** the variables a call keeps while it is paused: its own scope and the blocks it is inside of */
export function variablesOf(step: DetailStep, call: CoroutineView): VarView[] {
  const byId = new Map(step.scopes.map((s) => [s.id, s]));
  const out: VarView[] = [];
  for (let s = byId.get(call.scope); s; s = byId.get(s.parent ?? "")) {
    if (s.kind === "global" || s.kind === "module") break;
    out.unshift(...s.vars.filter((v) => !v.tdz && v.kind !== "function"));
    if (s.kind === "function") break;
  }
  return out;
}

/** the name on the card: calls of the same function get a number */
export const nameOf = (step: DetailStep, call: CoroutineView) => snapshotOf(step).timeline.rows.find((r) => r.who === call.id)?.label ?? call.label;

/** `load('A', 200)` out of `const a = await load('A', 200);` */
export function awaitedCode(line: string): string {
  const at = line.search(/\bawait\b/);
  if (at < 0) return "";
  const text = line.slice(at + 5).trim();
  let open = 0,
    end = 0;
  for (; end < text.length; end++) {
    if ("([{".includes(text[end])) open++;
    else if (")]}".includes(text[end]) && --open < 0) break;
    else if (text[end] === ";" && !open) break;
  }
  return text.slice(0, end).trim();
}

function analyse(all: DetailStep[]): Set<DetailStep> {
  const known = runs.get(all);
  if (known) return known;

  const keep = new Set<DetailStep>();
  let last = "0||0",
    prev: DetailStep | undefined;
  const lines = new Map<string, number>(),
    born: Snapshot["born"] = new Map();
  const who: (string | null)[] = [];

  all.forEach((step, i) => {
    // when a function has just left the stack, step.line is still its line, not the line of the frame below
    step.frames.forEach((f, n) => {
      const calledAt = step.frames[n + 1]?.this?.callLine;
      if (calledAt) lines.set(f.id, calledAt);
    });
    const top = step.frames.at(-1);
    if (top && step.line && !LEAVING.has(step.tag)) lines.set(top.id, step.line);

    let runner: string | null = null;
    for (const f of step.frames) runner = f.id === SCRIPT ? SCRIPT : (callOf(step, f)?.id ?? runner);
    who.push(runner);

    const calls = asyncCalls(step);
    for (const c of calls) if (!born.has(c.id)) born.set(c.id, { ms: step.now, by: who[i - 1] ?? "" });
    const paused = calls.some((c) => c.state === "suspended");
    const picture = [step.out.length, calls.map((c) => c.id + c.state + isReady(step, c) + resultOf(step, c)?.state), step.frames.some((f) => f.id === SCRIPT) || !paused ? 0 : 1].join("|");
    // "returns" and "its promise settles" are one step
    const next = all[i + 1];
    snapshots.set(step.promises, { at: i, x: 0, lines: new Map(lines), timeline: null!, prev, born });
    const half = calls.some((c) => (c.state === "done" || c.state === "failed") && resultOf(step, c)?.state === "pending" && next?.tag === "settle" && resultOf(next, c)?.state !== "pending");
    if (!half) {
      const caught = step.tag === "catch" && calls.some((c) => c.state === "running");
      if (step.tag === "done" || caught || (picture !== last && step.tag !== "start")) {
        keep.add(step);
        prev = step;
      }
      last = picture;
    }
  });

  const { timeline, x } = draw(all, who);
  all.forEach((step, i) => Object.assign(snapshots.get(step.promises)!, { timeline, x: x[i] }));
  runs.set(all, keep);
  return keep;
}

/** Running code takes no simulated time, so every turn gets the same small width; waiting is drawn to scale. */
function draw(all: DetailStep[], who: (string | null)[]): { timeline: Timeline; x: number[] } {
  const ms = all.at(-1)?.now ?? 0,
    turnCount = who.filter((w, i) => w && w !== who[i - 1]).length,
    scale = ms ? Math.max(turnCount * 1.6, 9) / ms : 0;

  const turns: Turn[] = [],
    marks = [{ x: 0, ms: 0, at: 0 }],
    at: number[] = [],
    lastTurn = new Map<string, Turn>(),
    pauses: Pause[] = [],
    open = new Map<string, Pause>();
  let x = 0,
    now = 0,
    current: string | null = null;

  all.forEach((step, i) => {
    if (step.now > now) {
      x += (step.now - now) * scale;
      now = step.now;
      marks.push({ x, ms: now, at: i });
    }
    const w = who[i];
    if (w !== current) {
      if (w) {
        if (lastTurn.get(w)?.to === x) x += 0.45; // paused and went on with nothing in between
        const turn = { who: w, from: x, to: x + 1, at: i };
        const pause = open.get(w);
        if (pause) Object.assign(pause, { to: x, until: i });
        open.delete(w);
        turns.push(turn);
        lastTurn.set(w, turn);
        x += 1;
      }
      current = w;
    }
    for (const c of asyncCalls(step)) {
      const turn = lastTurn.get(c.id);
      if (c.state !== "suspended" || open.has(c.id) || !turn) continue;
      const pause: Pause = { who: c.id, line: c.line, from: turn.to, to: null, at: i, until: Infinity };
      open.set(c.id, pause);
      pauses.push(pause);
    }
    at.push(x);
  });

  const seen = new Map<string, number>();
  const calls = all.at(-1)?.coros.filter((c) => c.kind === "async") ?? [];
  const rows = calls.map((c) => {
    const n = (seen.get(c.label) ?? 0) + 1;
    seen.set(c.label, n);
    return { who: c.id, label: c.label, n };
  });
  return {
    timeline: {
      width: Math.max(x, ms ? 0 : 7),
      ms,
      rows: [{ who: SCRIPT, label: "the script" }, ...rows.map((r) => ({ who: r.who, label: seen.get(r.label)! > 1 ? `${r.label} #${r.n}` : r.label }))],
      turns,
      pauses,
      marks,
    },
    x: at,
  };
}
