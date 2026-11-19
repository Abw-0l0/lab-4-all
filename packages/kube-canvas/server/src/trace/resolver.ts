/**
 * Turn a parsed probe into ordered hops, using nothing but the caches we already
 * hold. No packets are observed; the path is *derived* from the same Service,
 * EndpointSlice and Pod data the graph is built from, which is exactly why a
 * trace can never disagree with the picture on screen.
 */

import type { V1EndpointSlice } from '@kubernetes/client-node';

import type { ClusterSnapshot } from '../k8s/snapshot.js';
import type { Hop, TraceOutcome } from '../protocol/types.js';
import { parseTarget, splitClusterDns, type ParsedProbe } from './command-parser.js';

export const CLUSTER_DOMAIN = 'svc.cluster.local';

/**
 * A ClusterIP is not a machine. kube-proxy programs DNAT rules for the ports
 * the Service declares, and those rules are TCP/UDP only — nothing answers an
 * ICMP echo at that address. This is the single most common "the cluster is
 * broken" false alarm, so it gets a first-class hop rather than a silent gap.
 */
export const ICMP_BLOCKED_REASON =
  'ClusterIP is a virtual IP; kube-proxy rules cover TCP/UDP only';

export interface ResolvedTrace {
  hops: Hop[];
  sourcePodUid?: string;
  serviceUid?: string;
  /** The pod we predicted the request would land on, if any. */
  targetPodUid?: string;
  complete: boolean;
}

export interface ResolveOptions {
  /** Namespace the terminal is pointed at, used when the target omits one. */
  namespace: string;
  /** Rotates endpoint choice so repeated traces do not always pick the same pod. */
  rotation?: number;
}

function endpointsForService(
  slices: readonly V1EndpointSlice[],
  serviceName: string,
): { podUid: string; ready: boolean }[] {
  const out: { podUid: string; ready: boolean }[] = [];
  for (const slice of slices) {
    if (slice.metadata?.labels?.['kubernetes.io/service-name'] !== serviceName) continue;
    for (const endpoint of slice.endpoints ?? []) {
      const target = endpoint.targetRef;
      if (target?.kind !== 'Pod' || !target.uid) continue;
      out.push({ podUid: target.uid, ready: endpoint.conditions?.ready ?? true });
    }
  }
  return out;
}

export function resolveTrace(
  snapshot: ClusterSnapshot,
  probe: ParsedProbe,
  options: ResolveOptions,
): ResolvedTrace {
  const hops: Hop[] = [];
  const namespace = probe.namespace ?? options.namespace;
  const target = parseTarget(probe.target);

  const sourcePod = probe.podName
    ? snapshot.pods.find(
        (p) => p.metadata?.name === probe.podName && p.metadata?.namespace === namespace,
      )
    : undefined;
  const sourcePodUid = sourcePod?.metadata?.uid;

  /* --- 1. dns ------------------------------------------------------------ */

  const service = target.isIP
    ? snapshot.services.find((s) => s.spec?.clusterIP === target.host)
    : (() => {
        const split = splitClusterDns(target.host, namespace);
        if (!split) return undefined;
        return snapshot.services.find(
          (s) => s.metadata?.name === split.service && s.metadata.namespace === split.namespace,
        );
      })();

  const serviceName = service?.metadata?.name;
  const serviceNamespace = service?.metadata?.namespace ?? namespace;
  const clusterIP =
    service?.spec?.clusterIP && service.spec.clusterIP !== 'None'
      ? service.spec.clusterIP
      : undefined;

  const fqdn = serviceName
    ? `${serviceName}.${serviceNamespace}.${CLUSTER_DOMAIN}`
    : target.host;

  const dnsHop: Hop = {
    kind: 'dns',
    query: target.host,
    fqdn,
    resolved: Boolean(service),
  };
  if (clusterIP) dnsHop.clusterIP = clusterIP;
  if (service?.metadata?.uid) dnsHop.serviceUid = service.metadata.uid;
  hops.push(dnsHop);

  /* A name we cannot resolve stops here — inventing later hops would be a lie. */
  if (!service || !service.metadata?.uid) {
    return { hops, complete: true, ...(sourcePodUid ? { sourcePodUid } : {}) };
  }
  const serviceUid = service.metadata.uid;

  /* --- 2. vip ------------------------------------------------------------ */

  if (clusterIP) {
    hops.push({ kind: 'vip', ip: clusterIP, virtual: true, serviceUid });
  }

  /* ICMP never gets past the virtual IP. */
  if (probe.tool === 'ping') {
    hops.push({ kind: 'blocked', reason: ICMP_BLOCKED_REASON });
    return { hops, complete: true, serviceUid, ...(sourcePodUid ? { sourcePodUid } : {}) };
  }

  /* --- 3. select --------------------------------------------------------- */

  const endpoints = endpointsForService(snapshot.endpointSlices, serviceName ?? '');
  const ready = endpoints.filter((e) => e.ready);

  if (ready.length === 0) {
    hops.push({
      kind: 'blocked',
      reason:
        endpoints.length === 0
          ? 'the Service has no endpoints — nothing matches its selector'
          : 'every endpoint is not ready, so kube-proxy has no backend to pick',
    });
    return { hops, complete: true, serviceUid, ...(sourcePodUid ? { sourcePodUid } : {}) };
  }

  const index = ((options.rotation ?? 0) % ready.length + ready.length) % ready.length;
  const chosen = ready[index];
  if (!chosen) {
    return { hops, complete: true, serviceUid, ...(sourcePodUid ? { sourcePodUid } : {}) };
  }

  hops.push({
    kind: 'select',
    podUid: chosen.podUid,
    candidates: ready.length,
    endpointCount: endpoints.length,
  });

  /* --- 4. deliver -------------------------------------------------------- */

  hops.push({ kind: 'deliver', podUid: chosen.podUid, outcome: 'pending' });

  return {
    hops,
    complete: false,
    serviceUid,
    targetPodUid: chosen.podUid,
    ...(sourcePodUid ? { sourcePodUid } : {}),
  };
}

/**
 * Map a probe's exit code to an outcome. curl's exit codes are specific enough
 * to distinguish "DNS failed" from "connection refused" from "timed out", which
 * are three very different stories about the same graph.
 */
export function outcomeFor(tool: string, exitCode: number): TraceOutcome {
  if (exitCode === 0) return 'ok';
  if (tool === 'curl' || tool === 'wget') {
    switch (exitCode) {
      case 6:
        return 'dns-failure';
      case 7:
        return 'refused';
      case 28:
        return 'timeout';
      default:
        return 'error';
    }
  }
  return 'error';
}

/** Scrape an HTTP status line out of curl -i / -v output, when there is one. */
export function scrapeHttpStatus(output: string): number | undefined {
  const match = /HTTP\/[\d.]+\s+(\d{3})/.exec(output);
  if (!match?.[1]) return undefined;
  const status = Number(match[1]);
  return Number.isInteger(status) ? status : undefined;
}

/** Fill in the deliver hop once the command has exited. */
export function completeTrace(
  hops: readonly Hop[],
  tool: string,
  exitCode: number,
  output: string,
): Hop[] {
  const outcome = outcomeFor(tool, exitCode);
  const status = scrapeHttpStatus(output);

  return hops.map((hop) => {
    if (hop.kind !== 'deliver') return hop;
    const next: Hop = { kind: 'deliver', podUid: hop.podUid, outcome, exitCode };
    if (status !== undefined) next.status = status;
    return next;
  });
}
