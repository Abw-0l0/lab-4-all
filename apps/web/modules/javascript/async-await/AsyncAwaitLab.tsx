"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { CoroutineView, DetailStep, FrameView, PromiseView } from "../runtime";
import { highlight } from "../step-lab/highlight";
import StepLab from "../step-lab/StepLab";
import { asyncCalls, awaited, awaitedCode, callOf, isReady, keepStep, nameOf, resultOf, SCRIPT, snapshotOf, variablesOf } from "./calls";
import { chip, note } from "./notes";
import { PRESETS } from "./presets";
import "./async-await.css";

const LEGEND: [string, string][] = [
  ["var(--k-async)", "Async function"],
  ["var(--k-global)", "The script"],
  ["var(--k-micro)", "Ready to go on"],
  ["var(--k-net)", "Fulfilled"],
  ["#ff7a7a", "Rejected"],
];

function Icon() {
  return (
    <svg viewBox="0 0 28 28" aria-hidden="true" fill="none" strokeLinecap="round">
      <path d="M3 14h5M20 14h5" stroke="var(--k-async)" strokeWidth="3.4" />
      <path d="M12 8v12M16 8v12" stroke="#fff" strokeWidth="3" />
    </svg>
  );
}

type Sign = "run" | "pause" | "ready" | "pending" | "fulfilled" | "rejected";
const SHAPE: Record<Sign, ReactNode> = {
  run: <path d="M4 2.5v11L13 8z" fill="currentColor" />,
  pause: <path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor" />,
  ready: <path d="M2.5 3v10L8 8zM8.5 3v10L14 8z" fill="currentColor" />,
  pending: <path d="M3 8h.01M8 8h.01M13 8h.01" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />,
  fulfilled: <path d="M3 8.5l3.5 3.5L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />,
  rejected: <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />,
};
const Mark = ({ sign }: { sign: Sign }) => (
  <svg className="aa-mark" viewBox="0 0 16 16" aria-hidden="true">
    {SHAPE[sign]}
  </svg>
);

const Token = ({ state, text, flip }: { state: PromiseView["state"]; text: string; flip?: string }) => (
  <span className={`aa-token is-${state}`} data-flip={flip} title={text}>
    <Mark sign={state} />
    <span>{text}</span>
  </span>
);

const CodeLine = ({ n, code }: { n: number; code: string[] }) => (
  <p className="aa-line">
    <span className="n">{n}</span>
    <code dangerouslySetInnerHTML={{ __html: highlight(code[n - 1]?.trim() ?? "") }} />
  </p>
);

/** when there is more than fits, scroll only this box so the part the step is about is visible */
function useInView(step: DetailStep, selector: string) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = box.current,
      el = view?.querySelector<HTMLElement>(selector);
    if (!view || !el || view.scrollHeight <= view.clientHeight + 1) return;
    const a = view.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    if (b.top < a.top || b.bottom > a.bottom) view.scrollTop += b.top - a.top - (a.height - b.height) / 2;
  }, [step, selector]);
  return box;
}

function Variables({ step, call }: { step: DetailStep; call: CoroutineView }) {
  const all = variablesOf(step, call),
    max = 3;
  if (!all.length) return null;
  return (
    <p className="aa-vars">
      <span>{call.state === "suspended" ? "keeps" : "has"}</span>
      {all.slice(-max).map((v) => (
        <span key={v.name} className="aa-var" title={`${v.name} = ${v.value.text}`}>
          {v.name} = <b>{v.value.text}</b>
        </span>
      ))}
      {all.length > max && <span>+{all.length - max}</span>}
    </p>
  );
}

function PausedCard({ step, call, code }: { step: DetailStep; call: CoroutineView; code: string[] }) {
  const ready = isReady(step, call),
    promise = awaited(step, call),
    place = step.micro.findIndex((m) => m.refs?.includes(call.promise ?? "") && m.label.startsWith("resume"));
  const failed = promise?.state === "rejected";
  return (
    <article className={`aa-card is-paused ${ready ? "is-ready" : ""}`} data-flip={call.id} aria-label={`${nameOf(step, call)} is paused at line ${call.line}`}>
      <header>
        <Mark sign={ready ? "ready" : "pause"} />
        <b>{nameOf(step, call)}</b>
        <span>{!ready ? "paused" : place > 0 ? `ready, ${place} in front of it` : "ready to go on"}</span>
      </header>
      <CodeLine n={call.line} code={code} />
      <p className="aa-wait">
        <span>{ready ? (failed ? "got an error" : "got its value") : "waits for"}</span>
        <Token state={ready ? (failed ? "rejected" : "fulfilled") : "pending"} text={ready ? (promise?.value?.text ?? call.awaiting?.text ?? "") : awaitedCode(code[call.line - 1] ?? "") || promise?.label || "a promise"} flip={`got:${call.id}`} />
      </p>
      <Variables step={step} call={call} />
    </article>
  );
}

