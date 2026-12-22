"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import type { DetailStep, PromiseView } from "../runtime";
import StepLab from "../step-lab/StepLab";
import { Links, type LinkSpec } from "../step-lab/views";
import { isGroup, isLink, keepStep, sourceOf, viewOf, type Graph, type View } from "./graph";
import { chip, hotOf, note } from "./notes";
import { PRESETS } from "./presets";
import "./promises.css";

type State = PromiseView["state"];

const COLOR: Record<State, string> = { pending: "#5a5a5a", fulfilled: "var(--k-net)", rejected: "var(--err)" };

const LEGEND: [string, string][] = [
  [COLOR.pending, "Pending"],
  [COLOR.fulfilled, "Fulfilled"],
  ["#ff7a7a", "Rejected"],
  ["var(--k-micro)", "Callback"],
  ["var(--k-timer)", "Timer"],
];

function Icon() {
  return (
    <svg viewBox="0 0 28 28" aria-hidden="true" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 14h6c4 0 4-8 8-8h2M10 14c4 0 4 8 8 8h2" stroke="#6b6b6b" />
      <circle cx="5" cy="14" r="2.6" fill="#fff" />
      <circle cx="23" cy="6" r="3" fill="var(--k-net)" />
      <circle cx="23" cy="22" r="3" fill="var(--err)" />
    </svg>
  );
}

