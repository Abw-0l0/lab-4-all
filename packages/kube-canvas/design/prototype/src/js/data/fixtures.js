/* The cluster kube-canvas watches.
 *
 * A stand-in for a real informer feed: same shapes, same relationships, no API
 * server. `default` carries the shop workload the specification storyboards,
 * `kube-system` gives the namespace switch somewhere real to go, and
 * `monitoring` is deliberately empty so the empty state is reachable.
 */

export const CLUSTER = { context: 'kind-dev', server: 'https://127.0.0.1:6443', kubeconfig: '~/.kube/config' };

export const NAMESPACES = ['default', 'kube-system', 'monitoring'];

export const NODES = [
  {
    id: 'ip-10-0-1-14', role: 'worker', cpu: 62, ip: '10.0.1.14', ready: true,
    capacity: { cpu: '4', memory: '16Gi', pods: '110' },
    allocatable: { cpu: '3800m', memory: '15.1Gi', pods: '110' },
    kubelet: 'v1.30.2', os: 'Ubuntu 22.04.4 LTS', runtime: 'containerd://1.7.18',
  },
  {
    id: 'ip-10-0-1-27', role: 'worker', cpu: 41, ip: '10.0.1.27', ready: true,
    capacity: { cpu: '4', memory: '16Gi', pods: '110' },
    allocatable: { cpu: '3800m', memory: '15.1Gi', pods: '110' },
    kubelet: 'v1.30.2', os: 'Ubuntu 22.04.4 LTS', runtime: 'containerd://1.7.18',
  },
  {
    id: 'ip-10-0-2-09', role: 'worker', cpu: 18, ip: '10.0.2.9', ready: true,
    capacity: { cpu: '2', memory: '8Gi', pods: '110' },
    allocatable: { cpu: '1900m', memory: '7.3Gi', pods: '110' },
    kubelet: 'v1.30.2', os: 'Ubuntu 22.04.4 LTS', runtime: 'containerd://1.7.18',
  },
];

/* Workloads. A Deployment carries its ReplicaSet inline — the ReplicaSet is
   drawn as its own object but has no independent identity worth modelling. */
export const WORKLOADS = [
  {
    id: 'dep-web', kind: 'Deployment', name: 'web', ns: 'default', replicas: 4,
    rs: { id: 'rs-web', name: 'web-7d9b', hash: '7d9b' },
    image: 'ghcr.io/shop/web:2.4.1',
    labels: { app: 'web', tier: 'frontend' },
    selector: { app: 'web' },
    port: 8080, probe: 'GET :8080/healthz',
    file: 'shop/web-deployment.yaml',
    annotations: {
      'kubectl.kubernetes.io/restartedAt': '2026-08-27T09:14:02Z',
      'prometheus.io/scrape': '"true"',
      'prometheus.io/port': '"9090"',
    },
  },
  {
    id: 'dep-api', kind: 'Deployment', name: 'api', ns: 'default', replicas: 3,
    rs: { id: 'rs-api', name: 'api-5c41', hash: '5c41' },
    image: 'ghcr.io/shop/api:1.9.0',
    labels: { app: 'api', tier: 'backend' },
    selector: { app: 'api' },
    port: 9000, probe: 'GET :9000/livez',
    file: 'shop/api-deployment.yaml',
    annotations: { 'prometheus.io/scrape': '"true"' },
  },
  {
    id: 'dep-cache', kind: 'Deployment', name: 'cache', ns: 'default', replicas: 3,
    rs: { id: 'rs-cache', name: 'cache-2f10', hash: '2f10' },
    image: 'redis:7.2-alpine',
    labels: { app: 'cache', tier: 'data' },
    selector: { app: 'cache' },
    port: 6379, probe: 'TCP :6379',
    file: 'shop/cache-deployment.yaml',
    annotations: {},
  },
  {
    id: 'ds-node', kind: 'DaemonSet', name: 'node-exporter', ns: 'default', replicas: 3,
    rs: null,
    image: 'quay.io/prometheus/node-exporter:v1.8.1',
    labels: { app: 'node-exporter' },
    selector: { app: 'node-exporter' },
    port: 9100, probe: 'GET :9100/metrics',
    file: 'shop/node-exporter-ds.yaml',
    annotations: {},
  },
  {
    id: 'dep-coredns', kind: 'Deployment', name: 'coredns', ns: 'kube-system', replicas: 2,
    rs: { id: 'rs-coredns', name: 'coredns-5d78', hash: '5d78' },
    image: 'registry.k8s.io/coredns/coredns:v1.11.1',
    labels: { 'k8s-app': 'kube-dns' },
    selector: { 'k8s-app': 'kube-dns' },
    port: 53, probe: 'GET :8080/health',
    file: 'system/coredns.yaml',
    annotations: {},
  },
  {
    id: 'ds-proxy', kind: 'DaemonSet', name: 'kube-proxy', ns: 'kube-system', replicas: 3,
    rs: null,
    image: 'registry.k8s.io/kube-proxy:v1.30.2',
    labels: { 'k8s-app': 'kube-proxy' },
    selector: { 'k8s-app': 'kube-proxy' },
    port: 10249, probe: 'GET :10256/healthz',
    file: 'system/kube-proxy.yaml',
    annotations: {},
  },

  /* `monitoring` starts unapplied so the empty state is a place you can actually
     stand, and applying from the rail shows things arriving on a bare canvas. */
  {
    id: 'dep-prom', kind: 'Deployment', name: 'prometheus', ns: 'monitoring', replicas: 2,
    start: 'absent',
    rs: { id: 'rs-prom', name: 'prometheus-8b41', hash: '8b41' },
    image: 'quay.io/prometheus/prometheus:v2.53.0',
    labels: { app: 'prometheus' },
    selector: { app: 'prometheus' },
    port: 9090, probe: 'GET :9090/-/ready',
    file: 'monitoring/prometheus.yaml',
    annotations: {},
  },
  {
    id: 'dep-graf', kind: 'Deployment', name: 'grafana', ns: 'monitoring', replicas: 1,
    start: 'absent',
    rs: { id: 'rs-graf', name: 'grafana-c73a', hash: 'c73a' },
    image: 'grafana/grafana:11.1.0',
    labels: { app: 'grafana' },
    selector: { app: 'grafana' },
    port: 3000, probe: 'GET :3000/api/health',
    file: 'monitoring/grafana.yaml',
    annotations: {},
  },
];

