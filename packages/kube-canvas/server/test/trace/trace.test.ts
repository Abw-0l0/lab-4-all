import { describe, expect, it } from 'vitest';

import { parseProbe, parseTarget, splitClusterDns } from '../../src/trace/command-parser.js';
import {
  completeTrace,
  ICMP_BLOCKED_REASON,
  outcomeFor,
  resolveTrace,
  scrapeHttpStatus,
} from '../../src/trace/resolver.js';
import { tokenize } from '../../src/pty/allowlist.js';
import type { Hop } from '../../src/protocol/types.js';
import { endpointSlice, pod, service, snapshot } from '../fixtures/synthetic.js';

const parse = (line: string) => parseProbe(tokenize(line));

/* ------------------------------------------------------------------ parsing */

describe('parseProbe', () => {
  it('reads a kubectl exec curl', () => {
    expect(parse('kubectl exec web-1 -- curl http://api')).toEqual({
      via: 'exec',
      podName: 'web-1',
      tool: 'curl',
      target: 'http://api',
    });
  });

  it('skips flags to find the pod and the target', () => {
    expect(parse('kubectl exec -it web-1 -n demo -c app -- curl -s -o /dev/null http://api:8080/health')).toEqual({
      via: 'exec',
      podName: 'web-1',
      namespace: 'demo',
      container: 'app',
      tool: 'curl',
      target: 'http://api:8080/health',
    });
  });

  it('reads a kubectl run probe', () => {
    const parsed = parse('kubectl run --rm -it probe --image=curlimages/curl -- curl http://web');
    expect(parsed?.via).toBe('run');
    expect(parsed?.tool).toBe('curl');
    expect(parsed?.target).toBe('http://web');
  });

  it('reads ping', () => {
    expect(parse('kubectl exec web-1 -- ping 10.96.0.10')?.tool).toBe('ping');
  });

  it('does not mistake a curl flag value for the target', () => {
    expect(parse('kubectl exec web-1 -- curl -H "X-A: b" -X POST http://api')?.target).toBe(
      'http://api',
    );
  });

  it('ignores commands it does not understand rather than guessing', () => {
    expect(parse('kubectl get pods')).toBeNull();
    expect(parse('kubectl exec web-1 -- sh')).toBeNull();
    expect(parse('kubectl exec web-1 curl http://api')).toBeNull(); // no --
    expect(parse('helm list')).toBeNull();
  });
});

describe('parseTarget', () => {
  it('pulls the host out of a URL', () => {
    expect(parseTarget('http://api:8080/v1/health')).toEqual({
      host: 'api',
      port: 8080,
      scheme: 'http',
      isIP: false,
    });
  });

  it('handles a bare host', () => {
    expect(parseTarget('api')).toEqual({ host: 'api', isIP: false });
  });

  it('recognises an IP', () => {
    expect(parseTarget('10.96.0.10').isIP).toBe(true);
  });
});

describe('splitClusterDns', () => {
  it('accepts every cluster DNS form', () => {
    expect(splitClusterDns('web', 'default')).toEqual({ service: 'web', namespace: 'default' });
    expect(splitClusterDns('web.demo', 'default')).toEqual({ service: 'web', namespace: 'demo' });
    expect(splitClusterDns('web.demo.svc', 'default')).toEqual({ service: 'web', namespace: 'demo' });
    expect(splitClusterDns('web.demo.svc.cluster.local', 'default')).toEqual({
      service: 'web',
      namespace: 'demo',
    });
  });
});

/* ---------------------------------------------------------------- resolving */

const cluster = snapshot({
  services: [service({ name: 'api', uid: 'uid-svc', selector: { app: 'api' }, clusterIP: '10.96.0.10' })],
  pods: [
    pod({ name: 'api-1', uid: 'uid-p1', labels: { app: 'api' }, nodeName: 'n1' }),
    pod({ name: 'api-2', uid: 'uid-p2', labels: { app: 'api' }, nodeName: 'n1' }),
    pod({ name: 'web-1', uid: 'uid-web', labels: { app: 'web' }, nodeName: 'n1' }),
  ],
  endpointSlices: [
    endpointSlice({
      name: 'api-x',
      uid: 'uid-slice',
      serviceName: 'api',
      endpoints: [
        { podUid: 'uid-p1', podName: 'api-1', ready: true },
        { podUid: 'uid-p2', podName: 'api-2', ready: true },
      ],
    }),
  ],
});

function kinds(hops: readonly Hop[]): string[] {
  return hops.map((h) => h.kind);
}

