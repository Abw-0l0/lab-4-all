export type CardKind = "global" | "fn" | "native" | "async" | "micro" | "timer" | "net";
export type Phase = "sync" | "micro" | "macro" | "loop" | "done";

export interface Card {
  id: string;
  label: string;
  kind: CardKind;
  sub?: string;
  /** detail mode, waiting cards: heap ids of the callback, its arguments and the promise it settles */
  refs?: string[];
}

export interface OutLine {
  id: string;
  text: string;
  level: "log" | "warn" | "error";
}

export interface Step {
  note: string;
  line: number;
  phase: Phase;
  /** simulated clock, in ms */
  now: number;
  stack: Card[];
  webapis: Card[];
  micro: Card[];
  macro: Card[];
  out: OutLine[];
  isError?: boolean;
}

export interface SimResult {
  steps?: Step[];
  error?: string;
}

/* ---------- detail mode: every step is a full snapshot, so a lab can drop the steps it doesn't need by tag ---------- */

/** what happened in the step */
export type Tag =
  // running code
  | "start" | "hoist" | "declare" | "assign" | "branch" | "iter" | "block-end" | "call" | "return" | "throw" | "catch" | "log" | "error" | "end" | "done" | "line"
  // name lookups that leave the current function: into an enclosing function / block, or all the way to the global (or module) scope
  | "lookup" | "lookup-global"
  // objects: property found on the object itself / further along (or missing from) the prototype chain; links changed; class and new
  | "prop-own" | "prop" | "proto" | "class" | "new" | "super" | "bind"
  // promises and async functions
  | "promise" | "settle" | "queue" | "await" | "resume" | "timer" | "loop" | "internal"
  // generators ("resume" is also used when next() wakes one up)
  | "gen-create" | "yield" | "gen-done" | "gen-delegate"
  // modules
  | "module" | "link" | "evaluate" | "evaluated"
  // garbage collection
  | "gc-mark" | "gc-sweep";

/** a value as shown on screen; `ref` is a HeapView id when the value is an object or function */
export interface ValueView {
  text: string;
  ref?: string;
}

export interface VarView {
  name: string;
  kind: "var" | "let" | "const" | "function" | "param" | "class" | "import" | "implicit";
  value: ValueView;
  /** let/const/class whose line has not run yet: reading it throws */
  tdz: boolean;
  /** used by a function written inside this scope */
  captured: boolean;
  /** still in memory: the scope is running, or a living closure captured this variable */
  kept: boolean;
}

export interface ScopeView {
  id: string;
  kind: "global" | "module" | "function" | "block" | "loop";
  /** function name, "block", "for loop", "for…of", "catch", file name… */
  label: string;
  /** enclosing scope (the arrow of the scope chain) */
  parent: string | null;
  line: number;
  /** part of a running or paused function's scope chain */
  active: boolean;
  /** the innermost scope of the function on top of the stack */
  current: boolean;
  /** false once nothing can reach it any more; hide it, or show it as gone */
  reachable: boolean;
  vars: VarView[];
  /** function scopes: HeapView id of the function whose call made this scope */
  fn?: string;
}

export interface HeapEntry {
  key: string;
  value: ValueView;
  /** Map key that is itself an object */
  keyRef?: string;
  /** not enumerable: class methods, constructor, private #fields */
  hidden?: boolean;
  accessor?: boolean;
  /** engine slot such as [[state]], or a function's prototype property */
  internal?: boolean;
}

export interface HeapView {
  id: string;
  kind: "object" | "array" | "function" | "class" | "promise" | "generator" | "iterator" | "map" | "set" | "weakmap" | "weakset" | "weakref" | "namespace" | "error";
  /** class name of an instance, function name, "Dog.prototype", or the first variable it was stored in */
  label: string;
  /** first variable the object was stored in */
  name?: string;
  /** printed like console.log would */
  text: string;
  entries: HeapEntry[];
  /** [[Prototype]]: id of the next object in the chain, null at the end */
  proto: string | null;
  /** Object.prototype, Array.prototype… (always "reachable") */
  builtin?: boolean;
  isPrototype?: boolean;
  /** functions: the scope they were created in, which they keep alive */
  scope?: string;
  reachable: boolean;
  /** how a root reaches it, e.g. ["global", "cache", "[0]"]; null when unreachable */
  path: string[] | null;
  /** rough size in bytes */
  size: number;
  line: number;
}

