"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { KubeFrame, Terminal, useLines, type QuickAction, type Tone } from "../ui";
import "./rollouts.css";
import { DEADLINE, HELP, MAX_REPLICAS, bounds, currentSet, demo, exec, status, tagOf, tick, type IntOrPercent, type PodPhase, type ReplicaSet, type Rollout } from "./sim";

const TICK_MS = 1800;

/** version colours, given out in the order the ReplicaSets were created; amber and pink stay reserved for pod states */
const VERSION_COLORS = ["var(--color-k-fn)", "var(--color-k-native)", "var(--color-k-micro)", "#e6e6e6"];

const PHASE_TEXT: Record<PodPhase, string> = {
  creating: "Creating",
  starting: "Not ready yet",
  ready: "Ready",
  pullerr: "ImagePullBackOff",
  probefail: "Probe fails",
  terminating: "Stopping",
};

/** old ReplicaSets at 0 pods that keep a row of their own; the rest share one row */
const IDLE_ROWS = 2;

const AMOUNTS: IntOrPercent[] = [0, 1, 2, 3, "25%", "50%", "100%"];

const patch = (strategy: object) => `kubectl patch deploy/web -p '${JSON.stringify({ spec: { strategy } })}'`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function headline(s: Rollout): { label: string; tone: Tone } {
  const st = status(s);
  if (s.replicas > 0 && st.ready === 0) return { label: "Down: no pod ready", tone: "bad" };
  if (s.progress === "exceeded") return { label: "Deadline exceeded", tone: "bad" };
  if (s.paused) return { label: "Rollout paused", tone: "busy" };
  if (s.pods.some((p) => p.phase === "pullerr" || p.phase === "probefail")) return { label: "Stalled", tone: "bad" };
  if (!currentSet(s) || s.progress !== "available") return { label: "Rolling out", tone: "busy" };
  return st.ready === s.replicas && st.total === s.replicas ? { label: "Rolled out", tone: "ok" } : { label: "Scaling", tone: "busy" };
}

/** the state of a pod as a shape, so it does not depend on colour */
function PhaseIcon({ phase }: { phase: PodPhase }) {
  return (
    <svg viewBox="0 0 12 12" className="size-3 flex-none" fill="none" stroke="var(--s)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {phase === "ready" ? (
        <>
          <circle cx="6" cy="6" r="6" fill="var(--s)" stroke="none" />
          <path d="m3.4 6.2 1.8 1.8 3.4-3.8" stroke="#000" />
        </>
      ) : phase === "pullerr" || phase === "probefail" ? (
        <path d="m2 2 8 8M10 2l-8 8" />
      ) : phase === "terminating" ? (
        <path d="M2 6h8" />
      ) : (
        <>
          <circle cx="6" cy="6" r="5" strokeDasharray={phase === "creating" ? "2 2.6" : undefined} />
          {phase === "starting" ? <path d="M6 1a5 5 0 0 1 0 10Z" fill="var(--s)" stroke="none" /> : null}
        </>
      )}
    </svg>
  );
}

