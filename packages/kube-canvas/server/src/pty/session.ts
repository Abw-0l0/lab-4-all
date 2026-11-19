/**
 * The integrated terminal.
 *
 * Two modes, and the difference is the whole point:
 *
 *  shell (default)   A persistent pty running your shell, with raw passthrough.
 *                    The shell does its own echo, editing, history and
 *                    completion, so Ctrl-C, Ctrl-D, Tab, vim, `kubectl edit` and
 *                    pipes all behave exactly as they do in any other terminal.
 *                    This is the mode that makes the pane a real terminal rather
 *                    than an imitation of one.
 *
 *  --restricted      Keystrokes never reach a shell. This module owns the line
 *                    editor — it echoes, handles backspace, arrows and history —
 *                    and on Enter checks the command against the allowlist. An
 *                    allowed command is spawned *directly* under its own pty, so
 *                    kubectl still gets a TTY and still emits colour, and while
 *                    it runs keystrokes are forwarded to it so Ctrl-C works.
 *
 * Why restricted mode does not feed lines into a persistent shell: in that
 * design the shell echoes what we also have to echo, and keeping our model of
 * its line buffer in step with tab-completion and history expansion is exactly
 * the kind of divergence that turns a gate into a bypass. Spawning the command
 * directly cannot drift. Nothing is lost, because every shell feature a
 * persistent shell would offer — pipes, chaining, env that survives a command —
 * is refused by the allowlist anyway.
 *
 * The default being a real shell is safe only because the server binds loopback;
 * cli.ts refuses to start a shell on a routable address.
 */

import type { IPty } from 'node-pty';
import { StringDecoder } from 'node:string_decoder';

import { DEFAULT_ALLOWLIST, gate } from './allowlist.js';
import type { PtyModule } from './load.js';
import { resolveCommand } from './resolve.js';

const ESC = '\x1b';
const DEL = '\x7f';
const BACKSPACE = '\b';
const CR = '\r';
const LF = '\n';
const CTRL_A = '\x01';
const CTRL_C = '\x03';
const CTRL_E = '\x05';
const CTRL_L = '\x0c';
const CTRL_U = '\x15';
const PROMPT = `${ESC}[36m>${ESC}[0m `;

export interface PtySessionOptions {
  cwd: string;
  cols: number;
  rows: number;
  /** Put the allowlist line gate in front of the pty instead of a real shell. */
  restricted: boolean;
  allowlist?: readonly string[];
  shell?: string;
  env?: NodeJS.ProcessEnv;
}

export interface PtySessionHooks {
  onData(chunk: string): void;
  onExit(code: number): void;
  /** A validated command line the user submitted — the trace source listens here. */
  onSubmit?(line: string, argv: string[]): void;
  /** A submitted command finished, with its exit code. */
  onCommandExit?(line: string, exitCode: number): void;
}

export class PtySession {
  private shellPty: IPty | null = null;
  private childPty: IPty | null = null;
  private childLine = '';

  /** Best-effort reconstruction of what has been typed, for tracing in shell mode. */
  private typed = '';

  private buffer = '';
  private cursor = 0;
  private history: string[] = [];
  private historyIndex = 0;
  private disposed = false;

  private cols: number;
  private rows: number;
  private readonly allowlist: readonly string[];

  constructor(
    /** Loaded by the caller via loadPty(); a session is never built without it. */
    private readonly pty: PtyModule,
    private readonly options: PtySessionOptions,
    private readonly hooks: PtySessionHooks,
  ) {
    this.cols = options.cols;
    this.rows = options.rows;
    this.allowlist = options.allowlist ?? DEFAULT_ALLOWLIST;

    if (options.restricted) this.greet();
    else this.startShell();
  }

  /* ------------------------------------------------------------- lifecycle */

  private startShell(): void {
    /* node-pty does not search PATH, so a bare "powershell.exe" would fail to
       spawn. Resolve it, and fall back to whatever the OS calls its shell if it
       is genuinely not installed. */
    const requested = this.options.shell ?? defaultShell();
    /* A login shell on POSIX, which is what VS Code does and for the same
       reason: only a login shell reads /etc/zprofile, and on macOS that is the
       file that runs path_helper and composes PATH from /etc/paths.d — where
       kubectl from the Docker Desktop and gcloud installers lands. On Linux it
       is what reads ~/.profile, which is where krew and asdf shims live. It
       usually does not bite, because the shell inherits PATH from the terminal
       that launched us; it bites when that parent is a GUI, launchd or a
       service. Windows has no equivalent and takes no flag. */
    const shellArgs = process.platform === 'win32' ? [] : ['-l'];

    let file = requested;
    let args: string[] = shellArgs;
    try {
      const resolved = resolveCommand(requested, shellArgs);
      file = resolved.file;
      args = resolved.args;
    } catch {
      file = process.platform === 'win32' ? (process.env['COMSPEC'] ?? 'cmd.exe') : '/bin/sh';
      args = shellArgs;
    }

    const pty = this.spawnPty(file, args);
    this.shellPty = pty;
    pty.onExit(({ exitCode }) => {
      this.shellPty = null;
      this.hooks.onExit(exitCode);
    });
  }

