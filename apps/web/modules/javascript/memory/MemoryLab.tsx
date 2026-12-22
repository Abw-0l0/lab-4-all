"use client";

import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { DetailStep, HeapView } from "../runtime";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { kindColor } from "../step-lab/views";
import { buildGraphs, bytes, compare, route, type Edge, type Graph, type GraphNode } from "./graph";
import { cardHeight, placeRoots, planLayout, visibleRows, wire, type Box } from "./layout";
import { PRESETS } from "./presets";
import "./memory.css";

const DROP = new Set(["start", "hoist", "prop", "prop-own", "proto", "class", "bind", "super", "lookup", "lookup-global", "end", "loop", "iter", "branch", "block-end", "internal", "line"]);

const nextTo = (step: DetailStep, all: DetailStep[], by: number) => all[all.indexOf(step) + by];

function keep(step: DetailStep, i: number, all: DetailStep[]): boolean {
  // the automatic collection at the end says nothing new when the code already ran one and nothing changed since
  if (step.phase === "done" && step.tag.startsWith("gc-")) {
    const mark = step.tag === "gc-mark" ? step : nextTo(step, all, -1);
    if (mark?.focus?.type === "gc" && !mark.focus.ids.length && all.some((s) => s.tag === "gc-mark" && s !== mark)) return false;
  }
  if (!DROP.has(step.tag)) return true;
  // a block or loop pass that ends can free its variables: that is the point here
  const before = new Set(all[i - 1]?.heap.filter((h) => h.reachable && h.kind !== "function").map((h) => h.id));
  return ["block-end", "iter", "end"].includes(step.tag) && step.heap.some((h) => !h.reachable && before.has(h.id));
}

/* ---------- narration ---------- */

const what = (h: HeapView) => (h.kind === "array" ? "array" : h.kind === "function" || h.kind === "class" ? "function" : ["map", "set", "weakmap", "weakset"].includes(h.kind) ? "collection" : "object");
const named = (h: HeapView) => (h.kind === "object" && h.text.length < 32 ? `\`${h.text}\`` : `the ${what(h)}${h.name ? ` first stored in \`${h.name}\`` : ""}`);

/** the path from a root as words: `admin`, or `listeners` → `[0]` → `state` */
const walk = (path: string[]) => {
  const p = path.filter((x) => x !== "global" && x !== "closure" && !x.startsWith("scope of "));
  if (p[0] === "call stack") p.splice(0, 2, p[1].includes("=>") ? "callback()" : p[1]);
  return p.map((x) => `\`${x}\``).join(" → ");
};

