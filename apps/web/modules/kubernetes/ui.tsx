"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

/** Shared frame for the simulated Kubernetes labs: header, narration, canvas on the left, terminal on the right. */

export interface Line {
  text: string;
  kind: "cmd" | "out" | "err";
}

export interface QuickAction {
  label: string;
  cmd: string;
  disabled?: boolean;
}

export type Tone = "ok" | "busy" | "bad";
const TONE: Record<Tone, string> = { ok: "var(--color-k-net)", busy: "var(--color-k-timer)", bad: "var(--color-k-async)" };

/** terminal history, capped so long sessions stay light */
export function useLines(first: string) {
  const [lines, setLines] = useState<Line[]>([{ text: first, kind: "out" }]);
  const print = (cmd: string, out: string[], ok = true) =>
    setLines((l) => [...l, { text: `$ ${cmd}`, kind: "cmd" } as Line, ...out.map((text): Line => ({ text, kind: ok ? "out" : "err" }))].slice(-60));
  return { lines, print };
}

export function Terminal({ lines, quick, placeholder, onRun }: { lines: Line[]; quick: QuickAction[]; placeholder: string; onRun: (cmd: string) => void }) {
  const [input, setInput] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (input.trim()) onRun(input.trim());
    setInput("");
  };

  return (
    <section aria-label="Terminal" className="flex min-h-[260px] min-w-0 flex-1 flex-col gap-3 rounded-[18px] border border-line bg-card p-3 lg:min-h-0">
      <div ref={logRef} className="no-bar max-h-60 min-h-24 flex-none overflow-y-auto font-mono text-[12px] leading-[1.6] lg:max-h-none lg:min-h-0 lg:flex-1" aria-live="polite">
        {lines.map((l, i) => (
          <div key={i} className={`whitespace-pre-wrap ${l.kind === "cmd" ? "text-white" : l.kind === "err" ? "text-k-async" : "text-body"}`}>
            {l.text}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {quick.map((q) => (
          <button key={q.label} type="button" className="kc-chip" disabled={q.disabled} onClick={() => onRun(q.cmd)}>
            {q.label}
          </button>
        ))}
      </div>

      <form onSubmit={onSubmit} className="flex items-center gap-2 rounded-full border border-[#1f1f1f] bg-[#0a0a0a] px-4">
        <span className="font-mono text-[12px] text-accent" aria-hidden="true">$</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="kubectl command"
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          className="min-h-11 min-w-0 flex-1 border-0 bg-transparent font-mono text-[12px] text-white outline-none placeholder:text-[#4a4a4a]"
        />
      </form>
    </section>
  );
}

export function KubeFrame({
  title,
  status,
  note,
  side,
  children,
}: {
  /** [bold part, light part] */
  title: [string, string];
  status: { label: string; tone: Tone };
  /** one or two sentences: what the cluster just did and why */
  note: string;
  /** right column: usually an optional controls panel, then <Terminal /> */
  side: ReactNode;
  /** left column: the picture */
  children: ReactNode;
}) {
  return (
    <div className="flex h-dvh w-full flex-col bg-black text-[#e6e6e6]">
      <header className="flex flex-none items-center justify-between gap-4 px-5 pt-[clamp(16px,3vh,32px)] sm:px-8">
        <div className="flex min-w-0 flex-col gap-1">
          <Link href="/kubernetes" className="text-[13px] text-soft no-underline hover:text-white" aria-label="Back to Kubernetes">
            ← Kubernetes
          </Link>
          <h1 className="m-0 text-[clamp(22px,2.4vw,32px)] leading-none font-extralight tracking-[-0.03em] text-white">
            <b className="font-extrabold">{title[0]}</b> {title[1]}
          </h1>
        </div>
        <span className="flex flex-none items-center gap-2 text-[12px] text-soft" role="status">
          <span className="inline-block size-2 rounded-full" style={{ background: TONE[status.tone] }} aria-hidden="true" />
          {status.label}
        </span>
      </header>

      <p className="m-0 flex min-h-[2.8em] flex-none items-center px-5 pt-3 text-[clamp(14px,1.1vw,17px)] leading-[1.4] text-white sm:px-8" aria-live="polite">
        {note}
      </p>

      <main className="no-bar grid min-h-0 flex-1 auto-rows-max grid-cols-1 gap-4 overflow-y-auto px-5 py-4 sm:px-8 lg:auto-rows-auto lg:grid-cols-[1fr_minmax(320px,380px)] lg:overflow-visible">
        <section aria-label={`${title[0]} ${title[1]}`} className="no-bar min-h-0 min-w-0 overflow-auto rounded-[18px] border border-line bg-card p-3">
          {children}
        </section>
        <div className="flex min-h-0 min-w-0 flex-col gap-4">{side}</div>
      </main>
    </div>
  );
}