export default function RolloutsLab() {
  const [state, setState] = useState<Rollout>(demo);
  const [playing, setPlaying] = useState(true);
  const { lines, print } = useLines("A rollout to web:v2 is half way. Type help for commands, or use the buttons.");

  // people who ask for less motion move the rollout with the Step button
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPlaying(false);
  }, []);

  useEffect(() => {
    if (!playing) return;
    const next = tick(state);
    if (next === state) return;
    const id = setTimeout(() => setState(next), TICK_MS);
    return () => clearTimeout(id);
  }, [state, playing]);

  const settled = tick(state) === state;
  const labRef = useRef<HTMLDivElement>(null);

  const run = (raw: string) => {
    let cur = state;
    for (const cmd of raw.split(" && ")) {
      const res = exec(cur, cmd);
      print(cmd, res.out, res.ok);
      cur = res.state;
      if (!res.ok) break;
    }
    setState(cur);
    // on small screens the buttons sit below the picture: go back up to watch what the command does
    if (cur !== state && window.innerWidth < 1024) {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      labRef.current?.closest("main")?.scrollTo({ top: 0, behavior: calm ? "auto" : "smooth" });
    }
  };

  const st = status(state);
  const { max, min, surge, unavailable } = bounds(state);
  const rolling = state.strategy.type === "RollingUpdate";
  const color = new Map(state.replicaSets.map((r, i) => [tagOf(r.image), VERSION_COLORS[i % VERSION_COLORS.length]!]));
  const paint = (tag: string) => ({ "--v": color.get(tag) ?? "var(--color-k-global)" }) as CSSProperties;

  // the next good version to roll out
  const version = (image: string) => Number(/^web:v([1-9])$/.exec(image)?.[1] ?? 0);
  const newest = Math.max(version(state.image), ...state.replicaSets.map((r) => version(r.image)));
  const nextTag = `v${newest < 9 ? newest + 1 : (version(state.image) % 9) + 1}`;
  const update = `kubectl set image deploy/web web=web:${nextTag}`;

  const quick: QuickAction[] = [
    { label: `Update to ${nextTag}`, cmd: update },
    { label: "Bad image", cmd: "kubectl set image deploy/web web=web:v99" },
    { label: "Failing probe", cmd: "kubectl set image deploy/web web=web:bug" },
    { label: "Undo", cmd: "kubectl rollout undo deploy/web", disabled: state.replicaSets.length < 2 },
    { label: "Update with Recreate", cmd: `${patch({ type: "Recreate", rollingUpdate: null })} && ${update}` },
    state.paused ? { label: "Resume rollout", cmd: "kubectl rollout resume deploy/web" } : { label: "Pause rollout", cmd: "kubectl rollout pause deploy/web" },
    { label: "Status", cmd: "kubectl rollout status deploy/web" },
    { label: "History", cmd: "kubectl rollout history deploy/web" },
    { label: "Reset", cmd: "reset" },
  ];

  /* gauge: ready pods first, then the ones that are not ready, then the free places */
  const live = state.pods.filter((p) => p.phase !== "terminating");
  const kindOf = (phase: PodPhase) => (phase === "ready" ? "ready" : phase === "creating" || phase === "starting" ? "wait" : "bad");
  const cells = [...live.filter((p) => p.phase === "ready"), ...live.filter((p) => p.phase !== "ready")].map((p) => ({ key: p.name, tag: tagOf(p.image), kind: kindOf(p.phase) }));
  const places = Math.max(max, live.length, 1);
  const width = (n: number) => `calc((100% + 3px) * ${n / places} - 3px)`;

  /* old ReplicaSets pile up at 0 pods: only the newest ones, which undo would pick, keep a row */
  const idle = state.replicaSets.filter((r) => r.image !== state.image && !state.pods.some((p) => p.owner === r.name)).sort((a, b) => b.revision - a.revision);
  const folded: ReplicaSet[] = idle.length > IDLE_ROWS + 1 ? idle.slice(IDLE_ROWS).reverse() : [];

  const columns = [...state.traffic].reverse();
  const now = columns[0]?.answers ?? [];
  const answering = [...new Set(now)].map((a) => (a === null ? "nobody" : a));

  const amount = (field: "maxSurge" | "maxUnavailable", pod: number) => {
    const value = state.strategy[field];
    const other = state.strategy[field === "maxSurge" ? "maxUnavailable" : "maxSurge"];
    const options = AMOUNTS.includes(value) ? AMOUNTS : [...AMOUNTS, value];
    return (
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="flex justify-between gap-2 text-[12px] text-soft">
          <span className="font-mono text-[11.5px] text-body">{field}</span>
          {rolling && typeof value === "string" ? <span>= {plural(pod, "pod")}</span> : null}
        </span>
        <select
          className="kr-select"
          value={rolling ? String(value) : "off"}
          disabled={!rolling}
          onChange={(e) => run(patch({ rollingUpdate: { [field]: options.find((o) => String(o) === e.target.value) } }))}
        >
          {rolling ? null : <option value="off">not used</option>}
          {options.map((o) => (
            <option key={o} value={String(o)} disabled={o === 0 && parseInt(String(other), 10) === 0}>
              {typeof o === "number" ? plural(o, "pod") : o}
            </option>
          ))}
        </select>
      </label>
    );
  };

  return (
    <KubeFrame
      title={["Rolling", "updates"]}
      status={headline(state)}
      note={state.note}
      side={
        <>
          <section aria-label="Deployment settings" className="flex flex-none flex-col gap-3 rounded-[18px] border border-line bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <div className="flex items-center gap-2" role="group" aria-label="Strategy">
                <span className="flex">
                  <button type="button" className="kr-seg" aria-pressed={rolling} onClick={() => rolling || run(patch({ type: "RollingUpdate" }))}>
                    RollingUpdate
                  </button>
                  <button type="button" className="kr-seg" aria-pressed={!rolling} onClick={() => rolling && run(patch({ type: "Recreate", rollingUpdate: null }))}>
                    Recreate
                  </button>
                </span>
              </div>
              <div className="flex items-center gap-2" role="group" aria-label="Replicas">
                <button type="button" className="kc-chip w-9 !px-0" aria-label="One replica less" disabled={state.replicas === 0} onClick={() => run(`kubectl scale deploy/web --replicas=${state.replicas - 1}`)}>
                  −
                </button>
                <span className="min-w-[68px] text-center text-[12px] text-soft">
                  <b className="font-mono text-[14px] font-medium text-white">{state.replicas}</b> {state.replicas === 1 ? "replica" : "replicas"}
                </span>
                <button type="button" className="kc-chip w-9 !px-0" aria-label="One replica more" disabled={state.replicas === MAX_REPLICAS} onClick={() => run(`kubectl scale deploy/web --replicas=${state.replicas + 1}`)}>
                  +
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {amount("maxSurge", surge)}
              {amount("maxUnavailable", unavailable)}
            </div>
          </section>
          <Terminal lines={lines} quick={quick} placeholder={HELP[0]!} onRun={run} />
        </>
      }
    >
      <div className="kr-lab" ref={labRef}>
        <div className="flex flex-1 flex-col">
          <div className="mb-[9px] flex items-center justify-between gap-3">
            <div className="flex min-h-[62px] min-w-0 flex-wrap content-start items-baseline gap-x-3 gap-y-1 sm:min-h-0">
              <span className="text-[15px] font-semibold text-white">Deployment web</span>
              <span className="font-mono text-[12px] text-body">
                image <b className="font-medium text-white">{state.image}</b>
              </span>
              {state.idle > 1 && !settled ? (
                <span className="font-mono text-[11px] text-k-timer sm:text-[12px]">
                  no progress: {state.idle}/{DEADLINE} steps
                </span>
              ) : null}
              {state.progress === "exceeded" ? <span className="font-mono text-[11px] text-k-async sm:text-[12px]">ProgressDeadlineExceeded</span> : null}
            </div>
            <div className="flex flex-none items-center gap-2" role="group" aria-label="Playback">
              <button type="button" className="kc-chip inline-flex min-w-[84px] items-center justify-center gap-2" onClick={() => setPlaying(!playing)}>
                <svg viewBox="0 0 10 10" className="size-2.5" fill="currentColor" aria-hidden="true">
                  <path d={playing ? "M1 0h3v10H1zM6 0h3v10H6z" : "M1 0v10l9-5z"} />
                </svg>
                {playing ? "Pause" : "Play"}
              </button>
              <button type="button" className="kc-chip" disabled={settled} onClick={() => { setPlaying(false); setState(tick(state)); }}>
                Step
              </button>
            </div>
          </div>

          <ul className={`kr-lanes ${live.length > 8 ? "kr-dense" : ""}`} aria-label="ReplicaSets, oldest first">
            {folded.length ? (
              <li className="kr-lane kr-folded">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[12px] text-soft">
                  {folded.map((r) => (
                    <span key={r.name} className="whitespace-nowrap" style={paint(tagOf(r.image))}>
                      <b className="font-mono font-medium" style={{ color: "var(--v)" }}>{tagOf(r.image)}</b> revision {r.revision}
                    </span>
                  ))}
                  <span>0 pods each, kept for undo</span>
                </div>
              </li>
            ) : null}
            {state.replicaSets.filter((r) => !folded.includes(r)).map((r) => {
              const tag = tagOf(r.image);
              const own = state.pods.filter((p) => p.owner === r.name);
              const ready = own.filter((p) => p.phase === "ready").length;
              const isCurrent = r.image === state.image;
              return (
                <li key={r.name} className={`kr-lane ${own.length ? "kr-full" : ""}`} style={paint(tag)}>
                  <div className="kr-head">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <b className="truncate font-mono text-[15px] font-medium" style={{ color: "var(--v)" }}>{tag}</b>
                      <span className="flex-none text-[12px] text-white">revision {r.revision}</span>
                      {r.past.length ? <span className="flex-none text-[11px] text-soft">was {r.past[r.past.length - 1]}</span> : null}
                    </div>
                    {own.length ? (
                      <>
                        <div className="hidden truncate font-mono text-[11px] text-soft sm:block">{r.name}</div>
                        <div className="text-[12px] text-body">wants {r.replicas}, {ready} ready</div>
                      </>
                    ) : null}
                  </div>
                  {own.length ? (
                    <ul className="kr-pods" aria-label={`Pods of ${tag}`}>
                      {own.map((p) => (
                        <li key={p.name} className="kr-pod" data-phase={p.phase}>
                          <div className="flex items-center gap-1.5 font-mono">
                            <PhaseIcon phase={p.phase} />
                            <b className="truncate font-medium text-white">{tag}</b>
                            <span className="kr-name ml-auto flex-none text-soft">{p.name.slice(-5)}</span>
                          </div>
                          <div className="truncate" style={{ color: p.phase === "ready" ? "#e6e6e6" : "var(--s)" }}>{PHASE_TEXT[p.phase]}</div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-[12px] text-soft">{isCurrent ? "0 pods" : "0 pods, kept for undo"}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <section aria-label="Limits">
          <h2 className="m-0 mb-2 flex flex-wrap items-baseline justify-between gap-x-4 text-[13px] font-semibold text-white">
            Limits during an update
            <span className="text-[12px] font-normal text-body">
              {st.ready} ready, {st.total} in total
            </span>
          </h2>
          <div className="mb-1 text-[12px] text-body">
            At most <b className="text-white">{plural(max, "pod")}</b> <span className="text-soft">({rolling ? `${state.replicas} replicas + ${surge} maxSurge` : "Recreate adds no extra pods"})</span>
          </div>
          <div className="kr-span kr-over mb-1" style={{ width: width(max) }} />
          <div className="kr-cells" style={{ gridTemplateColumns: `repeat(${places}, minmax(0, 1fr))` }}>
            {cells.map((c) => (
              <span key={c.key} className="kr-cell" data-kind={c.kind} style={paint(c.tag)}>{c.tag}</span>
            ))}
            {Array.from({ length: places - cells.length }, (_, i) => (
              <span key={`free-${i}`} className="kr-cell" data-kind="free">{places > 12 ? "" : "free"}</span>
            ))}
          </div>
          {min ? <div className="kr-span mt-1" style={{ width: width(min) }} /> : null}
          <div className="mt-1 text-[12px] text-body">
            {min ? (
              <>
                At least <b className="text-white">{min} ready</b> <span className="text-soft">({state.replicas} replicas - {unavailable} maxUnavailable)</span>
              </>
            ) : (
              <>
                No minimum <span className="text-soft">({rolling ? "maxUnavailable covers all replicas" : "Recreate stops all old pods first"})</span>
              </>
            )}
          </div>
        </section>

        <section aria-label="What users see">
          <h2 className="m-0 mb-2 flex flex-wrap items-baseline justify-between gap-x-4 text-[13px] font-semibold text-white">
            What users see
            <span className="text-[12px] font-normal text-body">
              this rollout: {state.answered} answered, <span className={state.failed ? "text-k-async" : ""}>{state.failed} failed</span>
            </span>
          </h2>
          <div className="kr-strip" role="img" aria-label={`Requests over time. Right now ${answering.join(" and ")} ${answering.length > 1 ? "answer" : "answers"}.`}>
            {columns.map((c) => (
              <div key={c.step} className="kr-col">
                {c.answers.map((a, i) => (
                  <span key={i} className={`kr-req ${a === null ? "kr-none" : ""}`} style={a === null ? undefined : paint(a)}>{a ?? "✕"}</span>
                ))}
              </div>
            ))}
          </div>
          <p className="m-0 mt-2 text-[12px] leading-[1.45] text-soft">
            Each column is one step with 4 requests, newest on the right. Simplified: one step is one pass of the controllers, ready pods answer in turn, and the progress deadline is {DEADLINE} steps (a real cluster waits 600 seconds).
          </p>
        </section>
      </div>
    </KubeFrame>
  );
}
