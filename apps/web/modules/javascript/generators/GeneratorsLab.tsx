"use client";

import * as acorn from "acorn";
import { useEffect, useMemo, useRef } from "react";
import type { DetailStep, VarView } from "../runtime";
import { highlight } from "../step-lab/highlight";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { chip, keep, note } from "./notes";
import { PRESETS } from "./presets";
import { momentOf, type Moment, type Side } from "./trace";
import "./generators.css";

type Range = [first: number, last: number];

interface Outline {
  /** every function, outer ones first */
  functions: Range[];
  /** yield expressions that fit on one line */
  yields: { line: number; from: number; to: number }[];
}

function outline(code: string): Outline {
  const out: Outline = { functions: [], yields: [] };
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const node = n as acorn.Node & Record<string, unknown>;
    if (typeof node.type === "string" && /Function/.test(node.type)) out.functions.push([node.loc!.start.line, node.loc!.end.line]);
    if (node.type === "YieldExpression" && node.loc!.start.line === node.loc!.end.line) out.yields.push({ line: node.loc!.start.line, from: node.loc!.start.column, to: node.loc!.end.column });
    for (const k in node) if (k !== "loc") walk(node[k]);
  };
  try {
    walk(acorn.parse(code, { ecmaVersion: 2022, locations: true }));
  } catch {
    /* the shell already shows syntax errors */
  }
  return out;
}

const PlayMark = () => (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <path d="M3 1.5v9L10 6z" fill="currentColor" />
  </svg>
);
const PauseMark = () => (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <path d="M2.5 1.5h2.6v9H2.5zM6.9 1.5h2.6v9H6.9z" fill="currentColor" />
  </svg>
);

const Src = ({ text, className }: { text: string; className?: string }) => <span className={className} dangerouslySetInnerHTML={{ __html: highlight(text) }} />;

/**
 * A few source lines with a marker where the code stands, cut around the marker when there are too many.
 * `sent` draws the value that replaces a yield expression on that line.
 */
function Code({ source, lines, at, mark, max, sent }: { source: string[]; lines: number[]; at: number; mark: "run" | "pause" | "wait"; max: number; sent?: { from: number; to: number; text: string } }) {
  const shown = lines.filter((n) => source[n - 1]?.trim());
  const here = Math.max(0, shown.indexOf(at));
  const from = shown.length <= max ? 0 : Math.min(Math.max(0, here - Math.floor(max / 2)), shown.length - max);
  const view = shown.slice(from, from + max);
  const indent = Math.min(...view.map((n) => source[n - 1].search(/\S/)), 99);
  return (
    <div className={`gn-code is-${mark}`}>
      {view.map((n) => (
        <div key={n} className={`gn-ln ${n === at ? "is-at" : ""} ${source[n - 1].length > 52 ? "is-long" : ""}`}>
          <span className="gn-mark">{n === at ? mark === "pause" ? <PauseMark /> : <PlayMark /> : n}</span>
          {n === at && sent ? (
            <span className="gn-src">
              <Src text={source[n - 1].slice(indent, sent.from)} />
              <span className="gn-sent">{sent.text}</span>
              <Src text={source[n - 1].slice(sent.to)} />
            </span>
          ) : (
            <Src className="gn-src" text={source[n - 1].slice(indent)} />
          )}
        </div>
      ))}
    </div>
  );
}

