import type { Edge, Graph, GraphNode } from "./graph";

/**
 * Places the whole run at once, so an object keeps its spot from its first step to its last:
 * roots on one side, objects in layers by distance from them, and an area of their own for unreachable objects.
 * All numbers are em. Wide boards read left to right, narrow ones (phones) top to bottom.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const HEAD = 1.75;
export const ROW = 1.4;
const TITLE = 1.55; // group headings
const PAD = 0.35;

export interface Plan {
  w: number;
  h: number;
  vertical: boolean;
  /** font size of the canvas: small programs are drawn bigger */
  zoom: number;
  /** card width */
  cw: number;
  /** a layer was too tall and takes more than one column */
  split: boolean;
  /** rows a card may show, 0: only its title */
  maxRows: number;
  live: Map<string, Box>;
  loose: Map<string, Box>;
  roots: { w: number; stackY: number; waitY: number; cols: number; showStack: boolean; showWaiting: boolean };
  heap: Box;
  looseArea: Box;
}

/** which rows fit on the card: the ones with an arrow first */
export function visibleRows(n: GraphNode, max: number): { rows: number[]; more: number } {
  if (!max) return { rows: [], more: 0 };
  const all = n.rows.map((_, i) => i);
  if (all.length <= max) return { rows: all, more: 0 };
  const keep = [...all.filter((i) => n.rows[i].ref), ...all.filter((i) => !n.rows[i].ref)].slice(0, max - 1).sort((a, b) => a - b);
  return { rows: keep, more: all.length - keep.length };
}
export const cardHeight = (rows: number, max: number) => (rows && max ? HEAD + Math.min(rows, max) * ROW + PAD : HEAD + 0.1);

/** boxes along one line: each as close as possible to where it wants to be, in order, without overlap */
function spread(items: { want: number; size: number }[], gap: number, from: number, to: number): number[] {
  const at: number[] = [];
  items.forEach((it, i) => (at[i] = Math.max(i ? at[i - 1] + items[i - 1].size + gap : from, it.want)));
  for (let i = items.length - 1, end = to; i >= 0; i--) {
    at[i] = Math.max(from, Math.min(at[i], end - items[i].size));
    end = at[i] - gap;
  }
  for (let i = 1; i < items.length; i++) at[i] = Math.max(at[i], at[i - 1] + items[i - 1].size + gap);
  return at;
}

const boxHeight = (rows: number, titled: boolean) => (titled ? TITLE : PAD) + (rows ? rows * ROW + PAD : titled ? 0 : ROW + PAD);

export interface PlacedRoots {
  heads: { id: string; text: string; box: Box; empty?: string }[];
  boxes: { id: string; kind: "global" | "stack" | "waiting"; title?: string; box: Box }[];
  rows: Map<string, Box>;
  hidden: number;
}

const MAX_FRAMES = 4;

/** the roots of one step; globals never move, frames and timers use the space the plan reserved for them */
export function placeRoots(g: Graph, r: Plan["roots"], vertical: boolean): PlacedRoots {
  const out: PlacedRoots = { heads: [], boxes: [], rows: new Map(), hidden: 0 };
  const cw = (r.w - (r.cols - 1) * 0.6) / r.cols;
  const grid = (id: "global" | "waiting", list: Graph["globals"], y: number) => {
    const lines = Math.ceil(list.length / r.cols);
    if (!list.length) return;
    out.boxes.push({ id: `b:${id}`, kind: id, box: { x: 0, y, w: r.w, h: boxHeight(lines, false) } });
    list.forEach((row, i) => out.rows.set(row.id, { x: (i % r.cols) * (cw + 0.6), y: y + PAD + Math.floor(i / r.cols) * ROW, w: cw, h: ROW }));
  };
  const head = (id: string, text: string, y: number, empty?: string) => out.heads.push({ id, text, box: { x: 0, y, w: r.w, h: TITLE }, empty });

  head("global", "Global variables", 0, g.globals.length ? undefined : "none hold an object");
  grid("global", g.globals, TITLE);

  if (r.showStack) {
    const frames = g.frames.slice(-MAX_FRAMES);
    out.hidden = g.frames.length - frames.length;
    head("stack", "Call stack", r.stackY, g.frames.length ? undefined : "no function is running");
    let y = r.stackY + TITLE,
      line = 0;
    frames.forEach((f, i) => {
      const h = boxHeight(f.rows.length, true),
        col = vertical ? i % r.cols : 0,
        w = vertical ? cw : r.w;
      if (vertical && i && !col) ((y += line + 0.4), (line = 0));
      const box = { x: col * (cw + 0.6), y, w, h };
      out.boxes.push({ id: f.id, kind: "stack", title: f.title, box });
      f.rows.forEach((row, k) => out.rows.set(row.id, { x: box.x, y: y + TITLE + k * ROW, w: box.w, h: ROW }));
      if (vertical) line = Math.max(line, h);
      else y += h + 0.4;
    });
  }
  if (r.showWaiting) {
    head("waiting", "Waiting callbacks", r.waitY, g.waiting.length ? undefined : "nothing is waiting");
    grid("waiting", g.waiting, r.waitY + TITLE);
  }
  return out;
}

