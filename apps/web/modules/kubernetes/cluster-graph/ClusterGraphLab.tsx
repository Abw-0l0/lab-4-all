"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { COL_X, NODE_H, NODE_W, WIDTH, curve, layout } from "./layout";
import { HELP, exec, settle, shop, tick, type Cluster, type PodPhase } from "./sim";

const TICK_MS = 750;

const PHASE_COLOR: Record<PodPhase, string> = {
  Pending: "var(--color-k-timer)",
  Running: "var(--color-k-net)",
  CrashLoop: "var(--color-k-async)",
  Terminating: "var(--color-muted)",
};

interface Line {
  text: string;
  kind: "cmd" | "out" | "err";
}

const initial = (): Cluster => settle(shop());

export default function ClusterGraphLab() {
  const [cluster, setCluster] = useState<Cluster>(initial);
  const [lines, setLines] = useState<Line[]>([{ text: "Type help for commands, or click a pod to delete it.", kind: "out" }]);
  const [input, setInput] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  // the control plane: one controller pass per tick until the cluster is settled
  useEffect(() => {
    const next = tick(cluster);
    if (next === cluster) return;
    const id = setTimeout(() => setCluster(next), TICK_MS);
    return () => clearTimeout(id);
  }, [cluster]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  const view = useMemo(() => layout(cluster), [cluster]);
  const settled = tick(cluster) === cluster;

  const run = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    if (cmd === "reset") {
      setCluster(initial());
      setLines([{ text: `$ ${cmd}`, kind: "cmd" }, { text: "cluster reset", kind: "out" }]);
      return;
    }
    const res = exec(cluster, cmd);
    setCluster(res.cluster);
    const printed: Line[] = res.out.map((text) => ({ text, kind: res.ok ? "out" : "err" }));
    setLines((l) => [...l, { text: `$ ${cmd}`, kind: "cmd" } as Line, ...printed].slice(-60));
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    run(input);
    setInput("");
  };

  const firstWebPod = cluster.pods.find((p) => p.owner.startsWith("web-") && p.phase === "Running");
  const quick: { label: string; cmd: string; disabled?: boolean }[] = [
    { label: "Apply shop", cmd: "kubectl apply -f shop.yaml" },
    { label: "Scale web to 5", cmd: "kubectl scale deploy/web --replicas=5" },
    { label: "Delete a web pod", cmd: firstWebPod ? `kubectl delete pod ${firstWebPod.name}` : "", disabled: !firstWebPod },
    { label: "Break web selector", cmd: "kubectl set selector svc/web app=nope" },
    { label: "Delete web", cmd: "kubectl delete deploy web" },
    { label: "Reset", cmd: "reset" },
  ];

  const heads: [string, number][] = [
    ["Deployment", COL_X.deployment],
    ["ReplicaSet", COL_X.replicaset],
    ["Pod", COL_X.pod],
    ["Service", COL_X.service],
  ];

  return (
    <div className="flex h-dvh w-full flex-col bg-black text-[#e6e6e6]">
      <header className="flex flex-none items-center justify-between gap-4 px-5 pt-[clamp(16px,3vh,32px)] sm:px-8">
        <div className="flex min-w-0 flex-col gap-1">
          <Link href="/kubernetes" className="text-[13px] text-soft no-underline hover:text-white" aria-label="Back to Kubernetes">
            ← Kubernetes
          </Link>
          <h1 className="m-0 text-[clamp(22px,2.4vw,32px)] leading-none font-extralight tracking-[-0.03em] text-white">
            <b className="font-extrabold">Cluster</b> graph
          </h1>
        </div>
        <span className="flex flex-none items-center gap-2 text-[12px] text-soft" role="status">
          <span className="inline-block size-2 rounded-full" style={{ background: settled ? "var(--color-k-net)" : "var(--color-k-timer)" }} aria-hidden="true" />
          {settled ? "Settled" : "Reconciling…"}
        </span>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 px-5 py-4 sm:px-8 lg:grid-cols-[1fr_minmax(320px,380px)]">
        <section aria-label="Cluster graph" className="no-bar min-h-0 overflow-auto rounded-[18px] border border-line bg-card p-3">
          <svg viewBox={`-8 0 ${WIDTH + 16} ${view.height}`} className="block h-auto w-full min-w-[640px]" role="group" aria-label="Deployments, ReplicaSets, pods and Services">
            {heads.map(([t, x]) => (
              <text key={t} x={x} y={14} className="kc-head">
                {t.toUpperCase()}
              </text>
            ))}

            {view.edges.map((e) => (
              <path key={e.key} d={curve(e.from, e.to)} className={`kc-edge ${e.kind === "selects" ? "kc-select" : ""} ${e.faded ? "kc-faded" : ""}`} />
            ))}

            {view.deployments.map((n) => (
              <g key={n.key} className="kc-node" style={{ transform: `translate(${n.x}px, ${n.y}px)` }}>
                <rect width={NODE_W} height={NODE_H} rx={10} fill="#0a0a0a" stroke="var(--color-k-fn)" />
                <text x={12} y={16} className="kc-label">{n.label}</text>
                <text x={12} y={30} className="kc-sub">{n.sub}</text>
              </g>
            ))}

            {view.replicaSets.map((n) => (
              <g key={n.key} className="kc-node" style={{ transform: `translate(${n.x}px, ${n.y}px)` }}>
                <rect width={NODE_W} height={NODE_H} rx={10} fill="#0a0a0a" stroke="var(--color-k-micro)" />
                <text x={12} y={24} className="kc-label">{n.label}</text>
              </g>
            ))}

            {view.pods.map((n) => (
              <g
                key={n.key}
                className={`kc-node kc-pod ${n.phase === "Terminating" ? "kc-dying" : ""}`}
                style={{ transform: `translate(${n.x}px, ${n.y}px)` }}
                role="button"
                tabIndex={0}
                aria-label={`Pod ${n.label}, ${n.sub}. Press to delete.`}
                onClick={() => run(`kubectl delete pod ${n.label}`)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    run(`kubectl delete pod ${n.label}`);
                  }
                }}
              >
                <rect width={NODE_W} height={NODE_H} rx={10} fill="#0a0a0a" stroke={PHASE_COLOR[n.phase]} />
                <circle cx={14} cy={NODE_H / 2} r={4} fill={PHASE_COLOR[n.phase]} />
                <text x={26} y={16} className="kc-label">{n.label}</text>
                <text x={26} y={30} className="kc-sub" fill={PHASE_COLOR[n.phase]}>{n.sub}</text>
              </g>
            ))}

            {view.services.map((n) => (
              <g key={n.key} className="kc-node" style={{ transform: `translate(${n.x}px, ${n.y}px)` }}>
                <rect width={NODE_W} height={NODE_H} rx={10} fill="#0a0a0a" stroke={n.endpoints ? "var(--color-k-native)" : "var(--color-k-async)"} strokeDasharray={n.endpoints ? undefined : "4 3"} />
                <text x={12} y={16} className="kc-label">svc/{n.label}</text>
                <text x={12} y={30} className="kc-sub" fill={n.endpoints ? undefined : "var(--color-k-async)"}>
                  {n.endpoints ? `${n.endpoints} endpoint${n.endpoints === 1 ? "" : "s"} · ${n.selector}` : `no endpoints · ${n.selector}`}
                </text>
              </g>
            ))}
          </svg>
        </section>

        <section aria-label="Terminal" className="flex min-h-[260px] min-w-0 flex-col gap-3 rounded-[18px] border border-line bg-card p-3 lg:min-h-0">
          <div ref={logRef} className="no-bar min-h-0 flex-1 overflow-y-auto font-mono text-[12px] leading-[1.6]" aria-live="polite">
            {lines.map((l, i) => (
              <div key={i} className={`whitespace-pre-wrap ${l.kind === "cmd" ? "text-white" : l.kind === "err" ? "text-k-async" : "text-body"}`}>
                {l.text}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            {quick.map((q) => (
              <button key={q.label} type="button" className="kc-chip" disabled={q.disabled} onClick={() => run(q.cmd)}>
                {q.label}
              </button>
            ))}
          </div>

          <form onSubmit={onSubmit} className="flex items-center gap-2 rounded-full border border-[#1f1f1f] bg-[#0a0a0a] px-4">
            <span className="font-mono text-[12px] text-accent" aria-hidden="true">$</span>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="kubectl command"
              placeholder={HELP[2]}
              spellCheck={false}
              autoComplete="off"
              className="min-h-11 min-w-0 flex-1 border-0 bg-transparent font-mono text-[12px] text-white outline-none placeholder:text-[#4a4a4a]"
            />
          </form>
        </section>
      </main>
    </div>
  );
}
