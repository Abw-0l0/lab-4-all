/**
 * The Fastify instance: one health route, one WebSocket for everything live,
 * and the built Angular app served from the same origin so there is no CORS
 * surface and no second port to explain.
 */

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';

import type { ClusterWatch } from './cluster.js';
import { loadPty, ptyBinding, ptyUnavailableReason } from './pty/load.js';
import { handleConnection } from './ws/handler.js';

export interface ServerOptions {
  watch: ClusterWatch;
  /** Working directory for the terminal, so `kubectl apply -f pod.yaml` resolves. */
  cwd: string;
  restricted: boolean;
  context?: string | undefined;
  kubeconfig?: string | undefined;
  /** Overridden in tests; defaults to the bundled Angular build. */
  publicDir?: string;
  logger?: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));

export function defaultPublicDir(): string {
  return resolve(here, 'public');
}

export async function createServer(options: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });
  const { watch } = options;

  /* Probe the native terminal module once, here, rather than per connection:
     the answer cannot change while the process runs, and every socket needs it
     to report capabilities honestly. */
  const pty = await loadPty();
  const ptyReason = ptyUnavailableReason();

  await app.register(fastifyWebsocket);

  /* --- health + meta ------------------------------------------------------ */

  app.get('/api/health', async () => ({
    ok: true,
    context: watch.client.context,
    namespace: watch.client.namespace,
    server: watch.client.server,
    version: watch.version,
    capabilities: {
      ...watch.bus.capabilities(),
      terminal: pty
        ? { available: true, binding: ptyBinding() ?? undefined }
        : { available: false, reason: ptyReason },
    },
    connection: watch.bus.currentStatus(),
  }));

  /* --- live --------------------------------------------------------------- */

  app.get('/ws', { websocket: true }, (socket) => {
    handleConnection(socket, {
      bus: watch.bus,
      manager: watch.manager,
      namespace: watch.client.namespace,
      cwd: options.cwd,
      restricted: options.restricted,
      pty,
      ptyReason,
    });
  });

  /* --- static ------------------------------------------------------------- */

  const publicDir = options.publicDir ?? defaultPublicDir();
  if (existsSync(publicDir)) {
    await app.register(fastifyStatic, { root: publicDir, prefix: '/' });

    /* SPA fallback — but never for the API or the socket, where a 404 is the
       honest answer and an index.html would be a baffling one. */
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api') || request.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'not found' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api') || request.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'not found' });
      }
      return reply
        .code(503)
        .type('text/plain')
        .send(
          'The web UI is not built.\n\n' +
            '  npm run build -w @kube-canvas/web\n\n' +
            `Expected it at: ${publicDir}\n`,
        );
    });
  }

  return app;
}
