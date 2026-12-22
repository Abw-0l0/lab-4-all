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
      javascript/           module: index.ts, labs.ts + one folder per lab
        runtime.js          the simulated JavaScript runtime every JavaScript lab uses
        step-lab/           shared shell (editor, playback, console) and scope/object cards
      kubernetes/           module: index.ts, labs.ts + one folder per lab, each with its own sim.ts
        ui.tsx              shared frame and terminal
    tests/
packages/
  kube-canvas/              the real kube-canvas tool (run locally against a live cluster)
    server/                 Fastify + Kubernetes client + terminal (npm: kube-canvas)
    web/                    Angular UI served by the server
    design/  examples/
.github/workflows/          web CI, kube-canvas CI and release
```

The hosted site never needs a cluster. The Kubernetes labs run a simulated cluster in the browser; `packages/kube-canvas` is the real tool it points users to.

## Run it

```bash
npm install
npm run dev          # http://localhost:3000
npm run build && npm start
npm test             # web: JavaScript runtime (compared with real Node), lab examples, Kubernetes simulators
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
2. Add one line for it to `apps/web/modules/<module>/labs.ts`. That file loads each lab only on its own page.
3. In `apps/web/modules/<module>/index.ts`, import it from `./labs` and add `{ slug, title, blurb, status: "live", component }` to `labs`. Planned labs use `status: "soon"` and no component.

The lab is then served at `/<module>/<lab-slug>` and listed on the module page. Put lab-only logic (simulators, presets, tests helpers) in the same folder.

## Add a module

1. Create `apps/web/modules/<slug>/index.ts` exporting a `Module` (title, tagline, brief, how-to steps, optional callout, labs), and `labs.ts` next to it (copy the pattern from another module).
2. Add it to `modules` in `apps/web/modules/registry.ts`.

The landing page, header nav and routes pick it up from the registry.

## Remove a module or lab

Module: delete its folder and its line in the registry. Lab: delete its folder, its line in `labs.ts` and its entry in the module's `labs` list. JavaScript labs are also listed in `apps/web/tests/js-presets.test.mjs`.

## Edit shared things

| What | File |
| --- | --- |
| Colours, fonts, shared buttons | `apps/web/app/globals.css` |
| Landing page text | `apps/web/app/page.tsx` |
| Module page layout | `apps/web/app/[module]/page.tsx` |

## Notes

- Fonts are self-hosted through `@fontsource`; GSAP and Acorn come from npm. Nothing loads from a CDN.
- Motion respects the visitor's "reduce motion" setting.
- JavaScript labs: Acorn parses the code and `modules/javascript/runtime.js` interprets it with a simulated `setTimeout`, Promises, async/await and fetch, recording every step. With `{ detail: true }` it also records scopes, objects, promises, paused functions and modules (types in `runtime.d.ts`). Not supported yet: setInterval, async generators, top-level await, DOM events.
- The event loop lab replays the steps with GSAP in `controller.ts`. The other JavaScript labs render inside `step-lab/StepLab.tsx`: a lab supplies its examples (`presets.ts`), which steps to keep, and the picture.
- Deploys to Vercel with the project root set to `apps/web`.