  private greet(): void {
    this.write(
      `${ESC}[2mkube-canvas terminal — ${this.allowlist.join(', ')} only. ` +
        `Restart without --restricted for a full shell.${ESC}[0m\r\n`,
    );
    this.prompt();
  }

  dispose(): void {
    this.disposed = true;
    this.killChild();
    const shell = this.shellPty;
    this.shellPty = null;
    if (shell) safeKill(shell);
  }

  resize(cols: number, rows: number): void {
    this.cols = Math.max(1, Math.floor(cols));
    this.rows = Math.max(1, Math.floor(rows));
    for (const pty of [this.shellPty, this.childPty]) {
      if (!pty) continue;
      try {
        pty.resize(this.cols, this.rows);
      } catch {
        /* the pty died between the check and the call */
      }
    }
  }

  /* ------------------------------------------------------------------ input */

  input(data: string): void {
    if (this.disposed) return;

    // shell mode: the shell owns everything
    if (this.shellPty) {
      this.sniff(data);
      this.shellPty.write(data);
      return;
    }
    // a command is running: it owns the keyboard, so Ctrl-C reaches it
    if (this.childPty) {
      this.childPty.write(data);
      return;
    }
    this.edit(data);
  }

  /**
   * Watch what the user types, only so a `kubectl exec … -- curl …` can still
   * raise a trace when a real shell owns the keyboard.
   *
   * This is deliberately naive: it tracks printable characters and backspace and
   * nothing else. Tab-completion, history recall and any cursor movement leave
   * it out of step with the real line, and when that happens the line simply
   * fails to parse and no trace is raised. That is the right failure — a missed
   * trace costs nothing, while a trace drawn against a line the user did not run
   * would be a lie about their cluster.
   *
   * It never gates anything. The shell has already received every byte.
   */
  private sniff(data: string): void {
    if (!this.hooks.onSubmit) return;

    for (const char of data) {
      if (char === CR || char === LF) {
        const line = this.typed.trim();
        this.typed = '';
        if (line) this.hooks.onSubmit(line, tokenizeLoosely(line));
        continue;
      }
      if (char === DEL || char === BACKSPACE) {
        this.typed = this.typed.slice(0, -1);
        continue;
      }
      /* Any other control byte means an editing key we do not model, so drop
         the line rather than reconstruct it wrongly. */
      if (char < ' ') {
        this.typed = '';
        continue;
      }
      if (this.typed.length < 4096) this.typed += char;
    }
  }

  /* ------------------------------------------------------------ line editor */

  private edit(data: string): void {
    let i = 0;
    while (i < data.length) {
      const char = data[i] ?? '';

      // escape sequences: arrows, home, end, delete
      if (char === ESC && data[i + 1] === '[') {
        const code = data[i + 2] ?? '';
        i += 3;
        if (code === 'A') this.recall(-1);
        else if (code === 'B') this.recall(1);
        else if (code === 'C') this.moveCursor(1);
        else if (code === 'D') this.moveCursor(-1);
        else if (code === 'H') this.setCursor(0);
        else if (code === 'F') this.setCursor(this.buffer.length);
        else if (code === '3' && data[i] === '~') {
          i += 1;
          this.deleteForward();
        }
        continue;
      }

      i += 1;

      switch (char) {
        case '\r':
        case '\n':
          this.submit();
          break;
        case DEL: // backspace
        case '\b':
          this.backspace();
          break;
        case CTRL_C: // Ctrl-C
          this.write('^C\r\n');
          this.reset();
          this.prompt();
          break;
        case CTRL_A: // Ctrl-A
          this.setCursor(0);
          break;
        case CTRL_E: // Ctrl-E
          this.setCursor(this.buffer.length);
          break;
        case CTRL_U: // Ctrl-U
          this.buffer = this.buffer.slice(this.cursor);
          this.cursor = 0;
          this.redraw();
          break;
        case CTRL_L: // Ctrl-L
          this.write(`${ESC}[2J${ESC}[H`);
          this.redraw();
          break;
        case '\t':
          // Completion would need a shell; silently ignoring it is better than
          // pretending, and it keeps our buffer authoritative.
          break;
        default:
          if (char >= ' ') this.insert(char);
          break;
      }
    }
  }

  private insert(char: string): void {
    this.buffer = this.buffer.slice(0, this.cursor) + char + this.buffer.slice(this.cursor);
    this.cursor += char.length;
    this.redraw();
  }

  private backspace(): void {
    if (this.cursor === 0) return;
    this.buffer = this.buffer.slice(0, this.cursor - 1) + this.buffer.slice(this.cursor);
    this.cursor -= 1;
    this.redraw();
  }

  private deleteForward(): void {
    if (this.cursor >= this.buffer.length) return;
    this.buffer = this.buffer.slice(0, this.cursor) + this.buffer.slice(this.cursor + 1);
    this.redraw();
  }

  private moveCursor(delta: number): void {
    this.setCursor(this.cursor + delta);
  }

