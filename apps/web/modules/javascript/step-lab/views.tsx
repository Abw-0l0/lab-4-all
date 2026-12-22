"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { HeapEntry, HeapView, ScopeView, ValueView, VarView } from "../runtime";

/** Pieces shared by the scope and object pictures. Each card carries data-flip={id}, so it animates and <Links> can find it. */

const KIND_COLOR: Record<string, string> = {
  global: "var(--k-global)",
  module: "var(--k-global)",
  function: "var(--k-fn)",
  block: "var(--k-native)",
  loop: "var(--k-native)",
  class: "var(--k-async)",
  object: "var(--k-timer)",
  array: "var(--k-timer)",
  error: "var(--k-timer)",
  map: "var(--k-net)",
  set: "var(--k-net)",
  weakmap: "var(--k-net)",
  weakset: "var(--k-net)",
  weakref: "var(--k-net)",
  promise: "var(--k-micro)",
  generator: "var(--k-micro)",
  iterator: "var(--k-micro)",
  namespace: "var(--k-global)",
};
export const kindColor = (kind: string) => KIND_COLOR[kind] ?? "var(--k-fn)";

export function Value({ value }: { value: ValueView }) {
  return (
    <span className={`sv-value ${value.ref ? "is-ref" : ""}`} title={value.text}>
      {value.text}
    </span>
  );
}

function VarRow({ v, hot, changed }: { v: VarView; hot?: boolean; changed?: boolean }) {
  return (
    <li className={`sv-row ${hot ? "is-hot" : ""} ${changed ? "is-changed" : ""} ${v.tdz ? "is-tdz" : ""} ${v.kept ? "" : "is-dropped"}`}>
      <span className="sv-kind">{v.kind}</span>
      <span className="sv-name">{v.name}</span>
      {v.tdz ? <span className="sv-value is-muted">not ready (TDZ)</span> : v.kept ? <Value value={v.value} /> : <span className="sv-value is-muted">dropped</span>}
    </li>
  );
}

