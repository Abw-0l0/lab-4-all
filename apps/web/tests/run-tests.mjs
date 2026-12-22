// Runs programs through the simulated JavaScript runtime and checks the console output against what a real engine prints.
import assert from "node:assert/strict";
import * as acorn from "acorn";
import { simulate } from "../modules/javascript/runtime.js";

const cases = {
basic: `console.log('A');
setTimeout(() => console.log('B'), 0);
Promise.resolve().then(() => console.log('C'));
console.log('D');`,
puzzle: `console.log('script start');
setTimeout(function timeout() {
  console.log('setTimeout');
}, 0);
Promise.resolve()
  .then(() => console.log('promise 1'))
  .then(() => console.log('promise 2'));
async function run() {
  console.log('async start');
  await undefined;
  console.log('async end');
}
run();
console.log('script end');`,
loops: `for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log('var i =', i), 0);
}
for (let j = 0; j < 3; j++) {
  setTimeout(() => console.log('let j =', j), 0);
}`,
fetch: `async function loadUser() {
  console.log('fetching...');
  const res = await fetch('/api/user');
  const user = await res.json();
  console.log('got', user.name);
}
loadUser();
setTimeout(() => console.log('timer 0ms'), 0);
console.log('sync code keeps going');`,
nested: `setTimeout(() => console.log('timeout 1'), 0);
Promise.resolve().then(() => {
  console.log('micro 1');
  setTimeout(() => console.log('timeout 2'), 0);
  queueMicrotask(() => console.log('micro 2'));
});
setTimeout(() => console.log('timeout 3'), 0);
console.log('sync');`,
ctor: `console.log('1');
const p = new Promise((resolve) => {
  console.log('2: executor runs right away');
  resolve('done');
});
p.then((value) => console.log('4:', value));
console.log('3');`,
retpromise: `Promise.resolve().then(() => { console.log('a1'); return Promise.resolve('x'); }).then(v => console.log('a2', v));
Promise.resolve().then(() => console.log('b1')).then(() => console.log('b2')).then(() => console.log('b3')).then(() => console.log('b4'));`,
errors: `async function f(){ throw new Error('boom'); }
f().catch(e => console.log('caught', e.message));
try { null.x } catch (e) { console.log(e.message) }
Promise.reject(new Error('nobody'));
const arr = [1,2,3].map(x => x * 2); console.log(arr, {a: 1});`,
delays: `setTimeout(() => console.log('300ms'), 300);
setTimeout(() => console.log('0ms'), 0);
setTimeout(() => console.log('100ms'), 100);
console.log('sync done');`
};

// the exact console output, in order (arrays and objects are printed the way the lab prints them)
const expected = {
  basic: ["A", "D", "C", "B"],
  puzzle: ["script start", "async start", "script end", "promise 1", "async end", "promise 2", "setTimeout"],
  loops: ["var i = 3", "var i = 3", "var i = 3", "let j = 0", "let j = 1", "let j = 2"],
  fetch: ["fetching...", "sync code keeps going", "timer 0ms", "got Ada Lovelace"],
  nested: ["sync", "micro 1", "micro 2", "timeout 1", "timeout 3", "timeout 2"],
  ctor: ["1", "2: executor runs right away", "3", "4: done"],
  retpromise: ["a1", "b1", "b2", "b3", "a2 x", "b4"],
  errors: ["Cannot read properties of null (reading 'x')", "[2, 4, 6] { a: 1 }", "caught boom", "Uncaught (in promise) Error: nobody"],
  delays: ["sync done", "0ms", "100ms", "300ms"],
};
assert.deepEqual(Object.keys(cases), Object.keys(expected), "every case has an expected output");

for (const [name, src] of Object.entries(cases)) {
  const { steps, error } = simulate(src, acorn);
  assert.equal(error, undefined, name);
  const last = steps.at(-1);
  assert.deepEqual(last.out.map((o) => o.text), expected[name], name);
  for (const area of ["stack", "webapis", "micro", "macro"]) {
    assert.deepEqual(last[area], [], `${name}: ${area} is empty at the end`);
  }
}

// a syntax error is reported, not thrown
const bad = simulate("const = 1;", acorn);
assert.match(bad.error, /^Syntax error: /);
assert.equal(bad.steps, undefined);

console.log("event-loop: ok");