  private setCursor(position: number): void {
    this.cursor = Math.max(0, Math.min(this.buffer.length, position));
    this.redraw();
  }

  private recall(direction: number): void {
    if (!this.history.length) return;
    this.historyIndex = Math.max(0, Math.min(this.history.length, this.historyIndex + direction));
    this.buffer = this.history[this.historyIndex] ?? '';
    this.cursor = this.buffer.length;
    this.redraw();
  }

  private reset(): void {
    this.buffer = '';
    this.cursor = 0;
    this.historyIndex = this.history.length;
  }

  private prompt(): void {
    this.write(PROMPT);
  }

  /** Redraw in place: carriage return, clear to end of line, prompt, buffer. */
  private redraw(): void {
    const promptWidth = 2; // "❯ " — the colour codes take no columns
    this.write(`\r${ESC}[K${PROMPT}${this.buffer}`);
    const target = promptWidth + this.cursor;
    const end = promptWidth + this.buffer.length;
    if (target < end) this.write(`${ESC}[${end - target}D`);
  }

  /* --------------------------------------------------------------- execute */

  private submit(): void {
    const line = this.buffer;
    this.write('\r\n');
    this.reset();

    const trimmed = line.trim();
    if (!trimmed) {
      this.prompt();
      return;
    }

    this.history.push(trimmed);
    this.historyIndex = this.history.length;

    const verdict = gate(trimmed, this.allowlist);
    if (!verdict.ok) {
      if (verdict.reason) this.write(`${ESC}[31m${verdict.reason}${ESC}[0m\r\n`);
      this.prompt();
      return;
    }

    this.hooks.onSubmit?.(trimmed, verdict.argv);
    this.run(trimmed, verdict.argv);
  }

  private run(line: string, argv: string[]): void {
    const [command, ...args] = argv;
    if (!command) {
      this.prompt();
      return;
    }

    let child: IPty;
    try {
      // node-pty does not search PATH, so we do it before spawning
      const resolved = resolveCommand(command, args);
      child = this.spawnPty(resolved.file, resolved.args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.write(`${ESC}[31m${command}: ${message}${ESC}[0m\r\n`);
      this.prompt();
      return;
    }

    this.childPty = child;
    this.childLine = line;

    child.onExit(({ exitCode }) => {
      this.childPty = null;
      const finished = this.childLine;
      this.childLine = '';
      if (this.disposed) return;
      if (exitCode !== 0) {
        this.write(`${ESC}[2mexit ${exitCode}${ESC}[0m\r\n`);
      }
      this.hooks.onCommandExit?.(finished, exitCode);
      this.prompt();
    });
  }

  private killChild(): void {
    const child = this.childPty;
    this.childPty = null;
    if (child) safeKill(child);
  }

  /* ------------------------------------------------------------------ pty */

  private spawnPty(file: string, args: string[]): IPty {
    const pty = this.pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: this.cols,
      rows: this.rows,
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env, TERM: 'xterm-256color' } as Record<string, string>,
      /* ConPTY spawns a helper to enumerate console processes on kill, which
         throws "AttachConsole failed" when the server has no console attached —
         a detached child crashing in the logs for no benefit. winpty is bundled
         and does not do that. */
      ...(process.platform === 'win32' ? { useConpty: false } : {}),
    });

    /* Decode across chunk boundaries: a multi-byte character split between two
       reads would otherwise arrive as two replacement characters. */
    const decoder = new StringDecoder('utf8');
    pty.onData((chunk) => {
      const text = typeof chunk === 'string' ? chunk : decoder.write(Buffer.from(chunk));
      if (text) this.write(text);
    });

    return pty;
  }

  private write(text: string): void {
    if (!this.disposed) this.hooks.onData(text);
  }
}

/** Whitespace split honouring quotes — enough for the trace parser's needs. */
function tokenizeLoosely(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: string | null = null;

  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ' ' || char === '	') {
      if (current) out.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current) out.push(current);
  return out;
}

function safeKill(pty: IPty): void {
  try {
    pty.kill();
  } catch {
    /* already gone */
  }
}

export function defaultShell(): string {
  /* Honoured on every platform. It used to be read only on win32, which left
     macOS and Linux users with no way at all to choose their shell — there is no
     --shell flag either. */
  const override = process.env['KUBE_CANVAS_SHELL'];
  if (override) return override;

  if (process.platform === 'win32') {
    /* COMSPEC is cmd.exe on every Windows box, and nobody drives kubectl from
       cmd — no tab completion, no history search, a different quoting model from
       every example in the docs. PowerShell is the shell people actually have
       open, so prefer it and keep COMSPEC as the fallback. */
    return 'powershell.exe';
  }
  /* $SHELL is the login shell from the passwd database: zsh on macOS, usually
     bash on Linux. It is genuinely unset in containers, `docker exec`, systemd
     units and cron — and /bin/bash does not exist on Alpine, the most common
     base for anything shipping kubectl. /bin/sh is the only path POSIX
     guarantees. */
  return process.env['SHELL'] ?? '/bin/sh';
}
