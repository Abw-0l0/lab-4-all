"use client";

import * as acorn from "acorn";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Preset } from "../event-loop/presets";
import { simulate, type DetailOptions, type DetailStep } from "../runtime";
import { highlight } from "./highlight";
import { useFlip } from "./useFlip";
import "./step-lab.css";

export type { Preset };

export interface BoardContext {
  /** the step shown before this one (undefined on the first), for marking what changed */
  prev: DetailStep | undefined;
  index: number;
  steps: DetailStep[];
  /** the source being run */
  code: string;
}

export interface StepLabProps {
  /** [bold part, light part] */
  title: [string, string];
  /** small inline SVG next to the title (viewBox 0 0 28 28) */
  icon: ReactNode;
  presets: Preset[];
  /** which steps to keep; every step is a full snapshot, so dropping some is safe */
  keep: (step: DetailStep, index: number, all: DetailStep[]) => boolean;
  /** simulator options besides detail mode */
  options?: Omit<DetailOptions, "detail">;
  /** optional last touch on the narration; return the note to show. `backticks` become code */
  note?: (step: DetailStep, prev: DetailStep | undefined) => string;
  /** short phase label and colour (a --k-* name) for the chip before the narration */
  chip: (step: DetailStep) => [label: string, kind: string];
  /** text shown before the first run */
  intro: string;
  /** colour key in the "?" popover: [css colour, label] */
  legend: [string, string][];
  /** the picture: receives the current step, or null before the first run */
  children: (step: DetailStep | null, ctx: BoardContext) => ReactNode;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Shell shared by the JavaScript labs: code editor, playback, narration and console on one locked screen.
 * It reuses the event-loop lab's look (.el-lab in globals.css); step-lab.css only adds the two-column board.
 */
export default function StepLab({ title, icon, presets, keep, options, note, chip, intro, legend, children }: StepLabProps) {
  const [preset, setPreset] = useState(0);
  const [code, setCode] = useState(presets[0].code);
  const [steps, setSteps] = useState<DetailStep[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [animate, setAnimate] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);

  const running = steps.length > 0;
  const last = steps.length - 1;
  const step = running ? steps[index] : null;
  const prev = running && index > 0 ? steps[index - 1] : undefined;

  const go = useCallback(
    (i: number, smooth = true) => {
      setAnimate(smooth && !reducedMotion());
      setIndex(Math.max(0, Math.min(last, i)));
    },
    [last],
  );

  const run = () => {
    const res = simulate(code, acorn, { ...options, detail: true });
    const kept = (res.steps ?? []).filter(keep);
    if (res.error && kept.length) kept.push({ ...kept[kept.length - 1], note: res.error, isError: true });
    if (!kept.length) {
      setError(res.error ?? "There is nothing to run yet. Write some code first.");
      return;
    }
    setError(null);
    setAnimate(false);
    setSteps(kept);
    setIndex(0);
    setPlaying(true);
  };

  const edit = () => {
    setPlaying(false);
    setSteps([]);
    setIndex(0);
    setError(null);
    requestAnimationFrame(() => editorRef.current?.focus());
  };

  const choose = (i: number) => {
    setPreset(i);
    setCode(presets[i].code);
    setPlaying(false);
    setSteps([]);
    setIndex(0);
    setError(null);
  };

  useEffect(() => {
    if (!playing) return;
    if (index >= last) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => go(index + 1), Math.max(350, 1500 / speed));
    return () => clearTimeout(id);
  }, [playing, index, last, speed, go]);

  const togglePlay = useCallback(() => {
    if (playing) setPlaying(false);
    else {
      if (index >= last) go(0, false);
      setPlaying(true);
    }
  }, [playing, index, last, go]);

  useEffect(() => {
    if (!running) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (["SELECT", "SUMMARY", "TEXTAREA"].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        go(index + (e.key === "ArrowRight" ? 1 : -1));
      } else if (e.key === " " && t.tagName !== "BUTTON") {
        e.preventDefault();
        togglePlay();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [running, index, go, togglePlay]);

  const onEditorKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      run();
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget,
        at = el.selectionStart;
      setCode(code.slice(0, at) + "  " + code.slice(el.selectionEnd));
      requestAnimationFrame(() => el.setSelectionRange(at + 2, at + 2));
    }
  };

  // keep the running line and the newest console line in view
  const line = step?.line ?? 0;
  useEffect(() => {
    const view = codeRef.current,
      row = view?.querySelector<HTMLElement>(`[data-line="${line}"]`);
    if (!view || !row) return;
    const top = row.offsetTop - view.offsetTop;
    if (top < view.scrollTop + 20 || top > view.scrollTop + view.clientHeight - 40) view.scrollTo({ top: top - view.clientHeight / 3, behavior: reducedMotion() ? "auto" : "smooth" });
  }, [line, running]);
  const lines = step?.out.length ?? 0;
  useEffect(() => {
    consoleRef.current?.scrollTo({ top: consoleRef.current.scrollHeight });
  }, [lines]);

  useFlip(boardRef, step, animate ? Math.min(0.55, 0.5 / speed) : 0);