export interface FrameView {
  id: string;
  label: string;
  kind: CardKind;
  scope: string | null;
  this: {
    /** how this was decided: obj.method(), plain call, call/apply/bind, new, arrow (inherited), callback run by a built-in, top level */
    rule: "method" | "default" | "call" | "apply" | "bind" | "new" | "arrow" | "callback" | "global" | "module";
    /** source text before the dot for "method" */
    via?: string;
    /** source text and line of the call; missing for timer and microtask callbacks */
    call?: string;
    callLine?: number;
    value: ValueView;
  } | null;
}

export interface PromiseView {
  id: string;
  origin: "new" | "then" | "catch" | "finally" | "resolve" | "reject" | "all" | "allSettled" | "race" | "any" | "async" | "fetch" | "json" | "import";
  label: string;
  /** variable it was stored in */
  name?: string;
  line: number;
  state: "pending" | "fulfilled" | "rejected";
  value: ValueView | null;
  /** promises it was derived from: the one .then() was called on, or the inputs of Promise.all */
  parents: string[];
  /** resolved with another promise, and waiting for that one */
  adopts: string | null;
  /** something listens to it (.then, .catch, await…) */
  handled: boolean;
  /** callbacks stored on it while it is pending */
  waiting: string[];
}

/** a call of an async function or generator, including paused ones */
export interface CoroutineView {
  id: string;
  kind: "async" | "generator";
  label: string;
  name?: string;
  state: "ready" | "running" | "suspended" | "done" | "failed";
  /** where it is paused */
  line: number;
  scope: string;
  awaiting: { promise: string | null; text: string } | null;
  /** the promise an async function returned */
  promise: string | null;
  /** last yielded value */
  last: ValueView | null;
}

export interface ModuleView {
  name: string;
  status: "fetching" | "parsed" | "linked" | "evaluating" | "evaluated" | "failed";
  /** 1 = its code ran first; undefined until its own code starts */
  order?: number;
  /** first line of the file in the combined source */
  line: number;
  scope: string | null;
  /** loaded by import() */
  dynamic: boolean;
  imports: { from: string; names: { imported: string; local: string }[] }[];
  /** live values of the exports; tdz until the exporting line has run */
  exports: { name: string; value: ValueView | null; tdz: boolean; from?: string }[];
}

/** one name the program looked up since the previous recorded step (built-ins such as console are left out) */
export interface NameUse {
  name: string;
  /** scope ids searched, innermost first, ending with the one that has the name */
  path: string[];
  /** null: no scope has it */
  found: string | null;
  /** found, but its line had not run yet, so this use throws */
  tdz: boolean;
  /** assigned to, not read */
  write: boolean;
}

/** what the step is about, for highlighting */
export type Focus =
  | { type: "scope"; name: string; path: string[]; found: string }
  | { type: "var"; name: string; scope?: string }
  | { type: "hoist"; scope: string }
  | { type: "prop"; key: string; path: string[]; found: string | null }
  | { type: "proto"; id: string }
  /** mode and sent: how a "resume" step woke the generator, and the argument if one was passed */
  | { type: "gen"; id: string; mode?: "next" | "return" | "throw"; sent?: ValueView }
  | { type: "module"; name: string }
  | { type: "gc"; ids: string[]; bytes?: number };

export interface DetailStep extends Step {
  tag: Tag;
  focus?: Focus;
  uses: NameUse[];
  scopes: ScopeView[];
  heap: HeapView[];
  frames: FrameView[];
  promises: PromiseView[];
  coros: CoroutineView[];
  modules: ModuleView[];
}

export interface DetailOptions {
  detail: true;
  /** the source is one or more "// @file name.js" sections; the first is the entry file */
  modules?: boolean;
  /** run one garbage collection when the program ends (gc() can be called from code either way) */
  gc?: boolean;
}

export function simulate(src: string, acornLib: typeof import("acorn"), opts: DetailOptions): { steps?: DetailStep[]; error?: string };
export function simulate(src: string, acornLib: typeof import("acorn")): SimResult;

export function splitFiles(src: string): { name: string; line: number; code: string }[];
