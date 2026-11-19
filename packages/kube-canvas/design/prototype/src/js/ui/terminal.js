/* The terminal. A real prompt, because the specification promises one: the empty
 * state tells you to run a command and the error state says the shell still works
 * when the API server does not.
 */

import { el, reconcile, setText, setClass } from '../util/dom.js';
import { LOG_LINES } from '../data/fixtures.js';
import { workloadOf, podById } from '../model/cluster.js';

export function createTerminal({ store, shell }) {
  const shellTab = el('button', { class: 'terminal__tab', text: 'zsh', onClick: () => store.set({ termTab: 'shell' }) });
  const logsTab  = el('button', { class: 'terminal__tab', text: 'logs', onClick: () => store.set({ termTab: 'logs' }) });
  const collapse = el('button', { class: 'mono', style: { fontSize: '10px', color: 'var(--text-ghost)' } });

  const lines = el('div');
  const input = el('input', {
    class: 'terminal__input', spellcheck: 'false', autocomplete: 'off',
    'aria-label': 'shell input', placeholder: '',
  });
  const prompt = el('div', { class: 'terminal__prompt' }, [
    el('span', { class: 'terminal__promptmark' }),
    input,
    el('div', { class: 'terminal__caret' }),
  ]);
  const body = el('div', { class: 'terminal__body' }, [lines, prompt]);

  const root = el('div', { class: 'terminal' }, [
    el('div', { class: 'terminal__tabs' }, [shellTab, logsTab, el('div', { class: 'grow' }), collapse]),
    body,
  ]);

  collapse.addEventListener('click', () => store.set({ termCollapsed: !store.get().termCollapsed }));
  body.addEventListener('click', (ev) => { if (ev.target === body || ev.target === lines) input.focus(); });

  /* history, the one thing a shell must not get wrong */
  const history = [];
  let cursor = -1;

  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      const value = input.value;
      input.value = '';
      if (value.trim()) { history.push(value.trim()); cursor = history.length; }
      shell.run(value);
      ev.preventDefault();
      return;
    }
    if (ev.key === 'ArrowUp') {
      if (!history.length) return;
      cursor = Math.max(0, cursor - 1);
      input.value = history[cursor];
      ev.preventDefault();
      return;
    }
    if (ev.key === 'ArrowDown') {
      if (!history.length) return;
      cursor = Math.min(history.length, cursor + 1);
      input.value = cursor === history.length ? '' : history[cursor];
      ev.preventDefault();
      return;
    }
    if (ev.key === 'l' && (ev.ctrlKey || ev.metaKey)) {
      store.set({ term: [] });
      ev.preventDefault();
    }
  });

  let lastCount = -1;

  function render(s) {
    setClass(root, 'is-collapsed', s.termCollapsed);
    setText(collapse, s.termCollapsed ? '▴ expand terminal' : '▾ collapse terminal');
    shellTab.setAttribute('aria-selected', String(s.termTab !== 'logs'));
    logsTab.setAttribute('aria-selected', String(s.termTab === 'logs'));

    const pod = s.selection && s.selection.kind === 'pod' ? podById(s, s.selection.id) : null;
    setText(logsTab, pod ? `logs: ${pod.id.split('-').slice(0, 2).join('-')}` : 'logs');
    setText(root.querySelector('.terminal__promptmark'), `➜ ${s.ns === 'default' ? 'shop' : s.ns}`);

    if (s.termTab === 'logs') {
      prompt.style.display = 'none';
      const w = pod ? workloadOf(s, pod.ctrl) : null;
      const text = (w && LOG_LINES[w.name]) || ['select a pod on the canvas to tail its container'];
      reconcile(lines, text.map((t, i) => ({ id: `log${i}`, text: t, color: 'var(--text-dim)' })), rowSpec());
      lastCount = -1;
      return;
    }

    prompt.style.display = '';
    reconcile(lines, s.term, rowSpec());

    /* stay pinned to the bottom while new output lands */
    if (s.term.length !== lastCount) {
      lastCount = s.term.length;
      body.scrollTop = body.scrollHeight;
    }
  }

  const rowSpec = () => ({
    key: (l) => l.id,
    create: () => el('div', { class: 'terminal__line' }),
    update: (node, l) => { setText(node, l.text); node.style.color = l.color; },
  });

  return { node: root, render, focus: () => input.focus() };
}
