/**
 * One socket per browser tab, carrying three channels multiplexed by the message
 * `type`: graph (snapshot/delta), terminal, and traces.
 *
 * Each connection gets its own pty and its own trace source — two tabs are two
 * terminals — but they share the one graph bus, because the cluster is the same
 * cluster and rebuilding it per tab would be waste.
 */

import type { WebSocket } from 'ws';

import type { GraphBus } from '../bus.js';
import type { InformerManager } from '../k8s/informers.js';
import type { PtyModule } from '../pty/load.js';
import { PtySession } from '../pty/session.js';
import { PtyTraceSource } from '../trace/pty-source.js';
import type {
  Capabilities,
  ClientMessage,
  ClusterCapabilities,
  ServerMessage,
  TerminalCapability,
} from '../protocol/types.js';

export interface ConnectionOptions {
  bus: GraphBus;
  manager: InformerManager;
  namespace: string;
  cwd: string;
  restricted: boolean;
  allowlist?: readonly string[];
  /**
   * Resolved once at startup by loadPty(). Null means the native module could
   * not be loaded, in which case this connection simply has no terminal — the
   * graph, drawer, editor and traces are unaffected.
   */
  pty: PtyModule | null;
  ptyReason?: string | null;
}

/** The cluster's capabilities plus this process's — the terminal is ours, not the cluster's. */
function compose(cluster: ClusterCapabilities, terminal: TerminalCapability): Capabilities {
  return { ...cluster, terminal };
}

export function handleConnection(socket: WebSocket, options: ConnectionOptions): void {
  const { bus, manager, namespace } = options;
  let closed = false;

  const send = (message: ServerMessage): void => {
    if (closed || socket.readyState !== socket.OPEN) return;
    socket.send(JSON.stringify(message));
  };

  /* --- traces ------------------------------------------------------------ */

  const traces = new PtyTraceSource({
    snapshot: () => manager.snapshot(),
    namespace,
  });
  traces.start((trace) => send({ type: 'trace', trace }));

  /* --- terminal ---------------------------------------------------------- */

  const terminal: TerminalCapability = options.pty
    ? { available: true }
    : {
        available: false,
        ...(options.ptyReason ? { reason: options.ptyReason } : {}),
      };

  const pty = options.pty
    ? new PtySession(
        options.pty,
        {
          cwd: options.cwd,
          cols: 80,
          rows: 24,
          restricted: options.restricted,
          ...(options.allowlist ? { allowlist: options.allowlist } : {}),
        },
        {
          onData: (data) => {
            traces.handleOutput(data);
            send({ type: 'term', data });
          },
          onExit: (code) => send({ type: 'term-exit', code }),
          onSubmit: (line, argv) => traces.handleSubmit(line, argv),
          onCommandExit: (line, exitCode) => traces.handleExit(line, exitCode),
        },
      )
    : null;

  /* --- graph ------------------------------------------------------------- */

  send({
    type: 'snapshot',
    graph: bus.currentGraph(),
    capabilities: compose(bus.capabilities(), terminal),
  });
  const status = bus.currentStatus();
  send({
    type: 'status',
    connected: status.connected,
    reason: status.reason,
    ...(status.detail ? { detail: status.detail } : {}),
  });

  const unsubscribeFrames = bus.onFrame((frame) => send({ type: 'delta', ops: frame.ops }));
  const unsubscribeStatus = bus.onStatus((state) =>
    send({
      type: 'status',
      connected: state.connected,
      reason: state.reason,
      ...(state.detail ? { detail: state.detail } : {}),
    }),
  );
  const unsubscribeCapabilities = bus.onCapabilities((capabilities) =>
    send({ type: 'capabilities', capabilities: compose(capabilities, terminal) }),
  );

  /* --- inbound ----------------------------------------------------------- */

  socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
    let message: ClientMessage;
    try {
      message = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      send({ type: 'error', scope: 'protocol', message: 'malformed message' });
      return;
    }

    switch (message.type) {
      case 'term':
        pty?.input(message.data);
        break;
      case 'term-resize':
        pty?.resize(message.cols, message.rows);
        break;
      case 'ping':
        break;
      default:
        break;
    }
  });

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    unsubscribeFrames();
    unsubscribeStatus();
    unsubscribeCapabilities();
    traces.stop();
    pty?.dispose();
  };

  socket.on('close', cleanup);
  socket.on('error', cleanup);
}