describe('resolveTrace', () => {
  it('emits dns → vip → select → deliver, in that order', () => {
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const result = resolveTrace(cluster, probe, { namespace: 'default' });

    expect(kinds(result.hops)).toEqual(['dns', 'vip', 'select', 'deliver']);
    expect(result.sourcePodUid).toBe('uid-web');
    expect(result.serviceUid).toBe('uid-svc');
    expect(result.complete).toBe(false);
  });

  it('resolves the name to an FQDN and the Service ClusterIP', () => {
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const [dns, vip] = resolveTrace(cluster, probe, { namespace: 'default' }).hops;

    if (dns?.kind !== 'dns') throw new Error('expected a dns hop');
    expect(dns.fqdn).toBe('api.default.svc.cluster.local');
    expect(dns.clusterIP).toBe('10.96.0.10');
    expect(dns.resolved).toBe(true);

    if (vip?.kind !== 'vip') throw new Error('expected a vip hop');
    expect(vip.virtual).toBe(true);
    expect(vip.ip).toBe('10.96.0.10');
  });

  it('picks a ready endpoint and reports how many it chose between', () => {
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const select = resolveTrace(cluster, probe, { namespace: 'default' }).hops[2];
    if (select?.kind !== 'select') throw new Error('expected a select hop');
    expect(select.candidates).toBe(2);
    expect(['uid-p1', 'uid-p2']).toContain(select.podUid);
  });

  it('rotates the chosen endpoint across repeated traces', () => {
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const first = resolveTrace(cluster, probe, { namespace: 'default', rotation: 0 }).targetPodUid;
    const second = resolveTrace(cluster, probe, { namespace: 'default', rotation: 1 }).targetPodUid;
    expect(first).not.toBe(second);
  });

  it('blocks ICMP at the virtual IP with the reason spelled out', () => {
    const probe = parse('kubectl exec web-1 -- ping 10.96.0.10');
    if (!probe) throw new Error('expected a probe');
    const result = resolveTrace(cluster, probe, { namespace: 'default' });

    expect(kinds(result.hops)).toEqual(['dns', 'vip', 'blocked']);
    const blocked = result.hops[2];
    if (blocked?.kind !== 'blocked') throw new Error('expected a blocked hop');
    expect(blocked.reason).toBe(ICMP_BLOCKED_REASON);
    expect(result.complete).toBe(true);
  });

  it('resolves an IP target back to its Service', () => {
    const probe = parse('kubectl exec web-1 -- curl http://10.96.0.10');
    if (!probe) throw new Error('expected a probe');
    const result = resolveTrace(cluster, probe, { namespace: 'default' });
    expect(result.serviceUid).toBe('uid-svc');
  });

  it('stops at dns when the name resolves to nothing', () => {
    const probe = parse('kubectl exec web-1 -- curl http://nope');
    if (!probe) throw new Error('expected a probe');
    const result = resolveTrace(cluster, probe, { namespace: 'default' });
    expect(kinds(result.hops)).toEqual(['dns']);
    const dns = result.hops[0];
    if (dns?.kind !== 'dns') throw new Error('expected a dns hop');
    expect(dns.resolved).toBe(false);
    expect(result.complete).toBe(true);
  });

  it('explains an empty endpoint list instead of inventing a delivery', () => {
    const empty = snapshot({
      services: [service({ name: 'api', uid: 'uid-svc', selector: { app: 'api' }, clusterIP: '10.96.0.10' })],
    });
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const result = resolveTrace(empty, probe, { namespace: 'default' });
    expect(kinds(result.hops)).toEqual(['dns', 'vip', 'blocked']);
    const blocked = result.hops[2];
    if (blocked?.kind !== 'blocked') throw new Error('expected a blocked hop');
    expect(blocked.reason).toMatch(/no endpoints/);
  });

  it('says so when every endpoint is unready', () => {
    const unready = snapshot({
      ...cluster,
      endpointSlices: [
        endpointSlice({
          name: 'api-x',
          uid: 'uid-slice',
          serviceName: 'api',
          endpoints: [{ podUid: 'uid-p1', podName: 'api-1', ready: false }],
        }),
      ],
    });
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const blocked = resolveTrace(unready, probe, { namespace: 'default' }).hops[2];
    if (blocked?.kind !== 'blocked') throw new Error('expected a blocked hop');
    expect(blocked.reason).toMatch(/not ready/);
  });
});

/* -------------------------------------------------------------- completion */

describe('completing a trace', () => {
  it('maps curl exit codes to distinguishable outcomes', () => {
    expect(outcomeFor('curl', 0)).toBe('ok');
    expect(outcomeFor('curl', 6)).toBe('dns-failure');
    expect(outcomeFor('curl', 7)).toBe('refused');
    expect(outcomeFor('curl', 28)).toBe('timeout');
    expect(outcomeFor('curl', 99)).toBe('error');
  });

  it('scrapes an HTTP status line when curl printed one', () => {
    expect(scrapeHttpStatus('HTTP/1.1 503 Service Unavailable\r\n')).toBe(503);
    expect(scrapeHttpStatus('no headers here')).toBeUndefined();
  });

  it('fills in the deliver hop and leaves every other hop untouched', () => {
    const probe = parse('kubectl exec web-1 -- curl -i http://api');
    if (!probe) throw new Error('expected a probe');
    const { hops } = resolveTrace(cluster, probe, { namespace: 'default' });

    const completed = completeTrace(hops, 'curl', 0, 'HTTP/1.1 200 OK');
    expect(kinds(completed)).toEqual(kinds(hops));
    expect(completed.slice(0, 3)).toEqual(hops.slice(0, 3));

    const deliver = completed[3];
    if (deliver?.kind !== 'deliver') throw new Error('expected a deliver hop');
    expect(deliver.outcome).toBe('ok');
    expect(deliver.status).toBe(200);
    expect(deliver.exitCode).toBe(0);
  });

  it('records a refused connection as refused, not as a generic error', () => {
    const probe = parse('kubectl exec web-1 -- curl http://api');
    if (!probe) throw new Error('expected a probe');
    const { hops } = resolveTrace(cluster, probe, { namespace: 'default' });
    const deliver = completeTrace(hops, 'curl', 7, '')[3];
    if (deliver?.kind !== 'deliver') throw new Error('expected a deliver hop');
    expect(deliver.outcome).toBe('refused');
  });
});
