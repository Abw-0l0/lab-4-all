import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "Pause and resume",
    code: `function* greet() {
  console.log('running');
  yield 'hello';
  console.log('awake again');
  yield 'bye';
}

const g = greet();
console.log('nothing ran');
console.log(g.next().value);
console.log(g.next().value);
console.log(g.next().done);`,
  },
  {
    name: "for...of calls next() for you",
    code: `function* countdown(n) {
  while (n > 0) {
    yield n;
    n--;
  }
  return 'liftoff';
}

for (const n of countdown(3)) {
  console.log(n);
}
// Why is 'liftoff' never printed?`,
  },
  {
    name: "Sending values in: next(x)",
    code: `function* chat() {
  const name = yield 'Your name?';
  const age = yield 'Hi ' + name;
  return name + ' is ' + age;
}

const c = chat();
console.log(c.next('lost').value);
console.log(c.next('Ada').value);
console.log(c.next(36).value);`,
  },
  {
    name: "Endless, until break",
    code: `function* ids() {
  let id = 1;
  try {
    while (true) yield id++;
  } finally {
    console.log('cleaned up');
  }
}

for (const id of ids()) {
  console.log('id', id);
  if (id === 3) break;
}`,
  },
  {
    name: "Make an object iterable",
    code: `const team = {
  lead: 'Ada',
  members: ['Bob', 'Cy'],
  *[Symbol.iterator]() {
    yield this.lead;
    yield* this.members;
  },
};

// takes one value, then stops the generator
const [first] = team;
console.log(first);

// takes them all
console.log([...team].join(' '));`,
  },
  {
    name: "yield* hands over",
    code: `function* inner() {
  yield 'b';
  return 'result';
}

function* outer() {
  yield 'a';
  const got = yield* inner();
  yield 'c, inner gave ' + got;
}

for (const x of outer()) {
  console.log(x);
}`,
  },
  {
    name: "Lazy pipeline",
    code: `function* numbers() {
  let n = 1;
  while (true) yield n++;
}
function* map(xs, fn) {
  for (const x of xs) yield fn(x);
}
function* take(xs, left) {
  for (const x of xs) {
    yield x;
    if (--left === 0) return;
  }
}

const square = (x) => x * x;
const all = map(numbers(), square);
for (const x of take(all, 2)) {
  console.log(x);
}`,
  },
  {
    name: "Iterator written by hand",
    code: `const range = {
  [Symbol.iterator]() {
    let n = 1;
    return {
      next() {
        if (n > 2) return { done: true };
        return { value: n++, done: false };
      },
    };
  },
};

for (const n of range) {
  console.log(n);
}`,
  },
];
