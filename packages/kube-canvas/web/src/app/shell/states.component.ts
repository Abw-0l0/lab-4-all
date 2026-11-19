import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';

import { GraphStore } from '../core/graph.store';
import { SocketService } from '../core/socket.service';

/**
 * Empty and error states. Section 03.
 *
 * Both cover the canvas only — the rail, legend and terminal stay live behind
 * them, which in the error state is the entire point: the shell is how you fix
 * it. The last known graph stays visible underneath, frozen and desaturated, so
 * you can still see what you lost sight of.
 */
@Component({
  selector: 'kc-states',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (mode() === 'error') {
      <div class="wash"></div>
      <div class="state">
        <div class="panel err">
          <div class="head">
            <span class="mark">✕</span>
            <h2>No cluster to watch</h2>
          </div>
          <p class="body">
            kube-canvas could not reach an API server. Everything below the canvas still works —
            the terminal is a normal shell, so you can fix this from here.
          </p>
          <div class="rows">
            <div class="row bad">
              <span class="icon fail">✕</span>
              <span class="what">{{ server() }}</span>
              <span class="why fail">{{ reason() }}</span>
            </div>
            <div class="row idle">
              <span class="icon idle">○</span>
              <span class="what">retrying with backoff</span>
              <span class="why">{{ socketState() }}</span>
            </div>
          </div>
          @if (detail(); as text) { <p class="detail">{{ text }}</p> }
          <div class="actions">
            <button class="btn" (click)="suggest.emit('kind create cluster')">kind create cluster</button>
            <button class="btn quiet" (click)="suggest.emit('kubectl cluster-info')">kubectl cluster-info</button>
          </div>
          <p class="note">
            The last known graph stays on screen behind this panel, frozen and desaturated.
          </p>
        </div>
      </div>
    } @else if (mode() === 'empty') {
      <div class="state empty-bg">
        <div class="empty">
          <div class="slots"><i></i><i></i><i></i></div>
          <h2>Namespace <span>{{ namespace() }}</span> is empty</h2>
          <p class="body">
            The cluster is reachable and {{ nodeCount() }} node(s) are being watched. Nothing is
            scheduled here yet. Run a command in the terminal below — whatever
            appears will animate in.
          </p>
          <div class="actions">
            <button class="btn" (click)="suggest.emit('kubectl get all')">kubectl get all</button>
            <button class="btn quiet" (click)="suggest.emit('kubectl apply -f ')">kubectl apply -f …</button>
          </div>
        </div>
      </div>
    }
  `,
  styles: [
    `
      :host { display: contents; }
      .wash {
        position: absolute; inset: 0; z-index: 5;
        background: var(--surface-void);
        background-image: repeating-linear-gradient(135deg, rgba(232,95,82,.05) 0 10px, transparent 10px 20px);
      }
      .state { position: absolute; inset: 0; z-index: 12; display: flex; align-items: center; justify-content: center; pointer-events: none; }
      .state > * { pointer-events: auto; }
      .empty-bg {
        background: var(--surface-canvas);
        background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px);
        background-size: 24px 24px;
      }

      .panel {
        width: 500px; max-width: calc(100% - 48px);
        display: flex; flex-direction: column; gap: 14px;
        padding: 22px 24px; border-radius: 12px;
        border: 1px solid var(--fail-bc);
        background: color-mix(in srgb, var(--surface-void) 88%, transparent);
        backdrop-filter: blur(2px);
      }
      .head { display: flex; align-items: center; gap: 10px; }
      .mark {
        width: 22px; height: 22px; border-radius: 50%; flex: none;
        border: 2px solid var(--state-failed); color: var(--state-failed);
        font-family: var(--mono); font-size: var(--type-3); line-height: 19px; text-align: center;
      }
      h2 { margin: 0; font-size: var(--type-6); line-height: var(--lh-6); font-weight: 600; color: var(--text); }
      .body { margin: 0; font-size: var(--type-4); line-height: var(--lh-4); color: var(--text-dim); text-wrap: pretty; }
      .detail { margin: 0; font-family: var(--mono); font-size: var(--type-2); color: var(--text-faint); word-break: break-all; }
      .rows { display: flex; flex-direction: column; gap: 1px; border: 1px solid var(--fail-bc); border-radius: 8px; overflow: hidden; }
      .row { display: flex; align-items: center; gap: 10px; padding: 11px 13px; background: var(--surface-sunk); }
      .row.bad { background: var(--fail-bg); }
      .icon {
        width: 14px; height: 14px; border-radius: 3px; flex: none;
        font-family: var(--mono); font-size: var(--type-1); line-height: 11px; text-align: center;
      }
      .icon.fail { border: 1.5px solid var(--state-failed); color: var(--state-failed); }
      .icon.idle { border: 1.5px dotted var(--idle-bc); color: var(--state-idle); }
      .what { font-family: var(--mono); font-size: var(--type-3); color: var(--text); flex: 1; word-break: break-all; }
      .why { font-family: var(--mono); font-size: var(--type-3); color: var(--text-faint); }
      .why.fail { color: var(--state-failed); }
      .actions { display: flex; gap: 8px; flex-wrap: wrap; }
      .btn {
        font-family: var(--mono); font-size: var(--type-3); padding: 8px 12px; border-radius: 6px;
        background: var(--surface-raised); border: 1px solid var(--line-strong); color: var(--text);
        white-space: nowrap;
      }
      .btn:hover { border-color: var(--accent); }
      .btn.quiet { background: var(--surface-canvas); border-color: var(--line); color: var(--text-dim); }
      .note { margin: 0; font-family: var(--mono); font-size: var(--type-2); color: var(--text-faint); text-wrap: pretty; }

      .empty { width: 460px; max-width: calc(100% - 48px); display: flex; flex-direction: column; align-items: center; gap: 16px; text-align: center; }
      .slots { display: flex; gap: 10px; }
      .slots i { width: 44px; height: 44px; border-radius: 9px; border: 1.5px dashed var(--line-strong); background: var(--surface-sunk); }
      .empty h2 span { font-family: var(--mono); color: var(--accent); }
    `,
  ],
})
export class StatesComponent {
  private readonly store = inject(GraphStore);
  private readonly socket = inject(SocketService);

  /** A command to type into the terminal on the user's behalf. */
  readonly suggest = output<string>();

  readonly mode = computed<'error' | 'empty' | 'none'>(() => {
    if (this.socket.status() !== 'open' || !this.store.connected()) return 'error';
    if (this.store.isEmpty()) return 'empty';
    return 'none';
  });

  readonly namespace = computed(() => this.store.capabilities()?.namespace ?? 'default');
  readonly server = computed(() => this.store.capabilities()?.server ?? 'the API server');
  readonly reason = computed(() => this.store.connectionReason());
  readonly detail = computed(() => this.store.connectionDetail());
  readonly socketState = computed(() => this.socket.status());
  readonly nodeCount = computed(() => this.store.nodes().filter((n) => n.kind === 'Node').length);
}
