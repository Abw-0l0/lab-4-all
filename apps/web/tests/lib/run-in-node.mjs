import vm from "node:vm";

/**
 * Runs `code` in real Node and returns the lines it prints. Timers use a simulated clock,
 * because real ones can fire late or out of order on a busy machine.
 */
export async function runInNode(code, show = String) {
  const out = [];
  const print = (...a) => out.push(a.map(show).join(" "));
  const attempt = (fn) => { try { fn(); } catch (e) { out.push("Uncaught " + e.name + ": " + e.message); } };
  let now = 0, id = 0, timers = [];
  const start = (fn, ms = 0, ...args) => { timers.push({ id: ++id, at: now + ms, run: () => fn(...args) }); return id; };
  const stop = (t) => { timers = timers.filter((x) => x.id !== t); };
  const context = vm.createContext({ console: { log: print, info: print, warn: print, error: print }, setTimeout: start, clearTimeout: stop, queueMicrotask, gc() {} });
  vm.runInContext("var window = globalThis;", context);
  attempt(() => vm.runInContext(code, context));
  const settle = () => new Promise((r) => setImmediate(r)); // lets every microtask run
  for (await settle(); timers.length; await settle()) {
    const next = timers.reduce((a, b) => (b.at < a.at ? b : a));
    stop(next.id);
    now = next.at;
    attempt(next.run);
  }
  return out;
}
