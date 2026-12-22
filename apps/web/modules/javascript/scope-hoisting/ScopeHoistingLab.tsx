"use client";

import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { DetailStep, NameUse, ScopeView, VarView } from "../runtime";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { kindColor } from "../step-lab/views";
import { boxes, carryUses, inOrder, lifeKey, lives, maxDepth, usesOf, type Box, type Life } from "./model";
import { PRESETS } from "./presets";
import "./scope-hoisting.css";

/** repeated calls (recursion) must not fill the board: show the newest boxes and count the rest */
const MAX_KIDS = 5;

const scopeOf = (step: DetailStep, id: string | null | undefined) => step.scopes.find((s) => s.id === id);
const current = (step: DetailStep) => step.scopes.find((s) => s.current);
const title = (s: ScopeView) => (s.kind === "function" ? `${s.label}()` : s.kind === "global" ? "Global" : s.label);
/** the same, inside a sentence */
const place = (s: ScopeView) => (s.kind === "function" ? (s.label === "anonymous" ? "the anonymous function" : `\`${s.label}()\``) : s.kind === "global" ? "the global scope" : `the ${s.label}`);
/** the same, at the start of a sentence */
const who = (s: ScopeView) => (s.kind === "function" && s.label !== "anonymous" ? place(s) : place(s).replace(/^t/, "T"));
const list = (names: string[]) => names.map((n) => `\`${n}\``).join(names.length === 2 ? " and " : ", ");
const isAre = (names: string[]) => (names.length > 1 ? "are" : "is");

/* ---------- which steps, and what to say ---------- */

function shown(step: DetailStep, i: number, all: DetailStep[]): boolean {
  switch (step.tag) {
    case "start":
    case "call":
      return all[i + 1]?.tag !== "hoist"; // opening a scope and registering its names is one thing here
    case "end":
    case "loop":
    case "internal":
    case "queue":
    case "settle":
    case "promise":
    case "prop":
    case "prop-own":
      return false;
    case "lookup":
    case "lookup-global": {
      // calling a function from another function is not worth a step of its own
      const f = step.focus;
      return f?.type !== "scope" || !["function", "class"].includes(scopeOf(step, f.found)?.vars.find((v) => v.name === f.name)?.kind ?? "");
    }
    default:
      return true;
  }
}
function keep(step: DetailStep, i: number, all: DetailStep[]) {
  const yes = shown(step, i, all);
  if (yes) carryUses(step, i, all, shown);
  return yes;
}

/** the name this step failed on, if any */
function failed(step: DetailStep): { use: NameUse; why: "locked" | "unknown" | "const" } | null {
  const threw = step.tag === "catch" || step.tag === "throw" || step.tag === "error";
  const use = usesOf(step).at(-1);
  if (!threw || !use) return null;
  if (use.tdz) return { use, why: "locked" };
  if (!use.found) return { use, why: "unknown" };
  return use.write && step.note.includes("Assignment to constant") ? { use, why: "const" } : null;
}
/** another variable with the same name further out, which the search never reaches */
const hiddenBy = (step: DetailStep, use: NameUse) => {
  for (let s = scopeOf(step, scopeOf(step, use.found)?.parent); s; s = scopeOf(step, s.parent)) if (s.vars.some((v) => v.name === use.name)) return s;
  return undefined;
};

