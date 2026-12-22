import type { DetailStep } from "../runtime";
import { changedExports, fileAt, importsOf, isImportCall, lookUp, phaseOf, runningModule } from "./graph";

const list = (names: string[]) => (names.length < 3 ? names : [names.slice(0, -1).join(", "), names.at(-1)!]).map((n) => n.replace(/[^,\s]+/g, "`$&`")).join(" and ");

const KEEP = new Set(["module", "link", "evaluate", "evaluated", "declare", "assign", "log", "call", "catch", "throw", "error", "done", "timer"]);

export function keep(step: DetailStep, i: number, all: DetailStep[]) {
  // a name that belongs to another file, read inside a function
  if (step.tag === "lookup-global") return step.focus?.type === "scope" && step.focus.path.at(-1) !== step.focus.found && step.scopes.some((s) => s.kind === "module" && s.id === (step.focus as { found: string }).found);
  // import() is ready
  if (step.tag === "settle") return step.promises.some((p) => p.origin === "import" && p.state !== "pending" && all[i - 1]?.promises.find((x) => x.id === p.id)?.state === "pending");
  return KEEP.has(step.tag);
}

export function note(step: DetailStep, prev?: DetailStep): string {
  const mod = step.focus?.type === "module" ? step.modules.find((m) => m.name === (step.focus as { name: string }).name) : undefined;
  const name = mod ? `\`${mod.name}\`` : "";
  const entry = step.modules[0]?.name;

  if (isImportCall(step) && step.focus?.type === "module") return `\`import()\` asks for \`${step.focus.name}\` while the program runs. It returns a promise at once, and the code here does not wait.`;
  if (step.tag === "timer") {
    const late = / ([^ ]+) has arrived/.exec(step.note)?.[1];
    return late ? `Nothing else is left to do, so JavaScript waits. Then \`${late}\` arrives from the network.` : step.note;
  }
  if (step.tag === "settle") return "The promise from `import()` is fulfilled. Its value is an object with all exports of the file.";
  if (step.tag === "lookup-global" && step.focus?.type === "scope") {
    const at = step.modules.find((m) => m.scope === (step.focus as { found: string }).found)?.name;
    return `\`${step.focus.name}\` is an import, so JavaScript follows the link and reads it from \`${at}\` right now.`;
  }
  if (step.tag === "error" && /does not provide an export/.test(step.note)) {
    const [, from, what] = /module '(.+?)' does not provide an export named '(.+?)'/.exec(step.note) ?? [];
    return `\`${from?.replace(/^\.\//, "")}\` has no export called \`${what}\`. Links are checked before any code runs, so not a single line is executed.`;
  }
  if (step.tag === "error" && /before initialization/.test(step.note)) {
    const what = /access '(.+?)'/.exec(step.note)?.[1];
    return `\`${what}\` exists, but the file that sets it has not run yet, so reading it throws a ReferenceError. The circle made this file run first.`;
  }
  if (step.tag === "done") {
    if (prev?.tag === "error") return "The program stopped with an error.";
    const lost = step.modules.filter((m) => m.status === "failed").map((m) => m.name);
    if (lost.length) return `The program is done. ${list(lost)} could not be used, everything else ran once.`;
    return "Every file ran exactly once, in the order of the numbers. The program is done.";
  }
  const change = changedExports(step, prev)[0];
  const home = runningModule(step);
  if (change && (step.tag === "declare" || step.tag === "assign")) {
    const value = `\`${change.name === "default" ? "The default export" : change.name}\``.replace(/`(The default export)`/, "$1");
    if (change.first) return `${value} gets its value: \`${change.text}\`. Every file that imports it can read it from now on.`;
    return `${value} is now \`${change.text}\` in \`${change.file}\`, and every file that imports it sees \`${change.text}\` at the same moment. An import is not a copy.`;
  }
  const called = /^([\w$.]+\(\)) is called/.exec(step.note)?.[1];
  if (step.tag === "call" && called && home && prev && runningModule(prev) !== home) return `\`${called}\` is called. Its code lives in \`${home}\`, so that is where the program continues.`;
  if (!mod) return step.note;

  if (step.tag === "module") {
    if (mod.status === "fetching") return mod.name === entry ? `Loading starts with the first file, ${name}. It is the entry of the program.` : mod.dynamic && !step.modules.some((m) => importsOf(m).includes(mod.name)) ? `Now ${name} is loaded, together with everything it imports.` : `An \`import\` line names ${name}, so that file is loaded too.`;
    if (phaseOf(step) === 3) return `This is a circle: ${name} is already waiting for its imports. It is not started a second time, so the file that needs it goes first.`;
    if (prev?.modules.find((m) => m.name === mod.name)?.status !== "fetching") return `\`${fileAt(step)}\` imports ${name} as well. It is already loaded, so there is still only one copy of it.`;
    const needs = importsOf(mod);
    return `${name} is read, but not run. ${needs.length ? `Its import lines say it needs ${list(needs)}.` : "It imports nothing."}`;
  }
  if (step.tag === "link") {
    if (!mod.imports.length) {
      const ready = mod.exports.filter((e) => !e.tdz).map((e) => e.name),
        empty = mod.exports.filter((e) => e.tdz).map((e) => e.name);
      if (!mod.exports.length) return `${name} is linked. It has no imports to connect.`;
      return `${name} is linked. ${ready.length ? `${list(ready)} ${ready.length > 1 ? "are function declarations" : "is a function declaration"}, so ${ready.length > 1 ? "they are" : "it is"} ready already. ` : ""}${empty.length ? `${list(empty)} ${empty.length > 1 ? "exist" : "exists"} now, but ${empty.length > 1 ? "have" : "has"} no value until the file runs.` : ""}`.trim();
    }
    if (prev?.tag === "link" && prev.focus?.type === "module" && prev.modules.find((m) => m.name === (prev.focus as { name: string }).name)?.imports.length) return `${name} is linked in the same way. Each import points at the export it names.`;
    const waiting = mod.imports.flatMap((i) => i.names.map((n) => lookUp(step.modules, i.from, n.imported))).some((r) => r?.tdz);
    return `The imports of ${name} are tied to the exports they name. These are live links to the same variables, not copies.${waiting ? " No code has run yet." : ""}`;
  }
  if (step.tag === "evaluate") {
    const late = importsOf(mod).filter((n) => !step.modules.find((m) => m.name === n)?.order);
    if (!mod.imports.length) return `${name} runs now. It imports nothing, so it can go first.`;
    return late.length ? `${name} runs now, although ${list(late)} has not run yet. In a circle, one file has to go first.` : `${name} runs now, because everything it imports has already run.`;
  }
  if (step.tag === "evaluated" && change && change.file !== mod.name) return `${name} has run, and it changed \`${change.name}\` in \`${change.file}\`. All importers share that one value, so they all see the change.`;
  if (step.tag === "evaluated" && !step.modules.some((m) => importsOf(m).includes(mod.name))) return `${name} has run to the end.`;
  if (step.tag === "evaluated") return `${name} has run to the end. It never runs again, no matter how many files import it.`;
  return step.note;
}

export function chip(step: DetailStep): [string, string] {
  if (step.tag === "error" || step.tag === "throw") return ["Error", "timer"];
  if (step.tag === "done") return ["Done", "global"];
  if (step.tag === "log") return ["Printing", "global"];
  if (step.tag === "timer") return ["Waiting", "net"];
  if (step.tag === "lookup-global") return ["Following a link", "micro"];
  const p = phaseOf(step);
  return p === 1 ? ["Loading", "net"] : p === 2 ? ["Linking", "micro"] : ["Running", "fn"];
}
