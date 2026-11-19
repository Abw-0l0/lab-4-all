/**
 * Loading a pty binding without betting the process on it.
 *
 * A pty binding is a native module whose binary is put in place by a package
 * install script. npm 11 gates install scripts by default, and a
 * non-interactive `npx` run skips them silently — so on a perfectly normal
 * machine the module can be present but unloadable.
 *
 * Imported at the top of a module, that failure takes down the whole server:
 * `ws/handler.ts` imports the session, `server.ts` imports the handler, and
 * `npx kube-canvas` dies before it can draw anything. Loading it lazily turns a
 * dead tool into a tool with one pane disabled, which is the same trade this
 * codebase already makes for an RBAC-denied resource.
 *
 * There are two candidates, because no single package covers every platform:
 *
 *   node-pty                                 darwin-arm64, darwin-x64,
 *                                            win32-x64, win32-arm64
 *   @homebridge/node-pty-prebuilt-multiarch  linux-x64, linux-arm64,
 *                                            linux-arm, linux-ia32
 *
 * node-pty ships **no Linux prebuild at all**. On Linux its install script falls
 * through to `node-gyp rebuild`, which needs Python and a C++ toolchain; as an
 * optionalDependency that failure is swallowed and npm exits 0. The result was a
 * clean install with no terminal — on the platform most people running kubectl
 * are actually on. The fork exists precisely to fill that hole.
 *
 * Order matters: node-pty first, so Windows and macOS keep the newer upstream
 * (ConPTY and all) and only Linux reaches the fork.
 */

export type PtyModule = typeof import('node-pty');

/** Which binding is in use, for the startup banner and /api/health. */
export type PtyBinding = 'node-pty' | '@homebridge/node-pty-prebuilt-multiarch';

const CANDIDATES: readonly PtyBinding[] = [
  'node-pty',
  '@homebridge/node-pty-prebuilt-multiarch',
];

let cached: PtyModule | null = null;
let binding: PtyBinding | null = null;
let attempted = false;
let failure: string | null = null;

export async function loadPty(): Promise<PtyModule | null> {
  if (cached) return cached;
  if (attempted) return null;
  attempted = true;

  const errors: string[] = [];

  for (const name of CANDIDATES) {
    try {
      /* The specifier is a variable, so this is not statically analysable and
         the bundler cannot hoist it — which is what we want: a missing optional
         dependency must be a caught rejection, not a build error. */
      const module = (await import(name)) as PtyModule & { default?: PtyModule };
      /* A CommonJS package reached through ESM interop puts the exports on
         `default`; node-pty is ESM-friendly and the fork is not. */
      const resolved = typeof module.spawn === 'function' ? module : module.default;

      if (!resolved || typeof resolved.spawn !== 'function') {
        errors.push(`${name}: loaded but exposes no spawn()`);
        continue;
      }
      cached = resolved;
      binding = name;
      return cached;
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  failure = explain(errors);
  return null;
}

/** Null while the terminal is fine, otherwise something the user can act on. */
export function ptyUnavailableReason(): string | null {
  return failure;
}

/** Which package the terminal is running on, or null when there is no terminal. */
export function ptyBinding(): PtyBinding | null {
  return binding;
}

/**
 * Neither candidate loaded. Say what to do about it on *this* platform rather
 * than "install build tools", which is not a command anyone can run.
 */
function explain(errors: readonly string[]): string {
  const detail = errors.join('; ');

  if (/was compiled against|NODE_MODULE_VERSION/i.test(detail)) {
    return (
      'A pty binding is installed but its native binary was built for a different ' +
      'Node version. `npm rebuild` usually fixes this.'
    );
  }

  const install =
    process.platform === 'linux'
      ? 'sudo apt install -y python3 make g++   (or the equivalent for your distro)'
      : process.platform === 'darwin'
        ? 'xcode-select --install'
        : 'npm rebuild node-pty';

  return (
    `No pty binding could be loaded for ${process.platform}-${process.arch}, so the ` +
    'terminal is disabled. Everything else works. Both bindings are optional ' +
    'dependencies, so npm skips them silently when they cannot be built:\n' +
    `      ${install}\n` +
    '    then reinstall kube-canvas.'
  );
}

/** Reset between tests. Not used at runtime. */
export function resetPtyLoaderForTests(): void {
  cached = null;
  binding = null;
  attempted = false;
  failure = null;
}
