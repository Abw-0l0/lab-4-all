import type { DetailStep } from "../runtime";
import { momentOf, trace, type Side } from "./trace";

const short = (s: string, n = 26) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

const DROP = new Set(["start", "hoist", "end", "loop", "lookup", "lookup-global", "prop", "prop-own", "proto", "internal", "queue"]);

export function keep(step: DetailStep, i: number, all: DetailStep[]) {
  if (i === 0) trace(all);
  const m = momentOf(step);
  if (m?.event) return true;
  if (DROP.has(step.tag)) return false;
  if (step.tag === "branch") return / is true/.test(step.note);
  // helpers called by a generator, such as the function given to map()
  if (step.tag === "call" || step.tag === "return") return !m?.active;
  // inside a pipeline, the loop variable only repeats the value that just arrived
  if (step.tag === "iter") return !(m?.active && all[i - 1]?.tag === "yield");
  return true;
}

export function note(step: DetailStep): string {
  const m = momentOf(step);
  if (!m) return step.note;
  const side = m.sides.find((s) => s.id === m.event?.id);
  const parent = side && m.sides.find((s) => s.id === m.parents.get(side.id));
  const caller = parent ? `\`${parent.label}\`` : "the caller";

  if (step.tag === "gen-create" && m.sides.at(-1)?.label === "[Symbol.iterator]()") return "To read values from an object, JavaScript first calls its `[Symbol.iterator]()` method. Here that returns a generator, paused before its first line.";
  if (step.tag === "gen-create") return `Calling \`${m.sides.at(-1)?.label}\` runs none of its code. It only returns a generator, paused before its first line.`;
  if (step.tag === "gen-delegate") return "`yield*` plugs another iterator in. Every value it gives is passed straight on, until it is done.";
  if (step.tag === "done") return m.sides.some((s) => s.state === "paused" || s.state === "ready") ? "The program is done. A generator that is still paused never has to finish." : "The program is done.";
  if (step.tag === "iter" && / done: true/.test(step.note)) {
    const last = m.received.at(-1);
    return "`done: true` ends the loop." + (last?.done && last.value !== "undefined" ? ` The value that comes with it, \`${short(last.value)}\`, is not given to the loop body.` : "");
  }
  if (step.tag === "call" && step.stack.at(-1)?.label === "[Symbol.iterator]()") return "To read values from an object, JavaScript first calls its `[Symbol.iterator]()` method and asks for an iterator.";
  if (step.tag === "return" && step.note.startsWith("[Symbol.iterator]()")) return "It returns an object with a `next()` method. That is all an iterator is.";
  if (!side || !m.event) return step.note;
  // two generators of the same function are told apart by the variable they are stored in
  const name = `\`${(m.sides.some((s) => s !== side && s.label === side.label) && side.name) || side.label}\``;

  if (side.kind === "iterator") {
    if (m.event.dir === "in") return "The loop calls `next()` on the iterator. This is a normal function, so it starts at its first line every time.";
    return side.answer?.done ? "`next()` returns `done: true`, so there is nothing more to get." : `\`next()\` returns \`${short(side.answer?.value ?? "")}\`. It cannot pause, so the position has to be stored in a variable outside it.`;
  }
  if (m.event.dir === "in") return woken(side, name, caller, m.implicit);
  const value = short(side.answer?.value ?? "");
  if (step.tag === "yield") return m.passedOn ? `\`yield*\` in ${name} passes \`${value}\` straight on to ${caller}, and ${name} pauses here too.` : `\`yield\` hands \`${value}\` to ${caller} and freezes ${name} on this line. Its variables stay as they are.`;
  if (side.asked?.mode === "return") return `${name} is closed. It gives no more values and its variables are gone.`;
  return value === "undefined" ? `${name} is finished and has nothing more to give, so \`next()\` answers \`done: true\`.` : `\`return\` finishes ${name}. The answer is \`${value}\`, this time with \`done: true\`.`;
}

function woken(side: Side, name: string, caller: string, implicit: boolean) {
  const who = caller[0].toUpperCase() + caller.slice(1);
  const { mode, sent, first } = side.asked!;
  if (mode === "return") return implicit ? `Nobody needs more values, so JavaScript calls \`return()\`. ${name} wakes up only to finish. If it has a \`finally\` block, that still runs.` : `\`return()\` wakes ${name} and makes it finish where it is paused. If it has a \`finally\` block, that still runs.`;
  if (mode === "throw") return `\`throw()\` wakes ${name}, and the error appears at the \`yield\` where it was paused.`;
  if (first) return sent === undefined ? `${implicit ? `${who} needs a value, so JavaScript calls \`next()\` for it.` : "`next()` hands control over."} ${name} starts at the top and runs until it meets a \`yield\`.` : `The first \`next()\` only starts ${name}. No \`yield\` is waiting for a value yet, so \`${short(sent)}\` goes nowhere.`;
  if (sent !== undefined) return `\`next(${short(sent)})\` wakes ${name}. The \`yield\` where it was paused turns into \`${short(sent)}\`, and the code goes on from there.`;
  return `${implicit ? `${who} needs another value, so JavaScript calls \`next()\` again.` : "`next()` hands control over again."} ${name} goes on right after the \`yield\` where it was paused.`;
}

const CHIPS: Partial<Record<DetailStep["tag"], [string, string]>> = {
  "gen-create": ["Created", "micro"],
  resume: ["Going in", "fn"],
  yield: ["Coming out", "net"],
  "gen-done": ["Finished", "net"],
  "gen-delegate": ["Handing over", "micro"],
  log: ["Printing", "global"],
  iter: ["Loop", "fn"],
  throw: ["Error", "timer"],
  error: ["Error", "timer"],
  catch: ["Caught", "timer"],
  done: ["Done", "global"],
};

export function chip(step: DetailStep): [string, string] {
  const m = momentOf(step);
  if (m?.event) return m.event.dir === "in" ? CHIPS.resume! : step.tag === "gen-done" ? CHIPS["gen-done"]! : CHIPS.yield!;
  return CHIPS[step.tag] ?? (m?.active ? ["Generator runs", "micro"] : ["Caller runs", "fn"]);
}
