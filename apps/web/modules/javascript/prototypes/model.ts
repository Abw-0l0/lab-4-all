import type { DetailStep, HeapEntry, HeapView } from "../runtime";
import { codeName, find, nameOf } from "../this/names";

/** the end of every chain, drawn as the top row */
export const NULL = "null";
export const MAX_ROWS = 5;

const isFunction = (h: HeapView) => h.kind === "function" || h.kind === "class";
/** a few names for the cards of built-in prototypes, which hold far too many to list */
const SAMPLES: Record<string, string> = {
  "Object.prototype": "toString, hasOwnProperty, …",
  "Array.prototype": "map, filter, push, join, …",
  "Function.prototype": "call, apply, bind, …",
  "Error.prototype": "name, message, toString",
  "Map.prototype": "get, set, has, delete, …",
  "Set.prototype": "add, has, delete, …",
};
export const sampleOf = (h: HeapView) => SAMPLES[h.label] ?? "built-in methods";

/* ---------- which objects are drawn ---------- */

const cache = new WeakMap<DetailStep[], Set<string>>();

/**
 * Ids of every object worth a card in this run: objects with a name, class instances and prototype objects, plus the
 * chains above them. Functions stay out unless a lookup climbs from one of them to another (static inheritance).
 */
export function drawn(steps: DetailStep[]): Set<string> {
  const known = cache.get(steps);
  if (known) return known;
  const ids = new Set<string>();
  for (const s of steps) {
    const looked = s.tag === "prop" && s.focus?.type === "prop" ? s.focus : null;
    const start = find(s, looked?.path[0]);
    if (looked && start && isFunction(start) && looked.found && looked.found !== start.id && !find(s, looked.found)?.builtin) looked.path.forEach((id) => ids.add(id));
    if (start && !isFunction(start) && !codeName(s, start)) ids.add(start.id);
    for (const h of s.heap) if (h.reachable && !h.builtin && !isFunction(h) && (h.name || h.isPrototype || (h.kind === "object" && h.label))) ids.add(h.id);
  }
  for (const s of steps) for (const h of s.heap) if (ids.has(h.id)) for (let p = find(s, h.proto); p && !ids.has(p.id); p = find(s, p.proto)) ids.add(p.id);
  cache.set(steps, ids);
  return ids;
}

export interface Layout {
  cols: number;
  /** most properties any card in the row ever shows, so rows keep their height from the first step on */
  rows: number[];
  at: Map<string, { row: number; from: number; to: number }>;
}

/** a tree with null at the top. It is laid out once for the whole run, so cards never change places. */
export function layout(steps: DetailStep[]): Layout {
  const ids = drawn(steps);
  const parent = new Map<string, string>();
  const size = new Map<string, number>();
  for (const s of steps)
    for (const h of s.heap)
      if (ids.has(h.id) && h.reachable) {
        parent.set(h.id, h.proto ?? NULL);
        size.set(h.id, Math.max(size.get(h.id) ?? 0, h.builtin ? 1 + visible(h).length : Math.max(1, Math.min(MAX_ROWS, visible(h).length))));
      }
  // a built-in that was found shows as an extra row on its card
  for (const s of steps) {
    const f = s.focus?.type === "prop" ? s.focus : null;
    const holder = f?.key === "instanceof" ? undefined : find(s, f?.found);
    if (holder?.builtin && !holder.entries.some((e) => e.key === f!.key)) size.set(holder.id, Math.max(size.get(holder.id) ?? 0, 2 + visible(holder).length));
  }
  const kids = new Map<string, string[]>();
  for (const [id, p] of parent) kids.set(p, [...(kids.get(p) ?? []), id]);
  const at: Layout["at"] = new Map();
  const rows: number[] = [];
  let cols = 0;
  const place = (id: string, row: number): [number, number] => {
    rows[row] = Math.max(rows[row] ?? 0, size.get(id) ?? 0);
    const spans = (kids.get(id) ?? []).filter((k) => !at.has(k)).map((k) => place(k, row + 1));
    const from = spans.length ? spans[0][0] : cols++;
    const to = spans.length ? spans.at(-1)![1] : from;
    at.set(id, { row, from, to });
    return [from, to];
  };
  place(NULL, 0);
  return { cols, rows, at };
}

