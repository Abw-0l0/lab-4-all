#!/usr/bin/env node
/**
 * The server, wired to a scripted cluster instead of a real one.
 *
 *   node dist/dev/fixture-server.js --port 4400
 *
 * Used by the Playwright run. Exposes two extra routes the test drives:
 *
 *   POST /__fixture/delete-pod   { name }   remove a pod, as a delete event would
 *   POST /__fixture/replace-pod  { name }   the ReplicaSet creating a replacement
 *
 * These exist only in this entry point, never in the real CLI.
 */

import { parseArgs } from 'node:util';

import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { V1Pod } from '@kubernetes/client-node';

import { GraphBus } from '../bus.js';
import { defaultPublicDir } from '../server.js';
import { handleConnection } from '../ws/handler.js';
import { FixtureManager } from './fixture-source.js';
import { loadPty, ptyUnavailableReason } from '../pty/load.js';
import type { InformerManager } from '../k8s/informers.js';
import type { ClusterSnapshot } from '../k8s/snapshot.js';

const NS = 'default';

const node = (name: string, uid: string) => ({
  metadata: { name, uid, labels: { 'node-role.kubernetes.io/worker': '' } },
  status: {
    conditions: [{ type: 'Ready', status: 'True' }],
    addresses: [{ type: 'InternalIP', address: '10.0.0.1' }],
    capacity: { cpu: '4', memory: '16Gi', pods: '110' },
    allocatable: { cpu: '4', memory: '16Gi', pods: '110' },
  },
});

export function makePod(name: string, uid: string, nodeName: string): V1Pod {
  return {
    metadata: {
      name,
      uid,
      namespace: NS,
      labels: { app: 'web', 'pod-template-hash': '7d9b' },
      ownerReferences: [
        { apiVersion: 'apps/v1', kind: 'ReplicaSet', name: 'web-7d9b', uid: 'uid-rs', controller: true },
      ],
    },
    spec: { nodeName, containers: [{ name: 'web', image: 'nginx:alpine' }] },
    status: {
      phase: 'Running',
      conditions: [{ type: 'Ready', status: 'True' }],
      containerStatuses: [
        { name: 'web', ready: true, restartCount: 0, image: 'nginx:alpine', imageID: '', started: true, state: {} },
      ],
      podIP: '10.244.1.5',
      hostIP: '10.0.0.1',
    },
  };
}

function initialSnapshot(): ClusterSnapshot {
  return {
    nodes: [node('node-a', 'uid-node-a'), node('node-b', 'uid-node-b')],
    pods: [
      makePod('web-7d9b-aaaa', 'uid-pod-a', 'node-a'),
      makePod('web-7d9b-bbbb', 'uid-pod-b', 'node-b'),
    ],
    replicaSets: [
      {
        metadata: {
          name: 'web-7d9b',
          uid: 'uid-rs',
          namespace: NS,
          ownerReferences: [
            { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web', uid: 'uid-dep', controller: true },
          ],
        },
        spec: { replicas: 2, selector: { matchLabels: { app: 'web' } }, template: { spec: { containers: [{ name: 'web', image: 'nginx:alpine' }] } } },
        status: { replicas: 2, readyReplicas: 2 },
      },
    ],
    deployments: [
      {
        metadata: { name: 'web', uid: 'uid-dep', namespace: NS },
        spec: { replicas: 2, selector: { matchLabels: { app: 'web' } }, template: { spec: { containers: [{ name: 'web', image: 'nginx:alpine' }] } } },
        status: { replicas: 2, readyReplicas: 2 },
      },
    ],
    daemonSets: [],
    statefulSets: [],
    replicationControllers: [],
    jobs: [],
    cronJobs: [],
    autoscalers: [],
    controlPlane: [],
    services: [
      {
        metadata: { name: 'web', uid: 'uid-svc', namespace: NS },
        spec: { type: 'ClusterIP', clusterIP: '10.96.0.20', selector: { app: 'web' }, ports: [{ port: 80, protocol: 'TCP' }] },
      },
    ],
    endpointSlices: [
      {
        metadata: { name: 'web-x', uid: 'uid-slice', namespace: NS, labels: { 'kubernetes.io/service-name': 'web' } },
        addressType: 'IPv4',
        endpoints: [
          { addresses: ['10.244.1.5'], conditions: { ready: true }, targetRef: { kind: 'Pod', name: 'web-7d9b-aaaa', uid: 'uid-pod-a' } },
          { addresses: ['10.244.2.5'], conditions: { ready: true }, targetRef: { kind: 'Pod', name: 'web-7d9b-bbbb', uid: 'uid-pod-b' } },
        ],
      },
    ],
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { port: { type: 'string' } } });
  const port = Number(values.port ?? 4400);

  const fixturePty = await loadPty();
  const fixturePtyReason = ptyUnavailableReason();

  const manager = new FixtureManager(initialSnapshot());
  /* The bus only needs snapshot()/capabilities(); the fixture provides both. */
  const bus = new GraphBus(manager as unknown as InformerManager, { windowMs: 30, maxWaitMs: 120 });
  manager.onChange(() => bus.markDirty());
  await manager.start();
  bus.prime();
  bus.setStatus(true, 'ok');

  const app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);

  app.get('/ws', { websocket: true }, (socket) => {
    handleConnection(socket, {
      bus,
      manager: manager as unknown as InformerManager,
      namespace: NS,
      cwd: process.cwd(),
      restricted: false,
      pty: fixturePty,
      ptyReason: fixturePtyReason,
    });
  });

  app.get('/api/health', async () => ({ ok: true, fixture: true }));

  app.post<{ Body: { name?: string } }>('/__fixture/delete-pod', async (request) => {
    const name = request.body?.name ?? 'web-7d9b-aaaa';
    manager.removePod(name);
    return { deleted: name };
  });

  app.post<{ Body: { name?: string; node?: string } }>('/__fixture/replace-pod', async (request) => {
    const name = request.body?.name ?? 'web-7d9b-cccc';
    const onNode = request.body?.node ?? 'node-a';
    manager.addPod(makePod(name, `uid-${name}`, onNode));
    return { created: name };
  });

  const publicDir = defaultPublicDir();
  await app.register(fastifyStatic, { root: publicDir, prefix: '/' });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api') || request.url.startsWith('/ws') || request.url.startsWith('/__fixture')) {
      return reply.code(404).send({ error: 'not found' });
    }
    return reply.sendFile('index.html');
  });

  await app.listen({ port, host: '127.0.0.1' });
  process.stdout.write(`fixture server on http://127.0.0.1:${port}\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(`${String(err instanceof Error ? err.stack : err)}\n`);
  process.exit(1);
});
