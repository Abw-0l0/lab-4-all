/**
 * The extension point for traffic observation.
 *
 * v1 ships exactly one implementation: `PtyTraceSource`, which traces requests
 * the user *initiated* in the integrated terminal. It cannot see traffic it did
 * not cause — that needs eBPF, and honestly labelling the difference matters
 * more than the feature does.
 *
 * A Hubble or Cilium adapter is a second `TraceSource`. Because the frontend
 * only ever sees `Trace` messages, adding one requires no frontend change at
 * all — which is the point of putting the seam here rather than in the UI.
 */

import type { Trace } from '../protocol/types.js';

export interface TraceSource {
  readonly id: string;
  start(emit: (trace: Trace) => void): void | Promise<void>;
  stop(): void;
}
