import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';

import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';

import { GraphStore } from '../core/graph.store';
import { SocketService } from '../core/socket.service';

/**
 * xterm bound to the server pty over the same socket as the graph.
 *
 * Resize is not optional: the shell and kubectl both decide their column widths
 * from the TTY size, so a terminal that never reports its dimensions renders
 * wrapped tables and a line editor that smears.
 */
@Component({
  selector: 'kc-terminal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (unavailable(); as reason) {
      <div class="disabled">
        <p class="head">Terminal unavailable</p>
        <p class="why">{{ reason }}</p>
        <p class="fix">Everything else — the graph and the drawer — works without it.</p>
      </div>
    } @else {
      <div class="term" #host></div>
    }
  `,
  styles: [
    `
      :host { display: block; height: 100%; background: var(--surface-term); }
      .term { height: 100%; padding: 8px 10px 4px; }
      .disabled { padding: 14px 16px; max-width: 720px; display: flex; flex-direction: column; gap: 8px; }
      .disabled .head {
        margin: 0; font-family: var(--mono); font-size: var(--type-3); color: var(--state-degraded);
      }
      .disabled .why, .disabled .fix {
        margin: 0; font-family: var(--mono); font-size: var(--type-2); line-height: var(--lh-2);
        color: var(--text-dim); text-wrap: pretty;
      }
      .disabled .fix { color: var(--text-faint); }

      /* On top of @xterm/xterm/css/xterm.css, which angular.json loads first. */
      :host ::ng-deep .xterm { height: 100%; }
      :host ::ng-deep .xterm-viewport { background: transparent !important; }
      :host ::ng-deep .xterm-viewport::-webkit-scrollbar { width: 10px; }
      :host ::ng-deep .xterm-viewport::-webkit-scrollbar-track { background: transparent; }
      :host ::ng-deep .xterm-viewport::-webkit-scrollbar-thumb {
        background: var(--line-strong); border-radius: 5px;
        border: 2px solid transparent; background-clip: content-box;
      }
      :host ::ng-deep .xterm-viewport::-webkit-scrollbar-thumb:hover { background: var(--text-ghost); }
    `,
  ],
})
export class TerminalComponent {
  /* Optional, not required: when the pty is unavailable the template drops the
     host entirely rather than opening xterm into a display:none div, where the
     zero-box guard in resize() would block fit() forever. */
  private readonly host = viewChild<ElementRef<HTMLDivElement>>('host');
  private readonly socket = inject(SocketService);
  private readonly store = inject(GraphStore);
  private readonly destroyRef = inject(DestroyRef);

  private terminal: Terminal | null = null;
  private fit: FitAddon | null = null;
  private search: SearchAddon | null = null;
  private observer: ResizeObserver | null = null;
  /** Last size actually accepted by the socket, so a reconnect can resend it. */
  private sent: { cols: number; rows: number } | null = null;

  /** The reason the terminal is dark, or null when it is fine. */
  protected readonly unavailable = computed(() => {
    const terminal = this.store.capabilities()?.terminal;
    if (!terminal || terminal.available) return null;
    return terminal.reason ?? 'node-pty could not be loaded on this machine.';
  });

  constructor() {
    afterNextRender(() => this.mount());

    /* The first resize is computed a frame after mount, while the socket opens a
       macrotask later — so that send lands on a CONNECTING socket and is
       silently dropped, leaving the pty at its default size for the whole
       session. Resending on every (re)connect is what actually gets it across. */
    effect(() => {
      this.socket.connectionGeneration();
      queueMicrotask(() => this.sendSize(true));
    });
  }

  /** Re-read the palette after a theme switch; xterm holds literal colours. */
  restyle(): void {
    const terminal = this.terminal;
    if (!terminal) return;
    terminal.options.theme = this.themeColours();
    terminal.options.fontFamily = this.token('--mono', terminal.options.fontFamily ?? 'monospace');
    terminal.refresh(0, Math.max(0, terminal.rows - 1));
  }

  private token(name: string, fallback: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  /** The palette, re-read from the live document each time it is asked for. */
  private themeColours(): NonNullable<Terminal['options']['theme']> {
    const token = (n: string, f: string) => this.token(n, f);
    return {
      background: token('--surface-term', '#151514'),
      foreground: token('--text', '#F0ECE0'),
      cursor: token('--accent', '#3ECFC4'),
      cursorAccent: token('--surface-term', '#151514'),
      selectionBackground: token('--line-strong', '#403F3B'),
      black: token('--surface-void', '#101010'),
      red: token('--state-failed', '#E85F52'),
      green: token('--state-running', '#3ECFC4'),
      yellow: token('--state-degraded', '#E0A33C'),
      blue: token('--state-done', '#7FA8E8'),
      magenta: token('--state-terminating', '#B58BE0'),
      cyan: token('--accent', '#3ECFC4'),
      white: token('--text-dim', '#B0A999'),
      /* Without these eight, bright SGR falls back to xterm's own defaults and
         clashes with every colour above. */
      brightBlack: token('--text-ghost', '#948E7F'),
      brightRed: token('--edge-broken-hot', '#FF8B7E'),
      brightGreen: token('--accent-soft', '#7FE3DA'),
      brightYellow: token('--state-degraded', '#E0A33C'),
      brightBlue: token('--edge-selects-hot', '#A9CBF0'),
      brightMagenta: token('--ctrl-ds-fg', '#C08FE0'),
      brightCyan: token('--accent-soft', '#7FE3DA'),
      brightWhite: token('--text', '#F0ECE0'),
    };
  }

  private mount(): void {
    const host = this.host();
    if (!host) return;

    const terminal = new Terminal({
      /* From the token rather than a third hard-coded copy of the stack. */
      fontFamily: this.token('--mono', 'JetBrains Mono, Consolas, monospace'),
      fontSize: 13,
      lineHeight: 1.3,
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorInactiveStyle: 'outline',
      convertEol: false,
      allowProposedApi: true,
      scrollback: 10_000,
      scrollOnUserInput: true,
      rightClickSelectsWord: true,
      /* Programs pick colours assuming a black or white terminal, not ours. This
         lifts anything that would land unreadable on our background. */
      minimumContrastRatio: 4.5,
      theme: this.themeColours(),
    });

    const fit = new FitAddon();
    const search = new SearchAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(search);
    terminal.loadAddon(new WebLinksAddon());
    terminal.open(host.nativeElement);

    /* WebGL is the renderer VS Code uses. The DOM renderer still works, so a
       machine that cannot give us a GPU context degrades rather than breaks. */
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      terminal.loadAddon(webgl);
    } catch {
      /* DOM renderer it is */
    }

    this.terminal = terminal;
    this.fit = fit;
    this.search = search;

    terminal.onData((data) => this.socket.send({ type: 'term', data }));

    const offMessage = this.socket.on((message) => {
      if (message.type === 'term') terminal.write(message.data);
      else if (message.type === 'term-exit') {
        terminal.writeln(`\r\n\x1b[2mshell exited (${message.code})\x1b[0m`);
      }
    });

    const observer = new ResizeObserver(() => this.resize());
    observer.observe(host.nativeElement);
    this.observer = observer;
    /* The first fit waits a frame so the flex layout has settled and the host
       reports a real size rather than zero. */
    requestAnimationFrame(() => this.resize());

    this.destroyRef.onDestroy(() => {
      offMessage();
      observer.disconnect();
      terminal.dispose();
    });
  }

  /**
   * Fitting a zero-sized container leaves xterm at one row, and anything written
   * before the real fit ends up smeared across the scrollback. So we only fit
   * once the element genuinely has a box, and repaint afterwards.
   */
  private resize(): void {
    const terminal = this.terminal;
    const fit = this.fit;
    const host = this.host();
    if (!terminal || !fit || !host) return;

    const box = host.nativeElement.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return;

    try {
      const before = `${terminal.cols}x${terminal.rows}`;
      fit.fit();
      if (`${terminal.cols}x${terminal.rows}` !== before) {
        terminal.refresh(0, Math.max(0, terminal.rows - 1));
      }
      this.sendSize(false);
    } catch {
      /* the container went away between the measure and the fit */
    }
  }

  /** `force` resends an unchanged size, which is the point on a fresh socket. */
  private sendSize(force: boolean): void {
    const terminal = this.terminal;
    if (!terminal) return;
    const next = { cols: terminal.cols, rows: terminal.rows };
    if (!force && this.sent && this.sent.cols === next.cols && this.sent.rows === next.rows) return;
    if (this.socket.send({ type: 'term-resize', ...next })) this.sent = next;
  }

  focus(): void {
    this.terminal?.focus();
  }

  /** Type a command into the terminal for the user — used by the empty state. */
  suggest(command: string): void {
    this.socket.send({ type: 'term', data: command });
    this.terminal?.focus();
    void this.store;
  }
}
