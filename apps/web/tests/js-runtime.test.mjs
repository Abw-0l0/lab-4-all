// Runs each snippet in real Node and in the simulated runtime: both must print the same lines.
import assert from "node:assert/strict";
import * as acorn from "acorn";
import { simulate } from "../modules/javascript/runtime.js";
import { runInNode } from "./lib/run-in-node.mjs";

const snippets = {
  closures: `function makeCounter() { let count = 0; return { inc: () => ++count, get: () => count }; }
const a = makeCounter(), b = makeCounter(); a.inc(); a.inc(); b.inc(); console.log(a.get(), b.get());
const fns = []; for (var i = 0; i < 3; i++) fns.push(() => i); for (let j = 0; j < 3; j++) fns.push(() => j);
console.log(fns.map((f) => f()).join(","));`,
  hoisting: `console.log(typeof later, x, hoisted()); var x = 1; function hoisted() { return "ok"; } var later = () => 1;
if (true) { var inBlock = "var leaks"; let own = 2; } console.log(inBlock, typeof own);
function f() { if (false) { var y = 1; } return y; } console.log(f());
let s = "outer"; { let s = "inner"; console.log(s); } console.log(s);`,
  tdz: `try { console.log(v); let v = 1; } catch (e) { console.log(e.name, e.message); }
const k = 1; try { k = 2; } catch (e) { console.log(e.name, e.message); }
let q = 1; { try { q; let q = 2; } catch (e) { console.log(e.message); } }
try { nope; } catch (e) { console.log(e.name, e.message); } try { new C(); class C {} } catch (e) { console.log(e.message); }`,
  strict: `"use strict"; function f() { return this === undefined; } console.log(f()); try { oops = 1; } catch (e) { console.log(e.name, e.message); }
const fr = Object.freeze({ a: 1 }); try { fr.a = 2; } catch (e) { console.log(e.name); } console.log(fr.a);`,
  thisRules: `var who = "global"; const user = { who: "user", hi() { return this.who; }, arrow: () => this.who, later() { return [1].map(() => this.who)[0]; }, broken() { return [1].map(function () { return this.who; })[0]; } };
const loose = user.hi; console.log(user.hi(), loose(), user.arrow(), user.later(), user.broken());
console.log(loose.call({ who: "call" }), loose.apply({ who: "apply" }, []), loose.bind({ who: "bind" })(), loose.bind({ who: "first" }).call({ who: "second" }));
function P(n) { this.who = n; } console.log(new P("new").who, new (P.bind({}, "bound"))().who, (0, user.hi)());
setTimeout(user.hi, 0); setTimeout(() => console.log("timer", user.hi()), 0); console.log([1].map(function () { return this.who; }, { who: "thisArg" })[0]);`,
  prototypes: `function Animal(n) { this.name = n; } Animal.prototype.speak = function () { return this.name + " makes a sound"; };
const d = new Animal("Rex"); console.log(d.speak(), d.hasOwnProperty("speak"), "speak" in d, Object.getPrototypeOf(d) === Animal.prototype, d instanceof Animal, d.constructor === Animal);
const base = { hi() { return "hi " + this.n; } }; const o = Object.create(base); o.n = "o"; console.log(o.hi(), Object.keys(o).join(), base.isPrototypeOf(o));
const keys = []; for (const k in o) keys.push(k); console.log(keys.join()); o.hi = () => "own"; console.log(o.hi()); delete o.hi; console.log(o.hi());
Array.prototype.last = function () { return this[this.length - 1]; }; console.log([1, 2, 3].last()); delete Array.prototype.last;
console.log([] instanceof Array, [] instanceof Object, Object.getPrototypeOf(Object.prototype), typeof Animal.prototype.nothing, Object.create(null) instanceof Object);`,
  classes: `class A { #secret = 1; static made = 0; count = 10; constructor(n) { this.n = n; A.made++; } get double() { return this.n * 2; } set double(v) { this.n = v / 2; } reveal() { return this.#secret; } static create(n) { return new this(n); } who() { return "A" + this.n; } }
class B extends A { extra = "x"; constructor(n) { super(n); this.b = true; } who() { return "B>" + super.who(); } }
class C extends B {} const b = new C(4); b.double = 20; console.log(b.n, b.double, b.reveal(), b.who(), b.extra, b.count, A.made, B.create(1).who(), b instanceof A, Object.keys(b).join());
try { A(); } catch (e) { console.log(e.name, e.message); } class D extends A { constructor() { try { this.x = 1; } catch (e) { console.log(e.name); } super(1); } } new D();
class MyError extends Error { constructor(m) { super(m); this.name = "MyError"; } } try { throw new MyError("boom"); } catch (e) { console.log(e.name, e.message, e instanceof MyError, e instanceof Error); }`,
  generators: `function* g() { const got = yield 1; console.log("got", got); try { yield 2; } finally { console.log("cleanup"); } return 3; }
const it = g(); const r1 = it.next("ignored"); console.log(r1.value, r1.done); console.log(it.next("hello").value); const e = it.return(9); console.log(e.value, e.done, it.next().done);
function* inf() { let n = 0; while (true) yield n++; } for (const n of inf()) { if (n > 3) break; console.log(n); }
function* outer() { yield 0; const r = yield* g2(); yield r; } function* g2() { yield 1; return "ret"; } console.log([...outer()].join());
const [a, b] = inf(); console.log(a, b, Math.max(...[1, 5, 2])); const t = g(); t.next(); try { t.throw(new Error("in")); } catch (x) { console.log(x.message); }`,
  iterators: `const range = { from: 1, to: 3, [Symbol.iterator]() { let n = this.from, to = this.to; return { next: () => (n <= to ? { value: n++, done: false } : { value: undefined, done: true }), return() { console.log("closed"); return {}; } }; } };
console.log([...range].join()); for (const n of range) { if (n === 2) break; } const it = [7, 8][Symbol.iterator](); console.log(it.next().value, it.next().value, it.next().done);
for (const ch of "hi") console.log(ch); const m = new Map([["a", 1], ["b", 2]]); for (const [k, v] of m) console.log(k, v); console.log(m.size, m.get("b"), [...new Set([1, 1, 2])].join());
try { for (const x of 5) { } } catch (e) { console.log(e.name); } class Tree { constructor(v, l) { this.v = v; this.l = l; } *[Symbol.iterator]() { if (this.l) yield* this.l; yield this.v; } } console.log([...new Tree(2, new Tree(1))].join());`,
  promises: `const wait = (ms, v, bad) => new Promise((res, rej) => setTimeout(() => (bad ? rej(new Error(v)) : res(v)), ms));
Promise.race([wait(20, "slow"), wait(10, "fast")]).then((v) => console.log("race", v)); Promise.any([wait(5, "x", true), wait(15, "any")]).then((v) => console.log("any", v));
Promise.allSettled([wait(1, "a"), wait(2, "b", true)]).then((r) => console.log("settled", r.map((x) => x.status).join())); Promise.all([wait(3, 1), 2]).then((v) => console.log("all", v.join()));
Promise.all([wait(4, "no", true), wait(30, 1)]).catch((e) => console.log("all failed", e.message)); Promise.resolve(1).then((v) => { throw new Error("t" + v); }).catch((e) => e.message).finally(() => console.log("fin")).then((v) => console.log(v));
new Promise((r) => r(Promise.resolve("inner"))).then(console.log); Promise.resolve().then(() => console.log(1)).then(() => console.log(2)).then(() => console.log(3));`,
  asyncAwait: `const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); async function a() { console.log("a1"); await sleep(5); console.log("a2"); return "A"; }
async function b() { try { await Promise.reject(new Error("bad")); } catch (e) { console.log("caught", e.message); } finally { console.log("finally"); } for (const n of [1, 2]) { await null; console.log("loop", n); } return a(); }
b().then((v) => console.log("done", v)); (async () => { const [x, y] = await Promise.all([a(), a()]); console.log(x + y); })(); console.log("sync");
class S { async load() { await null; return this.v; } v = 7; } new S().load().then(console.log);`,
  misc: `switch (2) { case 1: console.log("one"); case 2: console.log("two"); case 3: console.log("three"); break; default: console.log("no"); } console.log([3, 1, 2].sort((a, b) => a - b).join(), [1, 2].flatMap((x) => [x, x]).join());
const { a = 5, ...rest } = { b: 1, c: 2 }; console.log(a, Object.entries(rest).join("|")); function sum() { return Array.from(arguments).reduce((x, y) => x + y, 0); } console.log(sum(1, 2, 3)); console.log(typeof null, typeof (() => 1), typeof class {}, null ?? "d", undefined?.x);
const o = { get full() { return this.x + "!"; }, x: "hey" }; console.log(o.full, { ...o }.full, JSON.stringify({ a: [1, { b: 2 }], f() {} })); const fact = function me(n) { return n < 2 ? 1 : n * me(n - 1); }; console.log(fact(5)); try { undefined.foo; } catch (e) { console.log(e.message); }
console.log(Array.from({ length: 3 }, (_, i) => i * 2).join(), "abc".toUpperCase(), (5).toFixed(1)); let n = 0; do { n++; } while (n < 3); console.log(n); console.log([1, 2, 3].includes(2), new Array(3).length);`,
  generatorEnds: `function* src() { try { yield 1; yield 2; } finally { console.log("src closed"); } } function* twice(s) { for (const x of s) yield x * 2; }
for (const x of twice(src())) { console.log(x); break; }
function* inner() { try { yield 1; } catch (e) { console.log("caught", e); yield "recovered"; } finally { console.log("inner closed"); } } function* outer() { yield* inner(); }
const a = outer(); a.next(); console.log(a.throw("bad").value); console.log(a.return("x").value, a.next().done);
function* slow() { try { yield 1; } finally { yield "cleanup"; } } const b = slow(); b.next(); console.log(b.return("end").value, b.next().value); console.log(String(b));`,
  values: `const n = 3; console.log(-n, +"4", ~n, [1, 2, 3].filter((x) => x > 1).join(), [3, 4].find((x) => x > 3), [1].hasOwnProperty("join"), [1].hasOwnProperty("length"));
console.log(JSON.stringify({ m: new Map([[1, 2]]), s: new Set([1]) })); Array.prototype.last = function () { return this[this.length - 1]; }; console.log([5, 6].last());`,
};

