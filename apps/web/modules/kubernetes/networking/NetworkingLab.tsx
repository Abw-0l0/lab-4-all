"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { KubeFrame, Terminal, useLines, type QuickAction, type Tone } from "../ui";
import {
  INGRESS,
  LAPTOP_IP,
  NODES,
  WEB_LB_IP,
  endpoints,
  exec,
  initial,
  labelText,
  selected,
  tick,
  type ExecResult,
  type Hop,
  type Net,
  type NodeName,
  type Place,
  type Pod,
  type Service,
  type Trace,
} from "./sim";
import { line, rest, route, settle, wiring, type Box, type Geometry, type Point } from "./wires";
import "./networking.css";

const CURL_WEB = "kubectl exec client -- curl web";
const START_MS = 1600; // how long a new pod takes to become ready

/** one stop in the playback: a hop of the packet, or the change that came before it */
interface Step {
  title: string;
  why: string;
  hop?: Hop;
  /** the Service this step is about */
  service?: string;
}
interface Playback {
  steps: Step[];
  trace?: Trace;
}

const playback = (r: ExecResult): Playback => ({
  steps: [...(r.note ? [{ title: "Change", why: r.note, service: r.service }] : []), ...(r.trace?.hops ?? []).map((hop): Step => ({ title: hop.title, why: hop.why, hop, service: hop.service }))],
  trace: r.trace,
});

// the lab opens on a finished "curl web", so the first hop is on screen at once (fixed, so server and browser agree)
const FIRST = exec(initial(), CURL_WEB);
const FIRST_PLAYBACK = playback(FIRST);
const WELCOME = [`$ ${CURL_WEB}`, ...FIRST.out, "", "This terminal is outside the cluster. Press a button, or type help."].join("\n");

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- addresses: the colour says which kind of address it is ---------- */

const kindOf = (addr: string) => (addr.startsWith("10.96.") ? "svc" : addr.startsWith("10.244.") ? "pod" : "real");

function Addr({ value, was, className = "" }: { value: string; was?: string; className?: string }) {
  return (
    <span className={`kn-addr ${className}`}>
      {was && (
        <>
          <s className="kn-was">{was}</s>
          <span className="kn-swap" aria-label="becomes">⟶</span>
        </>
      )}
      <span className={`kn-${kindOf(value)} ${was ? "kn-new" : ""}`}>{value}</span>
    </span>
  );
}

/** the addresses on the packet, shown where the packet is */
function Tag({ hop, full }: { hop: Hop; full?: boolean }) {
  return (
    <span className={`kn-tag ${hop.ok ? "" : "kn-bad"} ${full ? "kn-tag-full" : ""}`}>
      <span className={hop.wasSrc ? "kn-line kn-changed" : "kn-line"}>
        <i>from</i> <Addr value={hop.src} was={full ? hop.wasSrc : undefined} />
      </span>
      <span className={hop.wasDst ? "kn-line kn-changed" : "kn-line"}>
        <i>to</i> <Addr value={hop.dst} was={full ? hop.wasDst : undefined} />
      </span>
    </span>
  );
}

/* ---------- records: what the cluster knows, not places a packet visits ---------- */

/** which of the Service's three ports the packet is addressed to right now */
const portInUse = (svc: Service, hop?: Hop): "nodePort" | "port" | "targetPort" | undefined => {
  if (!hop || hop.service !== svc.name) return undefined;
  const addr = hop.reply ? hop.src : hop.dst;
  if (addr === `${svc.clusterIP}:${svc.port}` || addr === `${WEB_LB_IP}:${svc.port}`) return "port";
  if (svc.nodePort && NODES.some((n) => addr === `${n.ip}:${svc.nodePort}`)) return "nodePort";
  return addr.startsWith("10.244.") && addr.endsWith(`:${svc.targetPort}`) ? "targetPort" : undefined;
};