/** own properties worth a row; `constructor` only shows when the program asks for it */
export const visible = (h: HeapView, key?: string): HeapEntry[] => h.entries.filter((e) => !e.internal && (e.key !== "constructor" || key === "constructor"));

/** the function whose .prototype this is */
export const makerOf = (step: DetailStep, proto: HeapView) => (proto.builtin ? undefined : step.heap.find((h) => isFunction(h) && h.entries.some((e) => e.internal && e.key === "prototype" && e.value.ref === proto.id)));

/* ---------- lookups ---------- */

export interface Lookup {
  /** the expression, cut before the part that is searched for */
  expr: [string, string];
  key: string;
  path: { id: string; name: string; state: "start" | "miss" | "hit" }[];
  missing: boolean;
  result?: string;
  /** instanceof: the prototype object it is looking for */
  wanted?: string;
  /** super: the prototype object whose method is running; the search starts above it */
  skipped?: string;
}

export function lookupOf(step: DetailStep | null | undefined): Lookup | null {
  if (!step || (step.tag !== "prop" && step.tag !== "prop-own") || step.focus?.type !== "prop") return null;
  const { key, path, found } = step.focus;
  const cards = path.map((id) => ({ id, obj: find(step, id) }));
  if (cards.some((c) => !c.obj)) return null;
  const names = cards.map((c) => nameOf(step, c.obj!));
  const isTest = key === "instanceof";
  const maker = isTest ? (/looking for (.+)\.prototype\. /.exec(step.note)?.[1] ?? "") : "";
  const holder = found ? find(step, found) : undefined;
  const entry = holder?.entries.find((e) => e.key === key);
  const isSuper = step.note.startsWith("super.");
  let home = isSuper ? find(step, step.frames.at(-1)?.this?.value.ref) : undefined;
  while (home && home.proto !== path[0]) home = find(step, home.proto);
  return {
    skipped: home?.id,
    key: isTest ? `${maker}.prototype` : key,
    expr: isTest ? [`${names[0]} instanceof `, maker] : isSuper ? ["super.", key] : /^\d+$/.test(key) ? [names[0], `[${key}]`] : [`${names[0]}.`, key],
    path: cards.map((c, i) => ({ id: c.id, name: names[i], state: c.id === found ? "hit" : isTest && i === 0 ? "start" : "miss" })),
    missing: found === null,
    result: isTest ? String(!!found) : found === null ? "undefined" : entry?.value.text,
    wanted: isTest ? step.heap.find((h) => h.label === `${maker}.prototype`)?.id : undefined,
  };
}

/** the next object up the chain that also has this property */
function above(step: DetailStep, obj: HeapView, key: string): HeapView | undefined {
  for (let p = find(step, obj.proto); p; p = find(step, p.proto)) if (p.entries.some((e) => e.key === key)) return p;
  return undefined;
}

export interface Change {
  obj: HeapView;
  key: string;
  kind: "added" | "changed" | "removed";
}

/** which property of a drawn object is different from the step before */
export function changeOf(step: DetailStep, before: DetailStep | undefined): Change | null {
  if (!before) return null;
  for (const obj of step.heap) {
    if (isFunction(obj)) continue;
    const old = find(before, obj.id);
    // a built-in prototype enters the heap on first use, with everything it ever had
    if (!old && obj.builtin) continue;
    const was = new Map(old?.entries.map((e) => [e.key, e.value]));
    for (const e of obj.entries) {
      if (e.internal || e.key === "constructor") continue;
      const v = was.get(e.key);
      if (!v) return { obj, key: e.key, kind: "added" };
      if (v.text !== e.value.text || v.ref !== e.value.ref) return { obj, key: e.key, kind: "changed" };
    }
    for (const key of was.keys()) if (key !== "constructor" && !obj.entries.some((e) => e.key === key)) return { obj, key, kind: "removed" };
  }
  return null;
}

