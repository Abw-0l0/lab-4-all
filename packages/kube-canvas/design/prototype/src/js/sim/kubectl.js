/* A small kubectl over the simulated cluster.
 *
 * The specification says the terminal is a normal shell and that the error state
 * is fixable from it, which only means anything if the commands do something.
 * Every mutating verb routes through the same api the scenario uses, so typing
 * `kubectl delete deploy cache` produces the cascade the storyboard describes.
 */

import { NAMESPACES, CLUSTER, LOG_LINES } from '../data/fixtures.js';
import {
  nsPods, nsWorkloads, nsServices, workloadOf, nodeByIndex, fmtAge, isLive, endpointsFor,
} from '../model/cluster.js';

const KIND = {
  po: 'pod', pod: 'pod', pods: 'pod',
  no: 'node', node: 'node', nodes: 'node',
  svc: 'service', service: 'service', services: 'service',
  deploy: 'deployment', deployment: 'deployment', deployments: 'deployment',
  ds: 'daemonset', daemonset: 'daemonset', daemonsets: 'daemonset',
  rs: 'replicaset', replicaset: 'replicaset', replicasets: 'replicaset',
  ev: 'event', event: 'event', events: 'event',
  ns: 'namespace', namespace: 'namespace', namespaces: 'namespace',
  all: 'all',
};

const HELP = [
  'kube-canvas shell — a stand-in kubectl over the simulated cluster',
  '',
  '  kubectl get pods|nodes|svc|deploy|ds|events|all [-n <ns>]',
  '  kubectl describe <kind> <name>        open the detail drawer on an object',
  '  kubectl delete pod|deploy|svc <name>  watch the cascade, not just the exit code',
  '  kubectl scale deploy/<name> --replicas=<n>',
  '  kubectl rollout restart deploy/<name>',
  '  kubectl apply -f <file>               re-apply a manifest from the rail',
  '  kubectl logs <pod>',
  '  kubectl config set-context --current --namespace=<ns>',
  '  kubectl cluster-info                  kind create cluster',
  '',
  '  clear · help · theme · compact · scenario play|pause|<beat>',
];

