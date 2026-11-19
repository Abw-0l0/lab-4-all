import { ChangeDetectionStrategy, Component } from '@angular/core';

/** The key to the visual language. Section 04. */
@Component({
  selector: 'kc-legend',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      <span class="section-label">Legend</span>

      <span class="item" title="An ownerReference. Delete the owner and this goes with it.">
        <i class="line owns"></i> owns
      </span>
      <span class="item" title="A label selector happens to match. Delete the Service and not one pod dies.">
        <i class="line selects"></i> selects
      </span>
      <span class="item" title="The selector matches, but no EndpointSlice lists the pod as ready, so no traffic reaches it.">
        <i class="line broken"></i>
        <i class="break">✕</i>
        selects, not ready
      </span>
      <span class="item" title="An autoscaler's scaleTargetRef — a name, not an ownerReference. It owns nothing.">
        <i class="line scales"></i> scales
      </span>

      <span class="rule"></span>

      @for (phase of phases; track phase.key) {
        <span class="item" [title]="phase.note">
          <i class="swatch" [class]="'ph-' + phase.key">{{ phase.glyph }}</i>
          {{ phase.label }}
        </span>
      }

      <span class="rule"></span>

      <span class="item" title="Static pods on the node that runs them: etcd, the API server, the scheduler, the controller-manager.">
        <i class="swatch cp">⎈</i> control plane
      </span>

      <span class="grow"></span>
      <span class="item ghost">↻n = restarts</span>
    </div>
  `,
  styles: [
    `
      :host { display: block; }
      .legend {
        height: 46px; display: flex; align-items: center; gap: 16px; padding: 0 16px;
        background: var(--surface-panel); border-top: 1px solid var(--line);
        white-space: nowrap; overflow: hidden;
      }
      .legend > * { flex: none; }
      .section-label { font-family: var(--sans); font-size: var(--type-1); letter-spacing: .14em; text-transform: uppercase; color: var(--text-ghost); }
      .item { display: flex; align-items: center; gap: 8px; font-family: var(--sans); font-size: var(--type-2); line-height: var(--lh-2); color: var(--text-dim); }
      .item.ghost { color: var(--text-ghost); }
      .line { width: 26px; flex: none; }
      .line.owns { border-top: 1.5px solid var(--edge-owns); }
      .line.selects { border-top: 1.5px dashed var(--edge-selects); }
      .line.broken { border-top: 2px dashed var(--edge-broken); }
      .line.scales { border-top: 1.5px dotted var(--ctrl-ds-fg); }
      .break {
        width: 14px; height: 14px; border-radius: 50%; flex: none; font-style: normal;
        border: 1px solid var(--edge-broken); color: var(--edge-broken);
        font-size: var(--type-1); line-height: 12px; text-align: center;
      }
      .swatch {
        width: 16px; height: 16px; border-radius: 4px; flex: none; font-style: normal;
        text-align: center; font-size: var(--type-1); line-height: 13px; box-sizing: border-box;
      }
      .rule { width: 1px; height: 20px; background: var(--line); }
      .grow { flex: 1 1 auto; min-width: 0; }

      .cp { border: 1.5px dotted var(--ctrl-ds-fg); color: var(--ctrl-ds-fg); background: var(--surface-raised); }
      .ph-Running { background: var(--run-bg); border: 1.5px solid var(--run-bc); color: var(--state-running); }
      .ph-NotReady { background: var(--deg-bg); border: 1.5px dashed var(--deg-bc); color: var(--state-degraded); }
      .ph-Pending { background: var(--idle-bg); border: 1.5px dotted var(--idle-bc); color: var(--state-idle); }
      .ph-Succeeded { background: var(--done-bg); border: 1.5px solid var(--done-bc); color: var(--state-done); }
      .ph-Failed { background: var(--fail-bg); border: 2px solid var(--fail-bc); color: var(--state-failed); }
      .ph-Terminating { background: var(--term-bg); border: 1.5px dashed var(--term-bc); color: var(--state-terminating); }

      @media (max-width: 1200px) { .item:nth-of-type(n + 9) { display: none; } }
    `,
  ],
})
export class LegendComponent {
  protected readonly phases = [
    { key: 'Running', glyph: '●', label: 'Running', note: 'Filled dot, solid border — the only solid border in the pod set.' },
    { key: 'NotReady', glyph: '◐', label: 'not ready', note: 'The container is up but the readiness probe is failing, so the Service edge breaks at the same moment.' },
    { key: 'Pending', glyph: '○', label: 'Pending', note: 'No scheduling decision yet — it waits outside every node.' },
    { key: 'Succeeded', glyph: '✓', label: 'Succeeded', note: 'Finished and exited cleanly.' },
    { key: 'Failed', glyph: '✕', label: 'Failed', note: 'The only 2px stroke in the pod set, so failure has weight at any zoom.' },
    { key: 'Terminating', glyph: '◌', label: 'Terminating', note: 'deletionTimestamp is set; it leaves the endpoints list immediately.' },
  ] as const;
}
