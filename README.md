# Lab 4 All

Learn by watching. Visual, hands-on labs grouped into modules. Today: **JavaScript** and **Kubernetes**.

- `/` lists the modules.
- `/<module>` is a short brief, how to use it, and the module's labs.
- `/<module>/<lab>` is the full-screen lab.

## Repo layout

```
apps/
  web/                      Next.js 16 platform (landing, module pages, all hosted labs)
    app/                    routes: /, /[module], /[module]/[lab]  (generic, rarely edited)
    components/             shared UI: SiteHeader, Rows
    modules/
      registry.ts           the one list of modules
      types.ts              Module / Lab shape
      javascript/           module: index.ts + one folder per lab
      kubernetes/           module: index.ts + one folder per lab
    tests/
packages/
  kube-canvas/              the real kube-canvas tool (run locally against a live cluster)
    server/                 Fastify + Kubernetes client + terminal (npm: kube-canvas)
    web/                    Angular UI served by the server
    design/  examples/
.github/workflows/          kube-canvas CI and release
```

The hosted site never needs a cluster. The Kubernetes module's lab runs a simulated cluster in the browser; `packages/kube-canvas` is the real tool it points users to.

## Run it

```bash
npm install
npm run dev          # http://localhost:3000
npm run build && npm start
npm test             # web: event-loop runtime + Kubernetes simulator
npm run typecheck
```

Web needs Node 20.9+; `npm test` needs Node 22.18+ (it loads `.ts` files directly).

kube-canvas (separate tool):

```bash
npm run kube:build
npm run kube:test
npm run kube:start -- --namespace default
```

See [packages/kube-canvas/README.md](packages/kube-canvas/README.md).

## Add a lab to a module

1. Create `apps/web/modules/<module>/<lab-slug>/` with a client component (default export).
2. In `apps/web/modules/<module>/index.ts`, add `{ slug, title, blurb, status: "live", component }` to `labs`. Planned labs use `status: "soon"` and no component.

The lab is then served at `/<module>/<lab-slug>` and listed on the module page. Put lab-only logic (simulators, presets, tests helpers) in the same folder.

## Add a module

1. Create `apps/web/modules/<slug>/index.ts` exporting a `Module` (title, tagline, brief, how-to steps, optional callout, labs).
2. Add it to `modules` in `apps/web/modules/registry.ts`.

The landing page, header nav and routes pick it up from the registry.

## Remove a module or lab

Delete its folder and its line in the registry or module `labs` list. Nothing else references it.

## Edit shared things

| What | File |
| --- | --- |
| Colours, fonts, shared buttons | `apps/web/app/globals.css` |
| Landing page text | `apps/web/app/page.tsx` |
| Module page layout | `apps/web/app/[module]/page.tsx` |

## Notes

- Fonts are self-hosted through `@fontsource`; GSAP and Acorn come from npm. Nothing loads from a CDN.
- Motion respects the visitor's "reduce motion" setting.
- Event Loop Lab: Acorn parses the code, `modules/javascript/event-loop/runtime.js` interprets it with a simulated `setTimeout`, Promises, async/await and fetch, and `controller.ts` replays the recorded steps with GSAP. Not supported yet: setInterval, classes, generators, DOM events.
- Deploys to Vercel with the project root set to `apps/web`.
