"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { DetailStep, ModuleView, ValueView } from "../runtime";
import { highlight } from "../step-lab/highlight";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { buildGraph, fileAt, importsOf, isImportCall, lookUp, phaseOf, runningModule, type Edge, type Graph } from "./graph";
import { chip, keep, note } from "./notes";
import { PRESETS } from "./presets";
import "./modules.css";

const PHASES = [
  ["Load", "every file"],
  ["Link", "imports to exports"],
  ["Run", "once, imports first"],
] as const;

function Phases({ now, failed }: { now: number; failed?: boolean }) {
  return (
    <ol className="md-phases" aria-label="Phases">
      {PHASES.map(([title, text], i) => {
        const state = now === i + 1 ? (failed ? "is-failed" : "is-now") : now > i + 1 ? "is-past" : "";
        return (
          <li key={title} className={state} aria-current={now === i + 1 ? "step" : undefined}>
            <i>{now > i + 1 ? "✓" : i + 1}</i>
            <span>
              <b>{title}</b>
              <em>{text}</em>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const LinkMark = () => (
  <svg className="md-chain" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-label="linked">
    <path d="M6 8.2a2.4 2.4 0 0 0 3.4 0l2-2A2.4 2.4 0 0 0 8 2.8l-.8.8M8 5.8a2.4 2.4 0 0 0-3.4 0l-2 2A2.4 2.4 0 0 0 6 11.2l.8-.8" />
  </svg>
);

interface Row {
  key: string;
  word: "export" | "import";
  name: string;
  from?: string;
  value: ValueView | null;
  state: "none" | "wait" | "ok" | "missing";
}

/** what a card lists: exports first (arrows arrive there), imports last (arrows leave from there) */
function rowsOf(m: ModuleView, mods: ModuleView[]): Row[] {
  const linked = !["fetching", "parsed"].includes(m.status);
  const row = (key: string, word: Row["word"], name: string, from: string | undefined, r: { value: ValueView | null; tdz: boolean } | null, all = false): Row => ({
    key,
    word,
    name,
    from,
    value: all ? { text: word === "export" ? "all" : "all exports" } : (r?.value ?? null),
    state: !linked ? "none" : all ? "ok" : !r ? "missing" : r.tdz ? "wait" : "ok",
  });
  const out = m.exports.map((e) => row("e:" + e.name, "export", e.name, e.from, e));
  for (const i of m.imports)
    for (const n of i.names) {
      const again = m.exports.some((e) => e.from === i.from && e.name === n.local);
      if (n.imported === "*" && n.local === "*") out.push(row("s:" + i.from, "export", "*", i.from, null, true));
      else if (!again) out.push(row(`i:${i.from}:${n.local}`, "import", n.local, i.from, lookUp(mods, i.from, n.imported), n.imported === "*"));
    }
  return out;
}

/** the names in `rows` whose value is not what it was one step earlier */
function changed(rows: Row[], before: Row[] | undefined) {
  const old = new Map(before?.map((r) => [r.key, r]));
  return new Set(rows.filter((r) => { const o = old.get(r.key); return !!o && o.state !== "none" && (o.value?.text !== r.value?.text || o.state !== r.state); }).map((r) => r.key));
}

const cleaned = (v: ValueView | null) => v?.text ?? "";

function FileCard({ name, m, before, mods, prevMods, shape, active, stopped, requested }: { name: string; m?: ModuleView; before?: ModuleView; mods: ModuleView[]; prevMods?: ModuleView[]; shape?: ModuleView; active: boolean; stopped: boolean; requested: boolean }) {
  const status = m?.status ?? (requested ? "requested" : "absent");
  const text = {
    absent: "",
    requested: "on its way",
    fetching: "loading",
    parsed: "loaded",
    linked: "linked",
    evaluating: m?.order ? (stopped ? "stopped" : "running") : stopped ? "never ran" : "waits for its imports",
    evaluated: "has run",
    failed: m?.order ? "failed" : m?.line ? "can’t be linked" : "not found",
  }[status];
  // before a file is loaded its rows are laid out but hidden, so nothing moves when it arrives
  const known = m && m.status !== "fetching" ? m : undefined;
  const rows = rowsOf(known ?? shape ?? { name, status: "parsed", line: 0, scope: null, dynamic: false, imports: [], exports: [] }, mods);
  const fresh = known && before && prevMods ? changed(rows, rowsOf(before, prevMods)) : new Set<string>();
  const sideEffects = importsOf(known ?? shape ?? ({ imports: [] } as unknown as ModuleView)).length;
  return (
    <section className={`md-card is-${status} ${m?.order ? "has-order" : ""} ${active ? "is-active" : ""}`} data-file={name} aria-hidden={status === "absent" || undefined} aria-label={status === "absent" ? undefined : `${name}, ${text}${m?.order ? `, ran as number ${m.order}` : ""}`}>
      <header>
        <i title={m?.order ? `Ran as number ${m.order}` : "Has not run yet"}>{m?.order ?? ""}</i>
        <b title={name}>{name}</b>
        <span>{text}</span>
      </header>
      <ul className={known ? "" : "is-hidden"}>
        {rows.map((r) => (
          <li key={r.key} className={`is-${r.state} ${fresh.has(r.key) ? "is-new" : ""}`} title={r.value ? `${r.name}: ${r.value.text}` : r.name}>
            <span className="md-word">{r.word}</span>
            <span className="md-name">{r.name}</span>
            {r.word === "export" && r.from && <span className="md-from">from {r.from}</span>}
            <span className="md-value">
              {(r.word === "import" || r.from) && (r.state === "ok" || r.state === "wait") && <LinkMark />}
              <span>{r.state === "none" ? "–" : r.state === "wait" ? "not ready" : r.state === "missing" ? "no such export" : cleaned(r.value)}</span>
            </span>
          </li>
        ))}
        {!rows.length && <li className="is-none">{known?.line === 0 ? "there is no file with this name" : sideEffects ? "imports only to run them" : "no imports or exports"}</li>}
      </ul>
    </section>
  );
}

interface Wire extends Edge {
  state: "needs" | "linked";
  hot?: "down" | "up";
}

/** arrows from each file to the files it imports, measured from the cards */
function Arrows({ box, wires, stepKey }: { box: RefObject<HTMLDivElement | null>; wires: Wire[]; stepKey: unknown }) {
  const [paths, setPaths] = useState<{ wire: Wire; line: string; head: string; label?: [number, number] }[]>([]);
  const latest = useRef(wires);
  latest.current = wires;

  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const draw = () => {
      const rect = (id: string) => {
        const el = root.querySelector<HTMLElement>(`[data-file="${CSS.escape(id)}"]`);
        return el && { l: el.offsetLeft, t: el.offsetTop, r: el.offsetLeft + el.offsetWidth, b: el.offsetTop + el.offsetHeight, x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2, h: el.offsetHeight, w: el.offsetWidth };
      };
      const all = latest.current.map((wire) => ({ wire, a: rect(wire.from), b: rect(wire.to) }));
      const right = Math.max(0, ...[...root.querySelectorAll<HTMLElement>(".md-card")].map((el) => el.offsetLeft + el.offsetWidth));
      setPaths(
        all.flatMap(({ wire, a, b }) => {
          if (!a || !b || wire.from === wire.to) return [];
          if (wire.back) {
            // a circle: around the right side, back up into the file that is waiting
            const out = Math.min(right + 34, root.clientWidth - 6),
              y1 = a.t + Math.min(a.h / 2, 40),
              y2 = b.t + Math.min(b.h / 2, 40) + 12;
            return [{ wire, line: `M${a.r},${y1} C${out + 8},${y1} ${out + 8},${y2} ${b.r + 3},${y2}`, head: `M${b.r + 9},${y2 - 5} L${b.r + 2},${y2} L${b.r + 9},${y2 + 5}`, label: undefined }];
          }
          // spread arrows along the edge of a card, in the order of the cards they lead to
          const slot = (group: typeof all, key: (g: (typeof all)[number]) => number, r: { l: number; w: number }) => {
            const g = group.filter((x) => !x.wire.back).sort((p, q) => key(p) - key(q));
            return r.l + (r.w * (g.findIndex((x) => x.wire === wire) + 1)) / (g.length + 1);
          };
          const next = (x: (typeof all)[number]) => (x.wire.via[0] ? rect(x.wire.via[0])!.x : (x.b?.x ?? 0));
          const last = (x: (typeof all)[number]) => (x.wire.via.length ? rect(x.wire.via.at(-1)!)!.x : (x.a?.x ?? 0));
          const x1 = slot(all.filter((x) => x.wire.from === wire.from), next, a),
            x2 = slot(all.filter((x) => x.wire.to === wire.to), last, b);
          let line = `M${x1},${a.b}`,
            x = x1,
            y = a.b;
          const to = (nx: number, ny: number) => {
            const k = (ny - y) / 2;
            line += ` C${x},${y + k} ${nx},${ny - k} ${nx},${ny}`;
            x = nx;
            y = ny;
          };
          for (const id of wire.via) {
            const r = rect(id);
            if (!r) continue;
            to(r.x, r.t);
            line += ` L${r.x},${r.b}`;
            y = r.b;
          }
          to(x2, b.t - 3);
          return [{ wire, line, head: `M${x2 - 5},${b.t - 9} L${x2},${b.t - 2} L${x2 + 5},${b.t - 9}`, label: wire.dynamic ? ([(x1 + x2) / 2 + 10, (a.b + b.t) / 2 + 4] as [number, number]) : undefined }];
        }),
      );
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(root);
    return () => ro.disconnect();
  }, [box, stepKey]);

  return (
    <svg className="md-arrows" aria-hidden="true">
      {paths.map(({ wire, line, head, label }) => (
        <g key={`${wire.from}>${wire.to}`} className={`is-${wire.state} ${wire.dynamic ? "is-dynamic" : ""} ${wire.hot ? "is-hot" : ""}`}>
          <path d={line} />
          <path d={head} className="md-head" />
          {wire.hot && <path d={line} className={`md-flow is-${wire.hot}`} />}
          {label && (
            <text x={label[0]} y={label[1]}>
              import()
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

/** the arrows to draw in this step, and which of them the step is about */
function wiresOf(step: DetailStep, prev: DetailStep | undefined, graph: Graph, asked: Set<string>): Wire[] {
  const mod = (n: string) => step.modules.find((m) => m.name === n);
  const focus = step.focus?.type === "module" ? step.focus.name : null;
  const loader = focus && step.modules.slice(0, step.modules.findIndex((m) => m.name === focus)).findLast((m) => importsOf(m).includes(focus))?.name;
  const running = runningModule(step);
  const again = step.tag === "module" && focus && prev?.modules.some((m) => m.name === focus && m.status !== "fetching");
  const reader = step.tag === "lookup-global" ? running : null;
  // the import that was read too early
  const early = step.tag === "error" ? /access '(.+?)' before/.exec(step.note)?.[1] : undefined;

  return graph.edges.flatMap((e): Wire[] => {
    const from = mod(e.from);
    if (!from || from.status === "fetching" || (e.dynamic && !asked.has(e.to))) return [];
    const state = e.dynamic ? (mod(e.to)?.status === "evaluated" ? "linked" : "needs") : from.status === "parsed" || (from.status === "failed" && !from.order) ? "needs" : "linked";
    let hot: Wire["hot"];
    if (step.tag === "module" && focus === e.to) {
      if (isImportCall(step)) hot = e.dynamic ? "down" : undefined;
      else if (phaseOf(step) === 3) hot = e.back ? "down" : undefined;
      else if (again) hot = fileAt(step) === e.from ? "down" : undefined;
      else if (mod(e.to)?.status === "fetching") hot = loader === e.from || e.dynamic ? "down" : undefined;
    } else if (step.tag === "link") hot = focus === e.from ? "up" : undefined;
    else if (reader === e.from && step.focus?.type === "scope") {
      const name = step.focus.name;
      if (from.imports.some((i) => i.from === e.to && i.names.some((n) => n.local === name))) hot = "up";
    } else if (early && from.status === "failed") hot = from.imports.some((i) => i.from === e.to && i.names.some((n) => n.local === early)) ? "down" : undefined;
    else if (from.status !== "parsed" && prev) {
      // a value the importer can see just changed
      const names = from.imports.filter((i) => i.from === e.to).flatMap((i) => i.names.map((n) => n.imported));
      if (names.some((n) => { const now = lookUp(step.modules, e.to, n), old = lookUp(prev.modules, e.to, n); return now && old && (now.value?.text !== old.value?.text || now.tdz !== old.tdz) && prev.modules.find((m) => m.name === e.to)?.status !== "parsed"; })) hot = "up";
    }
    return [{ ...e, state, hot }];
  });
}

function Board({ step, ctx }: { step: DetailStep | null; ctx: BoardContext }) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const graph = useMemo(() => buildGraph(ctx.steps), [ctx.steps]);
  const final = useMemo(() => new Map(ctx.steps.at(-1)?.modules.map((m) => [m.name, m])), [ctx.steps]);

  useEffect(() => {
    const view = scroller.current,
      card = view?.querySelector<HTMLElement>(".md-card.is-active");
    if (!view || !card || view.scrollHeight <= view.clientHeight + 1) return;
    if (card.offsetTop < view.scrollTop || card.offsetTop + card.offsetHeight > view.scrollTop + view.clientHeight) view.scrollTop = Math.max(0, card.offsetTop - 24);
  }, [step]);

  if (!step) return <Empty />;

  const mods = step.modules;
  const crashed = step.tag === "error" || (step.tag === "done" && ctx.prev?.tag === "error");
  const phase = phaseOf(crashed && step.tag === "done" ? ctx.prev! : step);
  const asked = new Set(ctx.steps.slice(0, ctx.index + 1).filter(isImportCall).map((s) => (s.focus as { name: string }).name));
  const focus = step.focus?.type === "module" && !isImportCall(step) ? step.focus.name : null;
  const active = focus ?? runningModule(step);
  const wires = wiresOf(step, ctx.prev, graph, asked);
  const ran = mods.filter((m) => m.order).length;

  return (
    <section className="zone md-board">
      <div className="zone-h">
        <h3>
          <i />
          Module graph
        </h3>
        <span>{ran ? `${ran} of ${mods.length} files ran` : `${mods.length} file${mods.length === 1 ? "" : "s"}, none has run`}</span>
      </div>
      <Phases now={phase} failed={crashed} />
      <div ref={scroller} className="md-graph">
        <div ref={box} className={`md-rows ${graph.edges.some((e) => e.back) ? "has-circle" : ""}`}>
          <Arrows box={box} wires={wires} stepKey={step} />
          {graph.rows.map((row, i) => (
            <div key={i} className="md-row" style={{ "--n": row.filter((n) => n[0] !== "~").length, "--s": row.filter((n) => n[0] === "~").length } as CSSProperties}>
              {row.map((name) =>
                name[0] === "~" ? (
                  <span key={name} className="md-stop" data-file={name} />
                ) : (
                  <FileCard
                    key={name}
                    name={name}
                    m={mods.find((m) => m.name === name)}
                    before={ctx.prev?.modules.find((m) => m.name === name)}
                    mods={mods}
                    prevMods={ctx.prev?.modules}
                    shape={final.get(name)}
                    active={active === name && step.tag !== "done"}
                    stopped={crashed}
                    requested={asked.has(name)}
                  />
                ),
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const SAMPLE = ["// @file main.js", "import { hi } from './hi.js';", "console.log(hi);", "", "// @file hi.js", "export const hi = 'Hello';"];

function Empty() {
  return (
    <section className="zone md-board">
      <div className="zone-h">
        <h3>
          <i />
          Module graph
        </h3>
        <span>Every file becomes a card here</span>
      </div>
      <Phases now={0} />
      <div className="md-empty">
        <p>
          <b>How to write several files in one editor</b>
          Start each file with a line <code>{"// @file name.js"}</code>. The first file is the entry, the one a page would load. Import the others by name, with <code>./</code> in front.
        </p>
        <div className="md-sample" role="img" aria-label="Example: main.js imports hi from hi.js. Both files are written in one text.">
          <div className="md-text">
            {SAMPLE.map((l, i) => (
              <div key={i} className={l.startsWith("//") ? "is-file" : ""} dangerouslySetInnerHTML={{ __html: highlight(l) || " " }} />
            ))}
          </div>
          <span className="md-becomes">→</span>
          <div className="md-mini">
            <span>main.js</span>
            <svg viewBox="0 0 12 34" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 2v28M1.5 25.5 6 31l4.5-5.5" />
            </svg>
            <span>hi.js</span>
          </div>
        </div>
      </div>
    </section>
  );
}

const Icon = () => (
  <svg viewBox="0 0 28 28" fill="none" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 10v4M14 14l-7 4.5M14 14l7 4.5" stroke="var(--color-soft)" />
    <rect x="9" y="2" width="10" height="8" rx="2" stroke="var(--k-fn)" />
    <rect x="2" y="18" width="10" height="8" rx="2" stroke="var(--k-micro)" />
    <rect x="16" y="18" width="10" height="8" rx="2" stroke="var(--k-net)" />
  </svg>
);

export default function ModulesLab() {
  return (
    <StepLab
      title={["Modules", ""]}
      icon={<Icon />}
      presets={PRESETS}
      options={{ modules: true }}
      keep={keep}
      note={note}
      chip={chip}
      intro="Files that import each other form a graph. Press Run to see it load, link and run. A line `// @file name.js` in the code starts a new file."
      legend={[
        ["var(--k-net)", "Loading"],
        ["var(--k-micro)", "Live link"],
        ["var(--k-fn)", "Code that runs now"],
        ["var(--k-timer)", "No value yet"],
      ]}
    >
      {(step, ctx) => <Board step={step} ctx={ctx} />}
    </StepLab>
  );
}
