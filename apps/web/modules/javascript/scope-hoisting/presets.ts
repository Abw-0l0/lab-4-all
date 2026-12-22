import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "Three ways to start",
    code: `console.log(typeof greet, score);

greet();

function greet() {
  console.log('hi');
}

var score = 10;
let level = 5;

console.log(score, level);`,
  },
  {
    name: "Too early for let",
    code: `function show() {
  console.log(price);
}

try {
  show();
} catch (err) {
  console.log(err.message);
}

let price = 20;
show();
// Same function, same line. What changed?`,
  },
  {
    name: "Function or variable?",
    code: `console.log(add(2, 3));

function add(a, b) {
  return a + b;
}

try {
  console.log(sub(5, 1));
} catch (err) {
  console.log(err.message);
}

var sub = (a, b) => a - b;
console.log(sub(5, 1));`,
  },
  {
    name: "var climbs out",
    code: `function check(age) {
  if (age >= 18) {
    var status = 'adult';
    let note = 'may enter';
    console.log(note);
  }
  console.log(status);
  console.log(typeof note);
}

check(30);`,
  },
  {
    name: "Shadowing",
    code: `let color = 'blue';

function paint() {
  let color = 'red';
  if (color) {
    let color = 'green';
    console.log(color);
  }
  console.log(color);
}

paint();
console.log(color);`,
  },
  {
    name: "Shadow with a TDZ",
    code: `let user = 'Ada';

function show() {
  try {
    console.log(user); // Ada?
  } catch (err) {
    console.log(err.message);
  }
  let user = 'Grace';
  console.log(user);
}

show();`,
  },
  {
    name: "What const protects",
    code: `const user = { name: 'Ada' };

user.name = 'Grace';
console.log(user.name);

try {
  user = { name: 'Linus' };
} catch (err) {
  console.log(err.message);
}

console.log(user.name);`,
  },
  {
    name: "Unknown or locked?",
    code: `console.log(typeof coupon);

try {
  console.log(typeof total);
} catch (err) {
  console.log(err.message);
}

let total = 40;

function pay() {
  console.log(total);
  console.log(coupon);
}
pay();`,
  },
];
