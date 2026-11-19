import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';

import { GraphStore } from '../core/graph.store';
import { SocketService } from '../core/socket.service';

/** Top bar: what we are watching, whether we can still see it, and the legend key. */
@Component({
  selector: 'kc-status-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bar">
      <span class="brand">kube-canvas</span>

      <span class="watch" [class.down]="!live()" [class.degraded]="live() && store.nothingReadable()" [title]="watchTitle()">
        <i></i>
        {{ badge() }} · {{ capabilities()?.context ?? '…' }}
      </span>

      <span class="meta">{{ capabilities()?.namespace ?? '' }}</span>

      @if (denied().length) {
        <span class="denied" [title]="deniedTitle()">RBAC: {{ denied().join(', ') }} hidden</span>
      }

      <span class="grow"></span>

      <span class="counts">{{ store.podCount() }} pods · {{ store.edges().length }} relationships</span>

      <button
        class="btn"
        [class.off]="!store.showControlPlane() || controlPlane() !== 'visible'"
        [disabled]="controlPlane() !== 'visible'"
        [title]="controlPlaneTitle()"
        (click)="store.showControlPlane.set(!store.showControlPlane())"
      >⎈ control plane</button>

      <button class="btn" (click)="fit.emit()" title="fit the graph to the viewport">fit</button>
      <button class="btn" (click)="toggleTheme()">{{ theme() === 'dark' ? '◐ dark' : '◑ light' }}</button>
    </div>
  `,
  styles: [
    `
      :host { display: block; }
      .bar {
        height: 44px; display: flex; align-items: center; gap: 14px; padding: 0 14px;
        background: var(--surface-panel); border-bottom: 1px solid var(--line);
        white-space: nowrap; overflow: hidden;
      }
      .bar > * { flex: none; }
      .brand { font-family: var(--mono); font-size: var(--type-3); color: var(--text); }
      .watch {
        display: flex; align-items: center; gap: 7px; padding: 3px 9px; border-radius: 20px;
        border: 1px solid var(--accent-line); background: var(--accent-bg);
        font-family: var(--mono); font-size: var(--type-3); color: var(--accent);
      }
      .watch i { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); animation: pulse 2.4s ease-in-out infinite; }
      .watch.down { border-color: var(--fail-bc); background: var(--fail-bg); color: var(--state-failed); }
      .watch.down i { background: var(--state-failed); animation: none; }
      .watch.degraded { border-color: var(--deg-bc); background: var(--deg-bg); color: var(--state-degraded); }
      .watch.degraded i { background: var(--state-degraded); animation: none; }
      @keyframes pulse { 0%, 100% { opacity: .35 } 50% { opacity: 1 } }
      .meta, .counts { font-family: var(--mono); font-size: var(--type-3); color: var(--text-faint); }
      .denied {
        font-family: var(--mono); font-size: var(--type-2); color: var(--state-degraded);
        border: 1px solid var(--deg-bc); border-radius: 4px; padding: 2px 7px; cursor: help;
      }
      .grow { flex: 1 1 auto; min-width: 0; }
      .btn {
        font-family: var(--mono); font-size: var(--type-3); color: var(--text-faint);
        border: 1px solid var(--line); border-radius: 6px; padding: 4px 9px;
      }
      .btn:hover:not(:disabled) { color: var(--text); border-color: var(--line-strong); }
      .btn.off { color: var(--text-ghost); }
      .btn:disabled { color: var(--text-ghost); cursor: help; opacity: .7; }
      @media (max-width: 1100px) { .counts, .meta { display: none; } }
    `,
  ],
})
export class StatusBarComponent {
  readonly store = inject(GraphStore);
  private readonly socket = inject(SocketService);

  readonly fit = output<void>();
  /** The graph paints to a canvas and cannot see a CSS variable change. */
  readonly themeChanged = output<void>();

  readonly capabilities = this.store.capabilities;
  readonly denied = this.store.deniedKinds;

  /* A computed over document.dataset never re-runs, because the DOM is not a
     signal — the label read "dark" no matter which theme was showing. */
  private readonly themeMode = signal(document.documentElement.dataset['theme'] ?? 'dark');
  readonly theme = this.themeMode.asReadonly();

  /** Live means both the socket and the cluster behind it are up. */
  readonly live = computed(() => this.socket.status() === 'open' && this.store.connected());

  readonly label = computed(() => {
    const socket = this.socket.status();
    if (socket !== 'open') return socket === 'reconnecting' ? 'reconnecting' : 'disconnected';
    return this.store.connectionReason();
  });

  readonly badge = computed(() => {
    if (!this.live()) return this.label();
    return this.store.nothingReadable() ? 'nothing readable' : 'watching';
  });

  readonly watchTitle = computed(() => {
    if (!this.live()) return 'The cluster is not answering. kube-canvas keeps retrying.';
    if (!this.store.nothingReadable()) return 'Informers are open and the graph is live.';
    return (
      'The API server answers, but no watched resource can be read. That is usually ' +
      'RBAC, or an API server whose authorizer cannot reach etcd. kube-canvas keeps ' +
      'retrying, and the graph fills in on its own once a resource comes back.'
    );
  });

  readonly controlPlane = this.store.controlPlaneState;

  /* An empty band on a managed cluster means "you cannot see it", not "it isn't
     there". Saying so is the difference between a missing feature and a fact. */
  readonly controlPlaneTitle = computed(() => {
    switch (this.controlPlane()) {
      case 'visible':
        return this.store.showControlPlane()
          ? 'Hide etcd, the API server, the scheduler and the controller-manager.'
          : 'Show the control-plane static pods on the node that runs them.';
      case 'managed':
        return 'This cluster runs a managed control plane. Its components are not pods you can see — the provider runs them outside your API server, so there is nothing to draw.';
      case 'denied':
        return 'RBAC refused pods in kube-system, so the control plane cannot be read with this token.';
      default:
        return 'Still reading the control plane…';
    }
  });

  readonly deniedTitle = computed(
    () =>
      'These resource types were refused by RBAC. Everything else keeps working; ' +
      'the graph is showing what this token can actually see.',
  );

  toggleTheme(): void {
    const root = document.documentElement;
    const next = root.dataset['theme'] === 'light' ? 'dark' : 'light';
    root.dataset['theme'] = next;
    this.themeMode.set(next);
    /* The graph and the terminal both paint their own pixels and resolved the
       palette into literal colours when they were built, so neither notices a
       CSS variable change. Without this the graph stays dark on a white page,
       which is what light mode did until now. */
    this.themeChanged.emit();
  }
}