function note(step: DetailStep, prev: DetailStep | undefined): string {
  const focus = step.focus?.type === "gc" ? step.focus : null;
  const byCode = step.line > 0;
  if (step.tag === "gc-mark" && focus) {
    const n = focus.ids.length;
    const first = byCode ? "Mark: the collector starts at the roots and follows every arrow." : "The program is over, so the lab runs one last collection. It starts at the roots and follows every arrow.";
    return `${first} ${n ? (n === 1 ? "One object was" : `${n} objects were`) + " never reached." : "It reached every object."}${byCode ? " (`gc()` only exists in this simulator. In a browser the engine picks the moment.)" : ""}`;
  }
  if (step.tag === "gc-sweep" && focus) return focus.ids.length ? `Sweep: what was not reached is removed, and about ${bytes(focus.bytes ?? 0)} are free again.` : "Sweep: everything was reached, so nothing can be freed. The collector never removes something your code could still get to.";
  if (step.tag === "done") {
    const left = step.heap.filter((h) => !h.builtin && !h.isPrototype && h.kind !== "function" && h.kind !== "class" && h.reachable);
    return left.length ? `Done. ${left.length === 1 ? "One object stays" : `${left.length} objects stay`} in memory, because a root still leads there. Click ${left.length === 1 ? "it" : "one"} to see the way.` : "Done. No object is left in memory.";
  }
  if (!prev) return step.note;

  const was = new Map(prev.heap.map((h) => [h.id, h]));
  const data = step.heap.filter((h) => !h.builtin && !h.isPrototype);
  const lost = data.filter((h) => !h.reachable && was.get(h.id)?.reachable);
  const main = lost.filter((h) => h.kind !== "function");
  const vars = new Map(step.scopes.flatMap((s) => s.vars.map((v) => [`${s.id}:${v.name}`, v] as const)));
  const cut = prev.scopes.flatMap((s) => s.vars.map((v) => ({ v, now: vars.get(`${s.id}:${v.name}`) }))).find(({ v, now }) => v.value.ref && now && now.kept && now.value.ref !== v.value.ref);

  if (step.tag === "assign" && cut) {
    const target = data.find((h) => h.id === cut.v.value.ref);
    const now = cut.now!.value.ref ? "points somewhere else" : `is ${cut.now!.value.text}`;
    if (target?.reachable && target.path) return `\`${cut.v.name}\` ${now} now, but the ${what(target)} is still reachable through ${walk(target.path)}, so it has to stay.`;
    if (lost.length > 1) return `\`${cut.v.name}\` ${now} now. No root leads to these ${lost.length} objects any more. They may still point at each other, but that does not count.`;
    if (target) return `\`${cut.v.name}\` ${now} now, and no other arrow from a root leads to this ${what(target)}. It is garbage, but it takes up memory until a collection runs.`;
  }
  if (step.tag === "assign" && !lost.length) {
    const arrow = data.find((h) => was.has(h.id) && h.entries.some((e) => (e.keyRef ?? e.value.ref) && !was.get(h.id)!.entries.some((x) => x.key === e.key && x.value.ref === e.value.ref && x.keyRef === e.keyRef)));
    if (arrow?.kind === "map" || arrow?.kind === "set") return `${step.note} The ${arrow.kind === "map" ? "Map" : "Set"} has its own arrow to the object now, so it keeps the object alive too.`;
    if (arrow && !arrow.kind.startsWith("weak") && / is now /.test(step.note)) return `\`${step.note.split(" is now ")[0]}\` is a new arrow. It keeps the object it points at alive, but only while the object it starts from is alive too.`;
  }
  if (step.tag === "assign" && lost.length) return `${step.note} ${lost.length === 1 ? "One object is" : `${lost.length} objects are`} cut loose: no root leads there now, so the next collection can free ${lost.length === 1 ? "it" : "them"}.`;
  if (step.tag === "declare" && !lost.length) {
    const before = new Map(prev.scopes.flatMap((s) => s.vars.map((v) => [`${s.id}:${v.name}`, v] as const)));
    for (const s of step.scopes)
      for (const v of s.vars) {
        const target = data.find((h) => h.id === v.value.ref);
        if (!target || v.kind === "function" || v.kind === "class" || before.get(`${s.id}:${v.name}`)?.value.ref === v.value.ref) continue;
        const old = was.get(target.id)?.path;
        const it = what(target);
        if (old?.[0] === "return value") return `\`${v.name}\` takes the returned ${it}, so the ${it} stays in memory.`;
        if (old && !old.includes("value in use")) return `\`${v.name}\` now points at the same ${it}. It has another arrow, and one is enough to keep it.`;
        return s.kind === "global" ? `\`${v.name}\` points at a new ${it}. A global variable is a root, so the ${it} stays in memory while this arrow exists.` : `\`${v.name}\` points at a new ${it}. A local variable is a root only while its function runs.`;
      }
  }
  if (step.tag === "call" && /timer callback from the macrotask queue/.test(step.note)) return "The time is up and the callback runs. The call stack holds it now instead of the timer. A timer lets go of its callback after it has run once.";
  if (step.tag === "call" && / is called and pushed/.test(step.note)) return `\`${step.note.split(" is called")[0]}\` is called. While it runs it is on the call stack, and everything its variables point at stays in memory.`;
  if (step.tag === "return") {
    const kept = data.filter((h) => h.reachable && h.kind !== "function" && h.path?.includes("closure") && was.get(h.id)?.path?.[0] === "call stack" && !was.get(h.id)?.path?.includes("running function") && was.get(h.id)?.path?.some((x) => x.startsWith("scope of "))).sort((a, b) => b.size - a.size)[0];
    const name = prev.frames[prev.frames.length - 1]?.label;
    if (main.length) return `The call is over, so its local variables are gone. ${main.length === 1 ? `Nothing else points at ${named(main[0])}, so it is unreachable now.` : `Nothing else points at ${main.length} of its objects, so they are unreachable now.`}`;
    if (kept && kept.path && name !== kept.path[1]) return `The call is over, but ${named(kept)} stays: a function that uses it is still alive (${walk(kept.path)}).`;
  }
  if (step.tag === "timer" && step.webapis.length > prev.webapis.length) return "The timer now holds the callback, and the callback holds every variable it uses. A waiting timer is a root, just like a global variable.";
  if (main.length) return `${step.note} ${main.length === 1 ? "One object is" : `${main.length} objects are`} unreachable now.`;
  return step.note.replace(" From this line on it can be used.", "");
}

