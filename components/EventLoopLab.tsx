/*  */"use client";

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
    <svg viewBox="0 0 28 28" aria-hidden="true">
      <circle cx="14" cy="14" r="10.5" fill="none" stroke="var(--k-micro)" strokeWidth="3" strokeDasharray="33 33" transform="rotate(-90 14 14)" />
      <circle cx="14" cy="14" r="10.5" fill="none" stroke="var(--k-timer)" strokeWidth="3" strokeDasharray="33 33" strokeDashoffset="33" transform="rotate(-90 14 14)" />
      <circle cx="14" cy="3.5" r="3" fill="#fff" />
    </svg>
  );
}

/**
 * The whole lab is one locked screen (see `.el-lab` in globals.css). It reads left to right like the loop itself:
 * code runs → calls go on the stack → timers wait in Web APIs → callbacks queue → the loop feeds them back to the stack.
 */
export default function EventLoopLab() {
  const rootRef = useRef<HTMLDivElement>(null);

  // the board is driven imperatively (FLIP animations with GSAP); React only renders the shell
  useEffect(() => {
    if (!rootRef.current) return;
    const ctrl = createController(rootRef.current);
    return () => ctrl.destroy();
  }, []);

  return (
    <div ref={rootRef} className="el-lab">
      {/* ================= TOP BAR: title, playback, example, run ================= */}
      <header className="lab-head">
        <div className="lab-title">
          <Link href="/" className="lab-back" aria-label="Back to JavaScript Lab">
            ← <span>JavaScript Lab</span>
          </Link>
          <h1>
            <RingLogo />
            <span>
              <b>Event</b> loop
            </span>
          </h1>
        </div>

        <div className="lab-play">
          <button type="button" className="ctrl" id="restartBtn" aria-label="Back to first step" disabled>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 2v12M13 2.5v11L5 8z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="ctrl" id="backBtn" aria-label="Previous step" disabled>
            <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M8.5 3 4.5 7l4 4" />
            </svg>
          </button>
          <button type="button" className="ctrl primary" id="playBtn" aria-label="Play" disabled>
            <svg id="playIcon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 2.5v11L13 8z" fill="currentColor" />
            </svg>
          </button>
          <button type="button" className="ctrl" id="fwdBtn" aria-label="Next step" disabled>
            <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M5.5 3l4 4-4 4" />
            </svg>
          </button>
          <span className="lab-meta">
            <span id="counter">Not started</span>
            <span id="clock">t = 0 ms</span>
          </span>
          <label className="sr-only" htmlFor="speed">
            Speed
          </label>
          <select id="speed" className="pill" defaultValue="1">
            <option value="0.5">0.5×</option>
            <option value="1">1×</option>
            <option value="1.5">1.5×</option>
            <option value="2">2×</option>
            <option value="3">3×</option>
          </select>
        </div>

        <div className="lab-actions">
          <details className="lab-help">
            <summary aria-label="Colour key and keyboard shortcuts">?</summary>
            <div className="lab-pop">
              <p className="pop-h">Colour key</p>
              <div className="legend">
                {LEGEND.map(([k, label]) => (
                  <span key={k}>
                    <i style={{ background: `var(--k-${k})` }} />
                    {label}
                  </span>
                ))}
              </div>
              <p className="pop-h">Keyboard</p>
              <p className="pop-keys">
                <kbd>←</kbd> <kbd>→</kbd> step · <kbd>Space</kbd> play or pause · <kbd>Ctrl</kbd> + <kbd>Enter</kbd> run
              </p>
            </div>
          </details>
          <label className="sr-only" htmlFor="preset">
            Example
          </label>
          <select id="preset" className="pill" defaultValue="0">
            {PRESETS.map((p, i) => (
              <option key={p.name} value={i}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="button" className="pill primary" id="runBtn">
            <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M3 1.8v10.4L12 7z" fill="currentColor" />
            </svg>
            <span>Run</span>
          </button>
        </div>
      </header>

      <input type="range" id="scrub" className="lab-scrub" min="0" max="0" defaultValue="0" aria-label="Jump to step" disabled />

      {/* ================= NARRATION: loop ring + what just happened ================= */}
      <section className="lab-narr" aria-live="polite">
        <svg id="ring" viewBox="0 0 128 128" role="img" aria-label="Event loop status">
          <circle className="track" cx="64" cy="64" r="48" />
          <path className="arc a-sync" d="M 64 16 A 48 48 0 0 1 105.57 40" />
          <path className="arc a-micro" d="M 105.57 88 A 48 48 0 0 1 22.43 88" />
          <path className="arc a-macro" d="M 22.43 40 A 48 48 0 0 1 56 16.67" />
          <g id="orbit">
            <circle className="dot" cx="64" cy="16" r="9" />
          </g>
        </svg>
        <span className="chip" id="phaseChip">
          <i />
          <span>Ready</span>
        </span>
        <p id="note">Pick an example or write your own code, then press Run. Each step explains what the JavaScript engine just did and why.</p>
      </section>

      {/* ================= BOARD ================= */}
      <div id="board" className="lab-main">
        <section className="zone z-code" id="codePanel">
          <div className="zone-h">
            <h2>Your code</h2>
            <span id="codeHint">Edit freely, then press Run</span>
          </div>
          <div className="code-wrap">
            <label className="sr-only" htmlFor="editor">
              JavaScript code
            </label>
            <textarea id="editor" spellCheck={false} autoCapitalize="off" autoComplete="off" defaultValue={PRESETS[0].code} />
            <div id="codeview" aria-label="Code being run" />
          </div>
        </section>

        {/* console sits under the stack: when console.log() is on the stack, its line appears right below */}
        <div className="col col-mid">
          <section className="zone z-stack" data-zone="stack">
            <div className="zone-h">
              <h3>
                <i />
                Call stack
              </h3>
              <span>Top runs</span>
            </div>
            <div className="slots" id="z-stack" />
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

        <div className="col col-right">
          <section className="zone z-web" data-zone="webapis">
            <div className="zone-h">
              <h3>
                <i />
                Web APIs
              </h3>
              <span>Timers and requests wait here</span>
            </div>
            <div className="slots" id="z-webapis" />
          </section>
          <div className="lab-queues">
            <section className="zone lane z-micro" data-zone="micro" title="Promise callbacks, await and queueMicrotask. Emptied completely after each task.">
              <div className="zone-h lane-h">
                <h3>
                  <i />
                  Microtasks
                </h3>
                <span className="next-out">next out</span>
              </div>
              <div className="slots queue" id="z-micro" />
            </section>
            <section className="zone lane z-macro" data-zone="macro" title="Timer and network callbacks. One per turn of the loop.">
              <div className="zone-h lane-h">
                <h3>
                  <i />
                  Macrotasks
                </h3>
                <span className="next-out">next out</span>
              </div>
              <div className="slots queue" id="z-macro" />
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
