/* Empty and error states. Section 03.
 *
 * Both replace the canvas area only. The rail, legend and terminal stay live in
 * both — in the error state that is the whole point, because the shell is how you
 * fix it.
 */

import { el, setText } from '../util/dom.js';
import { CLUSTER, NAMESPACES } from '../data/fixtures.js';
import { nsPods, isLive } from '../model/cluster.js';

export function createEmptyState({ store, api, shell }) {
  const title = el('div', { class: 'empty__title' });
  const foot = el('div', { class: 'empty__foot' });
  const applyBtn = el('button', { class: 'btn', style: { fontSize: '12px', padding: '8px 12px' } });
  const switchBtn = el('button', { class: 'btn btn--quiet', style: { fontSize: '12px', padding: '8px 12px' }, text: 'switch namespace' });

  const root = el('div', { class: 'state state--empty' }, [
    el('div', { class: 'empty' }, [
      el('div', { class: 'empty__slots' }, [el('i'), el('i'), el('i')]),
      title,
      el('div', {
        class: 'empty__body pretty',
        text: 'The cluster is reachable and three nodes are Ready. There is nothing scheduled here yet. Apply a manifest from the rail, or run a command below — whatever appears will animate in.',
      }),
      el('div', { class: 'empty__actions' }, [applyBtn, switchBtn]),
      foot,
    ]),
  ]);

  applyBtn.addEventListener('click', () => shell.run(applyBtn.dataset.cmd));
  switchBtn.addEventListener('click', () => {
    const s = store.get();
    const i = NAMESPACES.indexOf(s.ns);
    const next = NAMESPACES[(i + 1) % NAMESPACES.length];
    store.set({ ns: next, selection: null });
    api.log(`$ kubectl config set-context --current --namespace=${next}`, 'cmd');
  });

  function render(s) {
    title.innerHTML = '';
    title.append('Namespace ', el('span', { text: s.ns }), ' is empty');
    const dir = s.ns === 'default' ? 'shop/' : `${s.ns}/`;
    const cmd = `kubectl apply -f ${dir}`;
    applyBtn.dataset.cmd = cmd;
    setText(applyBtn, cmd);
    const ready = s.nodes.filter((n) => n.ready).length;
    setText(foot, `watching · ${nsPods(s).filter(isLive).length} objects · ${ready} nodes Ready`);
  }

  return { node: root, render };
}

export function createErrorState({ store, api, shell }) {
  const rows = el('div', { class: 'err__list' });
  const attempts = el('div', { class: 'err__why', style: { color: 'var(--text-faint)' } });

  const mk = (cls, icon, iconStyle, what, why, whyColor) => el('div', { class: `err__row ${cls}` }, [
    el('div', { class: 'err__icon', style: iconStyle, text: icon }),
    el('div', { class: 'err__what', text: what }),
    why === null ? attempts : el('div', { class: 'err__why', style: { color: whyColor }, text: why }),
  ]);

  rows.append(
    mk('err__row--bad', '✕',
      { border: '1.5px solid var(--state-failed)', color: 'var(--state-failed)' },
      CLUSTER.kubeconfig, 'not found', 'var(--state-failed)'),
    mk('err__row--warn', '◐',
      { border: '1.5px dashed var(--deg-bc)', color: 'var(--state-degraded)' },
      CLUSTER.server, 'connection refused', 'var(--state-degraded)'),
    mk('', '○',
      { border: '1.5px dotted var(--idle-bc)', color: 'var(--state-idle)' },
      'retrying every 3s', null),
  );

  const create = el('button', { class: 'btn', style: { fontSize: '12px', padding: '8px 12px' }, text: 'kind create cluster' });
  const choose = el('button', { class: 'btn btn--quiet', style: { fontSize: '12px', padding: '8px 12px' }, text: 'choose kubeconfig…' });
  const retry = el('button', { class: 'btn btn--quiet', style: { fontSize: '12px', padding: '8px 12px' }, text: 'retry now' });

  create.addEventListener('click', () => shell.run('kind create cluster'));
  choose.addEventListener('click', () => api.log('· kubeconfig picker is not wired up in this build', 'hint'));
  retry.addEventListener('click', () => {
    store.set((s) => ({ attempts: (s.attempts || 1) + 1 }));
    api.log(`$ kubectl cluster-info  # attempt ${store.get().attempts}`, 'cmd');
    api.log('E0827 couldn\'t get current server API group list: connection refused', 'err');
  });

  /* mounted under the canvas so the frozen graph reads through it */
  const wash = el('div', { class: 'state--wash' });

  const root = el('div', { class: 'state state--error' }, [
    el('div', { class: 'err' }, [
      el('div', { class: 'err__head' }, [
        el('div', { class: 'err__mark', text: '✕' }),
        el('div', { class: 'err__title', text: 'No cluster to watch' }),
      ]),
      el('div', { class: 'err__body pretty', text: 'kube-canvas could not reach an API server. Everything below the canvas still works — the terminal is a normal shell, so you can fix this from here.' }),
      rows,
      el('div', { class: 'err__actions' }, [create, choose, retry]),
      el('div', { class: 'err__note pretty', text: 'The last known graph stays on screen behind this panel at 12% opacity, frozen and desaturated, so you can see what you lost sight of.' }),
    ]),
  ]);

  function render(s) {
    setText(attempts, `attempt ${s.attempts || 1}`);
  }

  return { node: root, wash, render };
}