/** an inherited property that this step shows to be hidden behind an own one of the same name */
export function shadowOf(step: DetailStep, prev: DetailStep | undefined): { id: string; key: string } | null {
  const c = step.tag === "assign" ? changeOf(step, prev) : null;
  const own = step.tag === "prop-own" && step.focus?.type === "prop" ? step.focus : null;
  const obj = c && c.kind !== "removed" ? c.obj : find(step, own?.found);
  const key = c?.key ?? own?.key;
  const hidden = obj && key && above(step, obj, key);
  return hidden ? { id: hidden.id, key } : null;
}

/* ---------- which steps are kept, and what is said about them ---------- */

const KEEP = new Set(["start", "class", "proto", "new", "super", "log", "throw", "catch", "error", "done"]);
const variable = (step: DetailStep) => {
  const f = step.focus;
  return f?.type === "var" ? step.scopes.find((s) => s.id === f.scope)?.vars.find((v) => v.name === f.name)?.value : undefined;
};

export function keep(step: DetailStep, index: number, all: DetailStep[]): boolean {
  if (KEEP.has(step.tag)) return true;
  const ids = drawn(all);
  if (step.tag === "declare") return ids.has(variable(step)?.ref ?? "");
  if (step.tag === "assign") {
    const c = changeOf(step, all[index - 1]);
    return ids.has((c ? c.obj.id : variable(step)?.ref) ?? "");
  }
  if (step.tag === "call") {
    const t = step.frames.at(-1)?.this;
    return t?.rule === "method" && ids.has(t.value.ref ?? "");
  }
  if ((step.tag === "prop" || step.tag === "prop-own") && step.focus?.type === "prop") {
    if (!ids.has(step.focus.path[0])) return false;
    return !(find(step, step.focus.path[0])?.kind === "array" && /^(\d+|length)$/.test(step.focus.key));
  }
  return false;
}

