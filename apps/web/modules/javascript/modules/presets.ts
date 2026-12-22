import type { Preset } from "../event-loop/presets";

export const PRESETS: Preset[] = [
  {
    name: "Imports run first",
    code: `// @file main.js
import greet from './greet.js';
import { user } from './user.js';

console.log('main.js runs last');
console.log(greet(user));

// @file greet.js
console.log('greet.js runs');
export default (name) => 'Hi ' + name;

// @file user.js
console.log('user.js runs');
export const user = 'Ada';`,
  },
  {
    name: "A live link, not a copy",
    code: `// @file main.js
import { count, inc } from './counter.js';

console.log(count);
inc();
console.log(count);

// @file counter.js
export let count = 0;

export function inc() {
  count++;
}`,
  },
  {
    name: "Shared by two files",
    code: `// @file main.js
import './a.js';
import './b.js';
import { visits } from './store.js';
console.log(visits.join(' '));

// @file a.js
import { visits } from './store.js';
visits.push('a');

// @file b.js
import { visits } from './store.js';
visits.push('b');

// @file store.js
console.log('store.js runs once');
export const visits = [];`,
  },
  {
    name: "Re-export via index.js",
    code: `// @file main.js
import { add, area } from './index.js';
console.log(add(1, 2), area(3));

// @file index.js
export { add } from './math.js';
export * from './shapes.js';

// @file math.js
export const add = (a, b) => a + b;

// @file shapes.js
export const area = (side) => side * side;`,
  },
  {
    name: "Circular import: works",
    code: `// @file main.js
import { isEven } from './even.js';
console.log(isEven(2));

// @file even.js
import { isOdd } from './odd.js';
export function isEven(n) {
  return n === 0 || isOdd(n - 1);
}

// @file odd.js
import { isEven } from './even.js';
export function isOdd(n) {
  return n !== 0 && isEven(n - 1);
}`,
  },
  {
    name: "Circular import: fails",
    code: `// @file main.js
import { title } from './page.js';
export const site = 'Lab';
console.log(title);

// @file page.js
import { site } from './main.js';
// page.js runs before main.js has set site
export const title = 'Home of ' + site;`,
  },
  {
    name: "Missing export",
    code: `// @file main.js
import { add, sub } from './math.js';
console.log('never printed');
console.log(add(1, 2), sub(2, 1));

// @file math.js
console.log('never printed either');
export const add = (a, b) => a + b;`,
  },
  {
    name: "import() loads later",
    code: `// @file main.js
import { log } from './log.js';
log('page is ready');

import('./chart.js').then((chart) => {
  log(chart.draw());
});
log('chart is still loading');

// @file chart.js
import { log } from './log.js';
log('chart.js runs');
export const draw = () => 'chart drawn';

// @file log.js
export const log = (x) => console.log(x);`,
  },
];