export function createShell({ store, api, scenario }) {
  const out = (text, tone) => api.log(text, tone);

  function run(line) {
    const raw = line.trim();
    if (!raw) return;
    out(`$ ${raw}`, 'cmd');

    const argv = raw.split(/\s+/);
    const cmd = argv.shift();

    if (cmd === 'clear') { store.set({ term: [] }); return; }
    if (cmd === 'help' || cmd === '?') { HELP.forEach((l) => out(l, 'hint')); return; }
    if (cmd === 'theme') { store.set({ theme: store.get().theme === 'dark' ? 'light' : 'dark' }); return; }
    if (cmd === 'compact') { toggleCompact(); return; }
    if (cmd === 'scenario') { doScenario(argv); return; }
    if (cmd === 'kind') { return doKind(argv); }
    if (cmd !== 'kubectl' && cmd !== 'k') {
      out(`zsh: command not found: ${cmd} — try 'help'`, 'err');
      return;
    }
    return kubectl(argv);
  }

  /* --- kubectl ------------------------------------------------------------------ */

  function kubectl(argv) {
    const s = store.get();
    const { flags, args } = parse(argv);
    const verb = args.shift();

    if (!s.connected && verb !== 'config' && verb !== 'cluster-info') {
      out('E0827 the server could not be reached: connection refused', 'err');
      out('· the API server is down — `kind create cluster` brings it back', 'hint');
      return;
    }

    const ns = flags.n || flags.namespace || s.ns;

    switch (verb) {
      case 'get':      return doGet(args, flags, ns);
      case 'describe': return doDescribe(args, ns);
      case 'delete':   return doDelete(args, ns);
      case 'scale':    return doScale(args, flags, ns);
      case 'rollout':  return doRollout(args, ns);
      case 'apply':    return doApply(flags, ns);
      case 'logs':     return doLogs(args, ns);
      case 'config':   return doConfig(args, flags);
      case 'cluster-info': return doClusterInfo();
      case 'exec':     out(`(exec is not wired up in this build — the drawer's "exec sh" logs the same command)`, 'hint'); return;
      default:
        out(`error: unknown command "${verb || ''}" for "kubectl" — try 'help'`, 'err');
    }
  }

  /* --- get ---------------------------------------------------------------------- */

  function doGet(args, flags, ns) {
    const s = { ...store.get(), ns };
    const kind = KIND[(args[0] || 'pod').toLowerCase()];
    if (!kind) { out(`error: the server doesn't have a resource type "${args[0]}"`, 'err'); return; }

    if (kind === 'all') { doGet(['deploy'], flags, ns); doGet(['svc'], flags, ns); doGet(['pod'], flags, ns); return; }

    if (kind === 'pod') {
      const pods = nsPods(s).filter(isLive);
      if (!pods.length) { out(`No resources found in ${ns} namespace.`, 'out'); return; }
      table(['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE', 'NODE'], pods.map((p) => {
        const node = nodeByIndex(p.node);
        return [
          p.id,
          p.ready ? '1/1' : '0/1',
          p.phase === 'NotReady' ? 'Running' : p.phase,
          String(p.restarts),
          fmtAge(s.clock - (p.bornAt ?? 0)),
          node ? node.id : '<none>',
        ];
      }), (p, i) => toneForPod(pods[i]));
      return;
    }

    if (kind === 'node') {
      table(['NAME', 'STATUS', 'ROLES', 'VERSION', 'INTERNAL-IP', 'PODS'], s.nodes.map((n, i) => [
        n.id, n.ready ? 'Ready' : 'NotReady', n.role, n.kubelet, n.ip,
        String(s.pods.filter((p) => p.node === i && isLive(p)).length),
      ]));
      return;
    }

    if (kind === 'service') {
      const svcs = nsServices(s);
      if (!svcs.length) { out(`No resources found in ${ns} namespace.`, 'out'); return; }
      const pods = nsPods(s);
      table(['NAME', 'TYPE', 'CLUSTER-IP', 'PORT(S)', 'ENDPOINTS'], svcs.map((v) => {
        const { mine, ready } = endpointsFor(s, v, pods);
        return [v.name, v.type, v.clusterIP, `${v.port}/TCP`, `${ready.length}/${mine.length}`];
      }), (_, i) => {
        const v = svcs[i];
        const { mine, ready } = endpointsFor(s, v, pods);
        return ready.length < mine.length ? 'err' : 'out';
      });
      return;
    }

    if (kind === 'deployment' || kind === 'daemonset' || kind === 'replicaset') {
      const want = kind === 'daemonset' ? 'DaemonSet' : 'Deployment';
      const list = nsWorkloads(s).filter((w) => (kind === 'replicaset' ? !!w.rs : w.kind === want));
      if (!list.length) { out(`No resources found in ${ns} namespace.`, 'out'); return; }
      table(['NAME', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'IMAGE'], list.map((w) => {
        const owner = w.rs ? w.rs.id : w.id;
        const mine = s.pods.filter((p) => p.ctrl === owner && isLive(p));
        const ready = mine.filter((p) => p.ready).length;
        return [
          kind === 'replicaset' ? w.rs.name : w.name,
          `${ready}/${w.replicas}`, String(w.replicas), String(ready), w.image,
        ];
      }), (_, i) => {
        const w = list[i];
        const owner = w.rs ? w.rs.id : w.id;
        const ready = s.pods.filter((p) => p.ctrl === owner && p.ready && isLive(p)).length;
        return ready < w.replicas ? 'warn' : 'out';
      });
      return;
    }

    if (kind === 'event') {
      const evs = s.events.slice(-14);
      if (!evs.length) { out('No events.', 'out'); return; }
      table(['LAST SEEN', 'TYPE', 'REASON', 'OBJECT', 'MESSAGE'], evs.map((e) => [
        fmtAge(s.clock - e.at), e.type, e.reason, e.obj, e.msg,
      ]), (_, i) => (evs[i].type === 'Warning' ? 'warn' : 'out'));
      return;
    }

    if (kind === 'namespace') {
      table(['NAME', 'STATUS', 'PODS'], NAMESPACES.map((n) => [
        n, 'Active', String(nsPods({ ...store.get(), ns: n }).filter(isLive).length),
      ]));
    }
  }

  const toneForPod = (p) => {
    if (p.phase === 'Failed') return 'err';
    if (p.phase === 'Terminating') return 'gone';
    if (!p.ready) return 'warn';
    return 'out';
  };

  /* --- describe / delete / scale ---------------------------------------------------- */

  function doDescribe(args, ns) {
    const s = { ...store.get(), ns };
    const [kindArg, name] = args;
    const kind = KIND[(kindArg || '').toLowerCase()];
    const found = find(s, kind, name);
    if (!found) { out(`Error from server (NotFound): ${kindArg} "${name}" not found`, 'err'); return; }
    if (ns !== store.get().ns) store.set({ ns });
    store.set({ selection: found, drawerTab: 'overview' });
    out(`· opened the drawer on ${kind}/${name}`, 'hint');
  }

  function doDelete(args, ns) {
    const s = { ...store.get(), ns };
    const [kindArg, ...names] = args;
    const kind = KIND[(kindArg || '').toLowerCase()];
    if (!kind || !names.length) { out('error: resource(s) required — e.g. kubectl delete pod web-7d9b-x4kt', 'err'); return; }
    scenario.takeOver();

    for (const name of names) {
      if (kind === 'pod') {
        if (!api.deletePod(name)) out(`Error from server (NotFound): pods "${name}" not found`, 'err');
        continue;
      }
      if (kind === 'deployment' || kind === 'daemonset') {
        const w = nsWorkloads(s).find((v) => v.name === name);
        if (!w) { out(`Error from server (NotFound): ${kind}s.apps "${name}" not found`, 'err'); continue; }
        api.deleteWorkload(w.id);
        continue;
      }
      if (kind === 'service') {
        const v = nsServices(s).find((x) => x.name === name);
        if (!v) { out(`Error from server (NotFound): services "${name}" not found`, 'err'); continue; }
        api.deleteService(v.id);
        continue;
      }
      out(`error: deleting ${kind} is not supported in this build`, 'err');
    }
  }

  function doScale(args, flags, ns) {
    const s = { ...store.get(), ns };
    const target = args.find((a) => a.includes('/')) || args[1];
    const name = target ? target.split('/').pop() : null;
    const n = Number(flags.replicas);
    if (!name || Number.isNaN(n)) { out('error: --replicas=<n> and a target required', 'err'); return; }
    const w = nsWorkloads(s).find((v) => v.name === name);
    if (!w) { out(`Error from server (NotFound): deployments.apps "${name}" not found`, 'err'); return; }
    if (w.kind === 'DaemonSet') { out('error: cannot scale a DaemonSet — it runs one pod per node', 'err'); return; }
    scenario.takeOver();
    api.scale(w.id, Math.max(0, Math.min(120, n)));
    out(`${w.kind.toLowerCase()}.apps/${w.name} scaled`, 'ok');
  }

  function doRollout(args, ns) {
    const s = { ...store.get(), ns };
    const [sub, target] = args;
    if (sub !== 'restart') { out(`error: unknown rollout subcommand "${sub}"`, 'err'); return; }
    const name = (target || '').split('/').pop();
    const w = nsWorkloads(s).find((v) => v.name === name);
    if (!w) { out(`Error from server (NotFound): "${name}" not found`, 'err'); return; }
    scenario.takeOver();
    const owner = w.rs ? w.rs.id : w.id;
    store.get().pods.filter((p) => p.ctrl === owner).forEach((p, i) => api.deletePod(p.id, { delay: i * 200 }));
    out(`${w.kind.toLowerCase()}.apps/${w.name} restarted`, 'ok');
  }

  function doApply(flags, ns) {
    const file = flags.f || flags.filename;
    if (!file) { out('error: must specify -f', 'err'); return; }
    const s = { ...store.get(), ns };
    scenario.takeOver();

    const dir = file.replace(/\/$/, '');
    const targets = nsWorkloads({ ...s, workloads: s.workloads.filter((w) => w.ns === ns) })
      .concat(s.workloads.filter((w) => w.ns === ns && w.gone))
      .filter((w) => w.file === file || w.file.startsWith(`${dir}/`) || dir === w.file.split('/')[0]);

    if (!targets.length) { out(`error: the path "${file}" does not exist`, 'err'); return; }
    for (const w of targets) {
      if (w.replicas !== w.baseReplicas) api.scale(w.id, w.baseReplicas);
      api.applyWorkload(w.id);
    }
    const svcs = s.services.filter((v) => v.ns === ns && (v.file === file || dir === v.file.split('/')[0]));
    if (svcs.length) {
      store.set((prev) => ({
        services: prev.services.map((v) => (svcs.some((x) => x.id === v.id) ? { ...v, gone: false } : v)),
      }));
      for (const v of svcs) out(`service/${v.name} unchanged`, 'out');
    }
  }

  function doLogs(args, ns) {
    const s = { ...store.get(), ns };
    const name = args.find((a) => !a.startsWith('-'));
    const pod = s.pods.find((p) => p.id === name);
    if (!pod) { out(`Error from server (NotFound): pods "${name}" not found`, 'err'); return; }
    const w = workloadOf(s, pod.ctrl);
    const lines = (w && LOG_LINES[w.name]) || ['(no logs)'];
    lines.forEach((l) => out(l, 'out'));
  }

  function doConfig(args, flags) {
    if (args[0] === 'set-context') {
      const ns = flags.namespace;
      if (ns && NAMESPACES.includes(ns)) {
        store.set({ ns, selection: null });
        out(`Context "${CLUSTER.context}" modified.`, 'out');
      } else {
        out(`error: no such namespace "${ns}" — try ${NAMESPACES.join(', ')}`, 'err');
      }
      return;
    }
    if (args[0] === 'use-context') {
      out(`Switched to context "${args[1] || CLUSTER.context}".`, 'out');
      return;
    }
    out(`current-context: ${CLUSTER.context}`, 'out');
    out(`namespace: ${store.get().ns}`, 'out');
  }

  function doClusterInfo() {
    if (!store.get().connected) {
      out('E0827 couldn\'t get current server API group list: connection refused', 'err');
      return;
    }
    out(`Kubernetes control plane is running at ${CLUSTER.server}`, 'ok');
    out(`CoreDNS is running at ${CLUSTER.server}/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy`, 'out');
  }

  function doKind(argv) {
    if (argv[0] === 'create' && argv[1] === 'cluster') {
      out('Creating cluster "kind-dev" …', 'out');
      api.after(700, () => out(' ✓ Preparing nodes', 'out'));
      api.after(1300, () => out(' ✓ Starting control-plane', 'out'));
      api.after(1900, () => {
        out(' ✓ Installing CNI', 'out');
        api.reconnect();
      });
      return;
    }
    out(`kind: unknown command "${argv.join(' ')}"`, 'err');
  }

  function doScenario(argv) {
    const arg = (argv[0] || '').toLowerCase();
    if (arg === 'play' || arg === 'resume') { store.set({ running: true }); out('· scenario resumed', 'hint'); return; }
    if (arg === 'pause' || arg === 'stop') { store.set({ running: false }); out('· scenario paused', 'hint'); return; }
    if (arg) { scenario.goTo(arg); out(`· jumped to beat "${arg}"`, 'hint'); return; }
    out('usage: scenario play | pause | restart | delete | replace | probe | cascade', 'hint');
  }

  function toggleCompact() {
    const cur = store.get().compact;
    const next = cur === 'auto' ? true : (cur === true ? false : 'auto');
    store.set({ compact: next });
    out(`· compact mode: ${next === 'auto' ? 'auto (engages above 60 pods)' : next ? 'forced on' : 'forced off'}`, 'hint');
  }

  /* --- helpers -------------------------------------------------------------------- */

  function find(s, kind, name) {
    if (kind === 'pod') {
      const p = s.pods.find((x) => x.id === name);
      return p ? { kind: 'pod', id: p.id } : null;
    }
    if (kind === 'node') {
      const n = s.nodes.find((x) => x.id === name);
      return n ? { kind: 'node', id: n.id } : null;
    }
    if (kind === 'service') {
      const v = nsServices(s).find((x) => x.name === name);
      return v ? { kind: 'svc', id: v.id } : null;
    }
    if (kind === 'deployment' || kind === 'daemonset') {
      const w = nsWorkloads(s).find((x) => x.name === name);
      return w ? { kind: 'ctrl', id: w.id } : null;
    }
    if (kind === 'replicaset') {
      const w = nsWorkloads(s).find((x) => x.rs && x.rs.name === name);
      return w ? { kind: 'ctrl', id: w.rs.id } : null;
    }
    return null;
  }

  /** `--flag=value`, `--flag value`, `-n value`. */
  function parse(argv) {
    const flags = {};
    const args = [];
    for (let i = 0; i < argv.length; i += 1) {
      const a = argv[i];
      if (!a.startsWith('-')) { args.push(a); continue; }
      const bare = a.replace(/^--?/, '');
      if (bare.includes('=')) {
        const [k, v] = bare.split('=');
        flags[k] = v;
      } else if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        flags[bare] = argv[i + 1];
        i += 1;
      } else {
        flags[bare] = true;
      }
    }
    return { flags, args };
  }

  function table(headers, rows, toneOf) {
    const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)));
    const line = (cells) => cells.map((c, i) => String(c ?? '').padEnd(i === cells.length - 1 ? 0 : widths[i] + 3)).join('');
    out(line(headers), 'hint');
    rows.forEach((r, i) => out(line(r), toneOf ? toneOf(r, i) : 'out'));
  }

  return { run };
}
