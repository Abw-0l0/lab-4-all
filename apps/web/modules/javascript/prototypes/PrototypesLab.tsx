"use client";

import { gsap } from "gsap";
import { useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject } from "react";
import type { DetailStep, HeapEntry, HeapView } from "../runtime";
import StepLab, { type BoardContext } from "../step-lab/StepLab";
import { HeapCard, Links, type LinkSpec } from "../step-lab/views";
import { find, nameOf } from "../this/names";
import { changeOf, chip, drawn, keep, layout, lookupOf, makerOf, MAX_ROWS, note, NULL, sampleOf, shadowOf, visible, type Lookup } from "./model";
import { PRESETS } from "./presets";
import "./prototypes.css";

const LINK = "#5c5c5c";
const CLIMB = "var(--k-fn)";
const HIT = "var(--k-net)";
const MISS = "var(--k-async)";
/** seconds between two cards while a lookup climbs; the cards light up in the same rhythm */
const HOP = 0.3;

function Icon() {
  return (
    <svg viewBox="0 0 28 28" aria-hidden="true">
      <path d="M14 22v-5M14 11V6.5" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
      <rect x="6" y="20" width="16" height="6.5" rx="2.2" fill="var(--k-timer)" />
      <rect x="6" y="10.7" width="16" height="6.5" rx="2.2" fill="var(--k-async)" />
      <path d="M10 5.5 14 1.8l4 3.7" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** the name being searched for: it climbs from card to card and rests where the search ends */
function Seeker({ box, stops, text, state }: { box: RefObject<HTMLDivElement | null>; stops: string[]; text: string; state: "hit" | "miss" }) {
  const ref = useRef<HTMLSpanElement>(null);
  const route = stops.join(">");
  useLayoutEffect(() => {
    const el = ref.current,
      root = box.current;
    if (!el || !root) return;
    // resting places of the cards, not where an animation has them right now
    const points = () =>
      route.split(">").flatMap((id) => {
        const card = root.querySelector<HTMLElement>(`[data-flip="${CSS.escape(id)}"]`);
        if (!card) return [];
        let x = card.offsetWidth / 2,
          y = 0;
        for (let n: HTMLElement | null = card; n && n !== root; n = n.offsetParent as HTMLElement | null) {
          x += n.offsetLeft;
          y += n.offsetTop;
        }
        return [{ x, y }];
      });
    const [first, ...rest] = points();
    if (!first) return;
    gsap.set(el, { xPercent: -50, yPercent: -50, ...first });
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tl = gsap.timeline();
    for (const p of rest) tl.to(el, { ...p, duration: still ? 0 : HOP * 0.75, ease: "power2.inOut" }, still ? 0 : `+=${HOP * 0.25}`);
    const width = root.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (root.offsetWidth === width) return;
      tl.kill();
      gsap.set(el, points().at(-1)!);
    });
    ro.observe(root);
    return () => {
      ro.disconnect();
      tl.kill();
    };
  }, [box, route]);
  return (
    <span ref={ref} className={`pt-seeker is-${state}`} style={{ "--i": stops.length - 1 } as CSSProperties} aria-hidden="true">
      {text}
    </span>
  );
}

function LookupZone({ look, old }: { look: Lookup | null; old: boolean }) {
  return (
    <section className={`zone pt-look ${old ? "is-old" : ""}`}>
      <div className="zone-h">
        <h2>Property lookup</h2>
        <span>{look ? (old ? "the last one" : look.wanted ? "is it anywhere up the chain?" : look.skipped ? "super starts one step higher" : "own properties first, then up the chain") : "nothing looked up yet"}</span>
      </div>
      {look ? (
        <div className="pt-lookbody">
          <p className="pt-expr">
            {look.expr[0]}
            <b>{look.expr[1]}</b>
            {look.result !== undefined && (
              <span title={look.result}>
                {" = "}
                <em>{look.result}</em>
              </span>
            )}
          </p>
          <ol className="pt-crumbs" aria-label="Objects searched, in order">
            {look.path.map(
              (p, i) =>
                p.state !== "start" && (
                  <li key={p.id} className={`is-${p.state}`} style={{ "--i": i } as CSSProperties}>
                    <span>{p.name}</span>
                    <i aria-label={p.state === "hit" ? "found" : "not here"}>{p.state === "hit" ? "✓" : "✕"}</i>
                  </li>
                ),
            )}
            {look.missing && (
              <li className="is-end" style={{ "--i": look.path.length } as CSSProperties}>
                <span>null</span>
              </li>
            )}
          </ol>
        </div>
      ) : (
        <p className="pt-idle">When the code reads a property, you see here which objects are searched and where it is found.</p>
      )}
    </section>
  );
}

