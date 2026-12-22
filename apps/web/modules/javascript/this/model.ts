import * as acorn from "acorn";
import type { DetailStep, FrameView, HeapView } from "../runtime";
import { find, nameOf } from "./names";

export type RuleId = "new" | "pass" | "dot" | "plain" | "arrow";

/** the checklist, in the order JavaScript gives them priority */
export const RULES: { id: RuleId; code: string; gives: string; color: string }[] = [
  { id: "new", code: "new f()", gives: "a brand-new object", color: "var(--k-async)" },
  { id: "pass", code: "f.call(x)  .apply  .bind", gives: "the object you pass", color: "var(--k-micro)" },
  { id: "dot", code: "x.f()", gives: "the object before the dot", color: "var(--k-timer)" },
  { id: "plain", code: "f()", gives: "window, or undefined in strict code", color: "var(--k-net)" },
  { id: "arrow", code: "() => …", gives: "no this of its own: uses the one outside", color: "var(--k-fn)" },
];
export const ruleColor = (id: RuleId | null) => RULES.find((r) => r.id === id)?.color ?? "var(--k-global)";

export const topFrame = (step: DetailStep | null | undefined): FrameView | undefined => step?.frames.at(-1);

export function ruleOf(frame: FrameView | undefined): RuleId | null {
  const t = frame?.this;
  switch (t?.rule) {
    case "new":
      return "new";
    case "call":
    case "apply":
    case "bind":
      return "pass";
    case "method":
      return "dot";
    case "default":
      return "plain";
    case "arrow":
      return "arrow";
    // forEach(fn, obj) and friends pass an object; every other built-in makes a plain call
    case "callback":
      return t.value.ref && t.value.ref !== "window" ? "pass" : "plain";
    default:
      return null;
  }
}

/** what `this` is, in words */
export function thisName(step: DetailStep, frame: FrameView | undefined): string {
  const v = frame?.this?.value;
  if (!v) return "";
  if (!v.ref || v.ref === "window") return v.text;
  const obj = find(step, v.ref);
  if (!obj) return v.text;
  return frame.this?.rule === "new" && !obj.name ? "the new object" : nameOf(step, obj);
}

/** the function an arrow was written in: that is where its `this` comes from */
export function outside(step: DetailStep, frame: FrameView): string {
  let scope = step.scopes.find((s) => s.id === frame.scope);
  while (scope?.parent) {
    scope = step.scopes.find((s) => s.id === scope!.parent);
    if (scope?.kind === "function") return `${scope.label}()`;
  }
  const ref = frame.this?.value.ref;
  return ref === "window" || !ref ? "the top level" : "the code around it";
}

export interface CallText {
  before: string;
  /** the part that decides `this`; "" draws an empty slot where an object could have been */
  hot: string;
  after: string;
  caption: string;
}

const squeeze = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** the call as it is written in the code, cut around the part that decides `this` */
export function callText(step: DetailStep, frame: FrameView): CallText {
  const t = frame.this!;
  const name = squeeze(frame.label.replace(/^new /, ""), 22);
  const queued = frame.kind === "timer" || frame.kind === "micro";
  let callee: acorn.Expression | acorn.Super | null = null;
  let args: acorn.Node[] = [];
  const src = t.call ?? "";
  if (src)
    try {
      let e = acorn.parseExpressionAt(src, 0, { ecmaVersion: 2022, allowSuperOutsideMethod: true, allowAwaitOutsideFunction: true });
      if (e.type === "ChainExpression") e = e.expression;
      if (e.type === "CallExpression" || e.type === "NewExpression") [callee, args] = [e.callee, e.arguments];
    } catch {
      // cut off in the middle, or syntax only valid in its own place: the function's name has to do
    }
  const text = (n: { start: number; end: number }) => src.slice(n.start, n.end);
  // everything after the marked part gets the space that is left on one line
  const tail = (from: number) => squeeze(src.slice(from), Math.max(6, 28 - Math.min(from, 22)));
  const whole = callee ? squeeze(text(callee), 24) : name.replace(/\(\)$/, "");
  const rest = callee ? tail(callee.end) : name.endsWith("()") || !name.includes("=>") ? "()" : "";

  switch (t.rule) {
    case "new":
      if (callee?.type === "Super") return { before: "", hot: "super", after: rest, caption: "the parent constructor gets the same new object" };
      return { before: "", hot: "new", after: ` ${whole}${rest}`, caption: "makes a new object" };
    case "call":
    case "apply":
      if (callee && args[0]) return { before: squeeze(src.slice(0, args[0].start), 24), hot: squeeze(text(args[0]), 18), after: tail(args[0].end), caption: "passed in as this" };
      return { before: `${name.replace(/\(\)$/, "")}.${t.rule}(`, hot: thisName(step, frame), after: ")", caption: "passed in as this" };
    case "bind": {
      const again = callee?.type === "MemberExpression" && callee.property.type === "Identifier" && ["call", "apply"].includes(callee.property.name) ? callee : null;
      if (again) return { before: "", hot: squeeze(text(again.object), 20), after: tail(again.object.end), caption: "bound earlier, so .call() can’t change this" };
      return { before: "", hot: whole, after: rest, caption: `made by bind(): this is locked to ${thisName(step, frame)}` };
    }
    case "method":
      if (callee?.type === "MemberExpression") {
        if (callee.object.type === "Super") return { before: "", hot: "super", after: tail(callee.object.end), caption: "keeps the this of the current method" };
        return { before: "", hot: squeeze(text(callee.object), 24), after: tail(callee.object.end), caption: "before the dot" };
      }
      return { before: "", hot: squeeze(t.via ?? thisName(step, frame), 24), after: `.${name.replace(/\(\)$/, "")}`, caption: "before the dot" };
    case "arrow":
      return { before: "", hot: whole, after: rest, caption: `arrow: this comes from ${outside(step, frame)}` };
    case "callback": {
      const by = callee?.type === "MemberExpression" ? `${squeeze(text(callee.property), 14)}()` : queued ? "the event loop" : "built-in code";
      if (ruleOf(frame) === "pass") return { before: "", hot: name, after: "", caption: `called by ${by}, which was given an object for this` };
      return { before: "", hot: "", after: name, caption: `called by ${by}, no object in front` };
    }
    default:
      return { before: "", hot: "", after: whole + rest, caption: "no object in front" };
  }
}

