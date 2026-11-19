/**
 * Recognise the command shapes worth tracing.
 *
 *   kubectl exec [-it] <pod> [-n ns] [-c container] -- curl [flags] <url>
 *   kubectl exec <pod> -- ping <host>
 *   kubectl run --rm -it probe --image=curlimages/curl -- curl <url>
 *
 * Anything else parses to null and is simply not traced. This is deliberately
 * narrow: guessing at commands we do not understand would draw a confident
 * arrow through a request that never happened.
 */

export type ProbeTool = 'curl' | 'wget' | 'ping';

export interface ParsedProbe {
  /** `exec` runs inside an existing pod; `run` creates a throwaway one. */
  via: 'exec' | 'run';
  podName?: string;
  namespace?: string;
  container?: string;
  tool: ProbeTool;
  /** The raw target as typed — a URL for curl/wget, a host for ping. */
  target: string;
}

/** kubectl flags that consume the following token. */
const VALUE_FLAGS = new Set([
  '-n',
  '--namespace',
  '-c',
  '--container',
  '--image',
  '--restart',
  '--context',
  '--kubeconfig',
  '--pod-running-timeout',
  '--overrides',
  '--env',
  '--labels',
  '-l',
]);

interface FlagScan {
  positionals: string[];
  flags: Map<string, string>;
}

function scanFlags(tokens: readonly string[]): FlagScan {
  const positionals: string[] = [];
  const flags = new Map<string, string>();

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) continue;

    if (token.startsWith('-')) {
      const equals = token.indexOf('=');
      if (equals !== -1) {
        flags.set(token.slice(0, equals), token.slice(equals + 1));
        continue;
      }
      if (VALUE_FLAGS.has(token)) {
        const value = tokens[i + 1];
        if (value !== undefined) {
          flags.set(token, value);
          i += 1;
        }
        continue;
      }
      // boolean flag (-i, -t, -it, --rm, --tty, --stdin…)
      continue;
    }
    positionals.push(token);
  }
  return { positionals, flags };
}

function flag(scan: FlagScan, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = scan.flags.get(name);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The tool and its target, from the argv that follows `--`. */
function parseInner(tokens: readonly string[]): { tool: ProbeTool; target: string } | null {
  const head = tokens[0];
  if (head !== 'curl' && head !== 'wget' && head !== 'ping') return null;

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.startsWith('-')) {
      /* curl flags that take a value would otherwise swallow their argument and
         be mistaken for the target. */
      if (/^-(o|H|X|d|A|e|u|x|w|D|T|F|b|c|K|m|-header|-output|-request|-data|-max-time|-user)$/.test(token)) {
        i += 1;
      }
      continue;
    }
    return { tool: head, target: token };
  }
  return null;
}

export function parseProbe(argv: readonly string[]): ParsedProbe | null {
  if (argv[0] !== 'kubectl' && argv[0] !== 'k') return null;

  const verb = argv[1];
  if (verb !== 'exec' && verb !== 'run') return null;

  const separator = argv.indexOf('--', 2);
  if (separator === -1) return null;

  const outer = argv.slice(2, separator);
  const inner = argv.slice(separator + 1);

  const parsed = parseInner(inner);
  if (!parsed) return null;

  const scan = scanFlags(outer);
  const namespace = flag(scan, '-n', '--namespace');
  const container = flag(scan, '-c', '--container');
  const podName = scan.positionals[0];

  const probe: ParsedProbe = {
    via: verb,
    tool: parsed.tool,
    target: parsed.target,
  };
  if (verb === 'exec' && podName) probe.podName = podName;
  if (namespace) probe.namespace = namespace;
  if (container) probe.container = container;
  return probe;
}

export interface ParsedTarget {
  host: string;
  port?: number;
  scheme?: string;
  isIP: boolean;
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Pull the host out of a URL or bare hostname. */
export function parseTarget(target: string): ParsedTarget {
  let rest = target;
  let scheme: string | undefined;

  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest);
  if (schemeMatch?.[1]) {
    scheme = schemeMatch[1].toLowerCase();
    rest = rest.slice(schemeMatch[0].length);
  }

  const slash = rest.indexOf('/');
  if (slash !== -1) rest = rest.slice(0, slash);

  let port: number | undefined;
  const colon = rest.lastIndexOf(':');
  if (colon !== -1 && !rest.includes(']')) {
    const maybePort = Number(rest.slice(colon + 1));
    if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
      port = maybePort;
      rest = rest.slice(0, colon);
    }
  }

  const result: ParsedTarget = { host: rest, isIP: IPV4.test(rest) };
  if (port !== undefined) result.port = port;
  if (scheme) result.scheme = scheme;
  return result;
}

/**
 * Split a cluster DNS name into its service and namespace parts.
 * Accepts `svc`, `svc.ns`, `svc.ns.svc` and `svc.ns.svc.cluster.local`.
 */
export function splitClusterDns(
  host: string,
  fallbackNamespace: string,
): { service: string; namespace: string } | null {
  const parts = host.split('.').filter(Boolean);
  const service = parts[0];
  if (!service) return null;
  if (parts.length === 1) return { service, namespace: fallbackNamespace };
  const namespace = parts[1];
  if (!namespace) return null;
  return { service, namespace };
}
