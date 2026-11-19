/* Detail drawer. Section 02.
 *
 * One shell, four subjects. A pod gets identity, labels, annotations and its
 * event stream; a node swaps the identity block for capacity and allocatable and
 * the events for scheduling decisions; a controller shows its pod template and
 * any drift against the local file; a Service shows its selector and the
 * endpoints that selector currently resolves to.
 *
 * The breadcrumb across the top is the ownerReference chain — the answer to "why
 * does this object exist". Hovering a hop highlights that edge on the canvas.
 */

import { el, reconcile, setText, setClass, clear } from '../util/dom.js';
import { PHASE } from '../data/tokens.js';
import { LOG_LINES } from '../data/fixtures.js';
import {
  podById, svcById, workloadOf, podLabels, ownerChain, endpointsFor, nsPods,
  nodeByIndex, podIP, fmtAge, matches, isLive,
} from '../model/cluster.js';

const TABS = ['overview', 'yaml', 'logs', 'events'];

export function createDrawer({ store, api }) {
  const head = el('div', { class: 'drawer__head' });
  const tabs = el('div', { class: 'drawer__tabs' });
  const body = el('div', { class: 'drawer__body' });
  const foot = el('div', { class: 'drawer__foot' });
  const root = el('div', { class: 'drawer', role: 'complementary' }, [head, tabs, body, foot]);

  let sig = '';
  let patch = null;

  const close = () => store.set({ selection: null });
  const hoverId = (type, id) => ({
    onMouseEnter: () => store.set({ hover: { type, id } }),
    onMouseLeave: () => store.set({ hover: null }),
  });

  function render(s) {
    const open = !!s.selection;
    setClass(root, 'is-open', open);
    root.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (!open) { sig = ''; return; }

    const next = `${s.selection.kind}:${s.selection.id}:${s.drawerTab}`;
    if (next !== sig) {
      sig = next;
      patch = build(s);
    }
    if (patch) patch(s);
  }

  /* --- shell ------------------------------------------------------------------- */

  function build(s) {
    clear(head); clear(tabs); clear(body); clear(foot);
    const { kind, id } = s.selection;

    const subject = resolve(s, kind, id);
    if (!subject) { store.set({ selection: null }); return null; }

    head.append(
      el('div', { class: 'drawer__kindrow' }, [
        el('div', { class: 'section-label', text: subject.kindLabel }),
        el('div', { class: 'grow' }),
        el('div', { class: 'drawer__hint', text: subject.hint }),
        el('button', { class: 'drawer__close', text: '✕', 'aria-label': 'close', onClick: close }),
      ]),
      el('div', { class: 'drawer__title' }, [
        el('div', { class: `drawer__glyph ${subject.glyphCls}`, text: subject.glyph }),
        el('div', { class: 'drawer__name', text: subject.name }),
      ]),
      el('div', { class: 'drawer__badges' }),
      crumbs(s, subject),
    );

    for (const t of TABS) {
      tabs.append(el('button', {
        class: 'drawer__tab', text: t, role: 'tab',
        'aria-selected': String(t === s.drawerTab),
        onClick: () => store.set({ drawerTab: t }),
      }));
    }

    for (const action of subject.actions) {
      foot.append(action === 'spacer'
        ? el('div', { class: 'grow' })
        : el('button', { class: `btn ${action.cls || ''}`, text: action.label, onClick: action.run }));
    }

    const tab = s.drawerTab;
    if (tab === 'overview') return subject.overview(body);
    if (tab === 'yaml') return yamlTab(body, subject);
    if (tab === 'logs') return logsTab(body, subject);
    return eventsTab(body, subject);
  }

  function crumbs(s, subject) {
    const chain = ownerChain(s, s.selection);
    const wrap = el('div', { class: 'crumbs' });
    chain.forEach((hop, i) => {
      if (i) wrap.append(el('div', { class: 'crumbs__sep', text: '→' }));
      const last = i === chain.length - 1;
      wrap.append(el('button', {
        class: `crumbs__hop ${last ? 'is-current' : ''}`,
        text: hop.label,
        ...hoverId(hop.kind, hop.id),
        onClick: () => { if (!last) store.set({ selection: { kind: hop.kind, id: hop.id }, drawerTab: 'overview' }); },
      }));
    });
    if (!chain.length) wrap.append(el('div', { class: 'drawer__hint', text: subject.subtitle || '' }));
    return wrap;
  }

  /* --- subjects ----------------------------------------------------------------- */

  function resolve(s, kind, id) {
    if (kind === 'pod') return podSubject(s, id);
    if (kind === 'ctrl') return ctrlSubject(s, id);
    if (kind === 'svc') return svcSubject(s, id);
    if (kind === 'node') return nodeSubject(s, id);
    return null;
  }

  /* --- pod ---------------------------------------------------------------------- */

  function podSubject(s, id) {
    const pod = podById(s, id);
    if (!pod) return null;
    const w = workloadOf(s, pod.ctrl);
    const ph = PHASE[pod.phase] || PHASE.Running;
    const node = nodeByIndex(pod.node);
    const labels = podLabels(s, pod);
    const selecting = s.services.filter((v) => !v.gone && v.ns === s.ns && matches(v.selector, labels));

    return {
      kindLabel: 'POD', name: pod.id, hint: '⌘⏎ exec',
      glyph: ph.glyph, glyphCls: ph.cls, obj: pod.id,
      logKey: w ? w.name : null,
      yaml: podYaml(s, pod, w, labels),
      actions: [
        { label: 'exec sh', run: () => api.log(`$ kubectl exec -it ${pod.id} -- sh`, 'cmd') },
        { label: 'port-forward', run: () => api.log(`$ kubectl port-forward ${pod.id} 8080:${w ? w.port : 80}`, 'cmd') },
        'spacer',
        { label: 'delete', cls: 'btn--danger', run: () => { api.log(`$ kubectl delete pod ${pod.id}`, 'cmd'); api.deletePod(pod.id); } },
      ],
      overview: (host) => {
        const grid = el('div', { class: 'drawer__grid' });
        host.append(grid);

        const labelsSect = el('div', { class: 'drawer__sect' }, [
          el('div', { class: 'section-label', text: 'Labels' }),
          el('div', { class: 'drawer__labels' }),
          el('div', { class: 'drawer__note', text: 'blue-bordered labels are matched by a Service selector · hover highlights the dashed edge' }),
        ]);
        host.append(labelsSect);

        if (w && Object.keys(w.annotations || {}).length) {
          host.append(el('div', { class: 'drawer__sect' }, [
            el('div', { class: 'section-label', text: 'Annotations' }),
            el('div', { class: 'drawer__note', style: { color: 'var(--text-dim)', fontSize: '11px', lineHeight: '18px' },
              text: Object.entries(w.annotations).map(([k, v]) => `${k}: ${v}`).join('\n') }),
          ]));
        }

        const evWrap = eventsBlock(host);

        return (state) => {
          const live = podById(state, id);
          if (!live) { close(); return; }
          const nowPh = PHASE[live.phase] || PHASE.Running;
          const nowNode = nodeByIndex(live.node);
          // NotReady is not a phase the API reports — the pod is Running and failing
          const reported = live.phase === 'NotReady' ? 'Running' : live.phase;
          badges(state, [
            { text: `${reported} · ${live.ready ? '1/1' : '0/1'} ready`, tone: nowPh.tone },
            live.restarts ? { text: `↻${live.restarts} restarts`, tone: live.restarts >= 3 ? 'failed' : 'degraded' } : null,
            { text: `age ${fmtAge(state.clock - (live.bornAt ?? 0))}`, tone: null },
          ]);
          rows(grid, [
            ['node', nowNode ? nowNode.id : 'unscheduled'],
            ['pod IP', live.node == null ? '—' : podIP(live)],
            ['host IP', nowNode ? nowNode.ip : '—'],
            ['QoS', 'Burstable'],
            ['image', w ? w.image : '—'],
            ['probe', w ? `${w.probe}${live.ready ? '' : ' · failing 503'}` : '—', live.ready ? null : 'warn'],
          ]);
          const chips = labelsSect.querySelector('.drawer__labels');
          const nowLabels = podLabels(state, live);
          reconcile(chips, Object.entries(nowLabels), {
            key: ([k]) => k,
            create: ([k, v]) => el('button', { class: 'chip', text: `${k}=${v}` }),
            update: (elm, [k, v]) => {
              const svc = selecting.find((x) => k in x.selector);
              setText(elm, `${k}=${v}`);
              setClass(elm, 'chip--selector', !!svc);
              elm.onmouseenter = () => store.set({ hover: svc ? { type: 'edge', id: `${svc.id}>${live.id}` } : null });
              elm.onmouseleave = () => store.set({ hover: null });
            },
          });
          evWrap(state, id);
        };
      },
    };
  }

  /* --- controller ---------------------------------------------------------------- */

  function ctrlSubject(s, id) {
    const w = workloadOf(s, id);
    if (!w) return null;
    const isRs = !!(w.rs && w.rs.id === id);
    const name = isRs ? w.rs.name : w.name;
    const owner = w.rs ? w.rs.id : w.id;
    const drift = !isRs && w.replicas !== w.baseReplicas;

    return {
      kindLabel: isRs ? 'REPLICASET' : w.kind.toUpperCase(), name, hint: `${w.file}`,
      glyph: '▤', glyphCls: 'ph-Running', obj: id,
      logKey: w.name,
      yaml: workloadYaml(w, isRs),
      actions: [
        { label: 'scale +1', run: () => { api.log(`$ kubectl scale ${w.kind.toLowerCase()}/${w.name} --replicas=${w.replicas + 1}`, 'cmd'); api.scale(w.id, w.replicas + 1); } },
        { label: 'restart', run: () => { api.log(`$ kubectl rollout restart ${w.kind.toLowerCase()}/${w.name}`, 'cmd'); restart(w); } },
        'spacer',
        { label: 'delete', cls: 'btn--danger', run: () => { api.log(`$ kubectl delete ${w.kind.toLowerCase()} ${w.name}`, 'cmd'); api.deleteWorkload(w.id); } },
      ],
      overview: (host) => {
        const grid = el('div', { class: 'drawer__grid' });
        host.append(grid);
        host.append(el('div', { class: 'drawer__sect' }, [
          el('div', { class: 'section-label', text: 'Selector' }),
          el('div', { class: 'drawer__labels' }),
          el('div', { class: 'drawer__note', text: 'pods carrying every one of these labels belong to this controller' }),
        ]));
        if (drift) {
          host.append(el('div', { class: 'drawer__sect' }, [
            el('div', { class: 'section-label', text: 'Drift' }),
            el('div', { class: 'drawer__v drawer__v--warn', text: `replicas: live ${w.replicas} · ${w.file} declares ${w.baseReplicas}` }),
            el('div', { class: 'drawer__note', text: 'the live spec and the file on disk disagree · apply the file to reconcile' }),
          ]));
        }
        const pods = el('div', { class: 'drawer__sect' }, [
          el('div', { class: 'section-label', text: 'Pods' }),
          el('div', { class: 'drawer__labels' }),
        ]);
        host.append(pods);
        const evWrap = eventsBlock(host);

        const sel = pods.querySelector('.drawer__labels');
        return (state) => {
          const live = state.workloads.find((v) => v.id === w.id);
          if (!live || live.gone) { close(); return; }
          const mine = state.pods.filter((p) => p.ctrl === owner);
          const ready = mine.filter((p) => p.ready && p.phase === 'Running').length;
          badges(state, [
            { text: `${ready}/${live.replicas} ready`, tone: ready === live.replicas ? 'running' : 'degraded' },
            drift ? { text: 'config drift', tone: 'degraded' } : null,
            { text: live.kind, tone: null },
          ]);
          rows(grid, [
            ['replicas', `${ready} current / ${live.replicas} desired`],
            ['image', live.image],
            ['strategy', live.kind === 'DaemonSet' ? 'RollingUpdate · maxUnavailable 1' : 'RollingUpdate · maxSurge 25%'],
            ['probe', live.probe],
            ['manifest', live.file],
          ]);
          const chips = host.querySelector('.drawer__sect .drawer__labels');
          reconcile(chips, Object.entries(live.selector), {
            key: ([k]) => k,
            create: () => el('div', { class: 'chip chip--selector' }),
            update: (elm, [k, v]) => setText(elm, `${k}=${v}`),
          });
          reconcile(sel, mine, {
            key: (p) => p.id,
            create: (p) => el('button', { class: 'chip', ...hoverId('pod', p.id), onClick: () => store.set({ selection: { kind: 'pod', id: p.id }, drawerTab: 'overview' }) }),
            update: (elm, p) => {
              const ph = PHASE[p.phase] || PHASE.Running;
              setText(elm, `${ph.glyph} ${p.id.split('-').pop()}`);
              elm.className = `chip chip--${ph.tone}`;
            },
          });
          evWrap(state, [w.id, owner]);
        };
      },
    };
  }

  function restart(w) {
    const owner = w.rs ? w.rs.id : w.id;
    const pods = store.get().pods.filter((p) => p.ctrl === owner);
    pods.forEach((p, i) => api.deletePod(p.id, { delay: i * 200 }));
  }

  /* --- service -------------------------------------------------------------------- */

  function svcSubject(s, id) {
    const v = svcById(s, id);
    if (!v) return null;
    return {
      kindLabel: 'SERVICE', name: v.name, hint: v.type,
      glyph: '◌', glyphCls: 'ph-Pending', obj: id,
      logKey: null,
      yaml: serviceYaml(v),
      subtitle: 'a Service owns nothing — it only agrees with labels',
      actions: [
        { label: 'port-forward', run: () => api.log(`$ kubectl port-forward svc/${v.name} ${v.port}:${v.port}`, 'cmd') },
        { label: 'describe', run: () => api.log(`$ kubectl describe svc ${v.name}`, 'cmd') },
        'spacer',
        { label: 'delete', cls: 'btn--danger', run: () => { api.log(`$ kubectl delete svc ${v.name}`, 'cmd'); api.deleteService(v.id); } },
      ],
      overview: (host) => {
        const grid = el('div', { class: 'drawer__grid' });
        host.append(grid);
        host.append(el('div', { class: 'drawer__sect' }, [
          el('div', { class: 'section-label', text: 'Selector' }),
          el('div', { class: 'drawer__labels' }),
          el('div', { class: 'drawer__note', text: 'dashed, never solid: delete this Service and not one pod dies' }),
        ]));
        const eps = el('div', { class: 'drawer__sect' }, [
          el('div', { class: 'section-label', text: 'Endpoints' }),
          el('div', { class: 'drawer__labels' }),
          el('div', { class: 'drawer__note', text: 'a selected pod that is not ready is struck from this list and its edge breaks' }),
        ]);
        host.append(eps);

        const selChips = host.querySelector('.drawer__sect .drawer__labels');
        const epChips = eps.querySelector('.drawer__labels');
        return (state) => {
          const live = svcById(state, id);
          if (!live || live.gone) { close(); return; }
          const { mine, ready } = endpointsFor(state, live, nsPods(state));
          badges(state, [
            { text: `${ready.length}/${mine.length} endpoints`, tone: ready.length === mine.length ? 'running' : 'failed' },
            { text: live.type, tone: null },
            { text: `:${live.port} → :${live.targetPort}`, tone: null },
          ]);
          rows(grid, [
            ['cluster IP', live.clusterIP],
            ['type', live.type],
            ['port', `${live.port}/TCP → ${live.targetPort}`],
            ['dns', `${live.name}.${live.ns}.svc.cluster.local`],
            ['manifest', live.file],
          ]);
          reconcile(selChips, Object.entries(live.selector), {
            key: ([k]) => k,
            create: () => el('div', { class: 'chip chip--selector' }),
            update: (elm, [k, val]) => setText(elm, `${k}=${val}`),
          });
          reconcile(epChips, mine, {
            key: (p) => p.id,
            create: (p) => el('button', {
              class: 'chip',
              ...hoverId('edge', `${id}>${p.id}`),
              onClick: () => store.set({ selection: { kind: 'pod', id: p.id }, drawerTab: 'overview' }),
            }),
            update: (elm, p) => {
              const inList = p.ready && p.phase === 'Running';
              setText(elm, `${p.id.split('-').pop()} · ${inList ? podIP(p) : 'not ready'}`);
              elm.className = `chip ${inList ? '' : 'chip--failed'}`;
              elm.style.textDecoration = inList ? 'none' : 'line-through';
            },
          });
        };
      },
    };
  }

  /* --- node ------------------------------------------------------------------------ */

  function nodeSubject(s, id) {
    const node = (s.nodes || []).find((n) => n.id === id);
    if (!node) return null;
    const index = s.nodes.indexOf(node);
    return {
      kindLabel: 'NODE', name: node.id, hint: node.kubelet,
      glyph: '▣', glyphCls: node.ready ? 'ph-Running' : 'ph-NotReady', obj: id,
      logKey: null,
      yaml: nodeYaml(node),
      subtitle: 'nodes have no owner — they are the floor',
      actions: [
        { label: 'cordon', run: () => api.log(`$ kubectl cordon ${node.id}`, 'cmd') },
        { label: 'drain', run: () => { api.log(`$ kubectl drain ${node.id} --ignore-daemonsets`, 'cmd'); drain(index); } },
        'spacer',
      ],
      overview: (host) => {
        const grid = el('div', { class: 'drawer__grid' });
        host.append(grid);
        const cap = el('div', { class: 'drawer__grid' });
        host.append(cap);
        const hosted = el('div', { class: 'drawer__sect' }, [
          el('div', { class: 'section-label', text: 'Hosted pods' }),
          el('div', { class: 'drawer__labels' }),
          el('div', { class: 'drawer__note', text: 'scheduling decisions land here before readiness does' }),
        ]);
        host.append(hosted);
        const evWrap = eventsBlock(host, 'Scheduling');
        const chips = hosted.querySelector('.drawer__labels');

        return (state) => {
          const mine = state.pods.filter((p) => p.node === index);
          badges(state, [
            { text: node.ready ? 'Ready' : 'NotReady', tone: node.ready ? 'running' : 'failed' },
            { text: `${mine.length} pods`, tone: null },
            { text: `cpu ${node.cpu}%`, tone: node.cpu > 80 ? 'degraded' : null },
          ]);
          rows(grid, [
            ['role', node.role],
            ['internal IP', node.ip],
            ['kubelet', node.kubelet],
            ['runtime', node.runtime],
            ['os image', node.os],
          ]);
          rows(cap, [
            ['capacity', `cpu ${node.capacity.cpu} · mem ${node.capacity.memory} · pods ${node.capacity.pods}`],
            ['allocatable', `cpu ${node.allocatable.cpu} · mem ${node.allocatable.memory} · pods ${node.allocatable.pods}`],
            ['scheduled', `${mine.length} / ${node.allocatable.pods}`],
          ]);
          reconcile(chips, mine, {
            key: (p) => p.id,
            create: (p) => el('button', { class: 'chip', ...hoverId('pod', p.id), onClick: () => store.set({ selection: { kind: 'pod', id: p.id }, drawerTab: 'overview' }) }),
            update: (elm, p) => {
              const ph = PHASE[p.phase] || PHASE.Running;
              setText(elm, `${ph.glyph} ${p.id}`);
              elm.className = `chip chip--${ph.tone}`;
            },
          });
          evWrap(state, null);
        };
      },
    };
  }

  function drain(index) {
    const s = store.get();
    const victims = s.pods.filter((p) => p.node === index && isLive(p));
    victims.forEach((p, i) => api.deletePod(p.id, { delay: i * 200 }));
  }

  /* --- shared blocks ---------------------------------------------------------------- */

  function badges(s, list) {
    const wrap = head.querySelector('.drawer__badges');
    reconcile(wrap, list.filter(Boolean), {
      key: (b, i) => String(i),
      create: () => el('div', { class: 'chip' }),
      update: (elm, b) => {
        setText(elm, b.text);
        elm.className = `chip ${b.tone ? `chip--${b.tone}` : ''}`;
      },
    });
  }

  function rows(grid, pairs) {
    const flat = pairs.flatMap(([k, v, tone]) => [{ k, v, tone }]);
    reconcile(grid, flat, {
      key: (r) => r.k,
      create: () => {
        const frag = el('div', { style: { display: 'contents' } });
        frag.append(el('div', { class: 'drawer__k' }), el('div', { class: 'drawer__v' }));
        return frag;
      },
      update: (elm, r) => {
        setText(elm.firstChild, r.k);
        setText(elm.lastChild, r.v);
        setClass(elm.lastChild, 'drawer__v--warn', r.tone === 'warn');
      },
    });
  }

  /** Events stream, pinned to the bottom and filtered to this object. */
  function eventsBlock(host, title = 'Events') {
    host.append(el('div', { class: 'drawer__evhead' }, [
      el('div', { class: 'section-label', text: title }),
      el('div', { class: 'rule' }),
      el('div', { class: 'mono-micro faint', text: 'live' }),
    ]));
    const list = el('div', { class: 'drawer__events' });
    const empty = el('div', { class: 'drawer__note', style: { padding: '0 16px 16px' }, text: 'no events yet' });
    host.append(list, empty);

    return (state, objOrIds) => {
      const ids = objOrIds == null ? null : [].concat(objOrIds);
      const rowsData = state.events
        .filter((e) => (ids ? ids.includes(e.obj) : true))
        .slice(-8);
      reconcile(list, rowsData, {
        key: (e) => e.id,
        create: () => el('div', { class: 'ev' }, [
          el('div', { class: 'ev__age' }), el('div', { class: 'ev__reason' }), el('div', { class: 'ev__msg' }),
        ]),
        update: (elm, e) => {
          setText(elm.children[0], fmtAge(state.clock - e.at));
          setText(elm.children[1], e.reason);
          elm.children[1].style.color = e.type === 'Warning' ? 'var(--state-degraded)' : 'var(--state-done)';
          setText(elm.children[2], e.msg);
        },
      });
      empty.style.display = rowsData.length ? 'none' : 'block';
    };
  }

  function yamlTab(host, subject) {
    host.append(el('div', { class: 'drawer__yaml', text: subject.yaml }));
    return () => {};
  }

  function logsTab(host, subject) {
    const lines = (subject.logKey && LOG_LINES[subject.logKey]) || ['no container selected'];
    host.append(el('div', { class: 'drawer__logs' }, lines.map((l) => el('div', { text: l }))));
    return () => {};
  }

  function eventsTab(host, subject) {
    const block = eventsBlock(host, 'All events');
    return (state) => block(state, subject.obj ? [subject.obj] : null);
  }

  return { node: root, render };
}