export const SERVICES = [
  { id: 'svc-web',   name: 'web',   ns: 'default',     selector: { app: 'web' },            type: 'ClusterIP', clusterIP: '10.96.14.22',  port: 80,   targetPort: 8080,  file: 'shop/web-service.yaml' },
  { id: 'svc-api',   name: 'api',   ns: 'default',     selector: { app: 'api' },            type: 'ClusterIP', clusterIP: '10.96.31.7',   port: 80,   targetPort: 9000,  file: 'shop/api-service.yaml' },
  { id: 'svc-cache', name: 'cache', ns: 'default',     selector: { app: 'cache' },          type: 'ClusterIP', clusterIP: '10.96.55.140', port: 6379, targetPort: 6379,  file: 'shop/cache-service.yaml' },
  { id: 'svc-dns',   name: 'kube-dns', ns: 'kube-system', selector: { 'k8s-app': 'kube-dns' }, type: 'ClusterIP', clusterIP: '10.96.0.10', port: 53, targetPort: 53,     file: 'system/coredns.yaml' },
  { id: 'svc-prom',  name: 'prometheus', ns: 'monitoring', selector: { app: 'prometheus' }, type: 'ClusterIP', clusterIP: '10.96.72.4', port: 9090, targetPort: 9090, file: 'monitoring/prometheus.yaml', start: 'absent' },
  { id: 'svc-graf',  name: 'grafana',    ns: 'monitoring', selector: { app: 'grafana' },    type: 'ClusterIP', clusterIP: '10.96.72.9', port: 80,   targetPort: 3000, file: 'monitoring/grafana.yaml',    start: 'absent' },
];

/* Initial pods. `slot` is the position inside the node container; the layout
   fills left to right, top to bottom, and the scheduler hands out the lowest
   free slot for anything created later. */
const P = (id, ctrl, node, slot, extra = {}) => ({ id, ctrl, node, slot, phase: 'Running', ready: true, restarts: 0, ...extra });

export const PODS = [
  P('web-7d9b-x4kt',   'rs-web',     0, 0),
  P('web-7d9b-m2qv',   'rs-web',     0, 1),
  P('web-7d9b-p8ln',   'rs-web',     1, 0, { restarts: 2 }),
  P('web-7d9b-t3wz',   'rs-web',     2, 0),
  P('api-5c41-j7rd',   'rs-api',     0, 2),
  P('api-5c41-b1hs',   'rs-api',     1, 1),
  P('api-5c41-k9fp',   'rs-api',     2, 1),
  P('cache-2f10-c4mx', 'rs-cache',   0, 3),
  P('cache-2f10-v6bq', 'rs-cache',   1, 2),
  P('cache-2f10-z0dy', 'rs-cache',   2, 2, { restarts: 5 }),
  P('node-exp-aa11',   'ds-node',    0, 4),
  P('node-exp-bb22',   'ds-node',    1, 4),
  P('node-exp-cc33',   'ds-node',    2, 4),
  P('coredns-5d78-w2lp', 'rs-coredns', 0, 0),
  P('coredns-5d78-q7vk', 'rs-coredns', 1, 0),
  P('kube-proxy-4kd2',   'ds-proxy',   0, 1),
  P('kube-proxy-9xhm',   'ds-proxy',   1, 1),
  P('kube-proxy-2ppc',   'ds-proxy',   2, 0),
];

/* The manifest rail. `owns` links a file to the objects it produced, so hovering
   a file highlights them on the canvas and vice versa. */