/** `beside`: the "empty" text stands next to its heading instead of below it */
const bottom = (p: PlacedRoots, beside: boolean) => Math.max(...p.heads.map((h) => h.box.y + (h.empty && !beside ? TITLE + ROW : TITLE)), ...p.boxes.map((b) => b.box.y + b.box.h));

interface Item {
  id: string;
  col: number;
  rows: number;
  /** steps in which it is reachable / unreachable */
  live: [number, number] | null;
  loose: [number, number] | null;
}

const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];

function plan(graphs: Graph[], W: number, H: number, maxRows: number): Plan {
  const vertical = W < 32;

  /* ---------- roots ---------- */
  const showStack = !vertical || graphs.some((g) => g.frames.length > 0),
    showWaiting = !vertical || graphs.some((g) => g.waiting.length > 0);
  const lines = Math.max(...graphs.map((g) => Math.max(g.globals.length, g.waiting.length)));
  const roots = { w: vertical ? W : Math.max(10.5, Math.min(13, W * 0.26)), stackY: 0, waitY: 0, cols: vertical || lines > 22 ? 3 : lines > 10 ? 2 : 1, showStack, showWaiting };
  const only = (stack: boolean, waiting: boolean) => Math.max(...graphs.map((g) => bottom(placeRoots(g, { ...roots, showStack: stack, showWaiting: waiting }, vertical), vertical)));
  roots.stackY = only(false, false) + (vertical ? 0.5 : 0.9);
  roots.waitY = showStack ? only(true, false) + (vertical ? 0.5 : 0.9) : roots.stackY;
  const rootsH = only(showStack, showWaiting);

  /* ---------- one item per object: its layer, its size and when it is where ---------- */
  const items = new Map<string, Item>();
  const depths = new Map<string, Map<number, number>>();
  const links = new Map<string, Set<string>>();
  const into = new Map<string, { step: number; depth: number; from: string; row: number }[]>();
  graphs.forEach((g, i) => {
    for (const n of g.nodes) {
      let it = items.get(n.id);
      if (!it) items.set(n.id, (it = { id: n.id, col: 1, rows: 0, live: null, loose: null }));
      it.rows = Math.max(it.rows, n.rows.length);
      const key = n.live ? "live" : "loose";
      it[key] = [it[key]?.[0] ?? i, i];
      if (n.live) {
        const d = depths.get(n.id) ?? new Map<number, number>();
        // a global variable says more about where an object belongs than a local that is gone in a moment
        const weight = n.depth === 1 && g.globals.some((r) => r.refs.includes(n.id)) ? 2 : 1;
        depths.set(n.id, d.set(n.depth, (d.get(n.depth) ?? 0) + weight));
      }
    }
    const depth = new Map(g.nodes.map((n) => [n.id, n.live ? n.depth : 0]));
    for (const e of g.edges) {
      if (!e.live) continue;
      links.set(e.from, (links.get(e.from) ?? new Set()).add(e.to));
      if (e.weak) continue;
      if (!into.has(e.to)) into.set(e.to, []);
      into.get(e.to)!.push({ step: i, depth: depth.get(e.to)!, from: e.from, row: e.row });
    }
  });
  // the layer an object spends most of its life in, so it doesn't move when a shorter or longer path wins for a moment
  for (const [id, d] of depths) items.get(id)!.col = [...d].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];

  /* ---------- lanes: two objects share a spot only when they never live at the same time ---------- */
  const layers: Item[][][] = [];
  for (const it of [...items.values()].filter((x) => x.live)) {
    const lanes = (layers[it.col - 1] ??= []);
    const free = lanes.find((l) => l.every((o) => !overlaps(o.live!, it.live!)));
    if (free) free.push(it);
    else lanes.push([it]);
  }
  const height = (it: Item) => cardHeight(it.rows, maxRows);
  const laneSize = (lane: Item[]) => Math.max(...lane.map(height));

  // unreachable objects: things that were connected stay next to each other
  const loose = new Map<string, Box>();
  // and each one falls straight down from where it was, as far as there is room
  const place = (cw: number, y0: number, cameFrom: Map<string, number>): number => {
    const gap = maxRows ? 2.2 : 1,
      cols = Math.max(1, Math.floor((W + gap) / (cw + gap)));
    const rowsUsed: { h: number; cells: [number, number][][] }[] = [];
    const done = new Set<string>();
    const spots: { it: Item; row: number; col: number }[] = [];
    graphs.forEach((g, i) => {
      const fresh = g.nodes.filter((n) => items.get(n.id)!.loose?.[0] === i && !done.has(n.id)).sort((a, b) => items.get(a.id)!.col - items.get(b.id)!.col);
      while (fresh.length) {
        const group = [fresh.shift()!];
        for (let k = 0; k < group.length; k++)
          for (const e of g.edges) {
            const other = e.from === group[k].id ? e.to : e.to === group[k].id ? e.from : "";
            const at = fresh.findIndex((n) => n.id === other);
            if (at >= 0) group.push(...fresh.splice(at, 1));
          }
        for (let size = Math.min(cols, group.length); group.length; size = Math.min(cols, group.length)) {
          const part = group.splice(0, size).map((n) => items.get(n.id)!);
          const span: [number, number] = [part[0].loose![0], Math.max(...part.map((p) => p.loose![1])) + 1];
          for (let row = 0; ; row++) {
            const r = (rowsUsed[row] ??= { h: 0, cells: Array.from({ length: cols }, () => []) });
            const wish = cameFrom.get(part[0].id) ?? 0;
            const near = (c: number) => Math.abs(0.5 + c * (cw + gap) - wish);
            const at = Array.from({ length: cols - size + 1 }, (_, c) => c)
              .sort((a, b) => near(a) - near(b))
              .find((c) => part.every((_, k) => r.cells[c + k].every((s) => !overlaps(s, span))));
            if (at === undefined) continue;
            part.forEach((it, k) => {
              r.cells[at + k].push(span);
              r.h = Math.max(r.h, height(it));
              spots.push({ it, row, col: at + k });
              done.add(it.id);
            });
            break;
          }
        }
      }
    });
    const tops: number[] = [];
    let y = y0 + TITLE + 0.45;
    rowsUsed.forEach((r, i) => ((tops[i] = y), (y += r.h + 0.6)));
    for (const s of spots) loose.set(s.it.id, { x: 0.5 + s.col * (cw + gap), y: tops[s.row], w: cw, h: height(s.it) });
    return (rowsUsed.length ? y - 0.1 : y + 1.9) - y0;
  };

  /* ---------- where an object wants to be: in line with what points at it ---------- */
  const live = new Map<string, Box>();
  const rootRows = graphs.map((g) => placeRoots(g, roots, vertical).rows);
  const want = (lane: Item[], col: number) => {
    const at: number[] = [];
    for (const it of lane)
      for (const e of into.get(it.id) ?? []) {
        if (e.depth !== col) continue;
        const r = rootRows[e.step].get(e.from),
          b = live.get(e.from);
        if (r) at.push(vertical ? r.x + r.w / 2 : r.y + r.h / 2);
        else if (b) at.push(vertical ? b.x + b.w / 2 : b.y + HEAD + Math.min(e.row, Math.max(0, maxRows - 1)) * ROW + ROW / 2);
      }
    return at.sort((a, b) => a - b)[at.length >> 1] ?? 0;
  };

  /** by where they want to be, then objects right after the one in the same layer that points at them */
  const inOrder = (lanes: Item[][], col: number) => {
    const rest = lanes.map((lane) => ({ lane, at: want(lane, col) })).sort((a, b) => a.at - b.at);
    const out: typeof rest = [];
    const points = (a: (typeof rest)[number], b: (typeof rest)[number]) => a.lane.some((x) => b.lane.some((y) => links.get(x.id)?.has(y.id)));
    const take = (l: (typeof rest)[number]) => {
      out.push(...rest.splice(rest.indexOf(l), 1));
      for (const next of [...rest]) if (rest.includes(next) && points(l, next)) take(next);
    };
    while (rest.length) take(rest.find((l) => !rest.some((o) => o !== l && points(o, l))) ?? rest[0]);
    return out;
  };

  if (vertical) {
    const gap = 1.4,
      cw = (W - 2 * gap - 0.6) / 3;
    let y = rootsH + 0.9 + TITLE + 0.6;
    const heapY = rootsH + 0.9;
    layers.forEach((lanes, c) => {
      const sorted = inOrder(lanes, c + 1);
      const per = sorted.length === 4 ? 2 : 3;
      for (let i = 0; i < sorted.length; i += per) {
        const part = sorted.slice(i, i + per),
          h = Math.max(...part.map((p) => laneSize(p.lane)));
        const xs = spread(part.map((p) => ({ want: p.at - cw / 2, size: cw })), gap, 0.3, W - 0.3);
        part.forEach((p, k) => p.lane.forEach((it) => live.set(it.id, { x: xs[k], y, w: cw, h: height(it) })));
        y += h + (i + per < sorted.length ? 1 : 2);
      }
    });
    const looseY = layers.length ? y - 0.9 : y + 1.5;
    const looseH = place(cw, looseY, new Map([...live].map(([id, b]) => [id, b.x])));
    return { w: W, h: looseY + looseH, vertical, zoom: 1, cw, split: false, maxRows, live, loose, roots, heap: { x: 0, y: heapY, w: W, h: looseY - heapY - 0.7 }, looseArea: { x: 0, y: looseY, w: W, h: looseH } };
  }

  // split a layer that is too tall into several columns
  const thin = maxRows ? { cw: 7.8, gap: 1.8 } : { cw: 6, gap: 1.2 };
  let cw = 9,
    columns: { layer: number; lanes: Item[][] }[] = [],
    looseH = 0,
    top = H;
  const count = Math.max(1, layers.length);
  const gapY = maxRows ? 1 : 0.5;
  const columnX = (i: number, n: number) => {
    const gap = Math.max(thin.gap, Math.min(5, (W - roots.w - n * cw - 0.4) / n));
    return roots.w + gap + i * (cw + gap);
  };
  const cameFrom = new Map<string, number>();
  for (let round = 0; round < 3; round++) {
    const n = Math.max(count, columns.length);
    cw = Math.max(thin.cw, Math.min(10.5, (W - roots.w - 0.4 - n * (thin.gap + (maxRows ? 0.8 : 0))) / n));
    loose.clear();
    looseH = place(cw, 0, cameFrom);
    top = Math.max(rootsH, H - looseH - 0.8);
    columns = layers.flatMap((lanes, layer) => {
      const cols: Item[][][] = [[]];
      let used = TITLE;
      for (const lane of lanes) {
        const h = laneSize(lane) + gapY;
        if (used + h - gapY > top && cols[cols.length - 1].length) (cols.push([]), (used = TITLE));
        cols[cols.length - 1].push(lane);
        used += h;
      }
      return cols.map((c) => ({ layer, lanes: c }));
    });
    columns.forEach((c, i) => c.lanes.flat().forEach((it) => cameFrom.set(it.id, columnX(i, Math.max(1, columns.length)))));
  }
  const n = Math.max(1, columns.length),
    gap = Math.max(thin.gap, Math.min(5, (W - roots.w - n * cw - 0.4) / n));
  let maxY = 0;
  columns.forEach((c, i) => {
    const sorted = inOrder(c.lanes, c.layer + 1);
    const ys = spread(sorted.map((l) => ({ want: l.at - HEAD / 2, size: laneSize(l.lane) })), gapY, TITLE, top);
    sorted.forEach((l, k) => {
      for (const it of l.lane) live.set(it.id, { x: columnX(i, n), y: ys[k], w: cw, h: height(it) });
      maxY = Math.max(maxY, ys[k] + laneSize(l.lane));
    });
  });
  const w = Math.max(W, roots.w + n * (cw + gap) + 0.4);
  top = Math.max(top, maxY);
  for (const b of loose.values()) b.y += top + 0.8;
  return {
    w,
    h: top + 0.8 + looseH,
    vertical,
    zoom: 1,
    cw,
    split: columns.length > layers.length,
    maxRows,
    live,
    loose,
    roots,
    heap: { x: roots.w + gap / 2, y: 0, w: w - roots.w - gap / 2, h: top },
    looseArea: { x: 0, y: top + 0.8, w, h: looseH },
  };
}

