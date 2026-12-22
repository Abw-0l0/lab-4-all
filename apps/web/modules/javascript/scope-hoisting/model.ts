import type { DetailStep, NameUse, ScopeView, VarView } from "../runtime";

/** when a name exists, and from which step on it can be used (step indexes; `end` is one past the last) */
export interface Life {
  start: number;
  ready: number;
  end: number;
  /** the line that makes it ready, when that line ever runs */
  line: number;
}

/** ready, undefined, locked: the same order as the key above the board */
const RANK: Record<VarView["kind"], number> = { param: 0, import: 0, function: 1, var: 2, implicit: 2, let: 3, const: 3, class: 3 };
export const inOrder = (vars: VarView[]) => [...vars].sort((a, b) => RANK[a.kind] - RANK[b.kind]);

export const lifeKey = (scope: string, name: string) => `${scope}|${name}`;

/** walks the whole run once, so every name can be drawn as a line through time */
export function lives(steps: DetailStep[]): Map<string, Life> {
  const out = new Map<string, Life>();
  steps.forEach((step, i) => {
    for (const s of step.scopes) {
      if (!s.reachable) continue;
      for (const v of s.vars) {
        if (!v.kept) continue;
        const key = lifeKey(s.id, v.name);
        let life = out.get(key);
        if (!life) out.set(key, (life = { start: i, ready: -1, end: i + 1, line: 0 }));
        life.end = i + 1;
        if (life.ready < 0 && isReady(v, s, step)) {
          life.ready = i;
          if (i > life.start) life.line = step.line;
        }
      }
    }
  });
  return out;
}

/** var exists from the start, but has no value of its own until its line runs */
const isReady = (v: VarView, s: ScopeView, step: DetailStep) =>
  v.kind === "var" ? v.value.text !== "undefined" || (step.tag === "declare" && step.focus?.type === "var" && step.focus.name === v.name && step.focus.scope === s.id) : !v.tdz;

export interface Box {
  scope: ScopeView;
  kids: Box[];
  depth: number;
  gone: boolean;
}

/** scopes as nested boxes; a scope that just ended stays for one step, drawn as gone */
export function boxes(step: DetailStep, prev: DetailStep | undefined): Box[] {
  const was = new Set(prev?.scopes.filter((s) => s.reachable).map((s) => s.id));
  const all = new Map<string, Box>();
  const roots: Box[] = [];
  const shown = step.scopes.filter((s) => s.reachable || was.has(s.id));
  for (const s of shown) all.set(s.id, { scope: s, kids: [], depth: 0, gone: !s.reachable });
  const place = (b: Box): number => {
    const up = b.scope.parent ? all.get(b.scope.parent) : undefined;
    return up ? place(up) + 1 : 0;
  };
  for (const b of all.values()) {
    const up = b.scope.parent ? all.get(b.scope.parent) : undefined;
    b.depth = place(b);
    (up ? up.kids : roots).push(b);
  }
  return roots;
}

/** how deep the boxes get at any point of the run, so the timelines of all of them can line up */
export function maxDepth(steps: DetailStep[]): number {
  let max = 0;
  const depth = new Map<string, number>();
  for (const step of steps)
    for (const s of step.scopes) {
      if (depth.has(s.id)) continue;
      const d = s.parent ? (depth.get(s.parent) ?? 0) + 1 : 0;
      depth.set(s.id, d);
      max = Math.max(max, d);
    }
  return max;
}

/* ---------- names a step looked up ---------- */

const SKIPPED = new WeakMap<DetailStep, NameUse[]>();
/** steps that are not shown still read names: hand those over to the next step that is shown */
export function carryUses(step: DetailStep, i: number, all: DetailStep[], shown: (s: DetailStep, i: number, all: DetailStep[]) => boolean) {
  const uses = [...step.uses];
  let j = i - 1;
  for (; j >= 0 && !shown(all[j], j, all); j--) uses.unshift(...all[j].uses);
  // a name found locked further out has its own step; the error that follows is about the same name
  if (!uses.length && all[j]?.uses.at(-1)?.tdz && ["throw", "catch", "error"].includes(step.tag)) uses.push(...all[j].uses);
  SKIPPED.set(step, uses);
}
export const usesOf = (step: DetailStep): NameUse[] => SKIPPED.get(step) ?? step.uses;