export const FILES = {
  default: [
    { name: 'shop/',                 icon: '▾', depth: 0, tint: '',            tone: 'ghost' },
    { name: 'namespace.yaml',        icon: '·', depth: 1, tint: 'synced',      tone: 'ghost',    owns: [] },
    { name: 'web-deployment.yaml',   icon: '·', depth: 1, tint: 'applied',     tone: 'accent',   owns: ['dep-web'] },
    { name: 'web-service.yaml',      icon: '·', depth: 1, tint: 'applied',     tone: 'accent',   owns: ['svc-web'] },
    { name: 'api-deployment.yaml',   icon: '·', depth: 1, tint: 'applied',     tone: 'accent',   owns: ['dep-api'] },
    { name: 'api-service.yaml',      icon: '·', depth: 1, tint: 'applied',     tone: 'accent',   owns: ['svc-api'] },
    { name: 'cache-deployment.yaml', icon: '·', depth: 1, tint: 'drift',       tone: 'degraded', owns: ['dep-cache'] },
    { name: 'cache-service.yaml',    icon: '·', depth: 1, tint: 'applied',     tone: 'accent',   owns: ['svc-cache'] },
    { name: 'node-exporter-ds.yaml', icon: '·', depth: 1, tint: 'applied',     tone: 'accent',   owns: ['ds-node'] },
    { name: 'overlays/',             icon: '▸', depth: 0, tint: '',            tone: 'ghost' },
    { name: 'ingress.yaml',          icon: '·', depth: 1, tint: 'not applied', tone: 'ghost',    owns: [] },
  ],
  'kube-system': [
    { name: 'system/',        icon: '▾', depth: 0, tint: '',        tone: 'ghost' },
    { name: 'coredns.yaml',   icon: '·', depth: 1, tint: 'managed', tone: 'ghost', owns: ['dep-coredns', 'svc-dns'] },
    { name: 'kube-proxy.yaml', icon: '·', depth: 1, tint: 'managed', tone: 'ghost', owns: ['ds-proxy'] },
  ],
  monitoring: [
    { name: 'monitoring/',     icon: '▾', depth: 0, tint: '',            tone: 'ghost' },
    { name: 'prometheus.yaml', icon: '·', depth: 1, tint: 'not applied', tone: 'ghost', owns: ['dep-prom', 'svc-prom'] },
    { name: 'grafana.yaml',    icon: '·', depth: 1, tint: 'not applied', tone: 'ghost', owns: ['dep-graf', 'svc-graf'] },
  ],
};

/* Seed events. The stream grows as the scenario and the shell make things
   happen; these give the drawer and the events view a past to show. */
export const SEED_EVENTS = [
  { obj: 'web-7d9b-p8ln', type: 'Normal',  reason: 'Pulled',    msg: 'Container image "ghcr.io/shop/web:2.4.1" already present on machine', at: -46 },
  { obj: 'web-7d9b-p8ln', type: 'Normal',  reason: 'Created',   msg: 'Created container web', at: -45 },
  { obj: 'web-7d9b-p8ln', type: 'Normal',  reason: 'Started',   msg: 'Started container web', at: -45 },
  { obj: 'web-7d9b-p8ln', type: 'Warning', reason: 'BackOff',   msg: 'Back-off restarting failed container web in pod web-7d9b-p8ln', at: -31 },
  { obj: 'cache-2f10-z0dy', type: 'Warning', reason: 'BackOff', msg: 'Back-off restarting failed container redis in pod cache-2f10-z0dy', at: -22 },
  { obj: 'dep-cache', type: 'Warning', reason: 'ConfigDrift',   msg: 'Live spec differs from shop/cache-deployment.yaml: replicas 3 vs 2', at: -18 },
];

/* Log lines the drawer replays per container. Enough to look like a real tail. */
export const LOG_LINES = {
  web: [
    'ts=09:14:02Z level=info msg="listening" addr=:8080',
    'ts=09:14:02Z level=info msg="connected" upstream=api.default.svc:80',
    'ts=09:17:31Z level=warn msg="upstream slow" p99=812ms',
    'ts=09:18:04Z level=error msg="healthz failing" reason="cache dial timeout"',
    'ts=09:18:07Z level=warn msg="readiness withdrawn"',
  ],
  api: [
    'ts=09:14:01Z level=info msg="server start" addr=:9000',
    'ts=09:16:55Z level=info msg="request" route=/v1/cart status=200 dur=14ms',
    'ts=09:17:02Z level=info msg="request" route=/v1/cart status=200 dur=11ms',
  ],
  cache: [
    '1:C 27 Aug 09:13:58.201 * Redis version=7.2.5, starting',
    '1:M 27 Aug 09:13:58.204 * Ready to accept connections tcp',
    '1:M 27 Aug 09:17:44.910 # Out of memory allocating 1048576 bytes',
  ],
  'node-exporter': [
    'ts=09:13:59Z level=info msg="Listening on" address=:9100',
    'ts=09:13:59Z level=info msg="collector enabled" name=cpu',
  ],
  coredns: ['.:53', '[INFO] plugin/reload: Running configuration SHA512', 'CoreDNS-1.11.1'],
  'kube-proxy': ['I0827 09:13:41 server.go:1 Using iptables Proxier.', 'I0827 09:13:41 shared_informer.go:1 caches synced'],
};