function StackCard({ step, frame, top, short, code }: { step: DetailStep; frame: FrameView; top: boolean; short: boolean; code: string[] }) {
  const call = callOf(step, frame),
    { lines, prev } = snapshotOf(step),
    line = lines.get(frame.id);
  const old = call && prev?.coros.find((c) => c.id === call.id),
    back = step.tag === "resume" && old && old.state === "suspended",
    got = back ? awaited(prev!, old) : undefined;
  return (
    <article className={`aa-card ${call ? "" : frame.id === SCRIPT ? "is-script" : "is-plain"} ${top ? "is-top" : ""}`} data-flip={call?.id ?? frame.id}>
      <header>
        {top && <Mark sign="run" />}
        <b>{call ? nameOf(step, call) : frame.id === SCRIPT ? "the script" : frame.label}</b>
        <span>{top ? "running" : "waiting below"}</span>
      </header>
      {!!line && !short && <CodeLine n={line} code={code} />}
      {back && (
        <p className="aa-wait">
          <span>await gives</span>
          <Token state={got?.state ?? "fulfilled"} text={got?.value?.text ?? old.awaiting?.text ?? ""} flip={`got:${call.id}`} />
        </p>
      )}
      {call && !back && !short && <Variables step={step} call={call} />}
    </article>
  );
}

function Stack({ step, code }: { step: DetailStep; code: string[] }) {
  const frames = step.frames.filter((f) => f.label !== "new Promise()").reverse(),
    hidden = frames.length > 3 ? frames.length - 2 : 0,
    shown = hidden ? [frames[0], frames[frames.length - 1]] : frames;
  return (
    <div className="aa-stack">
      {!frames.length && <p className="aa-none">Empty. Nothing is running, so the page stays responsive.</p>}
      {shown.map((f, i) => [
        hidden > 0 && i === shown.length - 1 && (
          <p key="more" className="aa-none">
            {hidden} more calls in between
          </p>
        ),
        <StackCard key={f.id} step={step} frame={f} top={i === 0} short={i > 0 && frames.length > 2} code={code} />,
      ])}
    </div>
  );
}

function Finished({ step, calls }: { step: DetailStep; calls: CoroutineView[] }) {
  const max = 4;
  return (
    <ul className="aa-ends">
      {calls.slice(-max).map((c) => {
        const p = resultOf(step, c);
        return (
          <li key={c.id} className="aa-end" data-flip={c.id}>
            <b>{nameOf(step, c)}</b>
            <Token state={p?.state ?? "pending"} text={p?.value?.text ?? "still waiting"} />
          </li>
        );
      })}
      {calls.length > max && <li className="aa-none">+{calls.length - max} more</li>}
    </ul>
  );
}

function Paused({ step, calls, code }: { step: DetailStep; calls: CoroutineView[]; code: string[] }) {
  const many = calls.length > 3,
    box = useInView(step, ".is-ready");
  return (
    <div ref={box} className={`aa-paused ${many ? "is-many" : ""}`} tabIndex={many ? 0 : undefined}>
      {calls.map((c) => (
        <PausedCard key={c.id} step={step} call={c} code={code} />
      ))}
      {!calls.length && <p className="aa-none">No function is paused.</p>}
    </div>
  );
}

