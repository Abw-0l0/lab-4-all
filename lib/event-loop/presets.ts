export interface Preset {
  name: string;
  code: string;
}

export const PRESETS: Preset[] = [
  { name: 'setTimeout vs Promise', code: `console.log('A');

setTimeout(() => console.log('B'), 0);

Promise.resolve().then(() => console.log('C'));

console.log('D');
// Guess the order before you press Run!` },
  { name: 'async / await', code: `async function getData() {
  console.log('2: inside getData');
  await null;
  console.log('4: after await');
}

console.log('1: start');
getData();
console.log('3: end');` },
  { name: 'new Promise runs right away', code: `console.log('1');

const p = new Promise((resolve) => {
  console.log('2: executor runs immediately');
  resolve('done');
});

p.then((value) => console.log('4:', value));

console.log('3');` },
  { name: 'Microtasks inside microtasks', code: `setTimeout(() => console.log('timeout 1'), 0);

Promise.resolve().then(() => {
  console.log('micro 1');
  setTimeout(() => console.log('timeout 2'), 0);
  queueMicrotask(() => console.log('micro 2'));
});

setTimeout(() => console.log('timeout 3'), 0);
console.log('sync');` },
  { name: 'Timers with different delays', code: `setTimeout(() => console.log('300ms'), 300);
setTimeout(() => console.log('0ms'), 0);
setTimeout(() => console.log('100ms'), 100);

console.log('sync done');` },
  { name: 'fetch + await', code: `async function loadUser() {
  console.log('fetching...');
  const res = await fetch('/api/user');
  const user = await res.json();
  console.log('got', user.name);
}

loadUser();
setTimeout(() => console.log('timer 0ms'), 0);
console.log('sync code keeps going');` },
  { name: 'Interview classic', code: `console.log('script start');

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
console.log('script end');` },
  { name: 'var vs let in loops', code: `for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log('var i =', i), 0);
}

for (let j = 0; j < 3; j++) {
  setTimeout(() => console.log('let j =', j), 0);
}` },
  { name: 'Errors and .catch()', code: `async function risky() {
  throw new Error('boom');
}

risky().catch((err) => console.log('caught:', err.message));

Promise.reject(new Error('nobody catches me'));

console.log('sync keeps going');` }
];
