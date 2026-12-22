"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { KubeFrame, Terminal, useLines, type QuickAction, type Tone } from "../ui";
import "./scheduling.css";
import {
  exec,
  fixes,
  fmtCpu,
  fmtMem,
  liveUse,
  parked,
  podsOn,
  requested,
  settle,
  start,
  taintText,
  tick,
  type Cycle,
  type CyclePhase,
  type Node,
  type Pod,
  type State,
  type Verdict,
} from "./sim";

/** time to read each phase before the next one, in ms */
const DELAY: Record<CyclePhase | "idle", number> = { idle: 2200, pick: 2400, filter: 3600, score: 3600, bind: 2600, run: 2000, failed: 2600 };
const STEPS: [CyclePhase, string][] = [
  ["pick", "Pick"],
  ["filter", "Filter"],
  ["score", "Score"],
  ["bind", "Bind"],
  ["run", "Run"],
];

const initial = (): State => tick(start());

export default function SchedulingLab() {
  const [state, setState] = useState<State>(initial);
  const [playing, setPlaying] = useState(true);
  const { lines, print } = useLines("Type help for commands, or press a pod to delete it.");
  const board = useRef<HTMLDivElement>(null);
  useFlight(board, state);

  const next = tick(state);
  const settled = next === state;

  useEffect(() => {
    if (!playing) return;
    const after = tick(state);
    if (after === state) return;
    const id = setTimeout(() => setState(after), DELAY[state.cycle?.phase ?? "idle"]);
    return () => clearTimeout(id);
  }, [state, playing]);

  const run = (cmd: string) => {
    if (cmd === "reset") {
      setState(initial());
      setPlaying(true);
      print(cmd, ["cluster reset"]);
      return;
    }
    const r = exec(state, cmd);
    setState(r.state);
    print(cmd, r.out, r.ok);
    // on small screens the terminal sits below the board: go back up to watch the change
    if ((r.state.pods !== state.pods || r.state.nodes !== state.nodes) && matchMedia("(max-width: 1023px)").matches) {
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      board.current?.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
    }
  };
  const step = () => {
    setPlaying(false);
    setState(next);
  };

  const { cycle } = state;
  const waiting = parked(state).length;
  const status: { label: string; tone: Tone } = !settled
    ? { label: playing ? "Scheduling…" : "Paused", tone: "busy" }
    : waiting
      ? { label: `${waiting} pod${waiting === 1 ? "" : "s"} Pending`, tone: "bad" }
      : { label: "All pods placed", tone: "ok" };

  return (
    <KubeFrame
      title={["Pod", "scheduling"]}
      status={status}
      note={state.note}
      side={<Terminal lines={lines} quick={quickActions(state)} placeholder="kubectl cordon node-1" onRun={run} />}
    >
      <div ref={board} className="ks-board flex scroll-mt-7 flex-col gap-4 lg:min-h-full">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between lg:gap-8">
          <div className="flex flex-none gap-2">
            <button type="button" className="kc-chip min-w-20 text-white" onClick={() => setPlaying(!playing)}>
              <span aria-hidden="true">{playing ? "❚❚ " : "▶ "}</span>
              {playing ? "Pause" : "Play"}
            </button>
            <button type="button" className="kc-chip" disabled={settled} onClick={step}>
              Next step
            </button>
            <button type="button" className="kc-chip" disabled={settled} onClick={() => setState(settle(state))}>
              Skip to end
            </button>
          </div>
          <Steps cycle={cycle} />
        </div>

        <Queue state={state} onRun={run} />

        <ul className="ks-nodes m-0 list-none p-0" aria-label="Nodes">
          {state.nodes.map((n, i) => (
            <NodeBox key={n.name} state={state} node={n} index={i} onRun={run} />
          ))}
        </ul>

        <div className="flex flex-col gap-1 text-[12px] leading-[1.5] text-soft">
          <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1">
            <Key>
              <span className="ks-bar w-6"><i style={{ width: "100%" }} /></span> requested
            </Key>
            <Key>
              <span className="ks-bar w-6"><i className="ks-ghost" style={{ width: "100%" }} /></span> this pod
            </Key>
            <Key>
              <span className="ks-bar w-3 bg-transparent"><b className="ks-live left-[5px]" /></span> live use, ignored by the scheduler
            </Key>
          </p>
          <p className="m-0">Simplified: one score rule (LeastAllocated), no preemption, no affinity rules, no retry delay. The real scheduler adds up several scores.</p>
        </div>
      </div>
    </KubeFrame>
  );
}