function When({ step, code }: { step: DetailStep; code: string[] }) {
  const box = useInView(step, ".aa-turn.is-now");
  const { timeline: t, x, at } = snapshotOf(step);
  const pos = (n: number) => `${(n / t.width) * 100}%`;
  const calls = new Map(asyncCalls(step).map((c) => [c.id, c]));
  const summary = t.pauses.filter((p) => p.at <= at).map((p) => `${t.rows.find((r) => r.who === p.who)?.label} paused at line ${p.line}`);
  return (
    <div ref={box} className="aa-when" role="img" aria-label={`Who runs when, up to ${step.now} ms. ${summary.join(", ")}`}>
      {t.rows.map((row) => {
        const call = calls.get(row.who),
          seen = row.who === SCRIPT || !!call,
          over = call && call.state !== "suspended" && call.state !== "running",
          end = over ? t.turns.findLast((u) => u.who === row.who && u.at <= at) : undefined;
        return (
          <div key={row.who} className={`aa-row ${row.who === SCRIPT ? "is-script" : ""}`}>
            <b className={seen ? "" : "is-later"}>{seen ? row.label : ""}</b>
            <div>
              {t.pauses
                .filter((p) => p.who === row.who && p.at <= at)
                .map((p) => (
                  <span key={p.at} className="aa-pause" style={{ left: pos(p.from), width: pos((p.until <= at ? p.to! : x) - p.from) }}>
                    <i>{awaitedCode(code[p.line - 1] ?? "")}</i>
                  </span>
                ))}
              {t.turns
                .filter((u) => u.who === row.who && u.at <= at)
                .map((u) => (
                  <span key={u.at} className={`aa-turn ${x === u.to ? "is-now" : ""}`} style={{ left: pos(u.from), width: pos(u.to - u.from) }} />
                ))}
              {end && (
                <span className={`aa-over is-${resultOf(step, call!)?.state}`} style={{ left: pos(end.to) }}>
                  <Mark sign={resultOf(step, call!)?.state ?? "pending"} />
                </span>
              )}
            </div>
          </div>
        );
      })}
      <div className="aa-row aa-axis">
        <b />
        <div>
          {t.ms > 0 &&
            t.marks
              .filter((m, i, all) => i === 0 || (m.x - all[i - 1].x) / t.width > 0.06)
              .map((m) => (
                <span key={m.ms} className={m.at <= at ? "is-past" : ""} style={{ left: pos(m.x) }}>
                  {m.ms}
                  {m.ms ? "" : " ms"}
                </span>
              ))}
          <span className="aa-now" style={{ left: pos(x), "--rows": t.rows.length } as CSSProperties} />
        </div>
      </div>
    </div>
  );
}

const Head = ({ title, text, children }: { title: string; text?: string; children?: ReactNode }) => (
  <div className="zone-h">
    <h3>
      <i />
      {title}
    </h3>
    {text && <span>{text}</span>}
    {children}
  </div>
);

function Board({ step, prev, source }: { step: DetailStep | null; prev: DetailStep | undefined; source: string }) {
  const code = source.split("\n"),
    calls = step ? asyncCalls(step) : [],
    paused = calls.filter((c) => c.state === "suspended"),
    ended = calls.filter((c) => c.state === "done" || c.state === "failed");
  const before = (test: (c: CoroutineView) => boolean) => (prev ? asyncCalls(prev).filter(test).length : 0);
  return (
    <div className="aa-board">
      <div className="aa-top">
        <section className="zone aa-z-stack">
          <Head title="Call stack" text="Running now" />
          {step ? <Stack step={step} code={code} /> : <Ghost sign="run" name="yourFunction()" text="An async function starts here like any other. The top card is running." />}
        </section>
        <section className={`zone aa-z-paused ${paused.length > before((c) => c.state === "suspended") ? "changed" : ""}`}>
          <Head title="Paused at an await" text="Off the stack, blocking nobody" />
          {!step ? (
            <Ghost sign="pause" name="yourFunction()" text="At an await it moves here. It keeps its line and its variables until the promise settles, then it goes back." />
          ) : (
            <Paused step={step} calls={paused} code={code} />
          )}
        </section>
      </div>
      <section className={`zone aa-z-ends ${ended.length > before((c) => c.state === "done" || c.state === "failed") ? "changed" : ""}`}>
        <Head title="Finished" text="Its result is now in the promise the caller got" />
        {step && ended.length ? <Finished step={step} calls={ended} /> : <p className="aa-none">{step ? "None yet." : "The returned value or the error ends up in the promise."}</p>}
      </section>
      {(!step || snapshotOf(step).timeline.rows.length > 1) && (
        <section className="zone aa-z-when">
          <Head title="Who runs when">
            <span className="aa-key">
              <i className="aa-turn" /> running <i className="aa-pause" /> paused
            </span>
            {step && <span className="aa-clock">t = {step.now} ms</span>}
          </Head>
          {step ? <When step={step} code={code} /> : <p className="aa-none">One row for every function: when it ran and how long it was paused.</p>}
        </section>
      )}
    </div>
  );
}

const Ghost = ({ sign, name, text }: { sign: Sign; name: string; text: string }) => (
  <div className="aa-ghost">
    <article className="aa-card is-ghost">
      <header>
        <Mark sign={sign} />
        <b>{name}</b>
      </header>
    </article>
    <p className="aa-none">{text}</p>
  </div>
);

export default function AsyncAwaitLab() {
  return (
    <StepLab
      title={["async", "/ await"]}
      icon={<Icon />}
      presets={PRESETS}
      keep={keepStep}
      note={note}
      chip={chip}
      intro="Press Run and watch the function cards: at every `await` the function leaves the call stack, and later it comes back to the same line."
      legend={LEGEND}
    >
      {(step, { prev, code }) => <Board step={step} prev={prev} source={code} />}
    </StepLab>
  );
}