/** step reads or writes a property through `this` */
export function thisRead(step: DetailStep | null): string | undefined {
  const t = topFrame(step)?.this;
  if (!step || !t || t.rule === "global" || t.rule === "module" || step.focus?.type !== "prop") return undefined;
  return step.focus.path[0] === t.value.ref ? step.focus.key : undefined;
}

/** a plain call that writes to `this`: the property lands on window */
export function windowWrite(step: DetailStep | null): string | undefined {
  const t = topFrame(step)?.this;
  if (step?.tag !== "assign" || t?.value.ref !== "window") return undefined;
  const m = /^this\.([\w$]+) is now (.+)\.$/.exec(step.note);
  return m ? `${m[1]}: ${m[2]}` : undefined;
}

const DROP = new Set(["hoist", "lookup", "lookup-global", "branch", "iter", "block-end", "end", "loop", "line", "queue", "settle", "promise", "internal"]);

export function keep(step: DetailStep): boolean {
  if (step.tag === "done" || step.tag === "start") return true;
  if (DROP.has(step.tag)) return false;
  if (step.tag === "timer") return step.line > 0;
  if (step.tag === "prop" || step.tag === "prop-own" || step.tag === "proto") return thisRead(step) !== undefined;
  // coming back matters only when there is a caller whose own `this` is shown again
  if (step.tag === "return") return step.frames.length > 1;
  return true;
}

/** the function was read off an object and now lives in a variable on its own */
function detached(step: DetailStep): boolean {
  if (step.tag !== "declare" || step.focus?.type !== "var") return false;
  const { name, scope } = step.focus;
  const ref = step.scopes.find((s) => s.id === scope)?.vars.find((v) => v.name === name)?.value.ref;
  return find(step, ref)?.kind === "function" && step.heap.some((h) => h.kind === "object" && !h.builtin && h.entries.some((e) => e.value.ref === ref));
}

