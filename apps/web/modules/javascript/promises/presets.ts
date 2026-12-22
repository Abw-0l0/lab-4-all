import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "A promise and its .then()",
    code: `const order = new Promise((resolve) => {
  setTimeout(() => resolve('pizza'), 500);
});

order.then((food) => {
  console.log('eating', food);
});

console.log('waiting, but not blocked');`,
  },
  {
    name: "Values travel down a chain",
    code: `const price = new Promise((resolve) => {
  setTimeout(() => resolve(10), 300);
});

price
  .then((n) => n * 2)
  .then((n) => n + 5)
  .then((n) => console.log('total', n));`,
  },
  {
    name: "Error skips to .catch()",
    code: `Promise.resolve('cart')
  .then(() => {
    throw new Error('card declined');
  })
  .then(() => console.log('ship it'))
  .catch((err) => 'sorry, ' + err.message)
  .then((text) => console.log(text));

// .catch() returns a normal value,
// so the chain is healthy again after it.`,
  },
  {
    name: "Returning a promise",
    code: `const load = (x, ms) =>
  new Promise((ok) => setTimeout(ok, ms, x));

const user = load('Ada', 100);

user
  .then((name) => load(name + ' + tea', 300))
  .then((text) => console.log(text));

// The callback returns a promise,
// so the chain waits for it.`,
  },
  {
    name: "Forgetting to return",
    code: `const save = () =>
  new Promise((r) => setTimeout(r, 300, 'ok'));

Promise.resolve()
  .then(() => {
    save(); // no return, so nobody waits
  })
  .then((res) => console.log('got:', res));`,
  },
  {
    name: "Two branches, lost error",
    code: `const page = Promise.reject(new Error('404'));

page.catch(() => console.log('1: handled'));

page.then(() => console.log('2: never runs'));

// Two separate branches, not one chain:
// the .catch() on the first branch
// does not protect the second one.`,
  },
  {
    name: "Promise.all, one fails",
    code: `const load = (x, ms) =>
  new Promise((ok) => setTimeout(ok, ms, x));
const fail = (x, ms) =>
  new Promise((_, no) => setTimeout(no, ms, x));

const photos = load('4 photos', 100);
const login = fail('no login', 200);
const ads = load('2 ads', 300);

Promise.all([photos, login, ads])
  .then((all) => console.log(all.length))
  .catch((why) => console.log(why));`,
  },
  {
    name: "race, any and allSettled",
    code: `const load = (x, ms) =>
  new Promise((ok) => setTimeout(ok, ms, x));
const fail = (x, ms) =>
  new Promise((_, no) => setTimeout(no, ms, x));

const a = fail('A failed', 100);
const b = load('B', 200);
const c = load('C', 300);

Promise.race([a, b, c])
  .catch((why) => console.log('race:', why));
Promise.any([a, b, c])
  .then((one) => console.log('any:', one));
Promise.allSettled([a, b, c])
  .then((all) => console.log(all.length));`,
  },
];
