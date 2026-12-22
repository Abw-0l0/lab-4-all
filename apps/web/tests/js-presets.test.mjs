// Every example of every step lab must run in the simulator, and print what real Node prints.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as acorn from "acorn";
import { simulate } from "../modules/javascript/runtime.js";
import { runInNode } from "./lib/run-in-node.mjs";

const LABS = ["closures", "scope-hoisting", "this", "prototypes", "promises", "async-await", "generators", "modules", "memory"];
const only = process.argv.slice(2); // e.g. node tests/js-presets.test.mjs closures

/** primitives only: how objects are printed differs between consoles */
const plain = (v) => (typeof v === "object" && v !== null) || typeof v === "function" ? "<object>" : String(v);

process.on("unhandledRejection", () => {}); // some examples show one on purpose

await Promise.all((only.length ? only : LABS).map(async (lab) => {
  const file = new URL(`../modules/javascript/${lab}/presets.ts`, import.meta.url);
  assert.ok(existsSync(file), `${lab}/presets.ts is missing`);
  const { PRESETS } = await import(file);
  assert.ok(PRESETS.length >= 3, `${lab}: at least 3 examples`);
  await Promise.all(PRESETS.map(async (p) => {
    const where = `${lab} / ${p.name}`;
    const r = simulate(p.code, acorn, { detail: true, modules: lab === "modules", gc: lab === "memory" });
    assert.equal(r.error, undefined, `${where}: ${r.error}`);
    assert.equal(r.steps.at(-1).tag, "done", where);
    // once nothing can reach an object or a scope, nothing may ever reach it again
    const gone = new Set();
    r.steps.forEach((s, i) => { for (const x of [...s.heap, ...s.scopes]) if (!x.reachable) gone.add(x.id); else assert.ok(!gone.has(x.id), `${where}: ${x.label || x.text} came back at step ${i}`); });
    if (lab === "modules" || /\bfetch\(/.test(p.code)) return; // not runnable as a plain script in Node
    const got = r.steps.at(-1).out.map((o) => o.text).filter((t) => !t.startsWith("Uncaught (in promise)"));
    const want = await runInNode(p.code, plain);
    assert.equal(got.length, want.length, `${where}: printed ${JSON.stringify(got)}, Node prints ${JSON.stringify(want)}`);
    want.forEach((w, i) => { if (!w.includes("<object>")) assert.equal(got[i], w, where); });
  }));
}));

console.log("js-presets: ok");
