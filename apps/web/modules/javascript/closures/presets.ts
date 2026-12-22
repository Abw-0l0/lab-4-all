import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "A counter remembers",
    code: `function makeCounter() {
  let count = 0;
  return () => ++count;
}

const inc = makeCounter();
// makeCounter() is over. Is count gone?

inc();
console.log(inc());`,
  },
  {
    name: "Two counters",
    code: `function makeCounter() {
  let count = 0;
  return () => ++count;
}

const a = makeCounter();
const b = makeCounter();

a();
console.log('a:', a());
console.log('b:', b());`,
  },
  {
    name: "Private data",
    code: `function openAccount() {
  let balance = 100;
  return {
    deposit(n) { balance += n; },
    show() { return balance; },
  };
}

const acc = openAccount();
acc.deposit(50);

console.log(acc.show());
console.log(acc.balance);`,
  },
  {
    name: "What gets dropped",
    code: `function multiplyBy(factor) {
  const label = 'times ' + factor;
  console.log(label);
  return (n) => n * factor;
}

const double = multiplyBy(2);
const triple = multiplyBy(3);

console.log(double(10));
console.log(triple(10));`,
  },
  {
    name: "Loop with var",
    code: `const fns = [];

for (var i = 0; i < 3; i++) {
  fns[i] = () => i;
}

// Three functions. How many i?
console.log(fns[0](), fns[1](), fns[2]());`,
  },
  {
    name: "Loop with let",
    code: `const fns = [];

for (let i = 0; i < 3; i++) {
  fns[i] = () => i;
}

// Three functions. How many i now?
console.log(fns[0](), fns[1](), fns[2]());`,
  },
  {
    name: "Timer callback",
    code: `function remind(task) {
  setTimeout(() => {
    console.log('Time to', task);
  }, 1000);
}

remind('stretch');
console.log('remind() is over');`,
  },
  {
    name: "Live or stale?",
    code: `function makeCounter() {
  let count = 0;
  const text = 'count is ' + count; // once
  return {
    add() { count++; },
    stale: () => text,
    live: () => 'count is ' + count,
  };
}

const c = makeCounter();
c.add();
console.log(c.stale());
console.log(c.live());`,
  },
];
