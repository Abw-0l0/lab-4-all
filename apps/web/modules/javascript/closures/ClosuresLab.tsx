"use client";

import { useEffect, useMemo, useRef } from "react";
import type { DetailStep, ScopeView } from "../runtime";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { Links, ScopeCard, type LinkSpec } from "../step-lab/views";
import { buildTree, holder, isFunction, searchPath, type Node, type Tree } from "./model";
import { PRESETS } from "./presets";
import "./closures.css";

const FN = "var(--k-timer)";
const CALL = "var(--k-fn)";
const INSIDE = "var(--k-native)";
/** a deep recursion must not fill the board: show the newest cards and count the rest */
const MAX_KIDS = 8;

const unnamed = (s: { label: string }) => s.label === "anonymous";
const scopeName = (s: ScopeView) => (s.kind === "function" ? `${s.label}()` : s.kind === "global" ? "Global" : s.label);
/** the same, inside a sentence */
const inScope = (step: DetailStep, s: ScopeView) => {
  if (s.kind === "function") return unnamed(s) ? "the scope of the anonymous function" : `the scope of \`${s.label}()\``;
  if (s.kind === "loop") return `the scope of loop pass ${step.scopes.filter((x) => x.kind === "loop" && x.parent === s.parent && x.line === s.line).indexOf(s) + 1}`;
  return s.kind === "global" ? "the global scope" : `the ${s.label} scope`;
};
const current = (step: DetailStep) => step.scopes.find((s) => s.current);
const scopeOf = (step: DetailStep, id: string | null | undefined) => step.scopes.find((s) => s.id === id);
/** functions that were made since the last step */
const newFunctions = (step: DetailStep, prev: DetailStep | undefined) => {
  const old = new Set(prev?.heap.map((h) => h.id));
  return prev ? step.heap.filter((h) => isFunction(h) && h.reachable && h.scope && !old.has(h.id)) : [];
};
/** the function scope that was on top of the stack before this step and is over now */
const endedCall = (step: DetailStep, prev: DetailStep | undefined) => {
  let s = prev && current(prev);
  while (s && s.kind !== "function") s = s.parent ? scopeOf(prev!, s.parent) : undefined;
  return s && scopeOf(step, s.id);
};
const list = (names: string[]) => names.map((n) => `\`${n}\``).join(names.length === 2 ? " and " : ", ");

/** `obj.x` that finds nothing, while `x` is a variable in a scope that some function keeps alive */
const hiddenVariable = (step: DetailStep) => {
  const f = step.focus;
  if (f?.type !== "prop" || f.found !== null) return undefined;
  return step.scopes.find((s) => s.reachable && s.kind === "function" && s.vars.some((v) => v.name === f.key && v.kept));
};

/* ---------- which steps, and what to say ---------- */

function keep(step: DetailStep, i: number, all: DetailStep[]) {
  switch (step.tag) {
    case "start":
      return all[i + 1]?.tag !== "hoist";
    case "hoist":
      return i < 2; // the call step already shows the new scope and its variables
    case "end":
    case "loop":
    case "internal":
    case "queue":
    case "settle":
    case "promise":
    case "prop-own":
      return false;
    case "prop":
      return !!hiddenVariable(step);
    case "lookup-global": {
      // calling a helper that happens to be global is not what this lab is about
      const name = step.focus?.type === "scope" ? step.focus.name : "";
      return !["function", "class"].includes(step.scopes[0]?.vars.find((v) => v.name === name)?.kind ?? "");
    }
    default:
      return true;
  }
}

