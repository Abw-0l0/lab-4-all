import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "Pause, caller goes on",
    code: `const wait = (ms) =>
  new Promise((ok) => setTimeout(ok, ms));

async function makeTea() {
  console.log('2: water on');
  await wait(300);
  console.log('4: tea is ready');
}

console.log('1: start');
makeTea();
console.log('3: not blocked');`,
  },
  {
    name: "await with a plain value",
    code: `async function first() {
  console.log('A');
  await 0; // nothing to wait for
  console.log('C');
}

first();
console.log('B');

// await always pauses,
// even when the value is already there.`,
  },
  {
    name: "One by one, or together",
    code: `const load = (x, ms) =>
  new Promise((ok) => setTimeout(ok, ms, x));

async function oneByOne() {
  const a = await load('A', 200);
  const b = await load('B', 200);
  console.log('one by one:', a + b);
}
async function together() {
  const a = load('A', 200);
  const b = load('B', 200);
  const all = await Promise.all([a, b]);
  console.log('together:', all.join(''));
}

oneByOne();
together();`,
  },
  {
    name: "await inside a loop",
    code: `const load = (x, ms) =>
  new Promise((ok) => setTimeout(ok, ms, x));

async function readPages() {
  let words = 0;
  for (const page of [1, 2, 3]) {
    const n = await load(page * 10, 100);
    words += n;
    console.log('page', page, words);
  }
  return words;
}

readPages();`,
  },
  {
    name: "forEach does not wait",
    code: `const wait = (ms) =>
  new Promise((ok) => setTimeout(ok, ms));

async function saveAll() {
  [1, 2].forEach(async function save(n) {
    await wait(n * 100);
    console.log('saved', n);
  });
  console.log('all saved?');
}

saveAll();`,
  },
  {
    name: "Errors: try / catch",
    code: `const wait = (ms) =>
  new Promise((ok) => setTimeout(ok, ms));

async function pay() {
  await wait(200);
  throw new Error('card declined');
}
async function checkout() {
  try {
    await pay();
    console.log('thank you');
  } catch (err) {
    console.log('sorry:', err.message);
  }
}

checkout();`,
  },
  {
    name: "Forgetting await",
    code: `async function getPrice() {
  return 10;
}

async function shop() {
  const wrong = getPrice();
  console.log('is it 10?', wrong === 10);

  const right = await getPrice();
  console.log('is it 10?', right === 10);
}

shop();`,
  },
  {
    name: "Loading data, two deep",
    code: `async function loadUser() {
  const res = await fetch('/api/user');
  const user = await res.json();
  return user.name;
}

async function showPage() {
  console.log('loading...');
  const name = await loadUser();
  console.log('Hello,', name);
}

showPage();
console.log('page stays responsive');`,
  },
];