function Vars({ side, before }: { side: Side; before?: Side }) {
  const old = new Map(before?.vars.map((v) => [v.name, v]));
  const label = <h4>{side.kind === "generator" ? "Its variables, kept while it is paused" : "Variables it can reach"}</h4>;
  const text = (v: VarView) => (v.tdz ? "not set yet" : v.value.text.replace(/^(\S+) \{<\w+>\}$/, "$1()"));
  const none = side.state === "done" ? (side.kind === "generator" ? "Gone, it has finished" : "No more values") : side.vars.length ? "" : side.state === "ready" ? "None yet, no line has run" : "No variables of its own";
  return (
    <div className="gn-keep">
      {label}
      {none ? (
        <p className="gn-vars gn-none">{none}</p>
      ) : (
        <ul className="gn-vars">
          {side.vars.map((v) => {
            const o = old.get(v.name);
            return (
              <li key={v.name} className={`${o && text(o) !== text(v) ? "is-new" : ""} ${v.tdz ? "is-tdz" : ""}`} title={`${v.name}: ${v.value.text}`}>
                <span>{v.name}</span>
                <b>{text(v)}</b>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** the two rails between a caller and what it calls: next() goes in, { value, done } comes out */
function Wire({ side, event, stepIndex }: { side?: Side; event?: "in" | "out" | null; stepIndex: number }) {
  const { asked, answer } = side ?? {};
  const wasted = asked?.first && asked.sent !== undefined;
  return (
    <div className="gn-wire">
      <div className={`gn-rail in ${event === "in" ? "is-on" : ""}`}>
        {(asked || !side) && (
          <span key={event === "in" ? stepIndex : "in"} className="gn-pill">
            <b>
              {asked?.mode ?? "next"}({asked?.sent !== undefined && <span className={wasted ? "is-wasted" : ""}>{asked.sent}</span>})
            </b>
          </span>
        )}
      </div>
      <div className={`gn-rail out ${event === "out" ? "is-on" : ""}`}>
        {(answer || !side) && (
          <span key={event === "out" ? stepIndex : "out"} className={`gn-pill ${answer?.done ? "is-done" : ""}`} title={answer?.value}>
            <b>{answer?.value ?? "value"}</b>
            <span>{side ? `done: ${answer?.done}` : "done"}</span>
          </span>
        )}
      </div>
    </div>
  );
}

const stateText = (s: Side, sides: Side[], parents: Moment["parents"]) =>
  s.state === "ready"
    ? "not started"
    : s.state === "running"
      ? "has control"
      : s.state === "paused"
        ? `paused at line ${s.line}`
        : s.state === "waiting"
          ? `waits for ${sides.find((x) => parents.get(x.id) === s.id && (x.state === "running" || x.state === "waiting"))?.label ?? "an answer"}`
          : s.state === "idle"
            ? "between calls"
            : "finished";

/** callers above the generators they call; finished helpers step aside when it gets crowded */
function arrange(m: Moment) {
  const out: Side[] = [];
  const add = (parent: string | null) => {
    for (const s of m.sides) {
      if ((m.parents.get(s.id) ?? null) !== parent || out.includes(s)) continue;
      out.push(s);
      add(s.id);
    }
  };
  add(null);
  for (const s of m.sides) if (!out.includes(s)) out.push(s);
  const crowded = out.length > 2;
  const newest = m.sides.at(-1)?.id;
  const live = out.filter((s) => s.state !== "done" || s.id === m.event?.id || (!crowded && s.kind === "generator") || s.id === newest);
  return live.slice(0, 12);
}

function Board({ step, ctx }: { step: DetailStep | null; ctx: BoardContext }) {
  const source = useMemo(() => ctx.code.split("\n"), [ctx.code]);
  const { functions: ranges, yields } = useMemo(() => outline(ctx.code), [ctx.code]);
  const got = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const m = momentOf(step) ?? momentOf(ctx.prev);
  const before = momentOf(ctx.prev);
  const received = m?.received.length ?? 0;

  useEffect(() => {
    got.current?.scrollTo({ top: got.current.scrollHeight });
  }, [received]);
  // when many generators are alive, keep the one that is running in view
  useEffect(() => {
    const box = list.current,
      card = box?.querySelector<HTMLElement>(".gn-card.is-running");
    if (!box || !card || box.scrollHeight <= box.clientHeight + 1) return;
    const top = card.offsetTop - box.offsetTop;
    if (top < box.scrollTop + 40 || top + card.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, top - 50);
  }, [step]);

  if (!m)
    return (
      <div className="gn-board is-empty">
        <section className="zone gn-caller">
          <div className="zone-h">
            <h3>
              <i />
              Caller
            </h3>
            <span>your code</span>
          </div>
          <p className="gn-hint">The code that wants values. It calls next(), or a for...of loop does that for it.</p>
          <p className="gn-hint">Every value it gets back is collected here.</p>
        </section>
        <div className="gn-sides">
          <div className="gn-row">
            <Wire stepIndex={-1} />
            <section className="gn-card is-ready">
              <header>
                <b>function*</b>
                <span>the generator</span>
              </header>
              <p className="gn-hint">Runs only when next() is called.</p>
              <p className="gn-hint">At each yield it hands a value out and freezes on that line. Its variables are kept until next() wakes it again.</p>
            </section>
          </div>
        </div>
      </div>
    );

  const sides = arrange(m);
  const inFn = m.caller.inFunction ? ranges.filter(([a, b]) => a <= m.caller.line && m.caller.line <= b).at(-1) : undefined;
  const callerLines = source.map((_, i) => i + 1).filter((n) => (inFn ? n >= inFn[0] && n <= inFn[1] : !/^\s*\/\//.test(source[n - 1]) && !ranges.some(([a, b]) => b > a && n >= a && n <= b)));
  const twin = (s: Side) => m.sides.some((x) => x !== s && x.label === s.label);
  const title = (s: Side | undefined) => (s && twin(s) && s.name ? s.name : (s?.label ?? ""));
  const sources = new Set(m.received.map((r) => title(m.sides.find((s) => s.id === r.from)))).size;
  const max = sides.length > 2 ? 5 : sides.length > 1 ? 7 : 11;

  return (
    <div className="gn-board">
      <section className={`zone gn-caller ${m.caller.state === "running" ? "changed" : ""}`} aria-label="Caller">
        <div className="zone-h">
          <h3>
            <i />
            Caller
          </h3>
          <span>{m.caller.state === "running" ? "has control" : m.caller.state === "waiting" ? "waits for the answer" : "finished"}</span>
        </div>
        {m.caller.inFunction && <p className="gn-who">{m.caller.label}</p>}
        <Code source={source} lines={callerLines} at={m.caller.state === "finished" ? 0 : m.caller.line} mark={m.caller.state === "running" ? "run" : "wait"} max={10} />
        <div className="gn-got">
          <h4>Got back so far</h4>
          <div ref={got} className="gn-strip">
            {m.received.length ? (
              m.received.map((r, i) => (
                <span key={r.id} data-flip={r.id} className={`gn-val ${r.done ? "is-done" : ""} ${m.event?.dir === "out" && i === received - 1 && !before?.received.includes(r) ? "is-new" : ""}`} title={r.value}>
                  {(!r.done || r.value !== "undefined") && <b>{r.value}</b>}
                  {r.done && <span>done</span>}
                  {sources > 1 && <small>{title(m.sides.find((s) => s.id === r.from))}</small>}
                </span>
              ))
            ) : (
              <span className="gn-none">Nothing yet</span>
            )}
          </div>
        </div>
      </section>

      <div ref={list} className="gn-sides">
        {!sides.length && <p className="gn-none is-big">{step?.tag === "done" ? "This program made no generator. Write a function* and call it." : "No generator yet. Calling a function* creates one."}</p>}
        {sides.map((s) => {
          const isChild = !!m.parents.get(s.id) && sides.some((x) => x.id === m.parents.get(s.id));
          const event = m.event?.id === s.id ? m.event.dir : null;
          const range = ranges.find(([a]) => a === s.start) ?? [s.start, s.start];
          const lines = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i).filter((n) => !/^[\s})\],;]*$/.test(source[n - 1] ?? ""));
          const spot = event === "in" && s.asked?.sent !== undefined && !s.asked.first ? yields.find((y) => y.line === s.line) : undefined;
          return (
            <div key={s.id} className={`gn-row ${isChild ? "is-child" : ""}`}>
              <Wire side={s} event={event} stepIndex={ctx.index} />
              <section className={`gn-card is-${s.state}`} data-flip={s.id} aria-label={`${s.label}, ${stateText(s, sides, m.parents)}`}>
                <header>
                  <b>
                    {s.label}
                    {twin(s) && s.name && <small> {s.name}</small>}
                  </b>
                  <span>{stateText(s, sides, m.parents)}</span>
                </header>
                <Code
                  source={source}
                  lines={lines}
                  at={s.state === "done" || s.state === "idle" ? 0 : s.line}
                  mark={s.state === "running" ? "run" : s.state === "waiting" ? "wait" : "pause"}
                  max={max}
                  sent={spot && { ...spot, text: s.asked!.sent! }}
                />
                <Vars side={s} before={before?.sides.find((x) => x.id === s.id)} />
              </section>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const Icon = () => (
  <svg viewBox="0 0 28 28" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 9h20M18 4l5 5-5 5" stroke="var(--k-fn)" />
    <path d="M25 19H5M10 14l-5 5 5 5" stroke="var(--k-net)" />
  </svg>
);

export default function GeneratorsLab() {
  return (
    <StepLab
      title={["Generators", "& iterators"]}
      icon={<Icon />}
      presets={PRESETS}
      keep={keep}
      note={note}
      chip={chip}
      intro="A generator is a function that can stop in the middle. Press Run and watch control go back and forth between the caller and the generator."
      legend={[
        ["var(--k-fn)", "Caller, next() going in"],
        ["var(--k-micro)", "Generator"],
        ["var(--k-timer)", "Line it is paused on"],
        ["var(--k-net)", "Value coming out"],
      ]}
    >
      {(step, ctx) => <Board step={step} ctx={ctx} />}
    </StepLab>
  );
}