function note(step: DetailStep, prev: DetailStep | undefined): string {
  const made = newFunctions(step, prev);
  const remember = made.length ? ` ${made.length > 1 ? "The new functions point" : "The new function points"} at ${inScope(step, scopeOf(step, made[0].scope) ?? step.scopes[0])}, where ${made.length > 1 ? "they were" : "it was"} made.` : "";
  switch (step.tag) {
    case "start":
    case "hoist": {
      const fns = step.heap.filter((h) => isFunction(h) && h.reachable);
      return `The script starts with one scope, the global one.${fns.length ? ` ${list(fns.map((f) => `${f.label}()`))} ${fns.length > 1 ? "were" : "was"} made in it, so ${fns.length > 1 ? "their arrows point" : "its arrow points"} there.` : ""}`;
    }
    case "call": {
      const s = current(step);
      if (!s || s.kind !== "function") return step.note;
      const outer = scopeOf(step, s.parent);
      const who = unnamed(s) ? "The function" : `\`${s.label}()\``;
      if (prev?.frames.length === 0 || step.frames.length === 1) return `Now the callback runs. The code around it finished earlier, but the callback still has its arrow to ${outer ? inScope(step, outer) : "its scope"}.`;
      if (!outer || outer.kind === "global") return `${who} is called. Every call opens a new scope for its own variables.`;
      return `${who} is called. Its new scope is linked to ${inScope(step, outer)}, because that is where the function was made.`;
    }
    case "return": {
      const s = endedCall(step, prev);
      if (!s) return step.note;
      const who = unnamed(s) ? "The function" : `\`${s.label}()\``;
      const died = step.scopes.find((x) => x.id !== s.id && x.kind === "function" && !x.reachable && scopeOf(prev!, x.id)?.reachable);
      if (!s.reachable && died) return `${who} is done and nothing holds it any more. With its arrow gone, ${inScope(step, died)} disappears too.`;
      if (!s.reachable) return `${who} is done. Nothing points at its scope, so the scope disappears.`;
      const by = step.heap.filter((h) => isFunction(h) && h.reachable && h.scope === s.id);
      const dropped = s.vars.filter((v) => !v.kept).map((v) => v.name);
      return `${who} is done, but its scope stays: ${by.length > 1 ? `${by.length} functions still point` : by.length ? `${by[0].path?.includes("pending timer") ? "the waiting callback" : "a function"} still points` : "something still points"} at it.${dropped.length ? ` Only ${list(dropped)} ${dropped.length > 1 ? "are" : "is"} dropped, because no inner function uses ${dropped.length > 1 ? "them" : "it"}.` : ""}`;
    }
    case "lookup":
    case "lookup-global": {
      if (step.focus?.type !== "scope") return step.note;
      const at = scopeOf(step, step.focus.found);
      const name = step.focus.name;
      const v = at?.vars.find((x) => x.name === name);
      if (!at || !v || v.tdz) return step.note;
      return `\`${v.name}\` is not in this call’s own scope, so JavaScript follows the arrows outward and finds it in ${inScope(step, at)}. Right now it is ${v.value.text}.`;
    }
    case "declare": {
      if (step.focus?.type !== "var") return step.note + remember;
      const { name, scope } = step.focus;
      const at = scopeOf(step, scope),
        v = at?.vars.find((x) => x.name === name);
      const f = step.heap.find((h) => h.id === v?.value.ref && isFunction(h) && h.scope);
      const from = f && scopeOf(step, f.scope);
      if (from && from.kind !== "global" && from.id !== scope) return `\`${name}\` now holds the function. As long as it does, the function lives, and so does ${inScope(step, from)}.`;
      return step.note.replace(" From this line on it can be used.", at && at.kind === "function" && !made.length ? " It lives in the scope of this call." : "").replace("ƒ anonymous()", "a new function") + remember;
    }
    case "prop": {
      const s = hiddenVariable(step);
      return s && step.focus?.type === "prop" ? `The object has no property called \`${step.focus.key}\`. That is a variable in ${inScope(step, s)}, and only functions made there can reach it.` : step.note;
    }
    case "timer":
      return made.length ? `\`setTimeout\` keeps the callback for later.${remember}` : step.note.replace("Nothing is ready yet, so the event loop waits", "Nothing else is left to do, so JavaScript waits");
    case "assign": {
      const id = step.focus?.type === "var" ? step.focus.scope : undefined;
      const s = scopeOf(step, id);
      const outside = s && s.kind !== "global" && !step.frames.some((f) => f.scope === s.id) && current(step)?.id !== s.id;
      return step.note.replace("ƒ anonymous()", "a new function").replace(/^([^`]+?) is now/, "`$1` is now") + (outside ? " The scope stays in memory, so the next call sees the new value." : remember);
    }
    case "done": {
      const left = step.scopes.filter((s) => s.reachable && s.kind !== "global" && s.kind !== "module");
      if (left.length) return `The program is done, and ${left.length > 1 ? `${left.length} scopes are` : `${inScope(step, left[0])} is`} still in memory. ${left.length > 1 ? "They stay" : "It stays"} as long as a function points at ${left.length > 1 ? "them" : "it"}.`;
      return step.scopes.length > 1 ? "The program is done. No function points at the inner scopes any more, so they are gone." : "The program is done.";
    }
    default:
      return step.note + remember;
  }
}

const CHIPS: Partial<Record<DetailStep["tag"], [string, string]>> = {
  start: ["Start", "global"],
  hoist: ["Start", "global"],
  declare: ["Storing", "global"],
  assign: ["Changing", "timer"],
  call: ["Calling", "fn"],
  return: ["Returning", "fn"],
  lookup: ["Looking outward", "micro"],
  "lookup-global": ["Looking outward", "micro"],
  prop: ["Not found", "async"],
  iter: ["Looping", "native"],
  branch: ["Checking", "native"],
  "block-end": ["Block ends", "native"],
  log: ["Printing", "net"],
  timer: ["Timer", "timer"],
  await: ["Paused", "micro"],
  yield: ["Paused", "micro"],
  resume: ["Resuming", "micro"],
  throw: ["Error", "async"],
  catch: ["Error caught", "async"],
  error: ["Error", "async"],
  done: ["Done", "global"],
};

/* ---------- the picture ---------- */

const isCall = (n: Node) => n.scope?.kind === "function";

function badge(n: Node) {
  if (!n.up && n.scope?.kind === "global") return "always there";
  if (n.state === "running") return "running";
  if (n.state === "paused") return "paused";
  if (n.state === "gone") return "gone";
  return n.scope?.kind === "function" ? "call over, scope kept" : "scope kept";
}

function Item({ n, step, prev, path, hotFns }: { n: Node; step: DetailStep; prev?: DetailStep; path: Node[]; hotFns: Set<string> }) {
  const search = step.focus?.type === "scope" ? step.focus : null;
  const at = path.indexOf(n); // counts functions too, so tags appear one after the other
  const found = !!search && search.found === n.id;
  // keep the newest cards, and always the ones in use
  const kids = n.kids.length <= MAX_KIDS ? n.kids : n.kids.filter((k, i) => i >= n.kids.length - MAX_KIDS || path.includes(k));
  const hidden = n.kids.length - kids.length;
  const f = step.focus;
  const v = f?.type === "var" && f.scope === n.id ? f.name : found ? search!.name : f?.type === "prop" && hiddenVariable(step)?.id === n.id ? f.key : undefined;
  return (
    <div className={`cl-node ${n.fn ? "is-fn" : ""}`}>
      {n.scope ? (
        <ScopeCard
          scope={n.scope}
          prev={prev?.scopes.find((s) => s.id === n.id)}
          title={n.scope.kind === "loop" ? `loop ${n.nth}` : `${scopeName(n.scope)}${n.nth ? `, ${n.nth}` : ""}`}
          badge={badge(n)}
          hot={found || (!search && n.scope.current && n.scope.kind !== "global")}
          gone={n.state === "gone"}
          hotVar={v}
          className={`cl-scope cl-${n.state} ${n.scope.kind === "global" ? "cl-global" : ""}`}
        >
          {at >= 0 && (
            <span className={`cl-tag ${found ? "is-found" : ""}`} style={{ animationDelay: `${(at + 1) * 0.18}s` }}>
              {found ? `${search!.name} is here` : `no ${search!.name} here`}
            </span>
          )}
        </ScopeCard>
      ) : (
        <FunctionCard n={n} hot={hotFns.has(n.id) || at >= 0} />
      )}
      {kids.length > 0 && (
        <div className="cl-kids">
          {hidden > 0 && <p className="cl-more"><span>+{hidden} older</span></p>}
          {kids.map((k) => (
            <Item key={k.id} n={k} step={step} prev={prev} path={path} hotFns={hotFns} />
          ))}
        </div>
      )}
    </div>
  );
}

function FunctionCard({ n, hot }: { n: Node; hot: boolean }) {
  const f = n.fn!;
  const by = holder(f);
  return (
    <section className={`cl-fn ${hot ? "is-hot" : ""} ${n.state === "gone" ? "is-gone" : ""}`} data-flip={f.id} aria-label={`function ${f.label}`}>
      <b>
        <i aria-hidden="true">ƒ</i> {f.label}
      </b>
      <span>
        {n.state === "gone" ? "gone" : by.code ? <>held by <code>{by.text}</code></> : n.inUse ? "running now" : by.text}
      </span>
    </section>
  );
}

function Empty() {
  return (
    <div className="cl-empty">
      <div className="cl-sketch" aria-hidden="true">
        <span className="s-scope">a scope: the variables of one call</span>
        <svg viewBox="0 0 12 40">
          <path d="M6 39V3M1.5 8 6 2.5 10.5 8" />
        </svg>
        <span className="s-fn">
          <i>ƒ</i> a function made in it
        </span>
      </div>
      <p>
        Every function keeps an arrow to the scope it was made in. <b>While the function lives, that scope lives</b>, even after its call is over. That is a closure.
      </p>
    </div>
  );
}

function Board({ step, ctx }: { step: DetailStep; ctx: BoardContext }) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const last = ctx.steps[ctx.steps.length - 1];
  const tree: Tree = useMemo(() => buildTree(step, ctx.prev, last), [step, ctx.prev, last]);

  const search = step.focus?.type === "scope" ? step.focus : null;
  const path = search ? searchPath(tree, search.path[0], search.found) : [];
  const ended = step.tag === "return" ? endedCall(step, ctx.prev) : undefined;
  const called = step.tag === "call" ? tree.nodes.get(current(step)?.id ?? "") : undefined;
  // what this step is about: new functions, the function being called, or the functions that keep a finished scope alive
  const hotFns = new Set(newFunctions(step, ctx.prev).map((f) => f.id));
  if (called?.up?.fn) hotFns.add(called.up.id);
  if (ended?.reachable) tree.nodes.get(ended.id)?.keepers.forEach((f) => hotFns.add(f.id));

  const links: LinkSpec[] = [];
  for (const n of tree.nodes.values())
    if (n.up) links.push({ from: n.id, to: n.up.id, axis: "v", color: n.state === "gone" ? "#333" : n.fn ? FN : isCall(n) ? CALL : INSIDE, dashed: isCall(n), hot: path.length ? path.includes(n) && path.includes(n.up) : n.fn ? hotFns.has(n.id) : n === called });

  // user code can grow past the board: keep the card this step is about in view
  useEffect(() => {
    const view = scroller.current,
      el = view?.querySelector<HTMLElement>(".cl-tag.is-found, .sv-card.is-hot, .cl-fn.is-hot");
    if (!view || !el || view.scrollHeight <= view.clientHeight + 2) return;
    const a = view.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    if (b.top < a.top || b.bottom > a.bottom) view.scrollBy({ top: b.top - a.top - a.height / 3, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [step]);

  return (
    <div className="cl-scroll" ref={scroller} tabIndex={0} role="group" aria-label="Scopes and functions in memory">
      <div className="cl-tree" ref={box}>
        <Links box={box} links={links} stepKey={step} />
        {tree.roots.map((n) => (
          <Item key={n.id} n={n} step={step} prev={ctx.prev} path={path} hotFns={hotFns} />
        ))}
      </div>
    </div>
  );
}

function Key({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <>
      <svg viewBox="0 0 24 8" style={{ color }} aria-hidden="true">
        <path d="M1 4h20" strokeDasharray={dashed ? "4 3" : undefined} />
        <path d="M17.5 1 21 4l-3.5 3" />
      </svg>
      {label}
    </>
  );
}

const icon = (
  <svg viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="23" height="14" rx="4.5" stroke="var(--k-fn)" strokeWidth="3" />
    <path d="M14 21.5v-9M10.3 15.6 14 11.8l3.7 3.8" stroke="var(--k-timer)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="14" cy="24.2" r="2.8" fill="var(--k-timer)" />
  </svg>
);

export default function ClosuresLab() {
  return (
    <StepLab
      title={["Closures", "in memory"]}
      icon={icon}
      presets={PRESETS}
      keep={keep}
      note={note}
      chip={(s) => CHIPS[s.tag] ?? ["Running", "fn"]}
      intro="Press Run and watch what happens to a scope when its call is over. Does it disappear, or does a function hold on to it?"
      legend={[
        ["var(--k-global)", "Global scope"],
        ["var(--k-fn)", "Scope of a call"],
        ["var(--k-native)", "Scope of a block or loop"],
        ["var(--k-timer)", "Function and its arrow"],
      ]}
    >
      {(step, ctx) => (
        <section className="zone cl-board">
          <div className="zone-h">
            <h3>
              <i style={{ background: "var(--k-timer)" }} />
              Functions and the scopes they remember
            </h3>
            <span className="cl-key">
              <Key color={FN} label="was made in" />
              <Key color={CALL} label="is a call of" dashed />
              {step?.scopes.some((s) => s.reachable && (s.kind === "loop" || s.kind === "block")) && <Key color={INSIDE} label="is inside" />}
            </span>
          </div>
          {step ? <Board step={step} ctx={ctx} /> : <Empty />}
        </section>
      )}
    </StepLab>
  );
}
