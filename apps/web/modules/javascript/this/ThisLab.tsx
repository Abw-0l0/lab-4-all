"use client";

import { useMemo, useRef, type CSSProperties } from "react";
import type { DetailStep } from "../runtime";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { HeapCard, Links } from "../step-lab/views";
import { callText, chip, keep, MAX_OBJECTS, note, ruleColor, ruleOf, RULES, targets, thisName, thisRead, topFrame, windowWrite } from "./model";
import { find, nameOf } from "./names";
import { PRESETS } from "./presets";
import "./this.css";

/** properties shown per object, by how many objects share the column, so it never has to scroll */
const ROWS = [5, 5, 5, 2, 1];
const MAX_FRAMES = 4;

const css = (color: string) => ({ "--c": color }) as CSSProperties;

function Icon() {
  return (
    <svg viewBox="0 0 28 28" aria-hidden="true">
      <circle cx="6" cy="14" r="4" fill="var(--k-timer)" />
      <path d="M12 14h9M17.5 9.5 22 14l-4.5 4.5" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M26 5v18" stroke="var(--k-micro)" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** the marker that travels from object to object */
const Flag = () => (
  <span className="tl-flag" data-flip="tl-this">
    this
  </span>
);

function Call({ step }: { step: DetailStep | null }) {
  const frame = topFrame(step);
  const rule = ruleOf(frame);
  const parts = step && frame?.this && rule ? callText(step, frame) : null;
  const frames = step ? [...step.frames].reverse() : [];
  return (
    <section className="zone tl-call" style={css(ruleColor(rule))}>
      <div className="zone-h">
        <h2>The call</h2>
        <span>{frame?.this?.callLine && rule ? `written on line ${frame.this.callLine}` : "how the function was called"}</span>
      </div>
      <div className="tl-callbody">
        {parts ? (
          <p className="tl-expr" key={frame!.id}>
            <span>{parts.before}</span>
            <span className={`tl-hot ${parts.hot ? "" : "is-slot"}`}>
              {parts.hot || " "}
              <small>{parts.caption}</small>
            </span>
            <span>{parts.after}</span>
          </p>
        ) : (
          <p className="tl-idle">
            {!step ? "Each function call shows up here, with the part that decides this marked." : frame ? "No function is running right now. This is top-level code." : "Nothing is running any more."}
          </p>
        )}
        <ol className="tl-stack" aria-label="Call stack, newest first">
          {frames.slice(0, MAX_FRAMES).map((f, i) => (
            <li key={f.id} className={i ? "" : "is-top"} style={css(ruleColor(ruleOf(f)))}>
              <b>{f.label}</b>
              <span>
                this = <em>{thisName(step!, f) || "none"}</em>
              </span>
            </li>
          ))}
          {frames.length > MAX_FRAMES && <li className="tl-more">and {frames.length - MAX_FRAMES} more below</li>}
          {!frames.length && <li className="tl-more">{step ? "The call stack is empty." : "The call stack: every call has its own this."}</li>}
        </ol>
      </div>
    </section>
  );
}

function Board({ step, ctx }: { step: DetailStep | null; ctx: BoardContext }) {
  const box = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => targets(ctx.steps), [ctx.steps]);
  const frame = topFrame(step);
  const rule = ruleOf(frame);
  const color = ruleColor(rule);
  const value = frame?.this?.value;
  // undefined, null, a primitive passed to call(), or "not ready" before super() returns
  const plain = value && !value.ref ? value.text : null;
  const target = !value ? null : (value.ref ?? "undefined");
  const at = RULES.findIndex((r) => r.id === rule);
  const isCall = step?.tag === "call";
  // a program with many objects: the one that matters now takes the last place
  const shown = target && find(step, target) && !ids.includes(target) ? [...ids.slice(0, MAX_OBJECTS - 1), target] : ids;
  const rows = ROWS[shown.length];
  const present = step ? shown.filter((id) => find(step, id)?.reachable) : [];

  return (
    <div className="tl-board">
      <Call step={step} />
      <section className="zone tl-decide" style={css(color)}>
        <div ref={box} className="tl-cols">
          <Links box={box} stepKey={step} links={rule && target ? [{ from: `rule-${rule}`, to: target, color, hot: true, axis: "h" }] : []} />

          <div className="tl-rules">
            <h3>Which rule fits?</h3>
            <ol aria-label="Rules for this, checked from top to bottom">
              {RULES.map((r, i) => {
                const on = r.id === rule;
                const state = !rule ? "" : on ? "is-on" : rule === "arrow" ? "is-skipped" : i < at ? "is-no" : "is-skipped";
                return (
                  <li key={r.id} className={`tl-rule ${state} ${r.id === "arrow" ? "is-arrow" : ""} ${isCall ? "is-fresh" : ""}`} style={{ ...css(r.color), "--i": rule === "arrow" ? 0 : i } as CSSProperties} data-flip={`rule-${r.id}`} aria-current={on || undefined}>
                    <i aria-hidden="true">{on ? "✓" : state === "is-no" ? "✕" : r.id === "arrow" ? "⇒" : i + 1}</i>
                    <div>
                      <code>{r.code}</code>
                      <span>{r.gives}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="tl-targets">
            <h3>What this points to</h3>
            <div className="tl-objects">
              {!step && <p className="tl-idle">The objects your program makes appear here. An arrow runs from the rule to the one this points to.</p>}
              {step && !present.length && <p className="tl-idle">No objects of your own yet.</p>}
              {step &&
                present.map((id) => {
                  const obj = find(step, id)!;
                  const on = id === target;
                  const key = on ? thisRead(step) : undefined;
                  const own = obj.entries.filter((e) => !e.hidden);
                  const first = own.slice(0, rows);
                  const hot = own.find((e) => e.key === key);
                  if (hot && !first.includes(hot)) first[rows - 1] = hot;
                  const title = nameOf(step, obj);
                  const type = obj.label && obj.label !== title ? `${obj.label} object` : obj.kind;
                  return (
                    <HeapCard key={id} obj={obj} prev={find(ctx.prev, id)} entries={first} hotKey={key} title={title} badge={own.length > first.length ? `${type}, ${first.length} of ${own.length}` : type} className={on ? "tl-on" : ""}>
                      {!own.length && <p className="sv-empty">empty</p>}
                      {on && <Flag />}
                    </HeapCard>
                  );
                })}
            </div>
            <div className="tl-fallbacks">
              <section className={`tl-fallback ${target === "window" ? "tl-on" : ""}`} data-flip="window" aria-label="window, the global object">
                <b>window</b>
                <span>{windowWrite(step) ?? "the global object"}</span>
                {target === "window" && <Flag />}
              </section>
              <section className={`tl-fallback is-nothing ${target === "undefined" ? "tl-on" : ""}`} data-flip="undefined" aria-label={plain ?? "undefined"}>
                <b>{plain ?? "undefined"}</b>
                <span>{plain === null || plain === "undefined" ? "no object at all" : plain === "not ready" ? "super() creates it" : "not an object"}</span>
                {target === "undefined" && <Flag />}
              </section>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export default function ThisLab() {
  return (
    <StepLab
      title={["The this", "keyword"]}
      icon={<Icon />}
      presets={PRESETS}
      keep={keep}
      chip={chip}
      note={note}
      intro="`this` is decided by how a function is called, not by where it was written. Press Run and watch the call pick a rule, and the rule pick an object."
      legend={RULES.map((r) => [r.color, { new: "Called with new", pass: "call, apply, bind", dot: "Object before the dot", plain: "Plain call", arrow: "Arrow function" }[r.id]] as [string, string])}
    >
      {(step, ctx) => <Board step={step} ctx={ctx} />}
    </StepLab>
  );
}
