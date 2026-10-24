"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { createController } from "@/lib/event-loop/controller";
import { PRESETS } from "@/lib/event-loop/presets";

const LEGEND = [
  ["global", "Global script"],
  ["fn", "Your function"],
  ["native", "Built-in"],
  ["async", "Async function"],
  ["micro", "Microtask"],
  ["timer", "Timer"],
  ["net", "Network"],
] as const;

function RingLogo() {
  return (
    <svg width="30" height="30" viewBox="0 0 28 28" aria-hidden="true" className="flex-none">
      <circle cx="14" cy="14" r="10.5" fill="none" stroke="var(--k-micro)" strokeWidth="3" strokeDasharray="33 33" transform="rotate(-90 14 14)" />
      <circle cx="14" cy="14" r="10.5" fill="none" stroke="var(--k-timer)" strokeWidth="3" strokeDasharray="33 33" strokeDashoffset="33" transform="rotate(-90 14 14)" />
      <circle cx="14" cy="3.5" r="3" fill="#fff" />
    </svg>
  );
}

const panel = "rounded-[18px] border border-[var(--line)] bg-card";

export default function EventLoopLab() {
  const rootRef = useRef<HTMLDivElement>(null);

  // the board is driven imperatively (FLIP animations with GSAP); React only renders the shell
  useEffect(() => {
    if (!rootRef.current) return;
    const ctrl = createController(rootRef.current);
    return () => ctrl.destroy();
  }, []);

  return (
    <div ref={rootRef} className="el-lab flex h-dvh w-full flex-col bg-black text-[#e6e6e6]">
      {/* ================= HEADER ================= */}
      <header className="flex flex-none flex-wrap items-end justify-between gap-x-6 gap-y-3 px-5 pt-[clamp(14px,2.6vh,28px)] pb-4 sm:px-8">
        <div className="min-w-0">
          <Link href="/" className="text-[11px] tracking-[0.18em] text-muted uppercase no-underline hover:text-white">
            ← JavaScript Lab
          </Link>
          <h1 className="m-0 mt-2 flex items-center gap-3 text-[clamp(28px,2.8vw,44px)] leading-none font-extralight tracking-[-0.04em] text-white">
            <RingLogo />
            <span>
              <span className="font-extrabold">Event</span> loop
            </span>
          </h1>
          <p className="m-0 mt-2 hidden max-w-[62ch] text-[14px] text-soft md:[@media(min-height:860px)]:block">
            Write JavaScript, press Run, and watch every call move through the stack, Web APIs and the task queues.
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label className="sr-only" htmlFor="preset">
            Example
          </label>
          <select id="preset" className="pill min-w-0 flex-1 sm:w-[260px] sm:flex-none" defaultValue="0">
            {PRESETS.map((p, i) => (
              <option key={p.name} value={i}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="button" className="pill primary" id="runBtn">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M3 1.8v10.4L12 7z" fill="currentColor" />
            </svg>
            <span>Run</span>
          </button>
        </div>
      </header>

      {/* ================= MAIN ================= */}
      <main className="no-bar relative min-h-0 flex-1 overflow-y-auto px-5 pb-5 sm:px-8">
        <div className="grid grid-cols-1 gap-4 lg:h-full lg:min-h-[630px] lg:grid-cols-[minmax(320px,0.9fr)_minmax(0,1.25fr)]">
          {/* ----- left: code + narration ----- */}
          <div className="flex min-h-0 min-w-0 flex-col gap-3">
            <section className={`${panel} flex h-[300px] min-h-0 flex-col lg:h-auto lg:flex-1`} id="codePanel">
              <div className="flex items-baseline justify-between gap-2 px-[18px] pt-3.5">
                <h2 className="m-0 text-[14px] font-semibold text-white">Your code</h2>
                <span className="text-[12.5px] text-[var(--muted)]" id="codeHint">
                  Edit freely, then press Run
                </span>
              </div>
              <div className="code-wrap relative min-h-0 flex-1">
                <label className="sr-only" htmlFor="editor">
                  JavaScript code
                </label>
                <textarea id="editor" spellCheck={false} autoCapitalize="off" autoComplete="off" defaultValue={PRESETS[0].code} />
                <div id="codeview" aria-label="Code being run" />
              </div>
            </section>

            <section className={`${panel} flex flex-none flex-col gap-3 p-[18px]`} aria-live="polite">
              <div className="flex items-center justify-between text-[13px] text-[var(--muted)]">
                <span className="chip" id="phaseChip">
                  <i />
                  <span>Ready</span>
                </span>
                <span id="counter">Not started</span>
              </div>
              <p id="note" className="m-0 min-h-[4.65em] max-w-[62ch] text-[clamp(15px,1.1vw,17px)] leading-[1.55] text-white">
                Pick an example or write your own code, then press Run. Each step below explains what the JavaScript engine just did and why.
              </p>
              <input type="range" id="scrub" min="0" max="0" defaultValue="0" aria-label="Jump to step" disabled />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="ctrl" id="restartBtn" aria-label="Back to first step" disabled>
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3 2v12M13 2.5v11L5 8z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                  </svg>
                </button>
                <button type="button" className="ctrl" id="backBtn" aria-label="Previous step" disabled>
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                    <path d="M8.5 3 4.5 7l4 4" />
                  </svg>
                </button>
                <button type="button" className="ctrl primary" id="playBtn" aria-label="Play" disabled>
                  <svg id="playIcon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M4 2.5v11L13 8z" fill="currentColor" />
                  </svg>
                </button>
                <button type="button" className="ctrl" id="fwdBtn" aria-label="Next step" disabled>
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                    <path d="M5.5 3l4 4-4 4" />
                  </svg>
                </button>
                <span className="flex-1" />
                <label className="flex items-center gap-2 text-[13px] text-[var(--muted)]" htmlFor="speed">
                  Speed
                  <select id="speed" className="pill min-h-9 px-3 pr-9 text-[13px]" defaultValue="1">
                    <option value="0.5">0.5×</option>
                    <option value="1">1×</option>
                    <option value="1.5">1.5×</option>
                    <option value="2">2×</option>
                    <option value="3">3×</option>
                  </select>
                </label>
              </div>
              <p className="m-0 text-[12.5px] text-[var(--muted)]">
                <kbd>←</kbd> <kbd>→</kbd> step, <kbd>Space</kbd> play or pause
              </p>
            </section>
          </div>

          {/* ----- right: runtime board ----- */}
          <div className="flex min-h-0 min-w-0 flex-col gap-3">
            <div className="board min-h-0 flex-1" id="board">
              <section className="zone z-stack" data-zone="stack">
                <div className="zone-h">
                  <h3>
                    <i />
                    Call stack
                  </h3>
                  <span>One thing at a time. Top runs.</span>
                </div>
                <div className="slots" id="z-stack" />
              </section>
              <section className="zone z-web" data-zone="webapis">
                <div className="zone-h">
                  <h3>
                    <i />
                    Web APIs
                  </h3>
                  <span>Timers and network requests wait here</span>
                </div>
                <div className="slots" id="z-webapis" />
              </section>
              <section className="zone z-loop">
                <div className="zone-h">
                  <h3>
                    <i />
                    Event loop
                  </h3>
                  <span id="clock" className="clock">
                    t = 0 ms
                  </span>
                </div>
                <div className="loop-body">
                  <svg id="ring" viewBox="0 0 128 128" role="img" aria-label="Event loop status">
                    <circle className="track" cx="64" cy="64" r="48" />
                    <path className="arc a-sync" d="M 64 16 A 48 48 0 0 1 105.57 40" />
                    <path className="arc a-micro" d="M 105.57 88 A 48 48 0 0 1 22.43 88" />
                    <path className="arc a-macro" d="M 22.43 40 A 48 48 0 0 1 56 16.67" />
                    <text x="64" y="61" textAnchor="middle" id="ringTop">
                      script
                    </text>
                    <text x="64" y="75" textAnchor="middle" id="ringBot">
                      idle
                    </text>
                    <g id="orbit">
                      <circle className="dot" cx="64" cy="16" r="6" />
                    </g>
                  </svg>
                  <div className="loop-text">
                    <strong id="loopTitle">Waiting to start</strong>
                    <p id="loopDesc">Press Run to start the program.</p>
                  </div>
                </div>
              </section>
              <section className="zone z-micro" data-zone="micro">
                <div className="zone-h">
                  <h3>
                    <i />
                    Microtask queue
                  </h3>
                  <span>Promise callbacks, await, queueMicrotask. Emptied completely after each task.</span>
                </div>
                <div className="slots queue" id="z-micro" />
              </section>
              <section className="zone z-macro" data-zone="macro">
                <div className="zone-h">
                  <h3>
                    <i />
                    Macrotask queue
                  </h3>
                  <span>Timer and network callbacks. One per turn of the loop.</span>
                </div>
                <div className="slots queue" id="z-macro" />
              </section>
              <section className="zone z-console" data-zone="out">
                <div className="zone-h">
                  <h3>
                    <i />
                    Console
                  </h3>
                  <span id="outCount">No output yet</span>
                </div>
                <div id="console" />
              </section>
            </div>
            <div className="flex flex-none flex-wrap gap-x-4 gap-y-1.5 px-0.5 text-[12.5px] text-[var(--muted)]" aria-label="Color key">
              {LEGEND.map(([k, label]) => (
                <span key={k} className="inline-flex items-center gap-1.5">
                  <i className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: `var(--k-${k})` }} />
                  {label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
