import type { DetailStep, PromiseView } from "../runtime";
import { isGroup, isLink, viewOf } from "./graph.ts";

const code = (text: string) => "`" + text.replace(/`/g, "'") + "`";
const valueOf = (p: PromiseView | undefined) => code(p?.value?.text ?? "undefined");

/** text, chip and the cards this step is about */
function describe(step: DetailStep): { chip: [string, string]; note: string; hot: string[] } {
  const { graph, view } = viewOf(step);
  const byId = new Map(step.promises.map((p) => [p.id, p]));
  const name = (p: PromiseView | undefined) => (!p ? "the promise" : isLink(p) ? code(graph.title.get(p.id) + "()") : code(graph.title.get(p.id)!));
  /** how to call the promise a link hangs on */
  const above = (p: PromiseView) => {
    const from = byId.get(p.parents[0]);
    return !from ? "the promise" : isLink(from) ? `the ${name(from)} above` : name(from);
  };
  const running = step.promises.find((p) => view.jobs.get(p.id)?.state === "running");
  const made = byId.get(view.created.at(-1) ?? ""),
    settled = byId.get(view.settled.at(-1) ?? "");
  const parent = (p: PromiseView) => byId.get(p.parents[0]);
  const goesOn = (p: PromiseView) => step.promises.some((q) => q.parents.includes(p.id));

  if (step.tag === "done") {
    const open = step.promises.filter((p) => p.state === "pending");
    return {
      chip: ["Done", "global"],
      note: !step.promises.length
        ? "The program is done. It made no promises."
        : open.length
          ? `The program is done, but ${open.length === 1 ? `${name(open[0])} is` : `${open.length} promises are`} still pending. Nothing is left that could settle ${open.length === 1 ? "it" : "them"}.`
          : "The program is done. Every promise has settled, and a settled promise never changes again.",
      hot: [],
    };
  }
  if (step.tag === "end") return { chip: ["Script ends", "global"], note: "The script has reached its last line. Only now do the callbacks in the microtask queue get their turn.", hot: [] };

  if (step.tag === "error") {
    const lost = step.promises.filter((p) => p.state === "rejected" && !p.handled && step.out.at(-1)?.text.includes("(in promise)"));
    if (!lost.length) return { chip: ["Uncaught", "err"], note: step.note, hot: [] };
    return { chip: ["Unhandled", "err"], note: "This promise was rejected and nothing after it handles errors. The browser reports an unhandled rejection.", hot: lost.map((p) => p.id) };
  }

  if (step.tag === "log") return { chip: ["Console", "native"], note: step.note, hot: running ? [running.id] : [] };

  if (step.tag === "timer") {
    const ready = step.macro.at(-1);
    if (step.note.startsWith("clearTimeout")) return { chip: ["Timer", "timer"], note: step.note, hot: [] };
    if (ready) {
      const to = byId.get(graph.feeds.get(ready.id) ?? "");
      return { chip: ["Time passes", "timer"], note: `The clock is at ${step.now} ms and ${ready.kind === "net" ? "the response has arrived" : "a timer is up"}. ${to ? `This will settle ${name(to)}.` : "Its callback runs next."}`, hot: to ? [to.id] : [] };
    }
    const timer = step.webapis.at(-1),
      ms = timer?.sub?.replace("ms timer", " ms");
    if (made?.origin === "new") return { chip: ["New promise", "global"], note: `\`new Promise()\` makes a promise that is still pending. Its function runs at once and starts a ${ms} timer that will settle it.`, hot: [made.id] };
    return { chip: ["Timer", "timer"], note: `A ${ms} timer starts outside JavaScript. The code does not stop for it.`, hot: [] };
  }

  if (step.tag === "call" && running) {
    const from = parent(running);
    return {
      chip: ["Callback runs", "micro"],
      note:
        running.origin === "finally"
          ? "It is the callback’s turn. `.finally()` runs for a value or an error, and is told neither."
          : `It is the callback’s turn. It receives the ${from?.state === "rejected" ? "error" : "value"} ${valueOf(from)}.`,
      hot: [running.id],
    };
  }

  if (made && !view.settled.some((id) => id !== made.id)) {
    if (isLink(made)) {
      const from = parent(made)!,
        job = view.jobs.get(made.id)!;
      const note =
        from.state === "pending"
          ? `${name(made)} returns a new promise at once. Its callback waits until ${above(made)} has settled.`
          : job.state === "queued"
            ? `${name(made)} returns a new promise. ${above(made)[0].toUpperCase() + above(made).slice(1)} is already ${from.state}, so the callback goes straight into the queue. It does not run yet.`
            : `${name(made)} returns a new promise. It has no handler for ${from.state === "rejected" ? "errors, so the error" : "values, so the value"} will just pass through it.`;
      return { chip: ["New link", "micro"], note, hot: [made.id] };
    }
    if (isGroup(made)) {
      const n = made.parents.length;
      const rule = {
        all: `It needs every one of the ${n} values, and fails as soon as one promise fails.`,
        allSettled: `It waits until all ${n} have settled, and never fails.`,
        race: `The first of the ${n} to settle decides, with a value or with an error.`,
        any: `The first of the ${n} to be fulfilled decides. Errors are ignored unless all of them fail.`,
      }[made.origin as "all"];
      return { chip: ["New promise", "global"], note: `${name(made)} makes one promise out of ${n}. ${rule}`, hot: [made.id] };
    }
    const text = {
      new: "`new Promise()` makes a promise that is still pending. Its function runs at once.",
      resolve: `\`Promise.resolve()\` makes a promise that is already fulfilled with ${valueOf(made)}.`,
      reject: `\`Promise.reject()\` makes a promise that is already rejected with ${valueOf(made)}.`,
      async: `Calling ${name(made)} returns a pending promise. It settles when the function finishes.`,
      fetch: "`fetch()` starts a request and returns a pending promise for the response.",
      json: "Reading the body takes time too, so this returns another promise.",
    }[made.origin as "new"];
    if (text) return { chip: ["New promise", "global"], note: text, hot: [made.id] };
  }

  if (settled) {
    const ok = settled.state === "fulfilled",
      chip: [string, string] = ok ? ["Fulfilled", "net"] : ["Rejected", "err"],
      inner = byId.get(graph.adopts.get(settled.id) ?? ""),
      hot = [settled.id];
    if (inner) return { chip, note: `${name(inner)} has settled, so ${name(settled)} takes the same result: ${valueOf(settled)}. The chain goes on.`, hot };
    if (isGroup(settled)) {
      const by = settled.parents.map((id) => byId.get(id)).find((p) => p?.state === settled.state && p.value?.text === settled.value?.text);
      const n = settled.parents.length;
      const note = {
        all: ok ? `All ${n} are fulfilled, so ${name(settled)} is fulfilled with a list of their values, in the order you wrote them.` : `${name(by)} was rejected, so ${name(settled)} is rejected right away. The others keep running, but nobody uses their results.`,
        allSettled: `All ${n} have settled, so ${name(settled)} is fulfilled with a list that says how each one ended.`,
        race: `${name(by)} settled first, so ${name(settled)} is ${settled.state} with the same ${ok ? "value" : "error"}. The others no longer matter.`,
        any: ok ? `${name(by)} is the first one to be fulfilled, so ${name(settled)} is fulfilled with ${valueOf(settled)}.` : `All ${n} were rejected, so ${name(settled)} is rejected too.`,
      }[settled.origin as "all"];
      return { chip, note, hot };
    }
    if (isLink(settled)) {
      const job = view.jobs.get(settled.id)!;
      if (job.state === "skipped")
        return {
          chip: ["Skipped", ok ? "net" : "err"],
          note: ok ? `Nothing went wrong, so ${name(settled)} is skipped. ${goesOn(settled) ? "The value moves on to the next link." : "It just takes the value."}` : `${name(settled)} only handles values, so its callback is skipped. ${goesOn(settled) ? "The error moves on to the next link." : "Its own promise is rejected with the same error."}`,
          hot,
        };
      if (settled.origin === "finally" && settled.value?.text === parent(settled)?.value?.text) return { chip, note: "`.finally()` does not change the result. It passes on what it got.", hot };
      if (!ok) return { chip, note: `The callback threw, so ${name(settled)} is rejected with ${valueOf(settled)}.`, hot };
      if (settled.origin === "catch") return { chip, note: `The \`.catch()\` callback finished normally, so its promise is fulfilled with ${valueOf(settled)}. The error is over.`, hot };
      return {
        chip,
        note: settled.value?.text === "undefined" ? `The callback returned nothing, so ${name(settled)} is fulfilled with \`undefined\`.` : `The callback returned ${valueOf(settled)}, so ${name(settled)} is fulfilled with it.`,
        hot,
      };
    }
    const lost = graph.madeIn.has(settled.id) && !settled.handled;
    return {
      chip,
      note: lost
        ? `${name(settled)} is ${settled.state} with ${valueOf(settled)}, but nothing is attached to it. The result goes nowhere.`
        : `${name(settled)} is now ${settled.state} with ${valueOf(settled)}. This happens once and can never change.`,
      hot,
    };
  }

  // resolved with another promise
  const waits = step.tag === "queue" ? step.promises.findLast((p) => p.adopts) : undefined;
  if (waits && step.micro.at(-1)?.label === "adopt promise")
    return {
      chip: ["Waits", "timer"],
      note: `${isLink(waits) ? "The callback returned a promise" : `${name(waits)} was resolved with a promise`}, so ${name(waits)} does not settle yet. It waits for that promise and will copy its result.`,
      hot: [waits.id, waits.adopts!],
    };
  if (step.tag === "queue") {
    const next = step.promises.findLast((p) => step.micro.at(-1)?.refs?.at(-1) === p.id);
    if (next && isLink(next)) return { chip: ["Callback queued", "micro"], note: `The ${parent(next)?.state === "rejected" ? "error" : "value"} is there, so the callback of ${name(next)} moves into the microtask queue. It runs as soon as the current code is finished.`, hot: [next.id] };
  }
  if (step.tag === "promise") return { chip: ["Ignored", "global"], note: "This promise has already settled, so the second call does nothing. A promise changes only once.", hot: [] };
  return { chip: ["Running", "fn"], note: step.note, hot: running ? [running.id] : [] };
}

export const chip = (step: DetailStep) => describe(step).chip;
export const note = (step: DetailStep) => describe(step).note;
export const hotOf = (step: DetailStep) => describe(step).hot;
