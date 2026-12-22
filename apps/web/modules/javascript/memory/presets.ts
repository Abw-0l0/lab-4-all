import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "The last reference",
    code: `let user = { name: 'Ada' };
let settings = { theme: 'dark' };

user = null;
// nothing points at Ada now

gc(); // only exists in this simulator

console.log('still here:', settings.theme);`,
  },
  {
    name: "Two references",
    code: `let user = { name: 'Ada' };
let admin = user; // the same object

user = null;
gc(); // frees nothing: admin still has it
console.log(admin.name);

admin = null;
gc(); // now it can go`,
  },
  {
    name: "Locals after a return",
    code: `function load() {
  const draft = { text: 'rough' };
  const final = { text: 'ready' };
  return final;
}

const page = load();
// only a local variable held the draft

gc();
console.log(page.text);`,
  },
  {
    name: "A cycle is still collected",
    code: `let ada = { name: 'Ada' };
let bob = { name: 'Bob' };
ada.friend = bob;
bob.friend = ada;

ada = null; // still reachable, through bob
bob = null; // now no root leads to either

// Counting references would fail here:
// each still has one, from the other.
gc();
console.log('both are gone');`,
  },
  {
    name: "What a closure keeps",
    code: `function heavy() {
  const big = new Array(1000).fill(0);
  return () => big.length; // uses big
}

function light() {
  const big = new Array(1000).fill(0);
  const size = big.length;
  return () => size; // only uses size
}

const a = heavy();
const b = light();
gc();
console.log(a(), b());`,
  },
  {
    name: "A forgotten timer",
    code: `function openPage() {
  const data = new Array(1000).fill(0);
  setTimeout(() => {
    console.log('saved', data.length);
  }, 500);
}

openPage();
gc(); // frees nothing: the timer needs data

// A setInterval that is never cleared
// would hold it forever.`,
  },
  {
    name: "Listeners that pile up",
    code: `const listeners = [];

function openDialog(n) {
  const state = new Array(500).fill(n);
  listeners.push(() => state.length);
}

for (let i = 1; i <= 3; i++) {
  openDialog(i);
}
gc(); // frees nothing: this is a leak

listeners.length = 0; // remove them all
gc();
console.log('listeners:', listeners.length);`,
  },
  {
    name: "Map vs WeakMap",
    code: `const map = new Map();
const weak = new WeakMap();
let ada = { name: 'Ada' };
let bob = { name: 'Bob' };

map.set(ada, 'seen today');
weak.set(bob, 'seen today');

ada = null; // the Map still holds its key
bob = null; // a WeakMap does not
gc();
console.log('in the Map:', map.size);`,
  },
];
