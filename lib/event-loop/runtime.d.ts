export type CardKind = "global" | "fn" | "native" | "async" | "micro" | "timer" | "net";
export type Phase = "sync" | "micro" | "macro" | "loop" | "done";

export interface Card {
  id: string;
  label: string;
  kind: CardKind;
  sub?: string;
}

export interface OutLine {
  id: string;
  text: string;
  level: "log" | "info" | "warn" | "error";
}

export interface Step {
  note: string;
  line: number;
  phase: Phase;
  /** simulated clock, in ms */
  now: number;
  stack: Card[];
  webapis: Card[];
  micro: Card[];
  macro: Card[];
  out: OutLine[];
  isError?: boolean;
}

export interface SimResult {
  steps?: Step[];
  error?: string;
}

export function simulate(src: string, acornLib: { parse: (...args: never[]) => unknown }): SimResult;
