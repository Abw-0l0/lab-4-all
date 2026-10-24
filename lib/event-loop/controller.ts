import * as acorn from "acorn";
import { gsap } from "gsap";
import { PRESETS } from "./presets";
import { simulate, type Card, type Phase, type Step } from "./runtime";

type Zone = "stack" | "webapis" | "micro" | "macro";
const ZONES: Zone[] = ["stack", "webapis", "micro", "macro"];

/**
 * Wires the Event Loop Lab markup (rendered by EventLoopLab.tsx) to the simulated runtime.
 * The board is drawn imperatively so GSAP can FLIP cards between zones; call destroy() on unmount.
 */
export function createController(root: HTMLElement) {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>("#" + id)!;
  const editor = $<HTMLTextAreaElement>("editor"),
    codeview = $("codeview"),
    note = $("note"),
    scrub = $<HTMLInputElement>("scrub"),
    speedSel = $<HTMLSelectElement>("speed"),
    presetSel = $<HTMLSelectElement>("preset");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const listeners = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Document, type: K, fn: (e: HTMLElementEventMap[K]) => void) =>
    el.addEventListener(type, fn as EventListener, { signal: listeners.signal });
  let steps: Step[] = [],
    cur = -1,
    playing = false,
    running = false;
  let timer: gsap.core.Tween | null = null;

  // ----- presets -----
  on(presetSel, "change", () => {
    stopRun();
    editor.value = PRESETS[+presetSel.value].code;
  });
  on(editor, "keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const s = editor.selectionStart,
        en = editor.selectionEnd;
      editor.value = editor.value.slice(0, s) + "  " + editor.value.slice(en);
      editor.selectionStart = editor.selectionEnd = s + 2;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      startRun();
    }
  });

  // ----- syntax highlight -----
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const KW = "const|let|var|function|async|await|return|if|else|for|while|do|new|of|in|try|catch|finally|throw|break|continue|true|false|null|undefined|this|typeof";
  const TOK = new RegExp(
    `(\\/\\/.*$)|('(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*"|\`(?:[^\`\\\\]|\\\\.)*\`)|\\b(${KW})\\b|\\b(\\d+(?:\\.\\d+)?)\\b|([A-Za-z_$][\\w$]*)(?=\\s*\\()`,
    "g",
  );
  function hl(line: string) {
    return esc(line).replace(TOK, (m, c, s, k, n, f) =>
      c
        ? `<span class="tk-c">${c}</span>`
        : s
          ? `<span class="tk-s">${s}</span>`
          : k
            ? `<span class="tk-k">${k}</span>`
            : n
              ? `<span class="tk-n">${n}</span>`
              : `<span class="tk-f">${f}</span>`,
    );
  }

  // ----- run / edit -----
  on($("runBtn"), "click", () => (running ? stopRun() : startRun()));
  function setRunBtn() {
    $("runBtn").querySelector("span")!.textContent = running ? "Edit code" : "Run";
    $("runBtn").querySelector("svg")!.style.display = running ? "none" : "";
    $("codeHint").textContent = running ? "Highlighted line is running" : "Edit freely, then press Run";
  }
  function startRun() {
    pause();
    const res = simulate(editor.value, acorn);
    if (res.error && !res.steps?.length) {
      showError(res.error);
      return;
    }
    steps = res.steps!;
    if (res.error) steps.push({ ...steps[steps.length - 1], note: res.error, isError: true });
    running = true;
    root.classList.add("running");
    setRunBtn();
    codeview.innerHTML = editor.value
      .split("\n")
      .map((l, i) => `<div class="ln" data-line="${i + 1}"><span class="n">${i + 1}</span><span>${hl(l) || " "}</span></div>`)
      .join("");
    codeview.scrollTop = 0;
    scrub.max = String(steps.length - 1);
    scrub.disabled = false;
    cur = -1;
    clearBoard();
    go(0, false);
    play();
  }
  function stopRun() {
    pause();
    running = false;
    root.classList.remove("running");
    setRunBtn();
    steps = [];
    cur = -1;
    clearBoard();
    note.classList.remove("error");
    note.textContent = "Editing. Press Run when you’re ready, or use Ctrl + Enter.";
    $("counter").textContent = "Not started";
    setChip("Ready", "global");
    scrub.disabled = true;
    scrub.value = "0";
    (["restartBtn", "backBtn", "playBtn", "fwdBtn"] as const).forEach((id) => ($<HTMLButtonElement>(id).disabled = true));
    setLoop(null);
    editor.focus();
  }
  function showError(msg: string) {
    note.textContent = msg;
    note.classList.add("error");
    setChip("Can’t run", "timer");
    $("counter").textContent = "Fix the code and try again";
  }
  function removeGhosts() {
    root.querySelectorAll(".ghost").forEach((g) => g.remove());
  }
  function clearBoard() {
    gsap.killTweensOf(root.querySelectorAll(".card"));
    removeGhosts();
    ZONES.forEach((z) => ($("z-" + z).innerHTML = emptyText(z)));
    $("console").innerHTML = "";
    $("outCount").textContent = "No output yet";
    root.querySelectorAll(".zone").forEach((z) => z.classList.remove("changed"));
    codeview.querySelectorAll(".ln.on").forEach((l) => l.classList.remove("on"));
  }
  function emptyText(z: Zone) {
    return `<span class="empty">${{ stack: "Empty", webapis: "Nothing waiting", micro: "Empty", macro: "Empty" }[z]}</span>`;
  }

  // ----- rendering -----
  function cardHTML(c: Card, top: boolean) {
    return `<div class="card k-${c.kind}${top ? " top" : ""}" data-id="${c.id}"><span class="lab">${esc(c.label)}</span><span class="sub">${esc(c.sub || "")}</span></div>`;
  }
  const speed = () => parseFloat(speedSel.value) || 1;
  const dur = () => (reduced ? 0 : Math.min(0.6, 0.55 / speed()));

  function go(i: number, animate = true) {
    if (!steps.length) return;
    i = Math.max(0, Math.min(steps.length - 1, i));
    const s = steps[i],
      prev = cur >= 0 ? steps[cur] : null;
    const D = animate ? dur() : 0;
    const board = $("board");
    const boardCards = () => board.querySelectorAll<HTMLElement>(".card");

    // FLIP: remember where every card is now
    gsap.killTweensOf(root.querySelectorAll(".card"));
    removeGhosts();
    const first = new Map<string, DOMRect>();
    boardCards().forEach((el) => first.set(el.dataset.id!, el.getBoundingClientRect()));
    const nextIds = new Set(ZONES.flatMap((z) => s[z].map((c) => c.id)));

    // cards leaving the board fade out as ghosts
    if (D)
      boardCards().forEach((el) => {
        if (nextIds.has(el.dataset.id!)) return;
        const r = el.getBoundingClientRect();
        const g = el.cloneNode(true) as HTMLElement;
        g.classList.add("ghost");
        Object.assign(g.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
        root.appendChild(g);
        gsap.to(g, { opacity: 0, y: -18, scale: 0.92, duration: D * 0.8, ease: "power1.in", onComplete: () => g.remove() });
      });

    for (const z of ZONES) {
      const list = s[z];
      const el = $("z-" + z);
      el.innerHTML = list.length ? list.map((c, k) => cardHTML(c, z === "stack" && k === list.length - 1)).join("") : emptyText(z);
      const changed = prev ? prev[z].map((c) => c.id).join() !== list.map((c) => c.id).join() : list.length > 0;
      el.closest(".zone")!.classList.toggle("changed", changed);
    }

    if (D)
      boardCards().forEach((el) => {
        const r0 = first.get(el.dataset.id!);
        if (r0) {
          const r1 = el.getBoundingClientRect();
          const dx = r0.left - r1.left,
            dy = r0.top - r1.top;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
            el.style.zIndex = "20";
            gsap.fromTo(el, { x: dx, y: dy }, { x: 0, y: 0, duration: D, ease: "power3.inOut", onComplete: () => void (el.style.zIndex = "") });
          }
        } else {
          gsap.from(el, { opacity: 0, scale: 0.75, y: -12, duration: D * 0.9, ease: "back.out(1.7)" });
        }
      });

    // console
    const con = $("console");
    const prevOut = prev && i > cur ? prev.out.length : prev ? Math.min(prev.out.length, s.out.length) : 0;
    con.innerHTML = s.out.map((o, k) => `<div class="cl ${o.level}"><span class="ix">${k + 1}</span><span>${esc(o.text)}</span></div>`).join("");
    const changedOut = !prev || prev.out.length !== s.out.length;
    board.querySelector(".z-console")!.classList.toggle("changed", changedOut && s.out.length > 0);
    if (D && s.out.length > prevOut) {
      const newLines = [...con.children].slice(prevOut);
      gsap.from(newLines, { opacity: 0, x: -10, duration: D, ease: "power2.out" });
    }
    con.scrollTop = con.scrollHeight;
    $("outCount").textContent = s.out.length ? s.out.length + (s.out.length === 1 ? " line" : " lines") : "No output yet";

    // code line
    codeview.querySelectorAll(".ln.on").forEach((l) => l.classList.remove("on"));
    if (s.line) {
      const ln = codeview.querySelector<HTMLElement>(`.ln[data-line="${s.line}"]`);
      if (ln) {
        ln.classList.add("on");
        const top = ln.offsetTop - codeview.offsetTop,
          h = codeview.clientHeight;
        if (top < codeview.scrollTop + 20 || top > codeview.scrollTop + h - 40) codeview.scrollTo({ top: top - h / 3, behavior: reduced ? "auto" : "smooth" });
      }
    }

    // narration
    note.classList.toggle("error", !!s.isError);
    note.textContent = s.note;
    gsap.killTweensOf(note);
    if (D) gsap.fromTo(note, { opacity: 0.3 }, { opacity: 1, duration: D * 0.8 });
    else gsap.set(note, { opacity: 1 });
    $("counter").textContent = `Step ${i + 1} of ${steps.length}`;
    scrub.value = String(i);
    $("clock").textContent = `t = ${s.now} ms`;
    setLoop(s);

    cur = i;
    $<HTMLButtonElement>("restartBtn").disabled = $<HTMLButtonElement>("backBtn").disabled = i === 0;
    $<HTMLButtonElement>("fwdBtn").disabled = i === steps.length - 1;
    $<HTMLButtonElement>("playBtn").disabled = false;
  }

  // ----- event loop ring -----
  type PhaseInfo = { chip: string; kind: string; title: string; desc: string; top: string; bot: string; arc: string | null; angle: number | null };
  const PH: Record<Phase, PhaseInfo> = {
    sync: { chip: "Running script", kind: "fn", title: "Running the script", desc: "Synchronous code runs first, top to bottom.", top: "running", bot: "script", arc: "a-sync", angle: 30 },
    micro: { chip: "Microtask", kind: "micro", title: "Running a microtask", desc: "The loop won’t move on until the microtask queue is empty.", top: "running", bot: "microtask", arc: "a-micro", angle: 180 },
    macro: { chip: "Macrotask", kind: "timer", title: "Running a macrotask", desc: "Just one task, then microtasks get checked again.", top: "running", bot: "macrotask", arc: "a-macro", angle: 300 },
    loop: { chip: "Event loop", kind: "micro", title: "Checking the queues", desc: "Stack is empty. Microtasks first, then one macrotask.", top: "checking", bot: "queues", arc: null, angle: null },
    done: { chip: "Done", kind: "global", title: "All done", desc: "Nothing left to run and nothing waiting.", top: "program", bot: "finished", arc: null, angle: 0 },
  };
  let spin: gsap.core.Tween | null = null;
  const orbit = root.querySelector<SVGGElement>("#orbit")!;
  const arcs = () => root.querySelectorAll("#ring .arc");
  function setChip(text: string, kind: string) {
    const c = $("phaseChip");
    c.querySelector("span")!.textContent = text;
    c.querySelector("i")!.style.background = `var(--k-${kind})`;
  }
  function setLoop(s: Step | null) {
    arcs().forEach((a) => a.classList.remove("on"));
    if (spin) {
      spin.kill();
      spin = null;
    }
    if (!s) {
      $("loopTitle").textContent = "Waiting to start";
      $("loopDesc").textContent = "Press Run to start the program.";
      root.querySelector("#ringTop")!.textContent = "script";
      root.querySelector("#ringBot")!.textContent = "idle";
      gsap.set(orbit, { rotation: 0, svgOrigin: "64 64" });
      $("clock").textContent = "t = 0 ms";
      return;
    }
    const p = PH[s.phase] || PH.sync;
    setChip(p.chip, p.kind);
    $("loopTitle").textContent = p.title;
    $("loopDesc").textContent = p.desc;
    root.querySelector("#ringTop")!.textContent = p.top;
    root.querySelector("#ringBot")!.textContent = p.bot;
    if (p.arc) root.querySelector("#ring ." + p.arc)!.classList.add("on");
    if (s.phase === "loop") {
      arcs().forEach((a) => a.classList.add("on"));
      if (!reduced) spin = gsap.to(orbit, { rotation: "+=360", svgOrigin: "64 64", duration: 1.6, ease: "none", repeat: -1 });
    } else {
      const cr = (gsap.getProperty(orbit, "rotation") as number) % 360;
      const delta = ((((p.angle ?? 0) - cr) % 360) + 360) % 360;
      gsap.to(orbit, { rotation: cr + delta, svgOrigin: "64 64", duration: reduced ? 0 : 0.5, ease: "power2.out" });
    }
  }

  // ----- playback -----
  function play() {
    if (!steps.length) return;
    if (cur >= steps.length - 1) go(0, false);
    playing = true;
    setPlayIcon();
    schedule();
  }
  function schedule() {
    if (timer) timer.kill();
    timer = gsap.delayedCall(Math.max(0.35, 1.25 / speed()), () => {
      if (!playing) return;
      if (cur < steps.length - 1) {
        go(cur + 1);
        schedule();
      } else pause();
    });
  }
  function pause() {
    playing = false;
    if (timer) {
      timer.kill();
      timer = null;
    }
    setPlayIcon();
  }
  function setPlayIcon() {
    root.querySelector("#playIcon")!.innerHTML = playing
      ? '<path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor"/>'
      : '<path d="M4 2.5v11L13 8z" fill="currentColor"/>';
    $("playBtn").setAttribute("aria-label", playing ? "Pause" : cur >= steps.length - 1 && steps.length ? "Replay" : "Play");
  }
  on($("playBtn"), "click", () => (playing ? pause() : play()));
  on($("fwdBtn"), "click", () => {
    pause();
    go(cur + 1);
  });
  on($("backBtn"), "click", () => {
    pause();
    go(cur - 1);
  });
  on($("restartBtn"), "click", () => {
    pause();
    go(0);
  });
  on(scrub, "input", () => {
    pause();
    go(+scrub.value, false);
  });
  on(speedSel, "change", () => {
    if (playing) schedule();
  });
  on(document, "keydown", (e) => {
    const t = e.target as HTMLElement;
    if (!running || t === editor || t.tagName === "SELECT" || (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range")) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      pause();
      go(cur + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      pause();
      go(cur - 1);
    } else if (e.key === " " && t.tagName !== "BUTTON") {
      e.preventDefault();
      if (playing) pause();
      else play();
    }
  });

  clearBoard();
  setLoop(null);

  return {
    destroy() {
      pause();
      listeners.abort();
      spin?.kill();
      gsap.killTweensOf([orbit, note, ...root.querySelectorAll(".card, .cl")]);
      removeGhosts();
      root.classList.remove("running");
    },
  };
}