/** pending: three dots, fulfilled: tick, rejected: cross */
function Mark({ state }: { state: State }) {
  return (
    <svg className="pr-mark" viewBox="0 0 16 16" aria-hidden="true">
      {state === "pending" ? (
        <g fill="currentColor">
          <circle cx="3" cy="8" r="1.6" />
          <circle cx="8" cy="8" r="1.6" />
          <circle cx="13" cy="8" r="1.6" />
        </g>
      ) : (
        <path d={state === "fulfilled" ? "M3 8.5l3.5 3.5L13 4.5" : "M4 4l8 8M12 4l-8 8"} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

const Pill = ({ text, state, flip, over }: { text: string; state: State; flip: string; over?: boolean }) => (
  <span className={`pr-pill is-${state} ${over ? "is-over" : ""}`} data-flip={flip} title={text} aria-hidden={over || undefined}>
    {text}
  </span>
);

const Chip = ({ id, label, state }: { id: string; label: string; state: string }) => (
  <span className={`pr-cb is-${state}`} data-flip={`cb:${id}`} title={label}>
    {label}
  </span>
);

function PromiseCard({ p, step, view, graph, hot, code }: { p: PromiseView; step: DetailStep; code: string; view: View; graph: Graph; hot: boolean }) {
  const byId = new Map(step.promises.map((x) => [x.id, x]));
  const place = graph.place.get(p.id)!,
    job = view.jobs.get(p.id),
    parent = byId.get(p.parents[0]),
    adopted = byId.get(graph.adopts.get(p.id) ?? "");
  const text = p.value?.text ?? "";
  // a value that is only passed on keeps its id, so it slides from card to card
  const flip = adopted ? `adopt:${p.id}` : job && (job.state === "skipped" || (p.origin === "finally" && text === parent?.value?.text)) ? `in:${p.id}` : `out:${p.id}`;
  const next = step.promises.filter((q) => q.state === "pending" && ((q.parents[0] === p.id && isLink(q) && view.jobs.get(q.id)!.state !== "running" && !q.adopts) || q.adopts === p.id));
  const lost = p.state === "rejected" && !p.handled && step.out.some((o) => o.text.startsWith("Uncaught (in promise)") && o.text.includes(text.replace(/^'|'$|…$/g, "")));
  const alone = !isLink(p) && graph.madeIn.has(p.id) && !p.handled && !adopted && view.jobs.get(graph.madeIn.get(p.id)!)?.state === "done" && byId.get(graph.madeIn.get(p.id)!)?.adopts !== p.id;
  const title = graph.title.get(p.id)!,
    callback = job && (job.label || sourceOf(code, p));

  return (
    <article
      className={`pr-card is-${p.state} ${hot ? "is-hot" : ""} ${view.settled.includes(p.id) ? "is-new" : ""} ${alone ? "is-alone" : ""}`}
      style={{ gridRow: place.row + 1, gridColumn: `${place.col + 1} / span 2` }}
      data-flip={p.id}
      aria-label={`${title}: ${p.state}${text ? ` ${text}` : ""}`}
    >
      <header>
        <b>
          {isGroup(p) && !p.name && <span className={p.origin === "allSettled" ? "is-long" : ""}>Promise.</span>}
          {isGroup(p) && !p.name ? title.replace("Promise.", "") : title}
        </b>
        {job ? (
          <span className="pr-slot">
            {job.state === "running" && parent && p.origin !== "finally" && <Pill text={parent.value?.text ?? ""} state={parent.state} flip={`in:${p.id}`} />}
            {job.state === "queued" ? <em>in the queue</em> : callback ? <Chip id={p.id} label={callback} state={job.state} /> : null}
          </span>
        ) : isGroup(p) ? (
          <span className="pr-dots" role="img" aria-label={`${p.parents.filter((id) => byId.get(id)?.state !== "pending").length} of ${p.parents.length} settled`}>
            {p.parents.length > 4
              ? `${p.parents.filter((id) => byId.get(id)?.state !== "pending").length} of ${p.parents.length}`
              : p.parents.map((id, i) => (
                  <i key={i} className={`is-${byId.get(id)?.state}`}>
                    <Mark state={byId.get(id)?.state ?? "pending"} />
                  </i>
                ))}
          </span>
        ) : (
          p.name && <span className="pr-origin">{p.label}</span>
        )}
      </header>
      <p>
        <span className="pr-state">
          <Mark state={p.state} />
          <span>{p.state === "pending" && p.adopts ? "waiting" : p.state}</span>
        </span>
        {p.state !== "pending" && (
          <span className="pr-out">
            <Pill text={text} state={p.state} flip={flip} />
            {next.map((q) => (
              <Pill key={q.id} text={text} state={p.state} flip={q.adopts ? `adopt:${q.id}` : `in:${q.id}`} over />
            ))}
          </span>
        )}
        {lost ? <em className="pr-lost">unhandled</em> : alone ? <em>nobody waits for it</em> : job?.state === "skipped" ? <em>skipped</em> : null}
      </p>
    </article>
  );
}

function Flow({ step, code }: { step: DetailStep; code: string }) {
  const box = useRef<HTMLDivElement>(null);
  const { view, graph } = viewOf(step);
  const hot = new Set(hotOf(step));
  const byId = new Map(step.promises.map((p) => [p.id, p]));
  const lanes = graph.cols / 2,
    big = graph.rows > 6 || lanes > 4;

  const links: LinkSpec[] = step.promises.flatMap((p) => [
    ...p.parents.flatMap((id): LinkSpec[] => {
      const from = byId.get(id);
      if (!from) return [];
      const used = !isLink(p) || view.jobs.get(p.id)!.state !== "stored";
      return [{ from: id, to: p.id, axis: "v", color: COLOR[from.state], dashed: from.state === "pending" || !used, hot: from.state !== "pending" && hot.has(p.id) }];
    }),
    ...(graph.adopts.has(p.id) && byId.has(graph.adopts.get(p.id)!) && (p.adopts || p.state !== "pending")
      ? [{ from: graph.adopts.get(p.id)!, to: p.id, color: COLOR[byId.get(graph.adopts.get(p.id)!)!.state], dashed: p.state === "pending", hot: hot.has(p.id) } satisfies LinkSpec]
      : []),
  ]);

  // more promises than fit: keep the card this step is about in view
  useEffect(() => {
    const view = box.current?.parentElement,
      card = view?.querySelector<HTMLElement>(".pr-card.is-hot");
    if (!view || !card || view.scrollWidth + view.scrollHeight <= view.clientWidth + view.clientHeight + 2) return;
    view.scrollTo({ left: card.offsetLeft - (view.clientWidth - card.offsetWidth) / 2, top: card.offsetTop - (view.clientHeight - card.offsetHeight) / 2 });
  }, [step]);

  return (
    <div className={`pr-flow ${big ? "is-big" : ""}`} tabIndex={big ? 0 : undefined}>
      <div
        ref={box}
        className="pr-grid"
        style={{ "--rows": graph.rows, "--cols": graph.cols, "--gap-y": graph.rows > 5 ? "1.45em" : graph.rows > 4 ? "2em" : "2.6em", "--gap-x": graph.adopts.size ? "2.8em" : "0.7em", "--zoom": graph.rows > 4 || lanes > 3 ? 1 : graph.rows > 3 || lanes > 2 ? 1.08 : graph.rows > 2 ? 1.2 : 1.35 } as CSSProperties}
      >
        <Links box={box} links={links} stepKey={step} />
        {step.promises.map((p) => (
          <PromiseCard key={p.id} p={p} step={step} view={view} graph={graph} hot={hot.has(p.id)} code={code} />
        ))}
      </div>
    </div>
  );
}

const JOBS: Record<string, string> = { "adopt promise": "connect the two promises", "settle promise": "copy the result", "pass error": "pass the error on", "pass value": "pass the value on" };

function Queue({ step }: { step: DetailStep }) {
  const { graph } = viewOf(step);
  const max = 5;
  return (
    <ol className="pr-lane">
      {step.micro.slice(0, max).map((m, i) => {
        const to = m.refs?.at(-1) ?? "",
          internal = m.sub === "internal job",
          link = /^\.(then|catch|finally)\(\) callback$/.test(m.sub ?? "");
        return (
          <li key={m.id} className={`pr-job ${internal ? "is-internal" : ""} ${i === 0 ? "is-next" : ""}`} data-flip={link ? `cb:${to}` : m.id} title={m.label}>
            <b>{internal ? (JOBS[m.label] ?? m.label.replace(" item", " takes a result")) : m.label}</b>
            <span>{link ? `for ${graph.title.get(to) ?? "a link"}` : internal ? "built-in step" : (m.sub ?? "microtask")}</span>
          </li>
        );
      })}
      {step.micro.length > max && <li className="pr-more">+{step.micro.length - max} more</li>}
      {!step.micro.length && <li className="pr-none">Empty</li>}
    </ol>
  );
}

function Outside({ step }: { step: DetailStep }) {
  const { graph } = viewOf(step);
  const cards = [...step.macro.map((c) => ({ ...c, ready: true })), ...step.webapis.map((c) => ({ ...c, ready: false }))];
  const max = 4;
  return (
    <ul className="pr-lane">
      {cards.slice(0, max).map((c) => {
        const to = graph.title.get(graph.feeds.get(c.id) ?? "");
        return (
          <li key={c.id} className={`pr-job pr-wait k-${c.kind} ${c.ready ? "is-next" : ""}`} data-flip={c.id} title={c.label}>
            <b>{c.kind === "net" ? c.label : (c.sub ?? "").replace("ms timer", " ms")}</b>
            <span>{c.ready ? "time is up" : to ? `for ${to}` : c.kind === "net" ? c.sub : c.label}</span>
          </li>
        );
      })}
      {cards.length > max && <li className="pr-more">+{cards.length - max} more</li>}
      {!cards.length && <li className="pr-none">Nothing outside</li>}
    </ul>
  );
}

/** before the first run: the only two ways a promise can change */
function Idle() {
  const box = useRef<HTMLDivElement>(null);
  const card = (state: State, row: number, col: number, title: string, text: string) => (
    <article className={`pr-card is-${state}`} style={{ gridRow: row, gridColumn: `${col} / span 2` }} data-flip={`idle:${state}`}>
      <header>
        <b>{title}</b>
      </header>
      <p>
        <span className="pr-state">
          <Mark state={state} />
          <span>{text}</span>
        </span>
      </p>
    </article>
  );
  return (
    <div className="pr-flow">
      <div ref={box} className="pr-grid" style={{ "--rows": 2, "--cols": 4, "--gap-y": "3em", "--gap-x": "0.7em", "--zoom": 1.2 } as CSSProperties}>
        <Links
          box={box}
          stepKey="idle"
          links={[
            { from: "idle:pending", to: "idle:fulfilled", axis: "v", color: COLOR.fulfilled },
            { from: "idle:pending", to: "idle:rejected", axis: "v", color: COLOR.rejected },
          ]}
        />
        {card("pending", 1, 2, "pending", "no result yet")}
        {card("fulfilled", 2, 1, "fulfilled", "has a value")}
        {card("rejected", 2, 3, "rejected", "has an error")}
      </div>
    </div>
  );
}

function Board({ step, prev, code }: { step: DetailStep | null; prev: DetailStep | undefined; code: string }) {
  const n = step?.promises.length ?? 0;
  return (
    <div className="pr-board">
      <section className="zone pr-main">
        <div className="zone-h">
          <h3>Promises</h3>
          <span>{step ? (n ? "Results travel down along the arrows" : "") : "A promise changes once, one way or the other"}</span>
        </div>
        {!step ? <Idle /> : n ? <Flow step={step} code={code} /> : <p className="pr-blank">No promise has been made yet.</p>}
      </section>
      <div className="pr-foot">
        <section className="zone pr-out-zone">
          <div className="zone-h">
            <h3>
              <i />
              Timers and requests
            </h3>
            <span className="pr-clock">{step ? `t = ${step.now} ms` : ""}</span>
          </div>
          {step ? <Outside step={step} /> : <p className="pr-none">They run outside your code and settle a promise later.</p>}
        </section>
        <section className={`zone pr-micro ${step && prev && step.micro.length > prev.micro.length ? "changed" : ""}`}>
          <div className="zone-h">
            <h3>
              <i />
              Microtask queue
            </h3>
            <span>{step?.micro.length ? "Left one runs next" : ""}</span>
          </div>
          {step ? <Queue step={step} /> : <p className="pr-none">Callbacks whose promise has settled wait here for their turn.</p>}
        </section>
      </div>
    </div>
  );
}

export default function PromisesLab() {
  return (
    <StepLab
      title={["Promises", "& chains"]}
      icon={<Icon />}
      presets={PRESETS}
      keep={keepStep}
      note={note}
      chip={chip}
      intro="A promise stands for a result that is not there yet. Press Run to watch promises settle and pass their results down the chain."
      legend={LEGEND}
    >
      {(step, { prev, code }) => <Board step={step} prev={prev} code={code} />}
    </StepLab>
  );
}