function WebCard({ net, svc, hop, active }: { net: Net; svc: Service; hop?: Hop; active: boolean }) {
  const all = selected(net, svc);
  const ready = endpoints(net, svc);
  const use = portInUse(svc, hop);
  const cells = [
    { key: "nodePort", value: svc.nodePort ?? "none", hint: "on every node" },
    { key: "port", value: svc.port, hint: "on the Service" },
    { key: "targetPort", value: svc.targetPort, hint: "in the pod" },
  ];
  return (
    <section className={`kn-record kn-web ${active ? "kn-on" : ""} ${ready.length ? "" : "kn-empty"}`} aria-label={`Service ${svc.name}`}>
      <div className="kn-web-main">
        <h2 className="kn-h">
          Service <b>{svc.name}</b> <span className="kn-type">{svc.type}</span>
        </h2>
        <p className="kn-vip">
          <span className="kn-svc">{svc.clusterIP}</span>
          <span className="kn-dim">
            <span className="kn-wide">ClusterIP, </span>stays the same
          </span>
        </p>
        <dl className="kn-ports">
          {cells.map((c) => (
            <div key={c.key} className={`${use === c.key ? "kn-use" : ""} ${c.value === "none" ? "kn-off" : ""}`}>
              <dt>{c.key}</dt>
              <dd>{c.value}</dd>
              <dd className="kn-hint">{c.hint}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="kn-eps">
        <h3 className="kn-sub">
          <b>Endpoints</b> <span className="kn-wide">ready pods with </span>
          <span className={all.length ? "" : "kn-async"}>{labelText(svc.selector)}</span>
        </h3>
        <ul>
          {all.map((p) => {
            const addr = `${p.ip}:${svc.targetPort}`;
            const chosen = active && (hop?.dst === addr || hop?.src === addr || hop?.wasSrc === addr);
            return (
              <li key={p.name} className={`${chosen ? "kn-chosen" : ""} ${p.ready ? "" : "kn-skip"}`}>
                <span className={p.ready ? "kn-pod" : ""}>{addr}</span>
                <span className="kn-dim">{chosen ? "picked" : p.ready ? "ready" : <><span className="kn-wide">not ready, </span>skipped</>}</span>
              </li>
            );
          })}
          {all.length === 0 && <li className="kn-none">None. No pod has this label.</li>}
        </ul>
      </div>
    </section>
  );
}

function ApiCard({ net, svc, active }: { net: Net; svc: Service; active: boolean }) {
  const n = endpoints(net, svc).length;
  return (
    <section className={`kn-record ${active ? "kn-on" : ""} ${n ? "" : "kn-empty"}`} aria-label={`Service ${svc.name}`}>
      <h2 className="kn-h">
        Service <b>{svc.name}</b> <span className="kn-type">{svc.type}</span>
      </h2>
      <p className="kn-small">
        <span className="kn-svc">{svc.clusterIP}:{svc.port}</span>
        <span className="kn-dim">{n ? `${n} endpoint${n === 1 ? "" : "s"}, targetPort ${svc.targetPort}` : `no endpoints for ${labelText(svc.selector)}`}</span>
      </p>
    </section>
  );
}

function IngressCard({ hop, atController }: { hop?: Hop; atController: boolean }) {
  return (
    <section className={`kn-record ${atController ? "kn-on" : ""}`} aria-label="Ingress">
      <h2 className="kn-h">
        Ingress <b>{INGRESS.host}</b>
      </h2>
      <p className="kn-small">
        {INGRESS.rules.map((r) => (
          <span key={r.path} className={atController && hop?.service === r.service ? "kn-use-text" : "kn-dim"}>
            {r.path} ⟶ svc/{r.service}
          </span>
        ))}
      </p>
    </section>
  );
}

/* ---------- places: boxes a packet really passes through ---------- */

const ROLE: Partial<Record<Pod["app"], string>> = { client: "runs curl", coredns: "cluster DNS", ingress: "ingress controller" };

function PodRow({ pod, hop, picked }: { pod: Pod; hop?: Hop; picked: boolean }) {
  const state = pod.starting ? "starting" : pod.ready ? "ready" : "not ready";
  return (
    <li data-kn-at={`pod:${pod.name}`} className={`kn-place kn-podrow ${pod.ready ? "" : "kn-down"} ${hop ? "kn-here" : ""} ${hop && !hop.ok ? "kn-fail" : ""} ${picked ? "kn-target" : ""}`}>
      <span className={`kn-dot ${pod.starting ? "kn-starting" : pod.ready ? "" : "kn-unready"}`} aria-hidden="true" />
      <span className="kn-id">
        <span className="kn-name">{pod.name}</span>
        <span className="kn-meta">
          <span className="kn-pod">{pod.ip}</span>
          <span className={pod.ready ? "kn-extra kn-wide" : "kn-warn"}>{ROLE[pod.app] ?? state}</span>
          {pod.hits > 0 && (
            <span className="kn-hits">
              <span className="kn-narrow">×</span>
              {pod.hits}
              <span className="kn-wide"> answered</span>
            </span>
          )}
        </span>
      </span>
      {hop && <Tag hop={hop} />}
    </li>
  );
}

function RulesBox({ net, node, hop }: { net: Net; node: string; hop?: Hop }) {
  return (
    <div data-kn-at={`rules:${node}`} className={`kn-place kn-rules ${hop ? "kn-here" : ""} ${hop && !hop.ok ? "kn-fail" : ""}`}>
      <span className="kn-rules-h">
        kube-proxy<span className="kn-wide"> rules on {node}</span>
      </span>
      {hop ? (
        <Tag hop={hop} full />
      ) : (
        <span className="kn-rulelist">
          {net.services.map((s) => {
            const n = endpoints(net, s).length;
            return (
              <span key={s.name} className="kn-line">
                <span className="kn-wide">
                  <span className="kn-svc">{s.clusterIP}:{s.port}</span>
                  {s.nodePort ? ` or :${s.nodePort}` : ""}
                </span>
                <span className="kn-narrow">{s.name}</span> ⟶ <span className={n ? "" : "kn-async"}>{n > 1 ? <><span className="kn-wide">one of </span>{n} pods</> : n ? "1 pod" : "refuse"}</span>
              </span>
            );
          })}
        </span>
      )}
    </div>
  );
}

/* ---------- the packet and its wires ---------- */

/** boxes relative to the drawing, read from the page because rows wrap and resize */
function measure(root: HTMLElement): Geometry | undefined {
  const base = root.getBoundingClientRect();
  const box = (el: Element): Box => {
    const r = el.getBoundingClientRect();
    const node = el.closest<HTMLElement>("[data-kn-node]")?.dataset.knNode as NodeName | undefined;
    return { left: r.left - base.left, right: r.right - base.left, top: r.top - base.top, bottom: r.bottom - base.top, node };
  };
  const at: Record<string, Box> = {};
  for (const el of root.querySelectorAll<HTMLElement>("[data-kn-at]")) at[el.dataset.knAt!] = box(el);
  const [n1, n2] = ["node-1", "node-2"].map((n) => root.querySelector(`[data-kn-node="${n}"]`));
  if (!n1 || !n2) return undefined;
  return { width: base.width, height: base.height, at, nodes: { "node-1": box(n1), "node-2": box(n2) } };
}

/** wires followed to reach step i, through any places that need no hop of their own */
function pathTo(g: Geometry, steps: Step[], i: number): Point[] | undefined {
  const [from, hop] = [steps[i - 1]?.hop, steps[i]?.hop];
  if (!from || !hop || from.at === hop.at) return undefined;
  const stops: Place[] = [from.at, ...(hop.via ?? []), hop.at];
  const parts = stops.slice(1).map((to, k) => route(g, stops[k]!, to));
  return parts.every((p) => p) ? parts.flatMap((p) => p!) : undefined;
}

function Wires({ g, steps, index }: { g: Geometry; steps: Step[]; index: number }) {
  const dot = useRef<SVGGElement>(null);
  const shown = useRef({ steps, index });
  const hop = steps[index]?.hop;
  const path = pathTo(g, steps, index);
  const past = steps.slice(0, index).map((_, i) => pathTo(g, steps, i)).filter((p) => p !== undefined);
  const track = path && hop?.at !== "lost" ? settle(path) : path;
  const end = track?.at(-1) ?? (hop ? rest(g, hop.at) : undefined);

  // glide along the wires when the playback moves one step forward; any other jump just lands
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { steps, index };
    if (!dot.current || !track || before.steps !== steps || index !== before.index + 1 || calm()) return;
    const lengths = track.map((p, i) => (i ? Math.hypot(p.x - track[i - 1]!.x, p.y - track[i - 1]!.y) : 0));
    const total = lengths.reduce((a, b) => a + b, 0);
    if (!total) return;
    let run = 0;
    const frames = track.map((p, i) => ({ transform: `translate(${p.x}px, ${p.y}px)`, offset: Math.min(1, (run += lengths[i]!) / total) }));
    const anim = dot.current.animate(frames, { duration: Math.min(1300, 350 + total * 1.6), easing: "ease-in-out" });
    return () => anim.cancel();
  }, [steps, index]); // only a step change starts the glide, not a resize

  return (
    <svg className="kn-wires" width={g.width} height={g.height} viewBox={`0 0 ${g.width} ${g.height}`} aria-hidden="true">
      <path d={wiring(g)} className="kn-wire" />
      {past.map((p, i) => (
        <path key={i} d={line(p)} className="kn-past" />
      ))}
      {path && hop && <path d={line(path)} className={`kn-now ${hop.reply ? "kn-reply" : ""} ${hop.ok ? "" : "kn-bad"}`} />}
      {hop && end && (
        <g ref={dot} className={`kn-packet kn-p-${kindOf(hop.dst)} ${hop.reply ? "kn-reply" : ""} ${hop.ok ? "" : "kn-bad"}`} style={{ transform: `translate(${end.x}px, ${end.y}px)` }}>
          <circle r={hop.ok ? 6.5 : 9} />
          {!hop.ok && <path d="M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5" />}
        </g>
      )}
    </svg>
  );
}

/* ---------- the lab ---------- */

export default function NetworkingLab() {
  const [net, setNet] = useState<Net>(FIRST.state);
  const [{ steps, trace }, setPlayback] = useState<Playback>(FIRST_PLAYBACK);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [geo, setGeo] = useState<Geometry>();
  const { lines, print } = useLines(WELCOME);
  const lab = useRef<HTMLDivElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLOListElement>(null);
  /** explanations already shown: a repeated hop needs less reading time */
  const seen = useRef(new Set<string>());

  const step = steps[index];
  const hop = step?.hop;
  const last = steps.length - 1;
  const hasHops = trace !== undefined;

  // people who ask for less motion start paused and step by hand
  useEffect(() => {
    if (calm()) setPlaying(false);
  }, []);

  useEffect(() => {
    if (!playing) return;
    if (index >= last || !step) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(
      () => {
        seen.current.add(step.why);
        setIndex(index + 1);
      },
      seen.current.has(step.why) ? 1900 : 1400 + step.why.length * 32,
    );
    return () => clearTimeout(id);
  }, [playing, index, last, step]);

  // new pods pass their readiness check after a moment
  useEffect(() => {
    if (tick(net) === net) return;
    const id = setTimeout(() => setNet(tick), START_MS);
    return () => clearTimeout(id);
  }, [net]);

  const remeasure = useCallback(() => {
    if (drawing.current) setGeo(measure(drawing.current));
  }, []);
  useLayoutEffect(remeasure, [remeasure, net, index, steps]);
  useEffect(() => {
    const ro = new ResizeObserver(remeasure);
    if (drawing.current) ro.observe(drawing.current);
    return () => ro.disconnect();
  }, [remeasure]);

  // keep the current hop in view when the list is wider than the screen
  useEffect(() => {
    const list = strip.current;
    const item = list?.children[index] as HTMLElement | undefined;
    if (list && item) list.scrollTo({ left: item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2, behavior: calm() ? "auto" : "smooth" });
  }, [index, steps]);

  const show = (p: Playback) => {
    setPlayback(p);
    setIndex(0);
    setPlaying(p.steps.length > 1);
    // on small screens the picture is above the terminal: bring it back into view
    if (window.innerWidth < 1024) lab.current?.closest("section")?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
  };

  const run = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    if (cmd === "reset") {
      setNet(FIRST.state);
      show(FIRST_PLAYBACK);
      print(cmd, ["cluster reset"]);
      return;
    }
    const res = exec(net, cmd);
    setNet(res.state);
    for (const l of res.log ?? [{ cmd, out: res.out, ok: res.ok }]) print(l.cmd, l.out, l.ok);
    if (res.trace || res.note) show(playback(res));
  };

  const goTo = (i: number) => {
    setPlaying(false);
    setIndex(i);
  };
  const toggle = () => {
    if (index >= last) setIndex(0);
    setPlaying(!playing);
  };

  const web = net.services.find((s) => s.name === "web")!;
  const api = net.services.find((s) => s.name === "api")!;
  const webPods = net.pods.filter((p) => p.app === "web");
  const downPod = webPods.find((p) => !p.ready && !p.starting);
  const readyPod = webPods.find((p) => p.ready);
  const selectorOk = labelText(web.selector) === "app=web";
  const portOk = web.targetPort === 8080;
  const nodeUrl = `http://${NODES[0]!.ip}:${web.nodePort ?? 30080}`;
  const quick: QuickAction[] = [
    { label: "Curl web", cmd: CURL_WEB },
    { label: "Curl 20 times", cmd: "for i in $(seq 20); do kubectl exec client -- curl -s web; done | sort | uniq -c" },
    { label: "Delete a pod", cmd: readyPod ? `kubectl delete pod ${readyPod.name}` : "", disabled: !readyPod },
    downPod
      ? { label: "Make it ready", cmd: `kubectl exec ${downPod.name} -- touch /tmp/ready && ${CURL_WEB}` }
      : { label: "Unready pod", cmd: readyPod ? `kubectl exec ${readyPod.name} -- rm /tmp/ready && ${CURL_WEB}` : "", disabled: !readyPod },
    { label: selectorOk ? "Break selector" : "Fix selector", cmd: `kubectl set selector svc web app=${selectorOk ? "webb" : "web"} && ${CURL_WEB}` },
    { label: portOk ? "Wrong targetPort" : "Fix targetPort", cmd: `kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":${portOk ? 9090 : 8080}}]}}' && ${CURL_WEB}` },
    { label: "Wrong name", cmd: "kubectl exec client -- curl wbe" },
    { label: "ClusterIP from outside", cmd: `curl -m 5 http://${web.clusterIP}` },
    { label: "NodePort", cmd: web.nodePort ? `curl ${nodeUrl}` : `kubectl patch svc web -p '{"spec":{"type":"NodePort"}}' && curl ${nodeUrl}` },
    { label: "LoadBalancer", cmd: web.type === "LoadBalancer" ? `curl http://${WEB_LB_IP}` : `kubectl patch svc web -p '{"spec":{"type":"LoadBalancer"}}' && curl http://${WEB_LB_IP}` },
    { label: "Ingress /", cmd: `curl http://${INGRESS.host}/` },
    { label: "Ingress /api", cmd: `curl http://${INGRESS.host}/api` },
    { label: "Reset", cmd: "reset" },
  ];

  const hopCount = steps.filter((s) => s.hop).length;
  const hopNumber = steps.slice(0, index + 1).filter((s) => s.hop).length;
  const status: { label: string; tone: Tone } = !trace
    ? { label: net.pods.some((p) => p.starting) ? "Pod starting" : "Ready", tone: net.pods.some((p) => p.starting) ? "busy" : "ok" }
    : index < last
      ? { label: hopNumber ? `Hop ${hopNumber} of ${hopCount}` : "Changed", tone: "busy" }
      : { label: trace.outcome.label, tone: trace.outcome.ok ? "ok" : "bad" };

  const hopAt = (p: Place) => (hop?.at === p ? hop : undefined);
  const controller = net.pods.find((p) => p.app === "ingress")!;
  const targetAt = useMemo(() => {
    // a pod the rules just picked, before the packet gets there
    const ip = hop && !hop.reply && hop.wasDst ? hop.dst.split(":")[0] : undefined;
    return net.pods.find((p) => p.ip === ip)?.name;
  }, [hop, net.pods]);

  return (
    <KubeFrame title={["Services", "& networking"]} status={status} note={step?.why ?? ""} side={<Terminal lines={lines} quick={quick} placeholder={CURL_WEB} onRun={run} />}>
      <div ref={lab} className="kn-wrap">
        <div className="kn-lab">
          <div className="kn-records">
            <WebCard net={net} svc={web} hop={hop} active={step?.service === "web"} />
            <IngressCard hop={hop} atController={hop?.at === `pod:${controller.name}`} />
            <ApiCard net={net} svc={api} active={step?.service === "api"} />
          </div>

          <div ref={drawing} className="kn-net">
            <div className="kn-outside" role="group" aria-label="Outside the cluster">
              <div data-kn-at="laptop" className={`kn-place kn-out ${hopAt("laptop") || hop?.at === "lost" ? "kn-here" : ""} ${hopAt("laptop") && !hop!.ok ? "kn-fail" : ""}`}>
                <span className="kn-name">Your laptop</span>
                <span className="kn-real">{LAPTOP_IP}</span>
                {!hopAt("laptop") && !hopAt("lost") && <span className="kn-dim kn-wide">outside the cluster</span>}
                {(hopAt("laptop") ?? hopAt("lost")) && <Tag hop={hop!} />}
              </div>
              <div data-kn-at="lb" className={`kn-place kn-out ${hopAt("lb") ? "kn-here" : ""}`}>
                <span className="kn-name">Load balancer</span>
                <span className="kn-lbip">
                  <span className="kn-real">{INGRESS.lbIP}</span> <span className="kn-dim">Ingress</span>
                </span>
                {web.type === "LoadBalancer" && (
                  <span className="kn-lbip">
                    <span className="kn-real">{WEB_LB_IP}</span> <span className="kn-dim">svc/web</span>
                  </span>
                )}
                {hopAt("lb") && <Tag hop={hop!} />}
              </div>
            </div>

            {NODES.map((n) => (
              <section key={n.name} data-kn-node={n.name} className={`kn-node kn-${n.name}`} aria-label={n.name}>
                <h2 className="kn-node-h">
                  {n.name} <span className="kn-real">{n.ip}</span>
                </h2>
                <RulesBox net={net} node={n.name} hop={hopAt(`rules:${n.name}`)} />
                <ul className="kn-pods">
                  {net.pods
                    .filter((p) => p.node === n.name)
                    .map((p) => (
                      <PodRow key={p.name} pod={p} hop={hopAt(`pod:${p.name}`)} picked={targetAt === p.name} />
                    ))}
                </ul>
              </section>
            ))}

            {geo && <Wires g={geo} steps={steps} index={index} />}
          </div>

          <div className="kn-play">
            <div className="kn-controls">
              <button type="button" className="kc-chip" disabled={index === 0} onClick={() => goTo(index - 1)}>
                ← Back
              </button>
              <button type="button" className="kc-chip kn-primary" disabled={steps.length < 2} onClick={toggle}>
                {playing ? "Pause" : hasHops && index >= last ? "Replay" : "Play"}
              </button>
              <button type="button" className="kc-chip" disabled={index >= last} onClick={() => goTo(index + 1)}>
                Next →
              </button>
              {hasHops && (
                <p className={`kn-packet-now ${hop && !hop.ok ? "kn-bad" : ""}`}>
                  {hop && (
                    <>
                      <span className="kn-line">
                        <i>from</i> <Addr value={hop.src} was={hop.wasSrc} />
                      </span>
                      <span className="kn-line">
                        <i>to</i> <Addr value={hop.dst} was={hop.wasDst} />
                      </span>
                    </>
                  )}
                </p>
              )}
            </div>

            {hasHops ? (
              <ol ref={strip} className={`kn-strip no-bar ${steps.length > 7 ? "kn-tight" : ""}`} aria-label="Hops of this request">
                {steps.map((s, i) => (
                  <li key={i}>
                    <button type="button" className={`kn-hop ${i === index ? "kn-cur" : ""} ${i > index ? "kn-later" : ""} ${s.hop && !s.hop.ok ? "kn-bad" : ""}`} aria-current={i === index ? "step" : undefined} onClick={() => goTo(i)}>
                      <span className="kn-hop-t">
                        {s.hop && <span className="kn-n">{steps.slice(0, i + 1).filter((x) => x.hop).length}</span>}
                        {s.title}
                      </span>
                      {s.hop ? (
                        <>
                          <span className={s.hop.wasSrc ? "kn-line kn-changed" : "kn-line"}>
                            <Addr value={s.hop.src} />
                          </span>
                          <span className={s.hop.wasDst ? "kn-line kn-changed" : "kn-line"}>
                            <span aria-hidden="true">→ </span>
                            <Addr value={s.hop.dst} />
                          </span>
                        </>
                      ) : (
                        <span className="kn-line kn-dim">then request</span>
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="kn-idle">No request on the wire. Press Curl web to send one.</p>
            )}
          </div>

          <div className="kn-foot">
            <p className="kn-legend">
              <span><i className="kn-key-svc" />10.96 Service, virtual</span>
              <span><i className="kn-key-pod" />10.244 pod</span>
              <span><i className="kn-key-real" />192.168 real machine</span>
            </p>
            <p>Simplified: DNS is a Service too, client ports are hidden, and random picks repeat after a reset.</p>
          </div>
        </div>
      </div>
    </KubeFrame>
  );
}
