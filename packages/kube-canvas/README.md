# kube-canvas

Watch your Kubernetes cluster live in the browser, with an integrated terminal.

```sh
npx kube-canvas --namespace default
```

Needs Node 20.19+ or 22.12+ and a kubeconfig.

kube-canvas opens a graph of what is actually running — everything
`kubectl get all` returns, plus the control plane that runs it. Deployments
owning ReplicaSets owning pods, CronJobs owning Jobs owning pods, pods sitting
inside the nodes that host them, and Services reaching sideways to the pods
their selector matches. It watches through informers, so the picture *moves* — a
pod you delete in the terminal is struck through, its edges retract toward the
controller that will react, and the replacement grows out of that controller a
moment later.

Built from the interface specification in [design/](https://github.com/Abw-0l0/lab-4-all/tree/main/packages/kube-canvas/design).

---

## Quickstart against kind

```sh
kind create cluster --name demo
npx kube-canvas --namespace default
```

To run it from source instead, clone the lab-4-all monorepo. Every `npm run`
command in this README runs from its root:

```sh
git clone https://github.com/Abw-0l0/lab-4-all && cd lab-4-all
npm install
npm run kube:build     # builds the server and the UI it serves
npm run kube:start -- --namespace default
```

`npm run kube:build` has to build both workspaces: the browser UI lives in
`packages/kube-canvas/web`, and its output is copied into
`packages/kube-canvas/server/dist/public`, which the server serves. Build only
the server and you get a CLI that answers every page with *"the web UI is not
built"*.

Then, in the integrated terminal or another shell:

```sh
# a Deployment, a Service, and a broken one
kubectl apply -f https://raw.githubusercontent.com/Abw-0l0/lab-4-all/main/packages/kube-canvas/examples/shop.yaml
kubectl scale deploy/web --replicas=5   # watch pods grow out of the ReplicaSet
kubectl delete pod <one of them>        # watch the cascade and the replacement
kubectl set selector svc/web app=nope   # watch every selection edge go stale
kubectl delete deploy web               # watch the subtree tear down top-down
```

`shop.yaml` deliberately includes a Service whose selector matches
nothing, so the stale-edge treatment is visible the moment you apply it.

### Options

```
-n, --namespace <ns>    namespace to watch (default: the context's namespace)
-p, --port <port>       port to listen on (default 3000)
-c, --context <ctx>     kubeconfig context
    --kubeconfig <path> explicit kubeconfig file
    --restricted        allow only kubectl, kubens, kubectx and helm in the
                        terminal, instead of a real shell
    --no-open           do not open a browser
```

---

## What it shows

**Everything `kubectl get all` returns** — Pods, Services, Deployments,
ReplicaSets, DaemonSets, StatefulSets, ReplicationControllers, Jobs, CronJobs and
HorizontalPodAutoscalers. Not a subset: apply an `rc.yaml` and its pods appear
owned by the ReplicationController, not stranded as orphans.

**Ownership** — `metadata.ownerReferences`, one edge per hop. Deployment → Pod is
never a single edge; it is Deployment → ReplicaSet → Pod, and CronJob → Pod is
CronJob → Job → Pod. The drawer's breadcrumb walks that chain to the root. A pod
whose owner is outside the watch keeps its place on the canvas and says who owns
it rather than floating unexplained.

**Reference** — an HPA's `spec.scaleTargetRef` names its target by kind and name
with no uid, so it is *not* ownership and is not drawn as it: a third, dotted
edge style. Delete the autoscaler and the workload stays exactly as it is. A
target that does not exist is recorded and said out loud rather than drawn as a
dangling edge.

An HPA that cannot reach a metrics source reports `desiredReplicas: 0`. That is
the absence of an answer, not a decision to scale to zero, and kube-canvas shows
`?` and the reason rather than a number it would be wrong to believe.

**The control plane** — etcd, the API server, the scheduler and the
controller-manager, drawn as what they are: static pods on the node that runs
them. Watched regardless of which namespace you are viewing, and toggleable from
the top bar. On EKS, GKE and AKS there are no such pods to read, and kube-canvas
says the control plane is managed and not visible rather than implying the
cluster has none.

**Selection** — `Service.spec.selector` matched against pod labels, then
cross-referenced against EndpointSlice. A pod that matches the selector but is
*not* a ready endpoint gets a stale edge: thicker, dashed, red, and marked at the
midpoint. Three signals, none of them only colour. This is the single most useful
thing the tool can show, and it is the reason the graph exists.

**Containment** — `pod.spec.nodeName`, as a compound node. A pod with no
`nodeName` waits in a holding area outside every node until a scheduling decision
arrives, then travels into its node in one uninterrupted move.

**Traces** — run `kubectl exec <pod> -- curl http://some-service` in the
integrated terminal and the request is drawn hop by hop: DNS name → ClusterIP
(flagged virtual) → the endpoint kube-proxy would pick → the pod it lands on,
with the outcome filled in when the command exits. `ping` a ClusterIP and it
stops at the virtual IP with the reason spelled out, because kube-proxy programs
TCP/UDP rules and nothing answers ICMP there.

Traces cover requests **you initiated**. Observing traffic you did not cause needs
eBPF; `TraceSource` is the seam a Hubble adapter would plug into, and the frontend
would not change.

---

## Layout

Inside `packages/kube-canvas/`:

```
server/                   published as "kube-canvas" — ESM, Node 20.19+ or 22.12+
  src/protocol/types.ts   the wire contract, shared with the web package
  src/k8s/                kubeconfig, informers, the cluster snapshot
  src/graph/build.ts      caches → { nodes, edges }   ← the correctness core
  src/graph/diff.ts       graph → graph → delta ops
  src/bus.ts              coalescing: informer churn → one frame per 50ms
  src/pty/                the gated terminal
  src/trace/              command parsing and hop resolution
  src/dev/print-deltas.ts the proof script

web/                      Angular 18, standalone components, signals
  src/app/core/           one socket, one store, all state in signals
  src/app/canvas/         Cytoscape, incremental layout, trace overlay
  src/app/drawer/         ownerReference breadcrumbs
  src/app/terminal/       xterm, WebGL renderer

design/                   the interface specification
design/prototype/         a static realization of the design, for reference
examples/                 manifests for the quickstart
```

---

## Design notes

**The graph builder is pure.** `ClusterSnapshot` in, `{ nodes, edges }` out — no
I/O, no clock, no `any`. That is what lets it be tested hard (`npm run kube:test`, 81
assertions including a fixture captured verbatim from a live cluster) and what
lets a resync be free: rebuild, diff, emit nothing if nothing changed.

**Everything is keyed by `metadata.uid`, never by name.** Kubernetes reuses names.
A ReplicaSet that recreates a pod with the same name has made a *different*
object, and a name-keyed graph silently merges the outgoing pod with its
replacement — so the animation shows nothing happening at exactly the moment
something did.

**Deltas are coalesced into frames.** A cascade delete produces dozens of informer
events in a few milliseconds. A 50ms quiet window (with a 250ms ceiling) rebuilds
once and ships one frame, so the client runs one layout and the teardown reads as
a cascade instead of a stutter.

**The canvas never rebuilds on a delta.** Elements are patched in place and only
the affected containers are re-laid-out, because a rebuild throws away the
positions the animation interpolates from. `cytoscape-dagre` lays out the
ownership DAG — a real DAG of unknown depth, which is what dagre is for — while
containment uses the deterministic slot grid the design specifies, which dagre
has no way to express.

**The terminal is a real terminal.** By default the pane is your shell —
PowerShell on Windows, `$SHELL` elsewhere — on a real pty with raw passthrough.
Ctrl+C, Ctrl+D, tab completion, history search, pipes, `vim`, `kubectl edit` and
`kubectl exec -it` behave exactly as they do anywhere else, because nothing
stands between your keystrokes and the shell. xterm.js renders it on the WebGL
renderer, the same one VS Code uses.

That is only defensible because the server binds `127.0.0.1`. A shell with no
authentication in front of it is fine when nothing but this machine can reach the
port, and indefensible otherwise, so kube-canvas **refuses to start** if you ask
for a routable `--host` without `--restricted` — rather than quietly downgrading
you, or quietly serving a shell to the network.

`--restricted` puts the line gate back: keystrokes never reach a shell, this
process owns the line editor, `argv[0]` is checked against
`kubectl, kubens, kubectx, helm`, shell metacharacters are refused, and the
allowed binary is spawned directly under its own pty. Feeding validated lines
into a persistent shell instead would mean keeping a model of that shell's line
buffer in step with tab-completion and history expansion, and that divergence is
how a gate becomes a bypass.

What the allowlist does **not** do is sandbox what those binaries can then do.
Anyone who may run `kubectl` may delete workloads, and `kubectl exec -- sh` is a
shell inside a pod. That is inherent to offering kubectl at all.

**Fonts ship with the package.** JetBrains Mono carries every identifier — pod
names, images, IPs, YAML, the terminal — because telling `l` from `1` and `0`
from `O` is the whole job there; Inter carries prose and labels. Both are
self-hosted rather than linked from Google, because this is a tool you run
against your own cluster, often on a laptop with no route out or behind a proxy,
and a webfont that silently falls back changes a layout tuned to its metrics. It
also means running kube-canvas does not tell Google that you did.

Every text colour clears WCAG AA (4.5:1) against the surface it sits on, in both
themes, and nothing renders below 11px.

**Every platform runs its own shell.** PowerShell on Windows, `$SHELL` on macOS
and Linux, `KUBE_CANVAS_SHELL` to override anywhere. POSIX gets `-l` so the shell
reads the profile — on macOS that is what runs `path_helper` and puts kubectl
from the Docker Desktop and gcloud installers on `PATH`. The fallback when
`$SHELL` is unset is `/bin/sh`, not `/bin/bash`, because bash does not exist on
Alpine and `$SHELL` is routinely unset in containers.

**Failure is a state, not a crash.** A missing kubeconfig exits with something you
can act on. An unreachable cluster still starts the server, so the UI renders the
error state and keeps retrying with backoff. RBAC denial disables exactly one
resource — a token that cannot list ReplicaSets still gets a live pod graph, and
the status bar says which types are hidden. A malformed context in your kubeconfig
is skipped with a warning rather than making the whole file unloadable, which is
what the underlying client does by default and what kubectl does not.

---

## Development

```sh
npm install
npm run kube:build     # server + web, web folded into the server package
npm run kube:test      # vitest + typecheck
npm run kube:e2e       # playwright, against a scripted cluster — no Kubernetes needed
npm run proof -w kube-canvas -- -n default   # print graph deltas while you drive kubectl
```

To exercise it the way a user will, install the CLI onto your PATH:

```sh
npm link -w kube-canvas
kube-canvas -n default        # now works from any directory
```

That is the closest thing to the published experience without publishing. The
terminal starts in whatever directory you launch from, so `kubectl apply -f
pod.yaml` resolves against your own manifests.

The proof script is the fastest way to see whether the graph rules are right: it
prints every coalesced frame as plain text, so ownership, selection staleness and
containment can be checked before a single pixel is drawn.

```
[frame 2] 10 op(s) · 9 event(s) coalesced over 262ms · rebuild 1ms
  + node Pod/web-59886f5fc6-w76m2   phase=Pending ready=0/1 on=Unscheduled/unscheduled
  + node ReplicaSet/web-59886f5fc6  ready=0/3 images=[nginx:alpine]
  + edge ownership Deployment/web ──▶ ReplicaSet/web-59886f5fc6
  + edge selection  Service/web - -> Pod/web-59886f5fc6-w76m2  [stale: absent]
```

Front-end development against a running server:

```sh
npm run kube:start -- --port 3000 --no-open   # terminal 1
npm start -w @kube-canvas/web                 # terminal 2, proxies to :3000
```

### Notes on the toolchain

- `npm install` on npm 11+ will ask you to approve install scripts for `node-pty`
  and esbuild. They are already recorded in `allowScripts` in the root
  `package.json`; if you see the prompt, `npm approve-scripts --allow-scripts-pending`.
- `@kubernetes/client-node` is pinned to `^1.4` rather than `2.x`: v2 drops Node
  20, and v1 has the same informer API.
- Angular 18 warns that Node 24 is unsupported. It builds and runs correctly; the
  warning is that the combination predates Node 24, not that it is broken.
- **Two pty bindings, because no single package covers every platform.**
  `node-pty` ships prebuilt binaries for `darwin-arm64`, `darwin-x64`,
  `win32-x64` and `win32-arm64` — and **none for Linux at all**. On Linux its
  install script falls through to `node-gyp rebuild`, which needs Python and a
  C++ toolchain most machines do not have. Both bindings are *optional*
  dependencies, so npm swallows that failure and exits 0, which used to mean a
  clean install with no terminal on the platform most kubectl users are on.

  So `pty/load.ts` tries `node-pty` first and falls back to
  `@homebridge/node-pty-prebuilt-multiarch`, which ships `linux-x64`,
  `linux-arm64`, `linux-arm` and `linux-ia32`. macOS and Windows keep upstream
  node-pty; only Linux reaches the fork, and the startup banner and
  `/api/health` name which one is carrying the terminal. If neither loads,
  kube-canvas starts with the terminal disabled and prints the install command
  for that platform, rather than refusing to run.

  CI installs the real tarball into stock `node:20.19-slim` and `node:22-alpine`
  containers and asserts the terminal is present and is a genuine pty. That job
  exists because `ubuntu-latest` cannot catch this: GitHub's image ships the
  toolchain a user's box does not, so node-gyp succeeds there and the log looks
  clean.

---

## Releasing

One package is published — `kube-canvas`, from
`packages/kube-canvas/server`. `packages/kube-canvas/web` is `private: true` and
never leaves the repo; its build output is folded into the published package as
`dist/public`.

`prepack` runs `npm run kube:build` at the monorepo root, so `npm publish` cannot
ship a server without its UI even if you forget.

```sh
npm run kube:test                       # must be green
npm pack -w kube-canvas                 # inspect the tarball first
npm publish -w kube-canvas --access public --provenance
```

Or let CI do it — `.github/workflows/kube-canvas-release.yml` publishes on a `v*`
tag, after running the tests and checking that the tag matches the version in
`packages/kube-canvas/server/package.json`:

```sh
npm version patch -w kube-canvas        # or minor / major; in a workspace npm does not commit or tag
git commit -am "kube-canvas 0.1.1"
git tag v0.1.1
git push && git push --tags
```

That workflow needs no npm token. It uses trusted publishing: npm accepts the
release because `kube-canvas-release.yml` in this repository is listed as the
trusted publisher (npm → `kube-canvas` → Settings → Trusted publishing). Renaming
the workflow file or the repository means updating it there as well.

---

## Not in v1

Ingress, CRDs, multi-cluster, metrics, and auth. The extension points are left
clean: `ClusterSnapshot` is where a new resource type enters the graph builder,
and `TraceSource` is where a real traffic observer plugs in.

There is also no file browser and no manifest editor. kube-canvas shows what the
cluster is *running*; a directory of YAML is not that, and `kubectl apply -f` in
the terminal already covers it without a second way to do the same thing.
ConfigMaps, Secrets and PVCs are absent for the same reason — they are things you
read, not things you watch.
