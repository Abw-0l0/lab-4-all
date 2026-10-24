export interface Topic {
  slug: string;
  title: string;
  blurb: string;
  /** "live" topics link to their lab at /<slug>; "soon" topics are listed but not clickable */
  status: "live" | "soon";
}

// order = order on the home page
export const topics: Topic[] = [
  { slug: "event-loop", title: "Event loop", blurb: "Call stack, Web APIs, microtasks and macrotasks, step by step.", status: "live" },
  { slug: "closures", title: "Closures", blurb: "Functions that remember the scope they were made in.", status: "soon" },
  { slug: "scope-hoisting", title: "Scope & hoisting", blurb: "var, let, const and the temporal dead zone.", status: "soon" },
  { slug: "this", title: "The this keyword", blurb: "How the call site decides what this points to.", status: "soon" },
  { slug: "prototypes", title: "Prototypes & inheritance", blurb: "The prototype chain behind every object and class.", status: "soon" },
  { slug: "promises", title: "Promises", blurb: "Pending, fulfilled, rejected, and how chains settle.", status: "soon" },
  { slug: "async-await", title: "async / await", blurb: "Promise code that reads top to bottom.", status: "soon" },
  { slug: "generators", title: "Generators & iterators", blurb: "Functions that pause, resume and yield values.", status: "soon" },
  { slug: "modules", title: "Modules", blurb: "import, export and how the module graph loads.", status: "soon" },
  { slug: "memory", title: "Memory & garbage collection", blurb: "Reachability, leaks and how memory is freed.", status: "soon" },
];