function note(step: DetailStep, prev: DetailStep | undefined): string {
  const fail = failed(step);
  if (fail) {
    const { use, why } = fail,
      n = `\`${use.name}\``,
      out = hiddenBy(step, use),
      at = scopeOf(step, use.found);
    const then = step.tag === "catch" ? "The `catch` block takes over." : step.tag === "error" ? "Nothing catches it, so the script stops." : "";
    if (why === "locked") return `${n} is registered${at ? ` in ${place(at)}` : ""}, but its line has not run yet, so it is still locked and using it throws.${out ? ` The search never reaches the ${n} in ${place(out)}.` : ` ${then}`}`;
    if (why === "unknown") return `The search for ${n} went all the way out and no scope has it. That is a ReferenceError. ${then}`;
    return `\`const\` protects the name: ${n} can never point at another value, so this throws. ${then}`;
  }
  const uses = usesOf(step);
  switch (step.tag) {
    case "start":
      return "The script starts in the global scope. It has no names of its own.";
    case "hoist": {
      const s = step.focus?.type === "hoist" ? scopeOf(step, step.focus.scope) : undefined;
      if (!s) return step.note;
      const of = (...kinds: VarView["kind"][]) => s.vars.filter((v) => kinds.includes(v.kind)).map((v) => v.name);
      const fns = of("function"),
        vars = of("var"),
        lex = of("let", "const", "class");
      const parts = [fns.length && `${list(fns)} ${isAre(fns)} ready to call`, vars.length && `${list(vars)} ${isAre(vars)} undefined`, lex.length && `${list(lex)} ${isAre(lex)} locked (${s.kind === "global" ? "the temporal dead zone, TDZ" : "TDZ"})`].filter(Boolean);
      const lead = s.kind === "global" ? "Before line 1 runs, every name is already registered" : s.kind === "function" ? `${who(s)} opens a new scope. Before its first line runs, its names are registered` : `This ${s.label} opens a scope inside ${place(scopeOf(step, s.parent) ?? s)}. Its names are registered first`;
      return `${lead}: ${parts.join(", ")}.`;
    }
    case "call": {
      const s = current(step);
      if (!s || s.kind !== "function") return step.note;
      return `${who(s)} opens a new scope inside ${place(scopeOf(step, s.parent) ?? s)}, because that is where the function is written.`;
    }
    case "declare": {
      if (step.focus?.type !== "var") return step.note;
      const { name, scope } = step.focus,
        s = scopeOf(step, scope),
        v = s?.vars.find((x) => x.name === name);
      if (!s || !v) return step.note;
      if (v.kind !== "var") return `Line ${step.line} runs, so \`${name}\` is unlocked. Its value is ${v.value.text}.`;
      const inner = current(step);
      if (inner && inner.id !== scope && inner.kind !== "function") return `\`var\` ignores blocks. \`${name}\` is written inside the ${inner.label}, but it belongs to ${place(s)}, so the value goes there.`;
      return `\`${name}\` was undefined until now. Line ${step.line} sets it to ${v.value.text}.`;
    }
    case "assign": {
      const root = /^([\w$]+)[.[]/.exec(step.note)?.[1];
      const use = root && uses.find((u) => u.name === root);
      const v = use && scopeOf(step, use.found)?.vars.find((x) => x.name === root);
      return step.note.replace(/^([^`]+?) is now/, "`$1` is now") + (v && v.kind === "const" ? ` \`const\` allows this: \`${root}\` still points at the same object, only the inside changed.` : "");
    }
    case "lookup":
    case "lookup-global": {
      const f = step.focus;
      const s = f?.type === "scope" ? scopeOf(step, f.found) : undefined;
      const v = f?.type === "scope" ? s?.vars.find((x) => x.name === f.name) : undefined;
      const from = f?.type === "scope" ? scopeOf(step, f.path[0]) : undefined;
      return s && v && from ? `${who(from)} has no \`${v.name}\`, so the search moves outward, box by box. It finds \`${v.name}\` in ${place(s)}${v.tdz ? ", but there it is still locked" : ""}.` : step.note;
    }
    case "log": {
      const unknown = uses.find((u) => !u.found);
      if (unknown) return `${step.note} No scope has \`${unknown.name}\`. \`typeof\` is the one place where that is not an error.`;
      const twin = uses.map((u) => ({ u, out: hiddenBy(step, u) })).find((x) => x.out);
      if (twin?.out) return `${step.note} The search stops at the first \`${twin.u.name}\`, going from the inside out. The one in ${place(twin.out)} is hidden.`;
      const early = uses.find((u) => scopeOf(step, u.found)?.vars.some((v) => v.name === u.name && v.kind === "var" && v.value.text === "undefined"));
      if (early) return `${step.note} \`${early.name}\` already exists, but its line has not run, so it is undefined.`;
      return step.note;
    }
    case "catch": {
      const wrong = /TypeError: ([\w$]+) is not a function/.exec(step.note)?.[1];
      const v = step.scopes.flatMap((s) => (s.reachable ? s.vars : [])).find((x) => x.name === wrong);
      if (v?.kind === "var" && v.value.text === "undefined") return `\`${wrong}\` is a \`var\`. Only its name was registered early, not the function it will hold. Calling undefined throws a TypeError.`;
      return step.note;
    }
    case "block-end": {
      const s = prev && step.scopes.find((x) => !x.reachable && scopeOf(prev, x.id)?.reachable);
      return s?.vars.length ? `The ${s.label} ends, and ${list(s.vars.map((v) => v.name))} ${isAre(s.vars.map((v) => v.name))} gone with it.` : step.note;
    }
    case "return": {
      const s = prev && step.scopes.filter((x) => x.kind === "function" && !x.active && scopeOf(prev, x.id)?.active).at(-1);
      if (!s) return step.note;
      return s.reachable ? `${who(s)} ends. A function made inside it still uses some of its names, so its scope stays in memory.` : `${who(s)} ends, and its scope closes.${s.vars.length ? " Its names are gone." : ""}`;
    }
    case "done":
      return "The program is done. Read each bar from left to right: striped is locked, dotted is undefined, solid is ready.";
    default:
      return step.note;
  }
}

const CHIPS: Partial<Record<DetailStep["tag"], [string, string]>> = {
  start: ["Start", "global"],
  hoist: ["Names first", "timer"],
  call: ["Scope opens", "fn"],
  declare: ["Line runs", "net"],
  assign: ["Changing", "net"],
  lookup: ["Looking outward", "micro"],
  "lookup-global": ["Looking outward", "micro"],
  iter: ["Looping", "native"],
  branch: ["Checking", "native"],
  "block-end": ["Block ends", "native"],
  return: ["Scope closes", "fn"],
  log: ["Printing", "global"],
  throw: ["Error", "async"],
  catch: ["Error caught", "async"],
  error: ["Error", "async"],
  timer: ["Timer", "timer"],
  await: ["Paused", "micro"],
  yield: ["Paused", "micro"],
  resume: ["Resuming", "micro"],
  done: ["Done", "global"],
};

/* ---------- the picture ---------- */

const Lock = ({ open }: { open?: boolean }) => (
  <svg className="sh-lock" viewBox="0 0 12 14" aria-hidden="true">
    <path d={open ? "M3.2 6V4a2.8 2.8 0 0 1 5.4-1" : "M3.2 6V4a2.8 2.8 0 0 1 5.6 0v2"} />
    <rect x="1.5" y="6" width="9" height="6.8" rx="1.6" />
  </svg>
);

const pct = (n: number) => `${+(n * 100).toFixed(3)}%`;

/** a name as a line through the whole run: striped while locked, dotted while undefined, solid once ready */
function Track({ life, kind, total, index }: { life: Life | undefined; kind: VarView["kind"]; total: number; index: number }) {
  if (!life) return <span className="sh-track" />;
  const ready = life.ready < 0 ? life.end : life.ready;
  const seg = (from: number, to: number) => ({ left: pct(from / total), width: pct((to - from) / total) });
  return (
    <span className="sh-track" aria-hidden="true">
      {ready > life.start && <i className={kind === "var" ? "is-undefined" : "is-locked"} style={seg(life.start, ready)} />}
      {life.end > ready && <i className="is-ready" style={seg(ready, life.end)} />}
      <i className="is-future" style={{ left: pct((index + 0.5) / total) }} />
      <i className="is-now" style={{ left: pct((index + 0.5) / total) }} />
    </span>
  );
}

interface View {
  step: DetailStep;
  prev: DetailStep | undefined;
  index: number;
  total: number;
  life: Map<string, Life>;
  uses: NameUse[];
  fail: ReturnType<typeof failed>;
  live: Set<string>;
}

function Row({ v, scope, view, gone, i }: { v: VarView; scope: ScopeView; view: View; gone: boolean; i: number }) {
  const { step, prev, life, uses, fail } = view;
  const old = prev?.scopes.find((s) => s.id === scope.id)?.vars.find((x) => x.name === v.name);
  const line = life.get(lifeKey(scope.id, v.name));
  const here = uses.some((u) => u.name === v.name && u.found === scope.id) || (step.focus?.type === "var" && step.focus.scope === scope.id && step.focus.name === v.name);
  const bad = fail && fail.use.found === scope.id && fail.use.name === v.name;
  const opened = old?.tdz && !v.tdz;
  const waiting = v.kind === "var" && v.value.text === "undefined";
  const state = !v.kept ? "gone" : v.tdz ? "locked" : waiting ? "undefined" : "ready";
  return (
    <li className={`sh-row is-${state} ${bad ? "is-bad" : here ? "is-hit" : ""} ${opened ? "is-opened" : ""}`} style={{ "--i": i } as CSSProperties}>
      <span className="sh-kind">{v.kind}</span>
      <span className="sh-name">{v.name}</span>
      <span className="sh-val" title={v.tdz ? undefined : v.value.text}>
        {!v.kept && !gone ? (
          "dropped"
        ) : v.tdz ? (
          <>
            <Lock /> locked{line && line.line > 0 ? ` until line ${line.line}` : ""}
          </>
        ) : (
          <>
            {opened && <Lock open />}
            {v.value.text}
          </>
        )}
      </span>
      <Track life={line} kind={v.kind} total={view.total} index={view.index} />
    </li>
  );
}

function ScopeBox({ box, view }: { box: Box; view: View }) {
  const { step, uses, fail } = view;
  const s = box.scope;
  // names that were looked for in this box and are not in it
  const missing = [...new Set(uses.filter((u) => u.found !== s.id && u.path.includes(s.id)).map((u) => u.name))];
  const at = Math.max(0, ...uses.map((u) => u.path.indexOf(s.id)));
  const nowhere = missing.length > 0 && !s.parent; // the outermost box: the search ends here
  const kids = box.kids.slice(-MAX_KIDS);
  const hidden = box.kids.length - kids.length;
  const opens = step.focus?.type === "hoist" && step.focus.scope === s.id;
  const kept = !box.gone && !view.live.has(s.id);
  return (
    <section
      className={`sh-box ${s.current ? "is-current" : ""} ${opens ? "is-opening" : ""} ${box.gone ? "is-gone" : ""} ${kept ? "is-kept" : ""} ${missing.length ? "is-searched" : ""}`}
      style={{ "--c": kindColor(s.kind), "--d": box.depth, "--at": at } as CSSProperties}
      data-flip={box.depth === 1 ? s.id : undefined}
      aria-label={`${title(s)} scope`}
    >
      <header>
        <b>{title(s)}</b>
        {missing.length > 0 && (
          <em className={nowhere && fail ? "is-lost" : ""}>
            no {missing.join(", ")} {nowhere ? "anywhere" : "here"}
            {!nowhere && <i aria-hidden="true"> ↑</i>}
          </em>
        )}
        <span>{box.gone ? "closed" : kept ? "kept by a closure" : `${s.kind} scope`}</span>
      </header>
      {s.vars.length > 0 ? (
        <ul>
          {inOrder(s.vars).map((v, i) => (
            <Row key={v.name} v={v} scope={s} view={view} gone={box.gone} i={i} />
          ))}
        </ul>
      ) : (
        <p className="sh-none">no names of its own</p>
      )}
      {hidden > 0 && <p className="sh-none">+{hidden} older</p>}
      {kids.map((k) => (
        <ScopeBox key={k.scope.id} box={k} view={view} />
      ))}
    </section>
  );
}

function Board({ step, ctx }: { step: DetailStep; ctx: BoardContext }) {
  const scroller = useRef<HTMLDivElement>(null);
  const { steps, prev, index } = ctx;
  const life = useMemo(() => lives(steps), [steps]);
  const deep = useMemo(() => maxDepth(steps), [steps]);
  const roots = boxes(step, prev);
  const view: View = {
    step,
    prev,
    index,
    total: steps.length,
    life,
    uses: usesOf(step),
    fail: failed(step),
    live: new Set(step.scopes.filter((s) => s.active || s.kind === "global" || s.kind === "module").map((s) => s.id)),
  };

  // user code can grow past the board: keep the box this step is about in view
  useEffect(() => {
    const el = scroller.current;
    const target = el?.querySelector<HTMLElement>(".is-bad, .is-hit") ?? el?.querySelector<HTMLElement>(".is-current > header");
    if (!el || !target || el.scrollHeight <= el.clientHeight + 2) return;
    const a = el.getBoundingClientRect(),
      b = target.getBoundingClientRect();
    if (b.top < a.top || b.bottom > a.bottom) el.scrollBy({ top: b.top - a.top - a.height / 3, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [step]);

  return (
    <div className="sh-scroll" ref={scroller} tabIndex={0} role="group" aria-label="Scopes and their names">
      <div className="sh-tree" style={{ "--deep": deep, "--pad": `${Math.min(1.1, 4.4 / Math.max(1, deep)).toFixed(2)}em` } as CSSProperties}>
        {roots.map((b) => (
          <ScopeBox key={b.scope.id} box={b} view={view} />
        ))}
      </div>
    </div>
  );
}

function Empty() {
  const rows: [string, string, string, string][] = [
    ["function", "greet", "ready from the start", "is-ready"],
    ["var", "score", "undefined until its line runs", "is-undefined"],
    ["let", "level", "locked until its line runs", "is-locked"],
  ];
  return (
    <div className="sh-empty">
      <div className="sh-sketch">
        {rows.map(([kind, name, text, cls]) => (
          <div key={name}>
            <code>
              <span>{kind}</span> {name}
            </code>
            <span className="sh-track" aria-hidden="true">
              {cls !== "is-ready" && <i className={cls} style={{ left: 0, width: "55%" }} />}
              <i className="is-ready" style={cls === "is-ready" ? { left: 0, width: "100%" } : { left: "55%", width: "45%" }} />
            </span>
            <small>{text}</small>
          </div>
        ))}
      </div>
      <p>
        When a scope opens, <b>all its names are registered before any line runs</b>. Each scope is a box, and a box inside another one can look outward, never inward.
      </p>
    </div>
  );
}

const icon = (
  <svg viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <rect x="2" y="2" width="24" height="24" rx="6" stroke="var(--k-fn)" strokeWidth="3" />
    <rect x="8.5" y="8.5" width="11" height="11" rx="3" stroke="var(--k-native)" strokeWidth="3" />
  </svg>
);

export default function ScopeHoistingLab() {
  return (
    <StepLab
      title={["Scope", "& hoisting"]}
      icon={icon}
      presets={PRESETS}
      keep={keep}
      note={note}
      chip={(s) => CHIPS[s.tag] ?? ["Running", "fn"]}
      intro="Press Run. The first step happens before line 1: watch which names are ready, which are undefined and which are locked."
      legend={[
        ["var(--k-global)", "Global scope"],
        ["var(--k-fn)", "Function scope"],
        ["var(--k-native)", "Block scope"],
        ["var(--k-net)", "Solid: ready to use"],
        ["var(--muted)", "Dotted: undefined"],
        ["var(--k-timer)", "Striped: locked (TDZ)"],
      ]}
    >
      {(step, ctx) => (
        <section className="zone sh-board">
          <div className="zone-h">
            <h3>
              <i style={{ background: "var(--k-fn)" }} />
              Scopes inside scopes
            </h3>
            <span className="sh-key">
              <i className="is-locked" /> locked
              <i className="is-undefined" /> undefined
              <i className="is-ready" /> ready
              <em>time →</em>
            </span>
          </div>
          {step ? <Board step={step} ctx={ctx} /> : <Empty />}
        </section>
      )}
    </StepLab>
  );
}
