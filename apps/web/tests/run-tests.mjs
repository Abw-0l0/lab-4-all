import * as acorn from 'acorn';
import { simulate } from '../modules/javascript/event-loop/runtime.js';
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
for (const [k, src] of Object.entries(cases)) {
  const r = simulate(src, acorn);
  if (r.error) { console.log(k, 'ERROR', r.error); continue; }
  const last = r.steps[r.steps.length-1];
  console.log(k, r.steps.length, 'steps ->', last.out.map(o=>o.text).join(' | '));
}
const r = simulate(cases.basic, acorn);
r.steps.forEach((s,i)=>console.log(i, 'L'+s.line, s.phase, '['+s.stack.map(f=>f.label).join(',')+']', 'W['+s.webapis.map(f=>f.label)+']','M['+s.micro.map(f=>f.label)+']','T['+s.macro.map(f=>f.label)+']', s.note));