const Key = ({ children }: { children: React.ReactNode }) => <span className="inline-flex items-center gap-2">{children}</span>;

/** a pod that changed place flies from where it was to where it is now */
function useFlight(board: RefObject<HTMLDivElement | null>, state: State) {
  const seen = useRef(new Map<string, { at: string; x: number; y: number }>());
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    const origin = el.getBoundingClientRect();
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const now = new Map<string, { at: string; x: number; y: number }>();
    for (const n of el.querySelectorAll<HTMLElement>("[data-pod]")) {
      const r = n.getBoundingClientRect();
      const here = { at: n.dataset.at ?? "", x: r.left - origin.left, y: r.top - origin.top };
      const was = seen.current.get(n.dataset.pod!);
      if (was && was.at !== here.at && !calm) {
        n.animate([{ transform: `translate(${was.x - here.x}px, ${was.y - here.y}px)` }, { transform: "none" }], { duration: 650, easing: "cubic-bezier(0.3, 0, 0.2, 1)" });
      }
      now.set(n.dataset.pod!, here);
    }
    seen.current = now;
  }, [board, state]);
}

/* ---------- the five phases ---------- */

function Steps({ cycle }: { cycle: Cycle | null }) {
  const failed = cycle?.phase === "failed";
  const at = failed ? 1 : STEPS.findIndex(([k]) => k === cycle?.phase);
  const skipped = (cycle?.phase === "bind" || cycle?.phase === "run") && !cycle.verdicts.some((v) => v.score);
  return (
    <ol className="ks-steps m-0 w-full list-none p-0 lg:max-w-[520px]" aria-label="Scheduling cycle">
      {STEPS.map(([key, label], i) => {
        const jump = (skipped && key === "score") || (failed && i > 1);
        const past = i < at && !jump;
        const now = i === at;
        return (
          <li key={key} className={`flex flex-col items-center gap-1 ${now ? "ks-now" : past ? "ks-past" : ""}`} aria-current={now ? "step" : undefined}>
            <span
              className={`grid size-[23px] place-items-center rounded-full border text-[11px] ${
                now ? (failed ? "border-k-async bg-k-async font-semibold text-black" : "border-white bg-white font-semibold text-black") : past ? "border-[#6b6b6b] text-white" : "border-[#2a2a2a] text-soft"
              }`}
              aria-hidden="true"
            >
              {now && failed ? "✕" : past ? "✓" : jump ? "–" : i + 1}
            </span>
            <span className={`text-[12px] leading-tight ${now ? "font-semibold text-white" : "text-soft"}`}>{label}</span>
            {jump && <span className="sr-only">skipped</span>}
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- pods without a node ---------- */

function Queue({ state, onRun }: { state: State; onRun: (cmd: string) => void }) {
  const queued = state.queue.map((n) => state.pods.find((p) => p.name === n)!);
  const failed = parked(state);
  return (
    <section aria-label="Pods without a node" className="rounded-[14px] border border-line bg-[#080808] p-3">
      <h2 className="m-0 mb-2 text-[13px] font-semibold text-white">
        Pending <span className="font-normal text-soft">pods without a node</span>
      </h2>
      <ul className="m-0 flex min-h-[60px] list-none flex-wrap items-stretch gap-2 p-0">
        {queued.map((p, i) => (
          <Waiting key={p.name} pod={p} label={state.cycle?.pod === p.name ? "Being scheduled" : i === 0 ? "Next" : `Number ${i + 1} in the queue`} active={state.cycle?.pod === p.name} onRun={onRun} />
        ))}
        {failed.map((p) => (
          <Failed key={p.name} pod={p} ways={fixes(state, p)} onRun={onRun} />
        ))}
        {!queued.length && !failed.length && <li className="self-center text-[13px] text-soft">Empty. Every pod has a node.</li>}
      </ul>
    </section>
  );
}

const Dot = ({ color }: { color: string }) => <span className="inline-block size-2 flex-none rounded-full" style={{ background: color }} aria-hidden="true" />;
const size = (p: Pod) => (p.cpu || p.mem ? `${fmtCpu(p.cpu)} cpu, ${fmtMem(p.mem)}` : "no requests");

function Needs({ pod }: { pod: Pod }) {
  return (
    <span className="font-mono text-[11px] text-soft">
      {size(pod)}
      {Object.entries(pod.selector).map(([k, v]) => (
        <span key={k}>
          {" "}· needs label <span className="text-k-native">{k}={v}</span>
        </span>
      ))}
      {pod.tolerations.map((t) => (
        <span key={t.key}>
          {" "}· tolerates <span className="text-k-timer">{t.key}={t.value}</span>
        </span>
      ))}
    </span>
  );
}

function Waiting({ pod, label, active, onRun }: { pod: Pod; label: string; active: boolean; onRun: (cmd: string) => void }) {
  return (
    <li data-pod={pod.name} data-at="queue" className="min-w-0 max-sm:w-full">
      <button
        type="button"
        className="ks-pod flex h-full flex-col justify-center gap-0.5 px-3 py-2"
        style={active ? { borderColor: "var(--color-k-timer)" } : undefined}
        aria-label={`Pod ${pod.name}, Pending, ${size(pod)}. ${label}. Press to delete.`}
        onClick={() => onRun(`kubectl delete pod ${pod.name}`)}
      >
        <span className="flex flex-wrap items-center gap-x-2">
          <Dot color="var(--color-k-timer)" />
          <span className="font-mono text-[12px] text-white">{pod.name}</span>
          <span className={`text-[12px] ${active ? "text-k-timer" : "text-soft"}`}>{label}</span>
        </span>
        <span className={active ? "" : "max-sm:hidden"}>
          <Needs pod={pod} />
        </span>
      </button>
    </li>
  );
}

function Failed({ pod, ways, onRun }: { pod: Pod; ways: string[]; onRun: (cmd: string) => void }) {
  return (
    <li data-pod={pod.name} data-at="queue" className="w-full min-w-0 rounded-[9px] border border-dashed bg-[#0f0f0f] px-3 py-2" style={{ borderColor: "color-mix(in srgb, var(--color-k-async) 55%, transparent)" }}>
      <p className="m-0 flex flex-wrap items-center gap-x-2">
        <Dot color="var(--color-k-async)" />
        <span className="font-mono text-[12px] text-white">{pod.name}</span>
        <Needs pod={pod} />
      </p>
      <p className="m-0 mt-1 font-mono text-[11.5px] leading-[1.5] break-words text-[#e6e6e6]">
        <span className="text-k-async">FailedScheduling</span> {pod.failed}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-soft">
        {ways.length > 1 ? "Any of these would fix it:" : ways.length ? "This would fix it:" : "No single change fixes this."}
        {ways.map((cmd) => (
          <button key={cmd} type="button" className="kc-chip font-mono text-[11px] text-white" onClick={() => onRun(cmd)}>
            {cmd.replace("kubectl ", "")}
          </button>
        ))}
        <button type="button" className="kc-chip text-[11px]" onClick={() => onRun(`kubectl delete pod ${pod.name}`)}>
          Delete the pod
        </button>
      </div>
    </li>
  );
}

/* ---------- a node ---------- */

function NodeBox({ state, node, index, onRun }: { state: State; node: Node; index: number; onRun: (cmd: string) => void }) {
  const { cycle } = state;
  const verdict = cycle?.verdicts.find((v) => v.node === node.name);
  const pods = podsOn(state, node.name);
  const used = requested(state, node.name);
  const live = liveUse(state, node.name);
  const placed = cycle?.phase === "bind" || cycle?.phase === "run";
  // a node ruled out by a taint, a selector or a cordon never gets to the size check, so nothing is drawn there
  const sized = verdict?.reasons.every((r) => r.short.startsWith("Insufficient"));
  const incoming = sized && !placed ? state.pods.find((p) => p.name === cycle?.pod) : undefined;
  const wins = cycle?.winner === node.name;
  const look = !verdict ? "" : verdict.reasons.length ? "ks-out" : wins ? "ks-win" : "ks-ok";

  return (
    <li className={`ks-node ${look}`} aria-label={`Node ${node.name}`}>
      <div className="grid grid-cols-[auto_1fr_auto] items-baseline gap-x-3 pt-3 pb-2 lg:grid-cols-[1fr_auto]">
        <h3 className="m-0 text-[15px] font-semibold text-white">{node.name}</h3>
        <span className={`text-[12px] max-lg:order-3 ${node.cordoned ? "text-k-timer" : "text-soft"}`}>{node.cordoned ? "Cordoned" : "Ready"}</span>
        <p className="m-0 flex min-w-0 flex-col font-mono text-[11px] leading-[1.5] break-words text-soft lg:col-span-2 lg:mt-1">
          {Object.entries(node.labels).map(([k, v]) => (
            <span key={k}>
              label <span className="text-k-native">{k}={v}</span>
            </span>
          ))}
          {node.taints.map((t) => (
            <span key={t.key + t.effect}>
              taint <span className="text-k-timer">{taintText(t)}</span>
            </span>
          ))}
          {!Object.keys(node.labels).length && !node.taints.length && <span>no labels, no taints</span>}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 pb-3 lg:grid-cols-1 lg:gap-2">
        <Bar name="cpu" pods={pods} of="cpu" used={used.cpu} total={node.cpu} live={live.cpu} fmt={fmtCpu} incoming={incoming} />
        <Bar name="memory" pods={pods} of="mem" used={used.mem} total={node.mem} live={live.mem} fmt={fmtMem} incoming={incoming} />
      </div>

      <div className="flex min-h-[50px] flex-col justify-center border-y border-line py-1.5 lg:min-h-[58px] lg:py-2" style={{ "--i": index } as CSSProperties}>
        <VerdictText key={`${cycle?.pod}-${verdict?.score ? "score" : cycle?.phase === "pick" ? "pick" : "filter"}`} verdict={verdict} phase={cycle?.phase} wins={wins} node={node} used={used} />
      </div>

      <div className="ks-pods">
        <ul className={`m-0 grid list-none content-start gap-1.5 px-0 py-3 ${pods.length > 4 ? "ks-many" : ""}`} aria-label={`Pods on ${node.name}`}>
          {pods.map((p) => (
            <PodRow key={p.name} pod={p} fresh={wins && cycle?.pod === p.name} onRun={onRun} />
          ))}
          {!pods.length && <li className="text-[12px] text-soft">No pods</li>}
        </ul>
      </div>
    </li>
  );
}

function Bar({
  name,
  pods,
  of,
  used,
  total,
  live,
  fmt,
  incoming,
}: {
  name: string;
  pods: Pod[];
  of: "cpu" | "mem";
  used: number;
  total: number;
  live: number;
  fmt: (n: number) => string;
  incoming: Pod | undefined;
}) {
  const w = (n: number) => `${Math.min(100, (n / total) * 100)}%`;
  const over = !!incoming && incoming[of] > total - used;
  return (
    <div className="min-w-0">
      <p className="m-0 mb-1 flex flex-wrap justify-between gap-x-2 text-[12px] leading-tight text-soft">
        <span>{name}</span>
        <span className="font-mono text-[11px]">
          <span className="text-white">{fmt(used)}</span> of {fmt(total)}
        </span>
      </p>
      <div className="ks-bar" role="img" aria-label={`${name}: ${fmt(used)} of ${fmt(total)} requested, live use ${fmt(live)}`}>
        {pods.map((p) => p[of] > 0 && <i key={p.name} className={p.phase === "Terminating" ? "ks-leaving" : p.phase === "Creating" ? "ks-new" : ""} style={{ width: w(p[of]) }} />)}
        {incoming && incoming[of] > 0 && <i key="incoming" className={`ks-ghost ${over ? "ks-over" : ""}`} style={{ width: w(over ? Math.max(total - used, total * 0.06) : incoming[of]) }} />}
        {live > 0 && <b className="ks-live" style={{ left: w(live) }} />}
      </div>
    </div>
  );
}

function VerdictText({ verdict, phase, wins, node, used }: { verdict: Verdict | undefined; phase: CyclePhase | undefined; wins: boolean; node: Node; used: { cpu: number; mem: number } }) {
  if (!verdict) return <p className="m-0 text-[12px] text-soft">{phase === "pick" ? "Not checked yet" : "Waiting for the next pod"}</p>;

  if (verdict.reasons.length) {
    return (
      <div className="ks-verdict">
        {verdict.reasons.map((r) => (
          <p key={r.short} className="m-0 text-[13px] leading-[1.35] text-k-async">
            <span aria-hidden="true">✕ </span>
            {r.short}
            <span className="block font-mono text-[11px] break-words text-body">{r.detail}</span>
          </p>
        ))}
      </div>
    );
  }

  const { score } = verdict;
  if (score) {
    return (
      <div className="ks-verdict flex items-center gap-3">
        <span className={`text-[32px] leading-none font-light tracking-[-0.03em] ${wins ? "text-k-net" : "text-white"}`}>{score.total}</span>
        <p className="m-0 text-[13px] leading-[1.35]">
          <span className={wins ? "text-k-net" : "text-soft"}>{wins ? "✓ Best score" : "Score"}</span>
          <span className="block font-mono text-[11px] text-body">
            cpu {score.cpu}, memory {score.mem}
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className="ks-verdict">
      <p className={`m-0 text-[13px] leading-[1.35] ${wins ? "text-k-net" : "text-white"}`}>
        <span aria-hidden="true">✓ </span>
        {wins ? "The only one left" : "Fits"}
        {!wins && (
          <span className="block font-mono text-[11px] text-body">
            {fmtCpu(node.cpu - used.cpu)}, {fmtMem(node.mem - used.mem)} free
          </span>
        )}
      </p>
    </div>
  );
}

const PHASE: Record<Pod["phase"], [string, string]> = {
  Pending: ["Pending", "var(--color-k-timer)"],
  Creating: ["Starting", "var(--color-k-timer)"],
  Running: ["Running", "var(--color-k-net)"],
  Terminating: ["Terminating", "var(--color-muted)"],
};

function PodRow({ pod, fresh, onRun }: { pod: Pod; fresh: boolean; onRun: (cmd: string) => void }) {
  const [phase, color] = PHASE[pod.phase];
  const leaving = pod.phase === "Terminating";
  return (
    <li data-pod={pod.name} data-at={pod.node} className="min-w-0">
      <button
        type="button"
        className={`ks-pod px-2 py-1 ${fresh ? "ks-fresh" : ""} ${leaving ? "ks-leaving" : ""}`}
        disabled={leaving}
        title={pod.name}
        aria-label={`Pod ${pod.name}, ${phase}, ${size(pod)}. Press to delete.`}
        onClick={() => onRun(`kubectl delete pod ${pod.name}`)}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Dot color={color} />
          <span className={`truncate font-mono text-[11px] text-[#e6e6e6] ${leaving ? "line-through" : ""}`}>{pod.name}</span>
        </span>
        <span className="block truncate pl-3.5 font-mono text-[10.5px] text-soft">{pod.phase === "Running" ? size(pod) : phase}</span>
      </button>
    </li>
  );
}

/* ---------- quick actions: the main scenarios, each one flips to its opposite ---------- */

function quickActions(s: State): QuickAction[] {
  const node = (n: string) => s.nodes.find((x) => x.name === n);
  const has = (p: string) => s.pods.some((x) => x.name === p);
  const [one, two, three] = [node("node-1"), node("node-2"), node("node-3")];
  const batch = three?.taints.some((t) => t.key === "dedicated");
  const evict = one?.taints.some((t) => t.key === "maintenance");
  return [
    { label: "Run a pod that is too big", cmd: "kubectl apply -f big.yaml", disabled: has("big") },
    { label: "Run a pod that needs an SSD", cmd: "kubectl apply -f ssd.yaml", disabled: has("db") },
    { label: "Run a pod that tolerates the taint", cmd: "kubectl apply -f batch.yaml", disabled: has("etl") },
    { label: one?.cordoned ? "Uncordon node-1" : "Cordon node-1", cmd: `kubectl ${one?.cordoned ? "uncordon" : "cordon"} node-1`, disabled: !one },
    { label: two?.cordoned ? "Uncordon node-2" : "Drain node-2", cmd: `kubectl ${two?.cordoned ? "uncordon" : "drain"} node-2`, disabled: !two },
    { label: evict ? "Lift NoExecute on node-1" : "NoExecute on node-1", cmd: evict ? "kubectl taint node node-1 maintenance-" : "kubectl taint node node-1 maintenance=true:NoExecute", disabled: !one },
    { label: batch ? "Untaint node-3" : "Taint node-3", cmd: `kubectl taint node node-3 dedicated${batch ? "-" : "=batch:NoSchedule"}`, disabled: !three },
    { label: "Add a node", cmd: "add-node", disabled: s.nodes.length >= 4 },
    { label: "See live use", cmd: "kubectl top nodes" },
    { label: "Reset", cmd: "reset" },
  ];
}