/* --- manifest rendering ------------------------------------------------------------- */

const yamlMap = (obj, indent) =>
  Object.entries(obj).map(([k, v]) => `${' '.repeat(indent)}${k}: ${v}`).join('\n');

function podYaml(s, pod, w, labels) {
  const node = nodeByIndex(pod.node);
  return [
    'apiVersion: v1',
    'kind: Pod',
    'metadata:',
    `  name: ${pod.id}`,
    `  namespace: ${s.ns}`,
    '  labels:',
    yamlMap(labels, 4),
    w && w.rs ? `  ownerReferences:\n    - kind: ReplicaSet\n      name: ${w.rs.name}\n      controller: true` : '',
    'spec:',
    `  nodeName: ${node ? node.id : '<unscheduled>'}`,
    '  containers:',
    `    - name: ${w ? w.name : 'app'}`,
    `      image: ${w ? w.image : 'unknown'}`,
    '      ports:',
    `        - containerPort: ${w ? w.port : 80}`,
    '      readinessProbe:',
    `        httpGet: { path: /healthz, port: ${w ? w.port : 80} }`,
    'status:',
    `  phase: ${pod.phase === 'NotReady' ? 'Running' : pod.phase}`,
    `  podIP: ${pod.node == null ? '<none>' : podIP(pod)}`,
    '  conditions:',
    `    - type: Ready\n      status: "${pod.ready ? 'True' : 'False'}"`,
    `  restartCount: ${pod.restarts}`,
  ].filter(Boolean).join('\n');
}