export function note(step: DetailStep, prev: DetailStep | undefined): string {
  const frame = topFrame(step);
  const t = frame?.this;
  const who = step.frames.length ? thisName(step, frame) : "";
  if (step.tag === "start") return "The script starts. At the top level no function is running, and `this` is `window`.";
  if (step.tag === "done") return "The program is done. To find `this`, always ask how the function was called.";
  if (step.tag === "timer") {
    if (prev?.tag === "bind") return "`setTimeout` receives the bound copy. Its `this` is already locked, so it does not matter who calls it.";
    if (step.webapis.at(-1)?.label.includes("=>")) return "`setTimeout` receives an arrow function. The real call, with the object in front, waits inside it.";
    return "`setTimeout` receives a function to call later. The object it came from is not passed along.";
  }
  if (step.tag === "bind") return step.note.replace("whose this is", "whose `this` is").replace("The original function is unchanged.", "The original function does not change.");
  if (step.tag === "new") return "`new` creates an empty object first. Then it runs the constructor with `this` set to that object.";
  if (step.tag === "super") return "`super()` runs the parent constructor, which creates the object. Until then `this` does not exist here.";
  if (detached(step) && step.focus?.type === "var") return `\`${step.focus.name}\` now holds the function alone. A function does not remember which object it was read from.`;
  if (step.tag === "return" && t?.value.text === "not ready") return "The parent constructor is done, so `super()` now sets `this` to the object it made.";
  if (step.tag === "return" && t) return `Back in \`${frame.label}\`. Its own \`this\` never changed: it is still ${who}.`;
  const key = thisRead(step);
  if (key !== undefined && step.focus?.type === "prop") {
    if (step.focus.found === null) return `\`this.${key}\` looks for \`${key}\` on ${who} and finds nothing, so it is \`undefined\`.`;
    return `\`this.${key}\` reads \`${key}\` from ${who}, because \`this\` is ${who} in this call.`;
  }
  const written = windowWrite(step);
  if (written) return `\`this\` is \`window\` here, so the program just made a global by accident: \`${written}\`.`;
  if (step.tag !== "call" || !t) return step.note;

  const fn = /^function|=>/.test(frame.label) ? "your function" : `\`${frame.label}\``;
  const queued = frame.kind === "timer" || frame.kind === "micro";
  switch (t.rule) {
    case "method":
      if (t.call?.startsWith("super")) return `\`super\` finds the method on the parent, but \`this\` stays the same object: ${who}.`;
      return `\`${t.via ?? who}\` stands before the dot, so \`this\` is ${who} for this call.`;
    case "call":
    case "apply":
      if (who === "window" && !t.call?.includes("window")) return `\`.${t.rule}()\` was given no object, so in sloppy code \`this\` falls back to \`window\`.`;
      return `\`.${t.rule}()\` hands over \`this\` as its first argument, so \`this\` is ${who}.`;
    case "bind":
      return `This is the function that \`bind()\` made. Its \`this\` is locked to ${who}, however it is called.`;
    case "new":
      return t.value.text === "not ready" ? "This class extends another one, so `this` is not ready until `super()` returns." : "The call uses `new`, so `this` is the object that was just created.";
    case "arrow":
      return `An arrow function has no \`this\` of its own. It uses the one from ${outside(step, frame)}, which is ${who}.`;
    case "callback":
    case "default": {
      if (ruleOf(frame) === "pass") return `The built-in function was given an object to use as \`this\`: ${who}.`;
      const why = t.rule === "callback" ? `${queued ? "The event loop" : "A built-in function"} calls ${fn} with no object in front` : "A plain call, with no object and no dot in front";
      return who === "undefined" ? `${why}. In strict code \`this\` is then \`undefined\`.` : `${why}. \`this\` falls back to ${who === "window" ? "`window`, the global object" : who}.`;
    }
    default:
      return step.note;
  }
}

const CHIPS: Partial<Record<DetailStep["tag"], [string, string]>> = {
  start: ["Start", "global"],
  declare: ["Declaring", "global"],
  assign: ["Writing", "native"],
  "prop-own": ["Reading this", "native"],
  prop: ["Reading this", "native"],
  bind: ["Binding", "micro"],
  new: ["Creating", "async"],
  super: ["Parent first", "async"],
  class: ["Declaring", "global"],
  timer: ["Handing over", "global"],
  log: ["Printing", "native"],
  return: ["Going back", "fn"],
  throw: ["Error", "timer"],
  error: ["Error", "timer"],
  catch: ["Error caught", "timer"],
  await: ["Paused", "micro"],
  resume: ["Resumed", "micro"],
  done: ["Done", "global"],
};
const RULE_CHIP: Record<RuleId, [string, string]> = {
  new: ["Called with new", "async"],
  pass: ["this passed in", "micro"],
  dot: ["Called with a dot", "timer"],
  plain: ["Plain call", "net"],
  arrow: ["Arrow function", "fn"],
};
export function chip(step: DetailStep): [string, string] {
  const rule = step.tag === "call" ? ruleOf(topFrame(step)) : null;
  return rule ? RULE_CHIP[rule] : (CHIPS[step.tag] ?? ["Running", "global"]);
}

export const MAX_OBJECTS = 4;

/** objects drawn on the board, same order on every step: the ones `this` ever points at, then a few others for contrast */
export function targets(steps: DetailStep[], max = MAX_OBJECTS): string[] {
  const used = new Set<string>();
  const seen = new Map<string, HeapView>();
  for (const s of steps) {
    for (const f of s.frames) if (f.this?.value.ref && f.this.value.ref !== "window") used.add(f.this.value.ref);
    for (const h of s.heap) if (h.reachable && !seen.has(h.id)) seen.set(h.id, h);
  }
  const all = [...seen.values()];
  const extra = all.filter((h) => !used.has(h.id) && h.kind === "object" && !h.builtin && !h.isPrototype).slice(0, Math.max(0, max - used.size));
  const show = new Set([...[...used].slice(0, max), ...extra.map((h) => h.id)]);
  return all.filter((h) => show.has(h.id)).map((h) => h.id);
}