await Promise.all(Object.entries(snippets).map(async ([name, code]) => {
  const expected = await runInNode(code);
  assert.ok(expected.length, name);
  for (const opts of [{}, { detail: true }]) {
    const r = simulate(code, acorn, opts);
    assert.equal(r.error, undefined, `${name}: ${r.error}`);
    assert.deepEqual(r.steps.at(-1).out.map((o) => o.text), expected, `${name} ${JSON.stringify(opts)}`);
  }
}));

// modules: each file is linked and run once, and a namespace lists its exports in order
const files = `// @file main.js
import * as all from './all.js';
console.log(Object.keys(all).join(' '), all.PI);
import('./late.js').then((late) => console.log(late.x));
// @file all.js
export * from './math.js';
export const zed = 1;
// @file math.js
console.log('math runs');
export const add = (a, b) => a + b;
export const PI = 3;
// @file late.js
import { PI } from './math.js';
export const x = PI + 1;`;
const mod = simulate(files, acorn, { detail: true, modules: true });
assert.equal(mod.error, undefined);
assert.deepEqual(mod.steps.at(-1).out.map((o) => o.text), ["math runs", "PI add zed 3", "4"]);
for (const tag of ["link", "evaluate"]) assert.deepEqual(mod.steps.filter((s) => s.tag === tag).map((s) => s.focus.name), ["math.js", "all.js", "main.js", "late.js"], tag);

// built-in globals are plumbing: looking up console.log is not a step worth showing
assert.deepEqual(simulate("console.log(1);", acorn, { detail: true }).steps.map((s) => s.tag), ["start", "log", "end", "done"]);

console.log("js-runtime: ok");
