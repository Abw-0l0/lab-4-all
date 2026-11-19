import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';

import { CanvasComponent } from './canvas/canvas.component';
import { GraphStore } from './core/graph.store';
import { SocketService } from './core/socket.service';
import { DetailDrawerComponent } from './drawer/detail-drawer.component';
import { LegendComponent } from './shell/legend.component';
import { StatesComponent } from './shell/states.component';
import { StatusBarComponent } from './shell/status-bar.component';
import { TerminalComponent } from './terminal/terminal.component';

/**
 * The frame: top bar, canvas, legend, terminal.
 *
 * There is deliberately no file browser and no editor. This shows what the
 * cluster is *running*; a directory of YAML is not that, and `kubectl apply -f`
 * in the terminal below covers it without a second way to do the same thing.
 * The drawer overlays the canvas only, so the legend and terminal stay live no
 * matter what is selected or how badly the cluster is doing.
 */
@Component({
  selector: 'kc-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CanvasComponent,
    DetailDrawerComponent,
    LegendComponent,
    StatesComponent,
    StatusBarComponent,
    TerminalComponent,
  ],
  template: `
    <div class="app">
      <kc-status-bar (fit)="canvas().fit()" (themeChanged)="restyleForTheme()" />

      <div class="body">
        <main class="centre">
          <section class="stage">
            <kc-canvas />
            <kc-states (suggest)="type($event)" />
            <kc-detail-drawer (focus)="focusOn($event)" />
          </section>

          <kc-legend />

          <section class="bottom" [style.height.px]="bottomHeight()">
            <div class="tabs">
              <span class="label">terminal</span>
              <span class="grow"></span>
              <button class="ghost" (click)="toggleBottom()">
                {{ bottomHeight() > 40 ? '▾ collapse' : '▴ expand' }}
              </button>
            </div>

            <div class="pane" (click)="terminalRef().focus()">
              <kc-terminal />
            </div>
          </section>
        </main>
      </div>
    </div>
  `,
  styles: [
    `
      :host { display: block; height: 100%; }
      .app { height: 100%; display: flex; flex-direction: column; background: var(--surface-canvas); overflow: hidden; }
      .body { flex: 1; display: flex; min-height: 0; }

      .centre { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .stage { flex: 1; position: relative; min-height: 0; overflow: hidden; }

      .bottom {
        flex: none; display: flex; flex-direction: column;
        background: var(--surface-term); border-top: 1px solid var(--line);
        transition: height 200ms ease; min-height: 30px;
      }
      .tabs {
        height: 30px; flex: none; display: flex; align-items: center; gap: 12px; padding: 0 14px;
        border-bottom: 1px solid var(--line-hairline);
      }
      .tabs .label {
        font-family: var(--mono); font-size: var(--type-3); color: var(--text);
        padding-bottom: 6px; margin-top: 6px; border-bottom: 1px solid var(--accent);
      }
      .tabs .ghost {
        font-family: var(--mono); font-size: var(--type-3); color: var(--text-ghost);
        border: none; margin: 0; padding: 0;
      }
      .tabs .ghost:hover { color: var(--text-dim); }
      .tabs .grow { flex: 1; }

      .pane { flex: 1; min-height: 0; }
    `,
  ],
})
export class AppComponent {
  private readonly socket = inject(SocketService);
  private readonly store = inject(GraphStore);

  private readonly canvasRef = viewChild.required(CanvasComponent);
  protected readonly terminalRef = viewChild.required(TerminalComponent);

  protected readonly bottomHeight = signal(280);

  constructor() {
    this.socket.connect();

    /* Zoom shortcuts. Ignored while typing so they cannot fire from the
       terminal. */
    document.addEventListener('keydown', (event) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName))) return;
      if (target?.closest('.xterm')) return;

      if (event.key === '+' || event.key === '=') this.canvasRef().zoomBy(1.3);
      else if (event.key === '-' || event.key === '_') this.canvasRef().zoomBy(1 / 1.3);
      else if (event.key === '0') this.canvasRef().fit();
      else return;
      event.preventDefault();
    });
  }

  protected canvas(): CanvasComponent {
    return this.canvasRef();
  }

  /** A breadcrumb or related-object chip: select it and bring it into view. */
  protected focusOn(id: string): void {
    this.store.select(id);
    this.canvasRef().centerOn(id);
  }

  /** An empty-state suggestion: put the command in the terminal, ready to run. */
  protected type(command: string): void {
    if (this.bottomHeight() <= 40) this.bottomHeight.set(280);
    this.terminalRef().suggest(command);
  }

  /** The graph and the terminal both paint their own pixels and hold literal
      colours, so neither sees a CSS variable change. Both need telling. */
  protected restyleForTheme(): void {
    this.canvasRef().restyle();
    this.terminalRef().restyle();
  }

  protected toggleBottom(): void {
    this.bottomHeight.update((height) => (height > 40 ? 30 : 280));
  }
}