export function planLayout(graphs: Graph[], W: number, H: number): Plan {
  const fits = (p: Plan, w: number, h: number) => p.h <= (p.vertical ? 90 : h + 0.05) && p.w <= w + 0.05;
  const crowd = new Set(graphs.flatMap((g) => g.nodes.map((n) => n.id))).size > 40;
  if (W >= 38 && !crowd)
    for (const zoom of [1.25, 1.15, 1.07]) {
      const p = plan(graphs, W / zoom, H / zoom, 4);
      if (!p.vertical && !p.split && p.cw >= 9 && fits(p, W / zoom, H / zoom)) return { ...p, zoom };
    }
  // too much for the screen: shorter cards, then smaller ones, and scrolling only after that
  let best!: Plan;
  const tries = crowd ? [[0, W < 32 ? 1 : 0.82]] : W < 32 ? [[4, 1], [2, 1], [0, 1]] : [[4, 1], [2, 1], [2, 0.88], [0, 1], [0, 0.82]];
  for (const [rows, zoom] of tries) {
    best = { ...plan(graphs, W / zoom, H / zoom, rows), zoom };
    if (fits(best, W / zoom, H / zoom)) break;
  }
  return best;
}

/* ---------- arrows ---------- */

const f = (n: number) => +n.toFixed(2);