const CHIPS: Record<string, [string, string]> = {
  declare: ["New value", "timer"],
  assign: ["Assignment", "timer"],
  call: ["Function call", "fn"],
  return: ["Function returns", "fn"],
  log: ["Console", "global"],
  timer: ["Timer", "timer"],
  "gc-mark": ["Collector: mark", "native"],
  "gc-sweep": ["Collector: sweep", "native"],
  error: ["Error", "async"],
  throw: ["Error", "async"],
  catch: ["Error caught", "async"],
  new: ["New object", "timer"],
  promise: ["Promise", "micro"],
  settle: ["Promise settled", "micro"],
  queue: ["Callback queued", "micro"],
  await: ["Paused", "micro"],
  resume: ["Resumed", "micro"],
  yield: ["Paused", "micro"],
  "block-end": ["Block ends", "fn"],
  iter: ["Next loop pass", "fn"],
  done: ["Done", "global"],
};

/* ---------- memory in use ---------- */

function Meter({ graphs, index }: { graphs: Graph[]; index: number }) {
  const g = graphs[index];
  const max = Math.max(1, ...graphs.map((x) => x.used));
  const n = Math.max(1, graphs.length);
  const area = (of: (x: Graph) => number) => {
    let d = "M0,20";
    for (let i = 0; i <= index && graphs[i]; i++) d += ` V${(20 - (of(graphs[i]) / max) * 18).toFixed(2)} H${(((i + 1) / n) * 100).toFixed(2)}`;
    return d + " V20 Z";
  };
  return (
    <section className="zone mm-meter" aria-label="Memory in use">
      <div className="mm-meter-text">
        <h3>Memory in use</h3>
        <p>
          <b>{!g ? "nothing yet" : g.used ? `about ${bytes(g.used)}` : "0 bytes"}</b>
          <span className={g?.garbage ? "is-garbage" : ""}>{g?.garbage ? `${bytes(g.garbage)} of it unreachable` : g?.used ? "all of it reachable" : g ? "no objects" : "sizes are rough estimates"}</span>
        </p>
      </div>
      <svg viewBox="0 0 100 20" preserveAspectRatio="none" role="img" aria-label={g ? `Memory over time. Now about ${bytes(g.used)}, highest about ${bytes(max)}.` : "Memory over time"}>
        <defs>
          <pattern id="mm-hatch" width="1.1" height="4" patternUnits="userSpaceOnUse">
            <rect width="0.55" height="4" fill="#8a8a8a" />
          </pattern>
        </defs>
        {g && (
          <>
            <path className="mm-area-garbage" d={area((x) => x.used)} />
            <path className="mm-area-live" d={area((x) => x.used - x.garbage)} />
          </>
        )}
        <line x1="0" x2="100" y1="20" y2="20" />
      </svg>
    </section>
  );
}

/* ---------- the graph ---------- */

/** size of an element in its own em */
function useEmSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const em = parseFloat(getComputedStyle(el).fontSize);
      setSize({ w: Math.floor((el.clientWidth / em) * 10) / 10, h: Math.floor((el.clientHeight / em) * 10) / 10 });
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

const at = (b: Box, extra?: Record<string, string | number>) => ({ left: `${b.x}em`, top: `${b.y}em`, width: `${b.w}em`, height: `${b.h}em`, ...extra }) as CSSProperties;