export interface CardProps {
  /** ring around the card: it is what this step is about */
  hot?: boolean;
  /** draw as leftover: nothing can reach it any more */
  gone?: boolean;
  /** small text on the right of the title */
  badge?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function ScopeCard({ scope, prev, hotVar, title, hot, gone, badge, className = "", children }: CardProps & { scope: ScopeView; prev?: ScopeView; hotVar?: string; title?: string }) {
  const before = new Map(prev?.vars.map((v) => [v.name, v]));
  return (
    <section className={`sv-card ${hot ? "is-hot" : ""} ${gone ? "is-gone" : ""} ${className}`} style={{ "--c": kindColor(scope.kind) } as CSSProperties} data-flip={scope.id} aria-label={`${title ?? scope.label} scope`}>
      <header>
        <b>{title ?? (scope.kind === "function" ? `${scope.label}()` : scope.label)}</b>
        <span>{badge ?? `${scope.kind} scope`}</span>
      </header>
      {scope.vars.length ? (
        <ul>
          {scope.vars.map((v) => {
            const old = before.get(v.name);
            return <VarRow key={v.name} v={v} hot={v.name === hotVar} changed={!!old && (old.value.text !== v.value.text || old.value.ref !== v.value.ref || old.tdz !== v.tdz)} />;
          })}
        </ul>
      ) : (
        <p className="sv-empty">no variables of its own</p>
      )}
      {children}
    </section>
  );
}

export function HeapCard({ obj, prev, hotKey, title, entries = obj.entries, hot, gone, badge, className = "", children }: CardProps & { obj: HeapView; prev?: HeapView; hotKey?: string; title?: string; entries?: HeapEntry[] }) {
  const before = new Map(prev?.entries.map((e) => [e.key, e]));
  return (
    <section className={`sv-card ${hot ? "is-hot" : ""} ${gone ? "is-gone" : ""} ${className}`} style={{ "--c": kindColor(obj.kind) } as CSSProperties} data-flip={obj.id} aria-label={title ?? (obj.label || obj.kind)}>
      <header>
        <b>{title ?? (obj.label || obj.kind)}</b>
        <span>{badge ?? obj.kind}</span>
      </header>
      {entries.length > 0 && (
        <ul>
          {entries.map((e) => {
            const old = before.get(e.key);
            return (
              <li key={e.key} className={`sv-row ${e.key === hotKey ? "is-hot" : ""} ${prev && (!old || old.value.text !== e.value.text) ? "is-changed" : ""}`}>
                <span className="sv-name">{e.key}</span>
                <Value value={e.value} />
              </li>
            );
          })}
        </ul>
      )}
      {children}
    </section>
  );
}

export interface LinkSpec {
  /** data-flip ids of the two cards */
  from: string;
  to: string;
  /** css colour */
  color?: string;
  dashed?: boolean;
  hot?: boolean;
  /** "v": bottom/top edges, "h": left/right edges. Default: whichever axis has the bigger gap */
  axis?: "v" | "h";
}

/**
 * Arrows between cards. Put it as the first child of a position: relative container and pass that container's ref;
 * it finds the cards by data-flip and redraws when `stepKey` changes or the container resizes or scrolls.
 */
export function Links({ box, links, stepKey }: { box: RefObject<HTMLElement | null>; links: LinkSpec[]; stepKey: unknown }) {
  const svg = useRef<SVGSVGElement>(null);
  const [paths, setPaths] = useState<{ id: string; d: string; spec: LinkSpec }[]>([]);
  const latest = useRef(links);
  latest.current = links;

  useLayoutEffect(() => {
    // on the first render React has not attached the container's ref yet, but the svg already sits inside it
    const root = box.current ?? svg.current?.parentElement;
    if (!root) return;
    const draw = () => {
      // layout boxes, not the animated ones, so arrows land where the cards will come to rest
      const rect = (id: string) => {
        const el = root.querySelector<HTMLElement>(`[data-flip="${CSS.escape(id)}"]`);
        if (!el) return null;
        let x = 0,
          y = 0,
          n: HTMLElement | null = el;
        while (n && n !== root) {
          x += n.offsetLeft - n.scrollLeft * (n === el ? 0 : 1);
          y += n.offsetTop - n.scrollTop * (n === el ? 0 : 1);
          n = n.offsetParent as HTMLElement | null;
        }
        return { l: x, t: y, r: x + el.offsetWidth, b: y + el.offsetHeight, cx: x + el.offsetWidth / 2, cy: y + el.offsetHeight / 2 };
      };
      const next = latest.current.flatMap((spec) => {
        const a = rect(spec.from),
          b = rect(spec.to);
        if (!a || !b || spec.from === spec.to) return [];
        const gapX = Math.max(b.l - a.r, a.l - b.r),
          gapY = Math.max(b.t - a.b, a.t - b.b);
        const vertical = spec.axis ? spec.axis === "v" : gapY >= gapX;
        let d: string;
        if (vertical) {
          const down = b.cy > a.cy,
            y1 = down ? a.b : a.t,
            y2 = down ? b.t - 5 : b.b + 5,
            k = Math.max(14, Math.abs(y2 - y1) / 2) * (down ? 1 : -1);
          d = `M${a.cx},${y1} C${a.cx},${y1 + k} ${b.cx},${y2 - k} ${b.cx},${y2}`;
        } else {
          const right = b.cx > a.cx,
            x1 = right ? a.r : a.l,
            x2 = right ? b.l - 5 : b.r + 5,
            k = Math.max(14, Math.abs(x2 - x1) / 2) * (right ? 1 : -1);
          d = `M${x1},${a.cy} C${x1 + k},${a.cy} ${x2 - k},${b.cy} ${x2},${b.cy}`;
        }
        return [{ id: `${spec.from}>${spec.to}`, d, spec }];
      });
      setPaths(next);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(root);
    return () => ro.disconnect();
  }, [box, stepKey]);

  return (
    <svg ref={svg} className="sv-links" aria-hidden="true">
      <defs>
        <marker id="sv-arrow" viewBox="0 0 8 8" refX="5" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M1 1l5 3-5 3" fill="none" stroke="context-stroke" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      {paths.map((p) => (
        <path key={p.id} d={p.d} className={p.spec.hot ? "is-hot" : ""} stroke={p.spec.color ?? "#4a4a4a"} strokeDasharray={p.spec.dashed ? "5 4" : undefined} markerEnd="url(#sv-arrow)" />
      ))}
    </svg>
  );
}
