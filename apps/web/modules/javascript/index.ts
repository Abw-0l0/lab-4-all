import type { Module } from "../types";
import { AsyncAwaitLab, ClosuresLab, EventLoopLab, GeneratorsLab, MemoryLab, ModulesLab, PromisesLab, PrototypesLab, ScopeHoistingLab, ThisLab } from "./labs";

export const javascript: Module = {
  slug: "javascript",
  title: "JavaScript",
  tagline: "How the language really runs, one step at a time.",
  brief: [
    "Animated labs for the parts of JavaScript that are hard to picture: the call stack, queues, scope and the objects behind every value.",
    "Each lab runs your code in a small simulated runtime in the browser and records every step, so you can play it forward and back.",
  ],
  howTo: [
    "Pick a lab from the list.",
    "Choose an example from the dropdown, or write your own code.",
    "Press Run, then play or step through to watch what happens in order.",
  ],
  labs: [
    { slug: "event-loop", title: "Event loop", blurb: "Call stack, Web APIs, microtasks and macrotasks, step by step.", status: "live", component: EventLoopLab },
    { slug: "closures", title: "Closures", blurb: "Functions that remember the scope they were made in.", status: "live", component: ClosuresLab },
    { slug: "scope-hoisting", title: "Scope & hoisting", blurb: "var, let, const and the temporal dead zone.", status: "live", component: ScopeHoistingLab },
    { slug: "this", title: "The this keyword", blurb: "How the call site decides what this points to.", status: "live", component: ThisLab },
    { slug: "prototypes", title: "Prototypes & inheritance", blurb: "The prototype chain behind every object and class.", status: "live", component: PrototypesLab },
    { slug: "promises", title: "Promises", blurb: "Pending, fulfilled, rejected, and how chains settle.", status: "live", component: PromisesLab },
    { slug: "async-await", title: "async / await", blurb: "Promise code that reads top to bottom.", status: "live", component: AsyncAwaitLab },
    { slug: "generators", title: "Generators & iterators", blurb: "Functions that pause, resume and yield values.", status: "live", component: GeneratorsLab },
    { slug: "modules", title: "Modules", blurb: "import, export and how the module graph loads.", status: "live", component: ModulesLab },
    { slug: "memory", title: "Memory & garbage collection", blurb: "Reachability, leaks and how memory is freed.", status: "live", component: MemoryLab },
  ],
};