function workloadYaml(w, isRs) {
  return [
    `apiVersion: apps/v1`,
    `kind: ${isRs ? 'ReplicaSet' : w.kind}`,
    'metadata:',
    `  name: ${isRs ? w.rs.name : w.name}`,
    `  namespace: ${w.ns}`,
    'spec:',
    w.kind === 'DaemonSet' ? '' : `  replicas: ${w.replicas}`,
    '  selector:',
    '    matchLabels:',
    yamlMap(w.selector, 6),
    '  template:',
    '    metadata:',
    '      labels:',
    yamlMap(w.labels, 8),
    '    spec:',
    '      containers:',
    `        - name: ${w.name}`,
    `          image: ${w.image}`,
    '          ports:',
    `            - containerPort: ${w.port}`,
  ].filter(Boolean).join('\n');
}

function serviceYaml(v) {
  return [
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: ${v.name}`,
    `  namespace: ${v.ns}`,
    'spec:',
    `  type: ${v.type}`,
    `  clusterIP: ${v.clusterIP}`,
    '  selector:',
    yamlMap(v.selector, 4),
    '  ports:',
    `    - port: ${v.port}`,
    `      targetPort: ${v.targetPort}`,
    '      protocol: TCP',
  ].join('\n');
}

function nodeYaml(n) {
  return [
    'apiVersion: v1',
    'kind: Node',
    'metadata:',
    `  name: ${n.id}`,
    '  labels:',
    `    kubernetes.io/role: ${n.role}`,
    `    kubernetes.io/os: linux`,
    'status:',
    '  capacity:',
    yamlMap(n.capacity, 4),
    '  allocatable:',
    yamlMap(n.allocatable, 4),
    '  nodeInfo:',
    `    kubeletVersion: ${n.kubelet}`,
    `    containerRuntimeVersion: ${n.runtime}`,
    `    osImage: ${n.os}`,
  ].join('\n');
}