function NodeCard({ node, box, maxRows, state, tag, delay, onPick }: { node: GraphNode; box: Box; maxRows: number; state: string; tag: string; delay: number; onPick: () => void }) {
  const seen = visibleRows(node, maxRows);
  return (
    <button
      type="button"
      className={`mm-node ${node.live ? "" : "is-loose"} ${state}`}
      style={at(box, { "--c": kindColor(node.kind === "scope" ? "function" : node.kind), "--delay": `${delay}ms` })}
      data-flip={node.id}
      aria-pressed={state.includes("is-picked")}
      aria-label={`${node.title} ${node.text}, ${node.live ? "reachable" : "unreachable"}. Show what keeps it alive.`}
      title={node.text}
      onClick={onPick}
    >
      <span className="mm-node-h">
        <b>{maxRows || node.kind === "function" ? node.title : node.text || node.title}</b>
        <i>{tag || (node.size && maxRows ? `~${bytes(node.size).replace(" bytes", " B")}` : "")}</i>
      </span>
      {seen.rows.map((i) => {
        const r = node.rows[i];
        return (
          <span key={i} className={`mm-row ${r.key ? "" : "is-wide"}`}>
            {r.key && <span className="mm-key">{r.key}</span>}
            {r.ref ? <span className={`mm-dot ${r.weak ? "is-weak" : ""}`} /> : <span className={`mm-val ${!r.key && r.text === "empty" ? "is-idle" : ""}`}>{r.text}</span>}
          </span>
        );
      })}
      {seen.more > 0 && (
        <span className="mm-row">
          <span className="mm-val">+{seen.more} more</span>
        </span>
      )}
    </button>
  );
}

/** the answer to "why is this still in memory?", spelled out */
function Why({ graph, id, picked, frames }: { graph: Graph | undefined; id: string | undefined; picked: boolean; frames: Map<string, string> }) {
  const node = graph?.nodes.find((n) => n.id === id);
  if (!graph || !node)
    return (
      <footer className="mm-why" aria-live="polite">
        <p>Click an object to see which arrows keep it in memory.</p>
      </footer>
    );
  if (!node.live)
    return (
      <footer className="mm-why" aria-live="polite">
        <p>
          <b>Why is this {node.title} still in memory?</b> Only because the collector has not run yet. No root leads to it.
        </p>
      </footer>
    );
  const path = route(graph, node.id);
  const title = (x: string) => graph.nodes.find((n) => n.id === x)?.title ?? "";
  return (
    <footer className="mm-why" aria-live="polite">
      <p>
        <b>{picked ? `Why is this ${node.title} still in memory?` : "Why is it still in memory?"}</b>{" "}
        {path.map((e, i) => (
          <Fragment key={e.id}>
            {i === 0 && <span className="mm-stop is-root">{frames.get(e.from) ? `${e.label} in ${frames.get(e.from)}` : e.label}</span>}
            {i > 0 && <code>{e.label}</code>}
            <span className="mm-arrow" aria-label="leads to">
              →
            </span>
            <span className={`mm-stop ${i === path.length - 1 ? "is-end" : ""}`}>{title(e.to)}</span>{" "}
          </Fragment>
        ))}
      </p>
    </footer>
  );
}

function Empty() {
  return (
    <div className="mm-empty">
      <div>
        <b>Roots</b>
        <span>Global variables, functions on the call stack, waiting timers. Everything alive starts here.</span>
      </div>
      <div>
        <b>Objects</b>
        <span>An object stays in memory while some path of arrows leads to it from a root.</span>
      </div>
      <div>
        <b>Unreachable</b>
        <span>When the last path is cut, an object falls down here. It still uses memory until the garbage collector removes it.</span>
      </div>
    </div>
  );
}

const NONE: Graph[] = [];

