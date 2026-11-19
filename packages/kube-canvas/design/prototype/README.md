# kube-canvas

A live Kubernetes cluster you can watch. This is a working implementation of the
`kube-canvas` interface specification in [design/](design/) — the graph view, the
detail drawer, the empty and error states, the visual language, the motion specs
and the token set, running against a simulated cluster.

Kubernetes practice and learning workspace.

## Run it

```sh
npm start          # or: node server.mjs [port]
```

Then open <http://localhost:4173>. There is no build step and no dependencies —
the source is ES modules and plain CSS. The server exists only because ES modules
need an http origin; opening `index.html` off the filesystem will not work.

## What it does

The canvas replays a four-beat scenario on a loop: a pod is deleted, its
ReplicaSet creates a replacement, the scheduler places it, and a readiness probe
fails elsewhere and breaks a Service edge. Then a Deployment is deleted and its
subtree cascades away, staggered top-down.

The loop is *not* a canned animation. It types three commands into the same shell
you can type into, against the same API the terminal drives, so a pod you delete
by hand dies on exactly the same storyboard. Type anything that changes the
cluster and the loop pauses and hands you the wheel.

### Try

- **Hover an edge** — everything else dims to 14% and the edge names both its ends.
- **Hover a manifest** in the rail — the objects that file produced light up.
- **Click a pod, node, controller or Service** — the drawer opens; if the drawer
  would cover what you clicked, the canvas pans left to keep it in sight.
- **`kubectl scale deploy/web --replicas=70`** — compact mode engages above 60 pods.
- **Click the `watching · kind-dev` chip** — the API server goes away and you get
  the error state, with the last known graph frozen behind it. `kind create
  cluster` in the terminal brings it back.
- **Switch to `monitoring`** — an empty namespace. Apply a manifest from the rail
  and watch things arrive.

### Shell

`help` lists everything. `kubectl get pods|nodes|svc|deploy|ds|events|all`,
`describe`, `delete`, `scale`, `rollout restart`, `apply -f`, `logs`,
`config set-context`, `cluster-info`, plus `kind create cluster`, `clear`,
`theme`, `compact` and `scenario play|pause|<beat>`. Arrow keys walk history.

### Keys

`/` focus the terminal · `Esc` close the drawer · `1` `2` `3` graph / tree / events

### Deep links

`?ns=monitoring` · `?view=tree` · `?theme=light` · `?select=pod/web-7d9b-p8ln`
`?tab=yaml` · `?beat=cascade` · `?paused` · `?offline` · `?compact=true`

## How it is put together

One store, one paint per animation frame, and views that all read the same state.
There is no framework.

```
index.html            fonts, stylesheets, module entry
server.mjs            zero-dependency static server

src/css/
  tokens.css          section 07 — colour, spacing, type, motion; both themes
  base.css            reset, type scale, chips and buttons, phase surfaces
  shell.css           top bar, manifest rail, legend bar, terminal
  graph.css           canvas, node containers, controllers, services, pods, edges
  drawer.css          the 460px detail drawer
  states.css          empty and error states, tree and events views

src/js/
  main.js             wiring, paint, deep links, keyboard
  core/store.js       observable state, coalesced to one frame
  util/dom.js         element helper and keyed list reconciliation
  data/tokens.js      the visual language in code: phases, edges, geometry, motion
  data/fixtures.js    the cluster being watched
  model/cluster.js    derived model — layout, edges, endpoints, relatedness
  sim/api.js          cluster mutations, with the motion spec in their timing
  sim/scenario.js     the four-beat loop
  sim/kubectl.js      the shell
  ui/graph.js         the canvas
  ui/drawer.js        the drawer, four subject variants
  ui/shell.js         top bar, rail, legend
  ui/terminal.js      the terminal
  ui/views.js         compact mode, tree view, events view
  ui/states.js        empty and error
```

Two decisions are load-bearing:

**Lists are reconciled by key, never rebuilt.** Every transition in section 05 —
the pod translating into a node, the edge retracting from the owner end, the
phase fill swapping — is a CSS transition on a property of a persistent element.
Rebuild the subtree on each render and the browser has nothing to interpolate
from, and every beat snaps instead of moving. `util/dom.js` keeps an element per
key alive for its whole life and mutates it in place.

**Edges are rotated borders, not SVG.** An edge is a zero-height div with a
`border-top`, rotated about its start point, with `transform-origin: 0 50%`.
That is what makes `scaleX(1) → scaleX(0)` retract *from the owner*, which is the
direction the specification asks for.

## Fidelity to the specification

Everything the canvas draws is implemented: the main view and all its furniture,
the drawer with pod / node / controller / Service variants, the empty and error
states, all six pod phases, the three edge types with their hover treatment, the
restart badge thresholds, compact mode above 60 pods, the light theme, and the
motion tokens including the `prefers-reduced-motion` fallback.

Deliberate departures, and why:

- **Layout is computed, not hard-coded.** The specification places controllers and
  Services at fixed coordinates. Those coordinates are reproduced exactly at a
  1440×900 frame, but the layout is derived from a column model so that scaling a
  Deployment or deleting one reflows sensibly. The one visible difference is the
  DaemonSet, which sits on its column centre rather than 28px to the right of it.
- **Service edges follow labels, not a fixed link.** The fixture gives pods labels
  and Services selectors, and endpoint membership is computed by matching them.
  This is why only `app=web` is blue-bordered in the drawer rather than every
  label — a Service selects on the keys it names and no others.
- **`tree` and `events` views are derived, not specified.** The canvas draws only
  the graph view but the top bar has a three-way segmented control. Rather than
  leave two options dead, both are built from the same vocabulary — ownership
  indentation and the live event stream the drawer already shows per object.
- **The terminal has one shell tab and one logs tab**, not the `+` the mock shows.
  A `+` that opens nothing is worse than no `+`.
- **Light theme derives two of its six state pairs.** Section 06 fixes the darker,
  higher-contrast pairs for running, degraded, failed and idle. `done` and
  `terminating` are extrapolated on the same rule.
- **Scenario controls live in the top bar.** In the specification they sit outside
  the app frame, because the canvas is a document showing a running prototype.
  Here there is no outside, so play/pause, beat and speed sit at the right of the
  top bar.

## The design source

[design/Kube Canvas.dc.html](design/Kube%20Canvas.dc.html) is the specification as
authored, with its runtime in [design/support.js](design/support.js). It is
checked in unmodified so the implementation can be diffed against its source of
truth. Edit it in Claude Design, not here.
