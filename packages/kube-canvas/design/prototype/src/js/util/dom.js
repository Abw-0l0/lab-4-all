/* Minimal DOM helpers.
 *
 * The one non-obvious piece is `reconcile`. Every transition in the motion spec
 * (pod translate, edge retract, phase swap) is a CSS transition on a property of
 * a persistent element. If a render tore down and rebuilt the subtree, the
 * browser would have nothing to interpolate from and every beat would snap. So
 * lists are reconciled by key: an element is created once, then mutated in place
 * for the rest of its life.
 */

/** Create an element. `spec` may set class, text, html, style, dataset, attrs and on* handlers. */
export function el(tag, spec = {}, children = []) {
  const node = document.createElement(tag);
  apply(node, spec);
  for (const child of children) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function apply(node, spec) {
  for (const [k, v] of Object.entries(spec)) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') setText(node, v);
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'style') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v);
  }
  return node;
}

/** Write text only when it actually changed — avoids clobbering selection and layout. */
export function setText(node, text) {
  const next = text == null ? '' : String(text);
  if (node.textContent !== next) node.textContent = next;
}

/** Toggle a class without churning the class list. */
export function setClass(node, name, on) {
  node.classList.toggle(name, !!on);
}

/** Set a style property only on change. */
export function setStyle(node, prop, value) {
  if (node.style[prop] !== value) node.style[prop] = value;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * Keyed list reconciliation against a container.
 *
 *   reconcile(container, items, {
 *     key:    item => item.id,
 *     create: item => el('div', ...),   // called once per key
 *     update: (node, item) => {...},    // called every render
 *   })
 *
 * Elements keep their identity across renders, so in-flight CSS transitions
 * survive. Order is corrected only when it has actually drifted.
 */
export function reconcile(container, items, { key, create, update }) {
  let pool = container.__kcPool;
  if (!pool) pool = container.__kcPool = new Map();

  const seen = new Set();
  let cursor = container.firstChild;

  items.forEach((item, i) => {
    const k = String(key(item, i));
    seen.add(k);
    let node = pool.get(k);
    if (!node) {
      node = create(item, i);
      node.__kcKey = k;
      pool.set(k, node);
    }
    if (node !== cursor) {
      container.insertBefore(node, cursor);
    } else {
      cursor = cursor.nextSibling;
    }
    if (update) update(node, item, i);
  });

  for (const [k, node] of pool) {
    if (seen.has(k)) continue;
    node.remove();
    pool.delete(k);
  }
  return container;
}