export function wire(e: Edge, g: Graph, p: Plan, rootRows: Map<string, Box>, boxOf: (id: string) => Box | undefined): { d: string; start: [number, number] } | null {
  const b = boxOf(e.to);
  if (!b) return null;
  const end = b.y + HEAD / 2,
    tip = 0.3;
  const row = rootRows.get(e.from);
  let a: Box, y: number, x: number; // y: where it leaves sideways, x: where it leaves up or down
  if (row) ((a = row), (y = row.y + row.h / 2), (x = row.x + row.w / 2));
  else {
    const box = boxOf(e.from),
      n = g.nodes.find((k) => k.id === e.from);
    if (!box || !n) return null;
    const seen = visibleRows(n, p.maxRows),
      at = seen.rows.indexOf(e.row),
      refs = seen.rows.filter((i) => n.rows[i].ref),
      k = refs.indexOf(e.row);
    a = box;
    y = p.maxRows ? box.y + HEAD + (at < 0 ? seen.rows.length : at) * ROW + ROW / 2 : box.y + HEAD / 2;
    x = box.x + (box.w * ((k < 0 ? refs.length : k) + 1)) / (refs.length + (seen.more ? 2 : 1));
  }
  const line = (x1: number, y1: number, c1x: number, c1y: number, c2x: number, c2y: number, x2: number, y2: number) => ({ d: `M${f(x1)},${f(y1)} C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(x2)},${f(y2)}`, start: [x1, y1] as [number, number] });
  const right = b.x - (a.x + a.w),
    left = a.x - (b.x + b.w),
    down = b.y - (a.y + a.h),
    up = a.y - (b.y + b.h);
  const cx = b.x + b.w / 2;
  if (e.from !== e.to) {
    const between = !row && g.nodes.some((n) => n.id === e.from && !n.live) && g.nodes.some((n) => n.id === e.to && n.live);
    if ((p.vertical || between) && down > 0.2) return line(x, a.y + a.h, x, a.y + a.h + Math.max(0.8, down / 2), cx, b.y - Math.max(0.8, down / 2), cx, b.y - tip);
    if ((p.vertical || between) && up > 0.2) return line(x, a.y, x, a.y - Math.max(0.8, up / 2), cx, b.y + b.h + Math.max(0.8, up / 2), cx, b.y + b.h + tip);
    if (right > 0.4) return line(a.x + a.w, y, a.x + a.w + Math.max(0.7, right / 2), y, b.x - Math.max(0.7, right / 2), end, b.x - tip, end);
    if (left > 0.4) return line(a.x, y, a.x - Math.max(0.7, left / 2), y, b.x + b.w + Math.max(0.7, left / 2), end, b.x + b.w + tip, end);
  }
  // same column (or itself): around the right side
  const side = Math.max(a.x + a.w, b.x + b.w),
    out = side + 0.9 + Math.min(1.2, Math.abs(end - y) * 0.18);
  return line(a.x + a.w, y, out, y, out, end, b.x + b.w + tip, end);
}