  const source = useMemo(() => code.split("\n").map((l) => highlight(l) || " "), [code]);
  const [chipText, chipKind] = error ? ["Can’t run", "timer"] : step ? chip(step) : ["Ready", "global"];
  const text = error ?? (step ? (step.isError ? step.note : (note?.(step, prev) ?? step.note)) : intro);

  return (
    <div className={`el-lab sl ${running ? "running" : ""}`}>
      <header className="lab-head">
        <div className="lab-title">
          <Link href="/javascript" className="lab-back" aria-label="Back to JavaScript">
            ← <span>JavaScript</span>
          </Link>
          <h1>
            {icon}
            <span>
              <b>{title[0]}</b> {title[1]}
            </span>
          </h1>
        </div>

        <div className="lab-play">
          <button type="button" className="ctrl" aria-label="Back to first step" disabled={!running || index === 0} onClick={() => (setPlaying(false), go(0))}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 2v12M13 2.5v11L5 8z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="ctrl" aria-label="Previous step" disabled={!running || index === 0} onClick={() => (setPlaying(false), go(index - 1))}>
            <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M8.5 3 4.5 7l4 4" />
            </svg>
          </button>
          <button type="button" className="ctrl primary" aria-label={playing ? "Pause" : running && index === last ? "Replay" : "Play"} disabled={!running} onClick={togglePlay}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d={playing ? "M4 2.5h3v11H4zM9 2.5h3v11H9z" : "M4 2.5v11L13 8z"} fill="currentColor" />
            </svg>
          </button>
          <button type="button" className="ctrl" aria-label="Next step" disabled={!running || index === last} onClick={() => (setPlaying(false), go(index + 1))}>
            <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M5.5 3l4 4-4 4" />
            </svg>
          </button>
          <span className="lab-meta">
            <span id="counter">{running ? `Step ${index + 1} of ${steps.length}` : "Not started"}</span>
          </span>
          <label className="sr-only" htmlFor="speed">
            Speed
          </label>
          <select id="speed" className="pill" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
            {[0.5, 1, 1.5, 2, 3].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </div>

        <div className="lab-actions">
          <details className="lab-help">
            <summary aria-label="Colour key and keyboard shortcuts">?</summary>
            <div className="lab-pop">
              <p className="pop-h">Colour key</p>
              <div className="legend">
                {legend.map(([color, label]) => (
                  <span key={label}>
                    <i style={{ background: color }} />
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
          <select id="preset" className="pill" value={preset} onChange={(e) => choose(+e.target.value)}>
            {presets.map((p, i) => (
              <option key={p.name} value={i}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="button" className="pill primary" onClick={running ? edit : run}>
            {!running && (
              <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M3 1.8v10.4L12 7z" fill="currentColor" />
              </svg>
            )}
            <span>{running ? "Edit code" : "Run"}</span>
          </button>
        </div>
      </header>

      <input type="range" className="lab-scrub" min={0} max={Math.max(0, last)} value={index} aria-label="Jump to step" disabled={!running} onChange={(e) => (setPlaying(false), go(+e.target.value, false))} />

      <section className="lab-narr" aria-live="polite">
        <span className="chip">
          <i style={{ background: `var(--k-${chipKind})` }} />
          <span>{chipText}</span>
        </span>
        <p id="note" className={error || step?.isError || step?.tag === "error" ? "error" : ""}>
          <span>{text.split("`").map((t, i) => (i % 2 ? <code key={i}>{t}</code> : t))}</span>
        </p>
      </section>

      <div className="lab-main">
        <div className="col sl-left">
          <section className="zone z-code">
            <div className="zone-h">
              <h2>Your code</h2>
              <span>{running ? "Highlighted line is running" : "Edit freely, then press Run"}</span>
            </div>
            <div className="code-wrap">
              <label className="sr-only" htmlFor="editor">
                JavaScript code
              </label>
              <textarea ref={editorRef} id="editor" spellCheck={false} autoCapitalize="off" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={onEditorKey} />
              <div ref={codeRef} id="codeview" role="group" aria-label="Code being run" tabIndex={0}>
                {running &&
                  source.map((html, i) => (
                    <div key={i} className={`ln ${line === i + 1 ? "on" : ""}`} data-line={i + 1}>
                      <span className="n">{i + 1}</span>
                      <span dangerouslySetInnerHTML={{ __html: html }} />
                    </div>
                  ))}
              </div>
            </div>
          </section>
          <section className={`zone z-console ${step && prev && step.out.length > prev.out.length ? "changed" : ""}`}>
            <div className="zone-h">
              <h3>
                <i />
                Console
              </h3>
              <span>{lines ? `${lines} line${lines === 1 ? "" : "s"}` : "No output yet"}</span>
            </div>
            <div ref={consoleRef} id="console">
              {step?.out.map((o, i) => (
                <div key={o.id} className={`cl ${o.level}`}>
                  <span className="ix">{i + 1}</span>
                  <span>{o.text}</span>
                </div>
              ))}
            </div>
          </section>
        </div>

        <div ref={boardRef} className="sl-board">
          {children(step, { prev, index, steps, code })}
        </div>
      </div>
    </div>
  );
}
