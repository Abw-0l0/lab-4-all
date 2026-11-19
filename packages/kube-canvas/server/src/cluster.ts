/**
 * Assembles the watch: client → informers → bus.
 *
 * Everything above this line is pure and testable; everything below it talks to
 * a cluster. Keeping the seam here is what lets the Playwright run swap in a
 * fixture source without the rest of the server noticing.
 */

import { GraphBus, type GraphBusOptions } from './bus.js';
import { ClientError, createClient, type ClientOptions, type K8sClient } from './k8s/client.js';
import { InformerManager } from './k8s/informers.js';
import type { Graph } from './protocol/types.js';

export interface ClusterWatch {
  client: K8sClient;
  manager: InformerManager;
  bus: GraphBus;
  /** Kubernetes server version, when the probe succeeded. */
  version: string | null;
  start(): Promise<Graph>;
  stop(): Promise<void>;
}

export interface WatchOptions extends ClientOptions {
  bus?: GraphBusOptions;
}

export function createWatch(options: WatchOptions = {}): ClusterWatch {
  const client = createClient(options);

  let bus!: GraphBus;
  const manager = new InformerManager(client, {
    onChange: () => bus.markDirty(),
    onCapabilities: () => bus.emitCapabilities(),
    onStatus: (connected, reason, detail) => bus.setStatus(connected, reason, detail),
  });
  bus = new GraphBus(manager, options.bus ?? {});

  let version: string | null = null;
  let probeTimer: NodeJS.Timeout | null = null;
  let stopped = false;

  /**
   * Reachability is answered by actually asking the API server, on a timer —
   * not inferred from informer lifecycle. An informer that cannot reach the
   * cluster still resolves its `start()`, and a graph that is empty because
   * nothing is deployed looks identical to one that is empty because we cannot
   * see anything. Only a probe tells those two apart.
   */
  async function probeOnce(): Promise<void> {
    try {
      version = await client.probe();
      bus.setStatus(true, 'ok');
    } catch (err) {
      version = null;
      const reason =
        err instanceof ClientError ? err.reason : 'unreachable';
      bus.setStatus(false, reason, err instanceof Error ? err.message : String(err));
    }
  }

  function scheduleProbe(): void {
    if (stopped) return;
    /* Poll harder while we are in the dark than when everything is fine. */
    const delay = bus.currentStatus().connected ? 30_000 : 5_000;
    probeTimer = setTimeout(() => {
      probeTimer = null;
      void probeOnce().finally(scheduleProbe);
    }, delay);
  }

  return {
    client,
    manager,
    bus,
    get version() {
      return version;
    },
    async start() {
      /* Probe first so an unreachable cluster is one clear message rather than
         eight informer failures racing each other. */
      await probeOnce();
      scheduleProbe();
      await manager.start();
      return bus.prime();
    },
    async stop() {
      stopped = true;
      if (probeTimer) clearTimeout(probeTimer);
      probeTimer = null;
      await manager.stop();
      bus.dispose();
    },
  };
}