const list = (names: string[], word: string) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`);

export function note(step: DetailStep, prev: DetailStep | undefined): string {
  const target = step.focus?.type === "proto" ? find(step, step.focus.id) : undefined;
  const link = target && find(step, target.proto);

  switch (step.tag) {
    case "start":
      return "The script starts. Every object it creates will be linked to another object: its prototype.";
    case "done":
      return "The program is done. Reading a property climbs the chain. Writing one stays on the object itself.";
    case "class": {
      const name = target?.label.replace(/\.prototype$/, "") ?? "The class";
      const methods = target ? visible(target).map((e) => `\`${e.key}\``) : [];
      const parent = link && !link.builtin ? ` \`extends\` links it to ${link.label}.` : "";
      return `\`class ${name}\` makes a constructor and one object, ${name}.prototype${methods.length ? `, that holds ${list(methods, "and")}` : ""}.${parent}`;
    }
    case "new":
      return link ? `\`new\` makes an empty object and links it to ${nameOf(step, link)}. The constructor fills it next.` : step.note;
    case "super":
      return "`super()` runs the parent constructor first, so the parent can set up the new object.";
    case "proto":
      if (step.note.startsWith("Object.create")) return `\`Object.create\` makes an empty object that is linked to ${link ? nameOf(step, link) : "null"}. Nothing is copied.`;
      return target ? `${nameOf(step, target)} is now linked to ${link ? nameOf(step, link) : "null"}. Lookups that miss will continue there.` : step.note;
    case "declare": {
      const name = step.focus?.type === "var" ? step.focus.name : "";
      const obj = find(step, variable(step)?.ref);
      const up = find(step, obj?.proto);
      if (!obj) return step.note;
      if (obj.isPrototype) return `\`${name}\` is ${obj.label} itself. Nothing is copied: it is the same object.`;
      if (!up) return `\`${name}\` is an object with no prototype. Its chain ends right away.`;
      if (obj.kind === "array") return `\`${name}\` is an array, so it is linked to ${up.label}. That is where its methods live.`;
      if (up.label === "Object.prototype") return `\`${name}\` is a plain object, so it is linked to ${up.label}, the last object in the chain.`;
      if (up.builtin) return `\`${name}\` is linked to ${up.label}. That is where its methods live.`;
      return `\`${name}\` is the new object, linked to ${nameOf(step, up)}.`;
    }
    case "call": {
      const t = step.frames.at(-1)?.this;
      const self = find(step, t?.value.ref);
      const from = prev?.focus?.type === "prop" ? find(step, prev.focus.found) : undefined;
      if (!self) return step.note;
      const fn = step.frames.at(-1)!.label;
      return `\`${fn}\` ${from && from !== self ? `was found on ${nameOf(step, from)}, but ` : ""}runs with \`this\` = ${nameOf(step, self)}, the object it was called on.`;
    }
    case "assign": {
      const c = changeOf(step, prev);
      if (!c) return step.note;
      const who = nameOf(step, c.obj);
      const hidden = above(step, c.obj, c.key);
      if (c.kind === "removed") return hidden ? `\`delete\` removes \`${c.key}\` from ${who}. The one on ${nameOf(step, hidden)} can be seen again.` : `\`delete\` removes \`${c.key}\` from ${who}. Only own properties can be deleted.`;
      if (hidden && c.kind === "added") return `Writing never climbs the chain. \`${c.key}\` is created on ${who} itself, and ${nameOf(step, hidden)} is not touched.`;
      if (c.obj.isPrototype) return `\`${c.key}\` is stored once, on ${who}. Every object linked to it can use it.`;
      if (step.frames.at(-1)?.this?.rule === "new") return `\`${c.key}\` is written on the new object itself, so every object gets its own.`;
      return `\`${c.key}\` is written on ${who} itself.`;
    }
  }

  const look = lookupOf(step);
  if (!look) return step.note;
  const names = look.path.map((p) => p.name);
  const last = names.at(-1)!;
  if (look.wanted !== undefined || step.focus?.type !== "prop" || step.focus.key === "instanceof")
    return look.missing ? `The chain of ${names[0]} ends at null without meeting ${look.key}, so the answer is \`false\`.` : `Climbing from ${names[0]}, the chain reaches ${look.key}, so the answer is \`true\`.`;
  if (step.note.startsWith("super.")) {
    const home = find(step, look.skipped);
    return `\`super.${look.key}\` starts one step above ${home ? nameOf(step, home) : "this method"}, at ${names[0]}${look.missing ? ", and finds nothing. The result is `undefined`." : last === names[0] ? "." : `, and finds it on ${last}.`}`;
  }
  if (look.missing) return `\`${look.key}\` is not on ${list(names, "or")}. The chain ends at null, so the result is \`undefined\`.`;
  const holder = find(step, look.path.at(-1)!.id)!;
  if (step.tag === "prop-own") {
    const hidden = above(step, holder, look.key);
    return hidden ? `\`${look.key}\` is on ${last} itself, so the search stops there. The one on ${nameOf(step, hidden)} is never reached: it is shadowed.` : `\`${look.key}\` is on ${last} itself, so the search stops at the first object.`;
  }
  const value = find(step, holder.entries.find((e) => e.key === look.key)?.value.ref);
  const shared = value && !isFunction(value) && holder.isPrototype ? ` It is the same ${value.kind} for every object below.` : "";
  return `\`${look.key}\` is not on ${list(names.slice(0, -1), "or")}, so the search climbs and finds it on ${last}.${shared}`;
}

const CHIPS: Partial<Record<DetailStep["tag"], [string, string]>> = {
  start: ["Start", "global"],
  declare: ["Declaring", "global"],
  class: ["Making a class", "async"],
  proto: ["Linking", "fn"],
  new: ["Creating", "async"],
  super: ["Parent first", "async"],
  assign: ["Writing", "timer"],
  call: ["Calling", "fn"],
  log: ["Printing", "native"],
  throw: ["Error", "timer"],
  error: ["Error", "timer"],
  catch: ["Error caught", "timer"],
  done: ["Done", "global"],
};
export function chip(step: DetailStep): [string, string] {
  if (step.tag === "prop" || step.tag === "prop-own") {
    const f = step.focus?.type === "prop" ? step.focus : null;
    if (f?.found === null) return ["Not found", "async"];
    return [f && f.path.length > 1 ? "Climbing" : "Looking up", "net"];
  }
  return CHIPS[step.tag] ?? ["Running", "global"];
}
