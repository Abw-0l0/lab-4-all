import type { CoroutineView, DetailStep } from "../runtime";
import { asyncCalls, awaited, callOf, isReady, nameOf, resultOf, SCRIPT, snapshotOf } from "./calls.ts";

const code = (text: string) => "`" + text.replace(/`/g, "'") + "`";
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

interface Told {
  chip: [string, string];
  note: string;
}

const changed = (step: DetailStep, prev: DetailStep | undefined, test: (s: DetailStep, c: CoroutineView) => boolean) => asyncCalls(step).filter((c) => test(step, c) && !prev?.coros.some((o) => o.id === c.id && test(prev, o)));

function tell(step: DetailStep): Told {
  const { timeline, at, prev, born } = snapshotOf(step),
    calls = asyncCalls(step),
    paused = calls.filter((c) => c.state === "suspended");
  const name = (c: CoroutineView) => code(nameOf(step, c));

  if (step.tag === "done")
    return {
      chip: ["Done", "global"],
      note: paused.length
        ? `The program is done, but ${list(paused.map(name))} never went on: the promise it waits for never settled.`
        : calls.length
          ? "The program is done. Every async function has finished and its promise has a result."
          : "The program is done. It did not call any async function.",
    };
  if (step.tag === "log") return { chip: ["Console", "native"], note: step.note };
  if (step.tag === "error") {
    const lost = step.out.at(-1)?.text.includes("(in promise)");
    return { chip: ["Uncaught", "err"], note: lost ? "The promise was rejected and nobody awaited it inside a `try`, so the browser reports an unhandled rejection." : step.note };
  }
  if (step.tag === "end")
    return {
      chip: ["Stack empty", "global"],
      note: `The script is finished and nothing is running. ${list(paused.map(name))} ${paused.length > 1 ? "are" : "is"} still paused, and that blocks nobody.`,
    };
  if (step.tag === "catch") return { chip: ["Caught", "err"], note: "`catch` gets the error, exactly as if this line had thrown it." };

  const started = changed(step, prev, () => true).at(-1);
  if (step.tag === "call" && started) return { chip: ["Call", "async"], note: `Calling ${name(started)} starts it at once, like any other function. It runs until its first \`await\`, or to its end.` };

  if (step.tag === "await") {
    const call = changed(step, prev, (_s, c) => c.state === "suspended").at(-1);
    if (call) {
      const first = timeline.pauses.filter((p) => p.who === call.id && p.at <= at).length === 1;
      const frame = step.frames.findLast((f) => f.id === SCRIPT || callOf(step, f)),
        by = frame && callOf(step, frame),
        caller = by ? name(by) : frame ? "The script" : "";
      const why = !call.awaiting?.promise ? `There is nothing to wait for, but \`await\` pauses ${name(call)} all the same.` : isReady(step, call) ? `The promise already has its result, but \`await\` pauses ${name(call)} all the same.` : `\`await\` pauses ${name(call)} on this line and takes it off the call stack.`;
      return {
        chip: ["Paused", "async"],
        note: `${why} ${caller && first ? `${caller} gets a pending promise back and goes on.` : caller ? `${caller} goes on.` : "It keeps its variables. Nothing else is running now."}`,
      };
    }
  }

  if (step.tag === "resume") {
    const call = changed(step, prev, (_s, c) => c.state === "running").at(-1);
    const before = prev?.coros.find((c) => c.id === call?.id),
      from = prev && before && awaited(prev, before);
    if (call) {
      if (from?.state === "rejected") return { chip: ["Goes on", "err"], note: `${name(call)} is back on the call stack. The promise was rejected, so \`await\` throws ${code(from.value?.text ?? "the error")} right here.` };
      const value = from ? from.value?.text : before?.awaiting?.text;
      return { chip: ["Goes on", "async"], note: `${name(call)} is back on the call stack. It goes on where it stopped${value && value !== "undefined" ? `, and \`await\` gives it the value ${code(value)}` : ", right after the `await`"}.` };
    }
  }

  const ended = changed(step, prev, (s, c) => c.state !== "suspended" && c.state !== "running" && resultOf(s, c)?.state !== "pending").at(-1);
  const ready = changed(step, prev, isReady);
  const wakes = ready.length ? ` ${list(ready.map(name))} ${ready.length > 1 ? "were" : "was"} waiting for it and can go on.` : "";
  if (ended) {
    const result = resultOf(step, ended)!,
      value = result.value?.text ?? "undefined";
    const took = step.now - (born.get(ended.id)?.ms ?? step.now),
      time = took ? ` It took ${took} ms.` : "",
      left = calls.filter((c) => c.state === "suspended" && born.get(c.id)?.by === ended.id);
    if (left.length) return { chip: ["Finished", "net"], note: `${name(ended)} has reached its end without waiting. ${left.length > 1 ? `The ${left.length} calls it started are` : "The call it started is"} still paused.` };
    if (result.state === "rejected") return { chip: ["Failed", "err"], note: `${name(ended)} threw, so its promise is rejected with ${code(value)}.${wakes}` };
    return { chip: ["Finished", "net"], note: value === "undefined" ? `${name(ended)} has reached its end, so its promise is fulfilled.${time}${wakes}` : `${name(ended)} returned ${code(value)}. ${wakes ? `Its promise is fulfilled with that.${wakes}` : "The caller does not get the bare value, but a promise fulfilled with it."}` };
  }
  if (ready.length) {
    const waited = step.now - (timeline.marks.findLast((m) => m.ms < step.now)?.ms ?? 0),
      failed = awaited(step, ready[0])?.state === "rejected";
    return {
      chip: ["Ready", "micro"],
      note: `${prev && step.now > prev.now ? `${waited} ms later the` : "The"} promise is ${failed ? "rejected" : "fulfilled"}. ${list(ready.map(name))} can go on as soon as the call stack is free.`,
    };
  }
  return { chip: ["Running", "fn"], note: step.note };
}

export const note = (step: DetailStep) => tell(step).note;
export const chip = (step: DetailStep) => tell(step).chip;