/** what the picture looks like before there is anything to draw */
function Preview() {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="pt-preview">
      <Links
        box={box}
        stepKey="preview"
        links={[
          { from: "yours", to: "builtin", color: LINK, axis: "v" },
          { from: "builtin", to: NULL, color: LINK, axis: "v" },
        ]}
      />
      <span className="pt-null" data-flip={NULL}>
        null
      </span>
      <span className="pt-ghost" data-flip="builtin">
        Object.prototype
      </span>
      <span className="pt-ghost is-yours" data-flip="yours">
        Your objects appear down here. Each arrow points to the object that is searched next.
      </span>
    </div>
  );
}

function ObjectCard({ step, prev, obj, look, order, hot: ring, shadowed }: { step: DetailStep; prev?: DetailStep; obj: HeapView; look: Lookup | null; order: number; hot: boolean; shadowed?: string }) {
  const state = look?.path[order]?.state;
  const key = look && !look.wanted ? look.key : undefined;
  const own = visible(obj, key);
  const rows = own.slice(0, MAX_ROWS);
  const hot = own.find((e) => e.key === key);
  if (state === "hit" && hot && !rows.includes(hot)) rows[rows.length - 1] = hot;
  // built-in prototypes hold far too much to list, so the one that was found gets a row of its own
  if (state === "hit" && obj.builtin && key && !hot) rows.push({ key, value: { text: "built in" } } satisfies HeapEntry);
  const behind = shadowed ? rows.findIndex((e) => e.key === shadowed) + 1 : 0;
  const maker = obj.isPrototype ? makerOf(step, obj) : undefined;
  const title = nameOf(step, obj);
  const isThis = step.frames.at(-1)?.this?.value.ref === obj.id;
  const wanted = look?.wanted === obj.id && state !== "hit";
  const type = obj.builtin ? "built in" : maker ? "prototype" : obj.label && obj.label !== title ? `${obj.label} object` : obj.kind;
  return (
    <HeapCard
      obj={obj}
      prev={find(prev, obj.id)}
      entries={rows}
      hotKey={state === "hit" ? key : undefined}
      title={title}
      hot={ring}
      badge={
        state === "hit" ? (
          <em className="pt-verdict">
            ✓ <span>found</span>
          </em>
        ) : state === "miss" ? (
          <em className="pt-verdict">
            ✕ <span>not here</span>
          </em>
        ) : wanted ? (
          "wanted"
        ) : look?.skipped === obj.id ? (
          "skipped"
        ) : own.length > rows.length ? (
          `${rows.length} of ${own.length}`
        ) : maker ? (
          <>
            <span className="pt-if-chip">prototype</span>
            <span className="pt-if-nochip">of {maker.label}</span>
          </>
        ) : (
          type
        )
      }
      className={`${obj.isPrototype ? "is-proto" : ""} ${obj.builtin ? "is-builtin" : ""} ${state ? `is-${state}` : ""} ${wanted ? "is-wanted" : ""} ${behind ? `pt-behind-${behind}` : ""}`}
    >
      {obj.builtin && <p className="sv-empty">{sampleOf(obj)}</p>}
      {!obj.builtin && !rows.length && <p className="sv-empty">{obj.isPrototype ? "no methods" : "no properties of its own"}</p>}
      {isThis && <span className="pt-this">this</span>}
    </HeapCard>
  );
}

