/**
 * Command gating for --restricted mode. The default terminal is a real shell
 *
 * What this does and does not protect against, stated plainly:
 *
 *  It DOES decide which local binaries may run. `rm`, `curl`, `node` and a
 *  shell are not on the list, so they do not execute on the host.
 *
 *  It does NOT sandbox what those binaries can then do. `kubectl` is a
 *  general-purpose cluster client; anyone who may run it may delete workloads,
 *  and `kubectl exec ... -- sh` gets a shell *inside a pod*. That is inherent to
 *  offering kubectl at all, and pretending otherwise would be worse than saying
 *  so. The gate exists to stop the browser tab from becoming an unrestricted
 *  local shell, which is a real and different risk.
 */

export const DEFAULT_ALLOWLIST = ['kubectl', 'kubens', 'kubectx', 'helm'] as const;

/** Characters that only mean something to a shell. We do not run one. */
const SHELL_METACHARACTERS = /[;&|`$<>\n\r]|\$\(/;

export type GateResult =
  | { ok: true; argv: string[] }
  | { ok: false; reason: string };

/**
 * Split a command line into argv, honouring single and double quotes.
 * Deliberately simple: no expansion, no substitution, no escapes beyond quotes,
 * because none of those have meaning without a shell to interpret them.
 */
export function tokenize(line: string): string[] {
  const argv: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;

  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started || current.length) {
        argv.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started || current.length) argv.push(current);
  return argv;
}

/** Strip a path and any .exe suffix so `C:\bin\kubectl.exe` reads as `kubectl`. */
export function commandName(token: string): string {
  const base = token.split(/[\\/]/).pop() ?? token;
  return base.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

export function gate(line: string, allowlist: readonly string[] = DEFAULT_ALLOWLIST): GateResult {
  const trimmed = line.trim();
  if (!trimmed) return { ok: false, reason: '' };

  if (SHELL_METACHARACTERS.test(trimmed)) {
    return {
      ok: false,
      reason:
        'pipes, redirects and command chaining need a shell — restart without --restricted for that',
    };
  }

  const argv = tokenize(trimmed);
  const head = argv[0];
  if (!head) return { ok: false, reason: '' };

  const name = commandName(head);
  if (!allowlist.some((allowed) => commandName(allowed) === name)) {
    return {
      ok: false,
      reason: `${name}: not allowed — this terminal runs ${allowlist.join(', ')} (restart without --restricted for a real shell)`,
    };
  }

  return { ok: true, argv };
}