function Board({ step, ctx }: { step: DetailStep | null; ctx: BoardContext }) {
  const wrap = useRef<HTMLDivElement>(null);
  const size = useEmSize(wrap);
  const [pick, setPick] = useState<string | null>(null);
  const graphs = useMemo(() => (ctx.steps.length ? buildGraphs(ctx.steps) : NONE), [ctx.steps]);
  const plan = useMemo(() => (size && graphs.length ? planLayout(graphs, size.w, size.h) : null), [graphs, size]);
  const g = step ? graphs[ctx.index] : undefined,
    old = step ? graphs[ctx.index - 1] : undefined;

  let picture = null,
    subject: string | undefined;
  const frames = new Map<string, string>();
  if (step && g && plan) {
    const change = compare(old, g);
    const mark = step.tag === "gc-mark",
      sweep = step.tag === "gc-sweep";
    const swept = sweep && old ? old.nodes.filter((n) => !g.nodes.some((x) => x.id === n.id)) : [];
    for (const f of g.frames) for (const r of f.rows) frames.set(r.id, f.title);

    const chosen = g.nodes.find((n) => n.id === pick);
    // unasked, answer it on the steps where people wonder: an arrow went away but the object stays, or a collection frees nothing
    subject = chosen?.id ?? change.survived[0] ?? (sweep && !swept.length ? [...g.nodes].filter((n) => n.live).sort((a, b) => b.size - a.size)[0]?.id : undefined);
    const path = subject ? route(g, subject) : [];
    const lit = new Set(path.flatMap((e) => [e.id, e.to]));
    const from = path[0]?.from;

    const roots = placeRoots(g, plan.roots, plan.vertical);
    const boxOf = (id: string) => {
      const n = g.nodes.find((x) => x.id === id);
      if (!n) return roots.boxes.find((b) => b.id === id)?.box;
      const spot = (n.live ? plan.live : plan.loose).get(id);
      return spot && { ...spot, h: cardHeight(n.rows.length, plan.maxRows) };
    };
    const depthOf = (id: string) => g.nodes.find((n) => n.id === id)?.depth ?? 0;
    const edges = g.edges.flatMap((e: Edge) => {
      const w = wire(e, g, plan, roots.rows, boxOf);
      return w ? [{ e, d: w.d }] : [];
    });
    const rowState = (id: string) => `${change.cut.has(id) ? "is-cut" : ""} ${id === from ? "is-lit" : ""}`;

    picture = (
      <div className={`mm-canvas ${plan.vertical ? "is-vertical" : ""} ${mark ? "is-marking" : ""}`} style={{ fontSize: `${plan.zoom}em`, width: `${plan.w}em`, height: `${plan.h}em` }}>
        <div className="mm-loose-area" style={at(plan.looseArea)}>
          <h3>Unreachable</h3>
          <p>{sweep && swept.length ? `Swept: about ${bytes(swept.reduce((t, n) => t + n.size, 0))} free again` : g.nodes.some((n) => !n.live) ? mark ? "no mark: the collector never got here" : "still using memory until the collector runs" : "nothing here: a root leads to every object"}</p>
        </div>
        {roots.boxes.map((b) => (
          <div key={b.id} className={`mm-root is-${b.kind}`} style={at(b.box)} data-flip={b.id}>
            {b.title && <b title={b.title}>{b.title}</b>}
          </div>
        ))}

        <svg className="mm-wires" viewBox={`0 0 ${plan.w} ${plan.h}`} style={{ width: `${plan.w}em`, height: `${plan.h}em` }} aria-hidden="true">
          <defs>
            <marker id="mm-tip" viewBox="0 0 8 8" refX="5.5" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto">
              <path d="M1.2 1.2 6 4 1.2 6.8" fill="none" stroke="context-stroke" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </marker>
          </defs>
          {edges.map(({ e, d }) => (
            <path key={`${e.id}|${d}`} d={d} className={`${e.weak ? "is-weak" : ""} ${e.live ? "" : "is-dead"} ${lit.has(e.id) ? "is-lit" : change.added.has(e.id) ? "is-new" : ""}`} style={{ "--delay": `${Math.max(0, depthOf(e.to) - 1) * 260}ms` } as CSSProperties} markerEnd="url(#mm-tip)" />
          ))}
          {[...change.cut.keys()].map((id) => {
            const r = roots.rows.get(id);
            if (!r || g.edges.some((e) => e.from === id)) return null;
            const [x, y] = plan.vertical ? [r.x + r.w / 2, r.y + r.h + 1.2] : [r.x + r.w + 1.5, r.y + r.h / 2];
            return (
              <g key={id} className="mm-cut">
                <path d={plan.vertical ? `M${x},${r.y + r.h} V${y}` : `M${r.x + r.w},${y} H${x}`} />
                <path d={`M${x - 0.35},${y - 0.35} l.7,.7 m0,-.7 l-.7,.7`} />
              </g>
            );
          })}
        </svg>

        <div className="mm-head" style={at({ ...plan.heap, h: 1.55 })}>
          <h3>
            Objects <span>alive while a root leads here</span>
          </h3>
        </div>
        {roots.heads.map((h) => (
          <div key={h.id} className="mm-head" style={at(h.box)}>
            <h3>
              {h.text}
              {h.id === "stack" && roots.hidden > 0 && <span> +{roots.hidden} below</span>}
            </h3>
            {h.empty && <p>{h.empty}</p>}
          </div>
        ))}

        {[...g.globals, ...g.frames.flatMap((f) => f.rows), ...g.waiting].map((r) => {
          const box = roots.rows.get(r.id);
          return (
            box && (
              <div key={r.id} className={`mm-row mm-root-row ${rowState(r.id)}`} style={at(box)}>
                <span className="mm-key">{r.key}</span>
                {r.text && (!r.refs.length || r.id.startsWith("r:t")) && <span className={`mm-val ${r.idle ? "is-idle" : ""}`}>{r.text}</span>}
                {r.refs.length > 0 && <span className="mm-dot" />}
              </div>
            )
          );
        })}

        {g.nodes.map((n) => {
          const box = boxOf(n.id);
          if (!box) return null;
          const state = [mark && n.live ? "is-marked" : "", lit.has(n.id) ? "is-lit" : "", n.id === chosen?.id ? "is-picked" : "", old && !old.nodes.some((x) => x.id === n.id) ? "is-new" : ""].join(" ");
          return <NodeCard key={n.id} node={n} box={box} maxRows={plan.maxRows} state={state} tag={mark && n.live ? "✓" : ""} delay={(n.depth || 1) * 260 - 130} onPick={() => setPick(n.id === chosen?.id ? null : n.id)} />;
        })}
        {swept.map((n) => {
          const box = plan.loose.get(n.id);
          return (
            box && (
              <div key={n.id} className="mm-node is-swept" style={at(box)} aria-hidden="true">
                <span className="mm-node-h">
                  <b>{n.title}</b>
                </span>
              </div>
            )
          );
        })}
      </div>
    );
  }

  return (
    <>
      <Meter graphs={step ? graphs : NONE} index={ctx.index} />
      <section className="zone mm-graph" aria-label="Memory as a graph: roots, objects and the references between them">
        <div ref={wrap} className="mm-wrap">
          {picture ?? <Empty />}
        </div>
        <Why graph={g} id={subject} picked={!!pick && subject === pick} frames={frames} />
      </section>
    </>
  );
}