function Chains({ step, ctx, look }: { step: DetailStep; ctx: BoardContext; look: Lookup | null }) {
  const box = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => drawn(ctx.steps), [ctx.steps]);
  const grid = useMemo(() => layout(ctx.steps), [ctx.steps]);
  const chips = grid.cols <= 2;

  const cards = step.heap.filter((h) => ids.has(h.id) && grid.at.has(h.id) && h.reachable);
  // a built-in prototype shows up together with the first object that is linked to it
  const linked = new Set(cards.filter((h) => !h.builtin).flatMap((h) => { const up = [h.id]; for (let p = find(step, h.proto); p; p = find(step, p.proto)) up.push(p.id); return up; }));
  const shown = cards.filter((h) => linked.has(h.id));
  const order = (id: string) => (look ? look.path.findIndex((p) => p.id === id) : -1);
  const fresh = step.focus?.type === "proto" ? step.focus.id : null;
  const written = step.tag === "assign" ? changeOf(step, ctx.prev)?.obj.id : undefined;
  const shadow = shadowOf(step, ctx.prev);

  const links: LinkSpec[] = shown.map((h) => {
    const to = h.proto ?? NULL;
    const i = order(h.id);
    const climbed = i >= 0 && (i < look!.path.length - 1 || look!.missing);
    return { from: h.id, to, axis: "v", color: climbed ? CLIMB : h.id === fresh ? "#fff" : LINK, hot: climbed || h.id === fresh };
  });
  const makers = chips ? shown.flatMap((h) => { const m = makerOf(step, h); return m && !grid.at.has(m.id) ? [{ proto: h, maker: m }] : []; }) : [];
  for (const { proto, maker } of makers) links.push({ from: maker.id, to: proto.id, axis: "h", color: "color-mix(in srgb, var(--k-async) 60%, transparent)", dashed: true });

  links.sort((a, b) => Number(!!a.hot) - Number(!!b.hot)); // highlighted arrows on top

  const place = (id: string): CSSProperties => {
    const at = grid.at.get(id)!;
    return { gridRow: at.row + 1, gridColumn: `${at.from + 1} / ${at.to + 2}` };
  };

  // big programs do not fit: bring the part this step is about into view
  const start = look?.path[0].id ?? fresh ?? written ?? step.frames.at(-1)?.this?.value.ref;
  const end = look ? (look.missing ? NULL : look.path.at(-1)!.id) : start;
  useLayoutEffect(() => {
    const root = box.current,
      view = root?.parentElement;
    if (!root || !view || (view.scrollWidth <= view.clientWidth && view.scrollHeight <= view.clientHeight)) return;
    const [a, b] = [start, end].map((id) => id && root.querySelector<HTMLElement>(`[data-flip="${CSS.escape(id)}"]`)?.closest<HTMLElement>(".pt-cell"));
    if (!a || !b) return;
    view.scrollLeft = a.offsetLeft + a.offsetWidth / 2 - view.clientWidth / 2;
    view.scrollTop = (a.offsetTop + a.offsetHeight + b.offsetTop) / 2 - view.clientHeight / 2;
  }, [step, start, end]);

  return (
    <div className="pt-scroll" tabIndex={0} role="group" aria-label="Prototype chains, null at the top">
      <div
        ref={box}
        className={`pt-grid ${chips ? "has-chips" : ""} ${grid.cols === 2 ? "is-pair" : ""}`}
        style={{ "--cols": grid.cols, gridTemplateRows: grid.rows.map((n, i) => (i ? `minmax(${(2.4 + n * 1.45).toFixed(2)}em, auto)` : "auto")).join(" ") } as CSSProperties}
      >
        <Links box={box} stepKey={step} links={links} />
        <div className="pt-cell" style={place(NULL)}>
          <span className={`pt-null ${look?.missing ? "is-reached" : ""}`} style={{ "--i": look?.path.length ?? 0 } as CSSProperties} data-flip={NULL}>
            null {look?.missing && <small>{look.wanted ? "= false" : "= undefined"}</small>}
          </span>
        </div>
        {shown.map((h) => {
          const maker = makers.find((m) => m.proto === h)?.maker;
          return (
            <div key={h.id} className="pt-cell" style={{ ...place(h.id), "--i": Math.max(0, order(h.id)) } as CSSProperties}>
              {maker && (
                <span className="pt-maker" data-flip={maker.id} title={maker.text}>
                  <b>{maker.label}</b>
                  <small>{maker.kind === "class" ? "class" : "function"}</small>
                </span>
              )}
              <ObjectCard step={step} prev={ctx.prev} obj={h} look={look} order={order(h.id)} hot={h.id === fresh || h.id === written} shadowed={shadow?.id === h.id ? shadow.key : undefined} />
            </div>
          );
        })}
        {look && look.path.every((p) => shown.some((h) => h.id === p.id)) && (
          <Seeker key={ctx.index} box={box} stops={[...look.path.map((p) => p.id), ...(look.missing ? [NULL] : [])]} text={look.key} state={look.missing ? "miss" : "hit"} />
        )}
      </div>
    </div>
  );
}

function Board({ step, ctx }: { step: DetailStep | null; ctx: BoardContext }) {
  const look = lookupOf(step);
  // between lookups the last one stays readable
  let last = look;
  for (let i = ctx.index; step && !last && i >= 0; i--) last = lookupOf(ctx.steps[i]);
  return (
    <div className="pt-board">
      <LookupZone key={look ? ctx.index : "idle"} look={last} old={!look && !!last} />
      <section className="zone pt-chains">
        <div className="zone-h">
          <h2>Prototype chains</h2>
          <span>every arrow is a [[Prototype]] link</span>
        </div>
        {step && drawn(ctx.steps).size ? <Chains step={step} ctx={ctx} look={look} /> : <Preview />}
      </section>
    </div>
  );
}

export default function PrototypesLab() {
  return (
    <StepLab
      title={["Prototypes", "& inheritance"]}
      icon={<Icon />}
      presets={PRESETS}
      keep={keep}
      chip={chip}
      note={note}
      intro="Every object has a hidden link to another object, its prototype. Press Run and watch a property lookup climb those links to the top."
      legend={[
        ["var(--k-timer)", "Object or array"],
        ["var(--k-async)", "Class and its prototype"],
        ["var(--k-global)", "Built-in prototype"],
        [CLIMB, "Search is climbing"],
        [HIT, "Found here"],
        [MISS, "End of the chain"],
      ]}
    >
      {(step, ctx) => <Board step={step} ctx={ctx} />}
    </StepLab>
  );
}
