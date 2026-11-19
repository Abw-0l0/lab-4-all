/**
 * The v1 TraceSource: traces requests the user made in the integrated terminal.
 *
 * The pty hands us the exact command line on submit and the exit code on
 * completion, so a trace is emitted twice under the same id — once optimistically
 * when the request starts (dns → vip → select → deliver:pending) and once when
 * the command exits with the deliver hop resolved. The client replaces by id.
 */

import { tokenize } from '../pty/allowlist.js';
import type { ClusterSnapshot } from '../k8s/snapshot.js';
import type { Trace } from '../protocol/types.js';
import { parseProbe, type ParsedProbe } from './command-parser.js';
import { completeTrace, resolveTrace } from './resolver.js';
import type { TraceSource } from './types.js';

/** Give up on a trace whose command never exits, so ids do not leak. */
const IN_FLIGHT_TTL_MS = 5 * 60_000;

interface InFlight {
  trace: Trace;
  probe: ParsedProbe;
  startedAt: number;
  output: string;
}

export interface PtyTraceSourceOptions {
  snapshot(): ClusterSnapshot;
  namespace: string;
}

export class PtyTraceSource implements TraceSource {
  readonly id = 'pty';

  private emit: ((trace: Trace) => void) | null = null;
  private readonly inFlight = new Map<string, InFlight>();
  private sequence = 0;
  private rotation = 0;

  constructor(private readonly options: PtyTraceSourceOptions) {}

  start(emit: (trace: Trace) => void): void {
    this.emit = emit;
  }

  stop(): void {
    this.emit = null;
    this.inFlight.clear();
  }

  /** Called by the pty session when a validated command line is submitted. */
  handleSubmit(line: string, argv?: readonly string[]): void {
    if (!this.emit) return;
    const probe = parseProbe(argv ?? tokenize(line));
    if (!probe) return;

    this.sweep();

    const resolved = resolveTrace(this.options.snapshot(), probe, {
      namespace: this.options.namespace,
      rotation: this.rotation++,
    });

    this.sequence += 1;
    const trace: Trace = {
      id: `trace-${this.sequence}`,
      command: line,
      hops: resolved.hops,
      complete: resolved.complete,
      ...(resolved.sourcePodUid ? { sourcePodUid: resolved.sourcePodUid } : {}),
    };

    if (!resolved.complete) {
      this.inFlight.set(line, { trace, probe, startedAt: Date.now(), output: '' });
    }
    this.emit(trace);
  }

  /** Terminal output while a traced command runs — used to scrape an HTTP status. */
  handleOutput(chunk: string): void {
    for (const entry of this.inFlight.values()) {
      // bounded so a chatty command cannot grow this without limit
      if (entry.output.length < 8192) entry.output += chunk;
    }
  }

  /** Called when a submitted command exits. */
  handleExit(line: string, exitCode: number): void {
    const entry = this.inFlight.get(line);
    if (!entry || !this.emit) return;
    this.inFlight.delete(line);

    const hops = completeTrace(entry.trace.hops, entry.probe.tool, exitCode, entry.output);
    this.emit({ ...entry.trace, hops, complete: true });
  }

  private sweep(): void {
    const cutoff = Date.now() - IN_FLIGHT_TTL_MS;
    for (const [key, entry] of this.inFlight) {
      if (entry.startedAt < cutoff) this.inFlight.delete(key);
    }
  }
}
