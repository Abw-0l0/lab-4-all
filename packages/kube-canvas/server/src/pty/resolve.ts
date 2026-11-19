/**
 * PATH resolution for the gated terminal.
 *
 * `child_process.spawn` can lean on the shell to find a command; node-pty calls
 * CreateProcess/execvp directly, so `kubectl` with no directory simply is not
 * found on Windows — the binary is `kubectl.exe`. We do the PATH walk ourselves.
 *
 * This runs *after* the allowlist has already accepted the typed name, so
 * resolution can never turn a refused command into an allowed one.
 */

import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export interface ResolvedCommand {
  /** Absolute path to the executable to spawn. */
  file: string;
  /** Arguments, possibly rewritten to route a .cmd/.bat wrapper through cmd.exe. */
  args: string[];
}

const WINDOWS = process.platform === 'win32';

/**
 * Is this a candidate we could actually exec?
 *
 * The test differs by platform because the OS loaders differ. Windows
 * CreateProcess keys off the extension and has no executable bit, so "a regular
 * file of that name" is exactly right. POSIX execvp requires X_OK and *keeps
 * walking PATH* when a name matches but is not executable — so testing only for
 * a regular file stops at the wrong candidate. A downloaded-but-not-chmod'd
 * `kubectl` sitting in ~/.local/bin would shadow the real one and surface as an
 * opaque EACCES from the spawn instead of being skipped.
 */
function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!WINDOWS) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function extensions(): string[] {
  if (!WINDOWS) return [''];
  const pathext = process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD';
  /* Try the bare name first: `helm` may already carry its extension. */
  return ['', ...pathext.split(delimiter).filter(Boolean)];
}

/** Walk PATH for `command`, honouring PATHEXT on Windows. */
export function findExecutable(command: string): string | null {
  if (isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return isExecutable(command) ? command : null;
  }

  const directories = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean);
  for (const directory of directories) {
    for (const extension of extensions()) {
      const candidate = join(directory, command + extension);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

export class CommandNotFoundError extends Error {
  constructor(command: string) {
    super(`${command}: not found on PATH`);
    this.name = 'CommandNotFoundError';
  }
}

/**
 * Resolve an allowed command to something spawnable.
 *
 * A `.cmd`/`.bat` wrapper cannot be started by CreateProcess directly, so it is
 * routed through `cmd.exe /c`. That is safe here rather than a shell escape: the
 * arguments were tokenized before the allowlist ran and shell metacharacters are
 * already refused, so nothing reaches cmd that could chain another command.
 */
export function resolveCommand(command: string, args: readonly string[]): ResolvedCommand {
  const file = findExecutable(command);
  if (!file) throw new CommandNotFoundError(command);

  if (WINDOWS && /\.(cmd|bat)$/i.test(file)) {
    const comspec = process.env['COMSPEC'] ?? 'cmd.exe';
    return { file: comspec, args: ['/c', file, ...args] };
  }
  return { file, args: [...args] };
}