function Icon() {
  return (
    <svg viewBox="0 0 28 28" aria-hidden="true">
      <path d="M8 9l11-3M8 11l10 9" stroke="#6a6a6a" strokeWidth="2" />
      <circle cx="6" cy="10" r="4" fill="var(--k-global)" />
      <circle cx="21" cy="6" r="4" fill="var(--k-timer)" />
      <circle cx="20" cy="21" r="4" fill="none" stroke="var(--k-native)" strokeWidth="2.2" strokeDasharray="3.2 2.2" />
    </svg>
  );
}

const LEGEND: [string, string][] = [
  ["var(--k-global)", "Global variable (root)"],
  ["var(--k-fn)", "Function, running call"],
  ["var(--k-timer)", "Object, array, timer"],
  ["var(--k-net)", "Map, Set, WeakMap"],
  ["var(--k-micro)", "Promise, generator"],
  ["var(--k-native)", "Marked by the collector ✓"],
  ["#ffffff", "Path that keeps it alive"],
  ["var(--err)", "Reference just removed ✕"],
  ["repeating-linear-gradient(90deg, #8a8a8a 0 2px, transparent 2px 4px)", "Unreachable; dashed arrow: weak"],
];

export default function MemoryLab() {
  return (
    <StepLab
      title={["Memory", "& GC"]}
      icon={<Icon />}
      presets={PRESETS}
      options={{ gc: true }}
      keep={keep}
      note={note}
      chip={(s) => CHIPS[s.tag] ?? ["Running", "fn"]}
      intro="Press Run and follow the arrows. An object stays in memory while a root can reach it. `gc()` runs the garbage collector (GC); browsers don’t have it, they collect when they want."
      legend={LEGEND}
    >
      {(step, ctx) => <Board step={step} ctx={ctx} />}
    </StepLab>
  );
}
