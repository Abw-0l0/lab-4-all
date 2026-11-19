#!/usr/bin/env node
/**
 * `npx kube-canvas [--namespace ns] [--port 3000] [--context ctx]`
 *
 * The design's failure states are reachable from here: a missing kubeconfig
 * exits with something you can act on, while an unreachable cluster still starts
 * the server so the UI can render the error state and keep retrying. A tool that
 * refuses to start when the cluster is down is least useful exactly when you
 * need it most.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { Command } from 'commander';

import { createWatch } from './cluster.js';
import { ClientError } from './k8s/client.js';
import { ptyBinding, ptyUnavailableReason } from './pty/load.js';
import { createServer } from './server.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { version: string };

interface Options {
  namespace?: string;
  port: string;
  host: string;
  context?: string;
  kubeconfig?: string;
  restricted: boolean;
  open: boolean;
}

const program = new Command();

program
  .name('kube-canvas')
  .description('Watch your Kubernetes cluster live in the browser, with an integrated terminal.')
  .version(pkg.version)
  .option('-n, --namespace <namespace>', 'namespace to watch (default: the context\'s namespace)')
  .option('-p, --port <port>', 'port to listen on', '3000')
  .option('--host <host>', 'address to bind', '127.0.0.1')
  .option('-c, --context <context>', 'kubeconfig context to use')
  .option('--kubeconfig <path>', 'path to a kubeconfig file')
  .option(
    '--restricted',
    'allow only kubectl, kubens, kubectx and helm in the terminal, instead of a real shell',
    false,
  )
  .option('--no-open', 'do not open a browser on start')
  .action(async (options: Options) => {
    await run(options);
  });

async function run(options: Options): Promise<void> {
  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    fail(`--port must be a number between 0 and 65535, got "${options.port}"`);
  }

  requireLoopbackForShell(options);

  let watch;
  try {
    watch = createWatch({
      namespace: options.namespace,
      context: options.context,
      kubeconfig: options.kubeconfig,
    });
  } catch (err) {
    if (err instanceof ClientError) {
      /* A missing or unusable kubeconfig is the one failure we cannot render in
         the UI, because there is nothing to render. Say what to do about it. */
      process.stderr.write(`\nkube-canvas: ${err.message}\n`);
      if (err.detail) process.stderr.write(`  ${err.detail}\n`);
      process.stderr.write('\n  --kubeconfig <path>   point at a specific file\n');
      process.stderr.write('  --context <name>      choose a context\n\n');
      process.exit(1);
    }
    throw err;
  }

  const graph = await watch.start();
  const status = watch.bus.currentStatus();

  const app = await createServer({
    watch,
    cwd: process.cwd(),
    restricted: options.restricted,
    context: options.context,
    kubeconfig: options.kubeconfig,
  });

  await app.listen({ port, host: options.host });
  const address = `http://${options.host}:${port}`;

  process.stdout.write(`\n  kube-canvas ${pkg.version}\n\n`);
  process.stdout.write(`  context    ${watch.client.context}\n`);
  process.stdout.write(`  namespace  ${watch.client.namespace}\n`);
  process.stdout.write(
    `  cluster    ${watch.client.server}${watch.version ? ` (${watch.version})` : ''}\n`,
  );
  if (!status.connected) {
    process.stderr.write(
      `\n  ! cannot reach the cluster (${status.reason}) — the UI will keep retrying\n`,
    );
  } else {
    process.stdout.write(
      `  watching   ${graph.nodes.length} object(s), ${graph.edges.length} relationship(s)\n`,
    );
  }
  const denied = watch.manager.deniedKinds();
  if (denied.length) {
    process.stderr.write(`  ! RBAC denied: ${denied.join(', ')} — those are hidden\n`);
  }
  process.stdout.write(
    `  terminal   ${
      options.restricted ? 'restricted to kubectl, kubens, kubectx, helm' : 'a real shell, as you'
    }\n`,
  );
  /* createServer() has already probed the pty bindings by this point. */
  const ptyReason = ptyUnavailableReason();
  if (ptyReason) {
    process.stderr.write(`  ! terminal disabled — ${ptyReason}\n`);
  } else {
    const binding = ptyBinding();
    /* Only worth a line when it is not the one people would assume. */
    if (binding && binding !== 'node-pty') {
      process.stdout.write(`  pty        ${binding}\n`);
    }
  }
  process.stdout.write(`\n  ${address}\n\n`);

  if (options.open) openBrowser(address);

  const shutdown = async (): Promise<void> => {
    process.stdout.write('\nshutting down…\n');
    try {
      await app.close();
      await watch.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

/**
 * Open the URL, or don't. Either way the URL has already been printed, so
 * failing to open a browser must never be louder than a no-op.
 *
 * The previous try/catch here caught nothing: `spawn` does not throw on ENOENT,
 * it emits 'error' asynchronously, and an EventEmitter 'error' with no listener
 * throws. It fired a tick after the banner, outside the try and outside the
 * top-level catch, so on any box without `xdg-open` — every slim or alpine
 * image, Ubuntu Server, WSL without wslu — the CLI printed a successful startup
 * and then died with a raw stack trace. Invisible on Windows and macOS, where
 * `cmd` and `open` always exist.
 */
function openBrowser(url: string): void {
  /* On a remote or headless box an opener may exist and then hang trying to
     reach a display that is not there. Skipping costs nothing. */
  const headless =
    process.platform === 'linux' &&
    (Boolean(process.env['SSH_CONNECTION']) ||
      (!process.env['DISPLAY'] && !process.env['WAYLAND_DISPLAY']));
  if (headless) return;

  const browser = process.env['BROWSER'];
  const command =
    browser ??
    (process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open');
  const args =
    !browser && process.platform === 'win32'
      ? /* the empty string is `start`'s window-title placeholder; without it
           `start` swallows the URL as the title */
        ['/c', 'start', '', url]
      : [url];

  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {
      /* no opener installed — the URL is printed above either way */
    });
    child.unref();
  } catch {
    /* spawn can still throw synchronously on a malformed command */
  }
}

/**
 * A real shell with no authentication in front of it is fine on loopback and
 * indefensible anywhere else: anything that can reach the port gets to run
 * commands as you. Refuse rather than silently downgrading to --restricted,
 * which would leave someone believing they had a shell when they did not.
 */
function requireLoopbackForShell(options: Options): void {
  if (options.restricted) return;
  const host = options.host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const loopback =
    host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  if (loopback) return;

  process.stderr.write(
    `\nkube-canvas: refusing to serve a shell on ${options.host}.\n\n` +
      '  The terminal runs commands as you, with no authentication in front of\n' +
      '  it, so it is only safe on an address nothing else can reach.\n\n' +
      '  --restricted            allow only kubectl, kubens, kubectx and helm\n' +
      '  --host 127.0.0.1        keep the shell, keep it to this machine\n\n',
  );
  process.exit(1);
}

function fail(message: string): never {
  process.stderr.write(`\nkube-canvas: ${message}\n\n`);
  process.exit(1);
}

program.parseAsync(process.argv).catch((err: unknown) => {
  process.stderr.write(`\nkube-canvas: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
