// ===== Simulated JavaScript runtime that records steps =====
// Every JavaScript lab uses this file. simulate(src, acorn) records the event-loop view (stack, queues, console).
// simulate(src, acorn, { detail: true }) also records scopes, heap objects, promises, paused functions and modules,
// and tags each step so a lab can keep only the ones it needs. See runtime.d.ts for the shapes.
const MAX_STEPS = 1500;
const MAX_DETAIL_STEPS = 3000;
const MAX_DETAIL_DEPTH = 150; // every step copies the whole picture, so deep stacks get slow

class SimError extends Error {}
class ReturnSignal { constructor(v) { this.value = v; } }
class BreakSignal {}
class ContinueSignal {}
class ThrowSignal { constructor(v) { this.value = v; } }

/** marks a let/const/class binding that exists but has not been initialised yet */
const TDZ = Symbol('tdz');
/** an imported name: a live link to the exporting module's own binding */
class Link { constructor(env, name) { this.env = env; this.name = name; } }

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** side table for simulated objects: { proto, accessors, hidden, frozen, label, name } */
const META = new WeakMap();
const metaOf = o => { let m = META.get(o); if (!m) META.set(o, m = {}); return m; };
const hide = (o, k) => { const m = metaOf(o); (m.hidden = m.hidden || new Set()).add(k); };
/** own enumerable keys, without class methods, private fields and other hidden ones */
const ownKeys = o => { const h = META.get(o)?.hidden; const ks = Object.keys(o); return h ? ks.filter(k => !h.has(k)) : ks; };

class Env {
  constructor(parent, kind = 'block', node = null, label = '') { this.parent = parent; this.vars = new Map(); this.kinds = new Map(); this.kind = kind; this.node = node; this.label = label; }
  declare(n, v, kind) { this.vars.set(n, v); if (kind) this.kinds.set(n, kind); }
  find(n) { let e = this; while (e) { if (e.vars.has(n)) return e; e = e.parent; } return null; }
  root() { let g = this; while (g.parent) g = g.parent; return g; }
  isStrict() { for (let e = this; e; e = e.parent) if (e.strict) return true; return false; }
  get(n) {
    const e = this.find(n);
    if (!e) { const w = this.root().win; if (w && hasOwn(w, n)) return w[n]; throw jsError('ReferenceError', n + ' is not defined'); }
    const v = e.vars.get(n);
    if (v instanceof Link) return v.env.get(v.name);
    if (v === TDZ) throw jsError('ReferenceError', n === 'this' ? "Must call super constructor in derived class before accessing 'this' or returning from derived constructor" : "Cannot access '" + (n === '*default*' ? 'default' : n) + "' before initialization");
    return v;
  }
  set(n, v) {
    const e = this.find(n);
    if (!e) { if (this.isStrict()) throw jsError('ReferenceError', n + ' is not defined'); this.root().declare(n, v, 'implicit'); return; }
    if (e.vars.get(n) === TDZ) throw jsError('ReferenceError', "Cannot access '" + n + "' before initialization");
    if (e.kinds.get(n) === 'const' || e.kinds.get(n) === 'import') throw jsError('TypeError', 'Assignment to constant variable.');
    e.vars.set(n, v);
  }
}

class Closure {
  constructor(node, env, name) {
    this.node = node; this.env = env; this.name = name || ''; this.isAsync = !!node.async; this.isGen = !!node.generator; this.isArrow = node.type === 'ArrowFunctionExpression';
    /** user-set and static properties */
    this.props = {};
  }
}
class Native { constructor(name, fn, opts = {}) { this.name = name; this.fn = fn; this.show = !!opts.show; this.gen = !!opts.gen; this.refs = opts.refs; } }
/** a paused or running async function or generator call */
class Coroutine { constructor(kind, label, ctx) { this.kind = kind; this.label = label; this.ctx = ctx; this.state = 'ready'; this.line = 0; } }
class GenObj { constructor(fn, co, gen) { this.fn = fn; this.co = co; this.gen = gen; } }
/** Map, Set, WeakMap and WeakSet */
class Collection { constructor(kind) { this.kind = kind; this.m = new Map(); } }
class WeakRefObj { constructor(target) { this.target = target; } }
/** built-in iterator (arrays, strings, maps, sets) */
class IterObj { constructor(label, it) { this.label = label; this.it = it; } }
class Namespace { constructor(mod) { this.mod = mod; } }

const isObj = v => (typeof v === 'object' && v !== null) || typeof v === 'function';
/** real RegExp and Date objects: their built-in methods are called directly */
const isHost = v => v instanceof RegExp || v instanceof Date;
const isFn = v => v instanceof Closure || v instanceof Native;
/** values whose fields are simulator internals, not user properties */
const isExotic = v => v instanceof SimPromise || v instanceof GenObj || v instanceof Collection || v instanceof WeakRefObj || v instanceof IterObj || v instanceof Namespace;
/** where a value's own user-visible properties live */
const bagOf = v => v instanceof Closure ? v.props : v instanceof Native ? (v.statics || null) : isExotic(v) || isHost(v) ? (META.get(v)?.bag || null) : v;
/** own enumerable names, getters included */
const enumKeysOf = o => { const m = META.get(o); if (o instanceof Namespace) Object.values(bagOf(o)); /* listing the names throws while one is not ready */ return [...ownKeys(bagOf(o) || {}), ...[...(m?.accessors?.keys() || [])].filter(k => typeof k === 'string' && !m.hidden?.has(k))]; };
const toKey = k => (isObj(k) ? str(k) : k);

function makeErr(name, message) { return { __err: true, name, message }; }
function jsError(name, message) { return new ThrowSignal(makeErr(name, message)); }

class SimPromise {
  constructor(rt, origin = 'internal', info = {}) {
    this.rt = rt; this.state = 'pending'; this.value = undefined; this.reactions = []; this.handled = false; this.locked = false;
    this.origin = origin; this.label = info.label || ''; this.parents = info.parents || []; this.line = rt.line;
    if (rt.detail) rt.plist.push(this);
  }
  resolveFn(x) { if (this.locked) return; this.locked = true; this._resolve(x); }
  rejectFn(e) { if (this.locked) return; this.locked = true; this._reject(e); }
  _resolve(x) {
    if (x === this) return this._reject(makeErr('TypeError', 'Chaining cycle detected for promise'));
    if (x instanceof SimPromise) {
      const outer = this;
      this.adopts = x;
      this.rt.queueMicro({
        refs: [this, x],
        kind: 'micro', internal: true, label: 'adopt promise',
        note: 'Internal microtask: the outer promise subscribes to the promise it was resolved with. This hidden step is why returning a promise from .then() costs extra ticks.',
        run() { x.addReaction({ type: 'internal', label: 'settle promise', target: outer, onF: v => outer._fulfill(v), onR: e => outer._reject(e) }); }
      }, 'The promise was resolved with another promise, so an internal “adopt promise” job is queued as a microtask.');
      return;
    }
    const then = isObj(x) && !isExotic(x) && !isFn(x) && !isHost(x) ? this.rt.findProp(x, 'then')?.value : undefined;
    if (isFn(then)) {
      const outer = this, rt = this.rt; let used = false; const once = f => new Native(f, ([v]) => { if (used) return; used = true; if (f === 'resolve') outer._resolve(v); else outer._reject(v); }, { refs: [outer] });
      rt.queueMicro({ refs: [this, x], label: 'call then()', run(t) {
        try { rt.runSync(rt.callFn(then, [once('resolve'), once('reject')], x, { frameId: t.id, kind: 'micro', sub: 'microtask', rule: 'method', enterNote: 'The value has its own then() method, so the promise calls it to get the real result.' })); }
        catch (e) { if (!(e instanceof ThrowSignal)) throw e; if (!used) { used = true; outer._reject(e.value); } }
      } }, 'The promise was resolved with an object that has a then() method, so a job to call it is queued.');
      return;
    }
    this._fulfill(x);
  }
  _fulfill(v) { if (this.state !== 'pending') return; this.state = 'fulfilled'; this.value = v; this._settled(); this._trigger(); }
  _reject(e) {
    if (this.state !== 'pending') return; this.state = 'rejected'; this.value = e;
    if (!this.reactions.length && !this.handled) this.rt.pendingRejections.push(this);
    this._settled();
    this._trigger();
  }
  /** detail mode: say that this promise just changed state */
  _settled() {
    const rt = this.rt;
    if (!rt.detail || this.origin === 'internal' || this.origin === 'resolve' || this.origin === 'reject') return;
    rt.hold = [this];
    rt.say(rt.promiseName(this) + ' is now ' + this.state + (this.state === 'fulfilled' ? ' with ' : ': ') + rt.short(fmt(this.value, true), 30) + '.', 'settle');
  }
  _trigger() {
    const rs = this.firing = this.reactions; this.reactions = [];
    while (rs.length) { const r = rs.shift(); this.rt.hold = [this]; this.rt.queueReaction(r, this.state, this.value); }
  }
  addReaction(r) { this.handled = true; if (this.state === 'pending') this.reactions.push(r); else this.rt.queueReaction(r, this.state, this.value); }
  static resolved(rt, v) { if (v instanceof SimPromise) return v; const p = new SimPromise(rt); p.resolveFn(v); return p; }
}

function truthy(v) { return !!v; }

/** class or constructor name of an object made with new, or '' */
function className(v) {
  const p = META.get(v)?.proto;
  if (!p) return '';
  for (let c = p; c; c = META.get(c)?.proto) if (hasOwn(c, 'constructor') && isFn(c.constructor)) return c.constructor.name === 'Object' ? '' : c.constructor.name;
  return '';
}
function fmt(v, nested, seen = []) {
  if (typeof v === 'string') return nested ? "'" + v + "'" : v;
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return Object.is(v, -0) ? '-0' : String(v);
  if (v instanceof Closure) return v.isClass ? 'class ' + (v.name || '(anonymous)') : 'ƒ ' + (v.name || 'anonymous') + '()';
  if (v instanceof Native) return 'ƒ ' + v.name + '() { [native code] }';
  if (typeof v !== 'object') return String(v);
  if (isHost(v)) return v instanceof Date ? (isNaN(v) ? 'Invalid Date' : v.toISOString()) : String(v);
  if (seen.includes(v)) return '[Circular]';
  const next = [...seen, v];
  if (v instanceof SimPromise) return v.state === 'pending' ? 'Promise {<pending>}' : 'Promise {<' + v.state + '>: ' + fmt(v.value, true, next) + '}';
  if (v instanceof GenObj) return (v.fn.name || 'generator') + ' {<' + (v.co.state === 'done' ? 'closed' : v.co.state === 'running' ? 'running' : 'suspended') + '>}';
  if (v instanceof WeakRefObj) return 'WeakRef {}';
  if (v instanceof IterObj) return v.label + ' {}';
  if (v instanceof Namespace) return 'Module { ' + ownKeys(bagOf(v)).join(', ') + ' }';
  if (v instanceof Collection) {
    if (v.kind.startsWith('Weak')) return v.kind + ' {…}';
    return v.kind + '(' + v.m.size + ') {' + [...v.m].map(([k, x]) => (v.kind === 'Map' ? fmt(k, true, next) + ' => ' : '') + fmt(x, true, next)).join(', ') + '}';
  }
  if (META.get(v)?.window) return 'Window {…}';
  if (Array.isArray(v)) return '[' + v.slice(0, v.length > 30 ? 10 : 30).map(x => fmt(x, true, next)).join(', ') + (v.length > 30 ? ', … ' + (v.length - 10) + ' more' : '') + ']';
  if (v.__err) return v.name + ': ' + v.message;
  const cls = className(v), pre = cls ? cls + ' ' : '';
  const ks = ownKeys(v).filter(k => !(v[k] instanceof Native));
  const acc = [...(META.get(v)?.accessors?.keys() || [])].filter(k => typeof k === 'string' && !META.get(v).hidden?.has(k));
  if (!ks.length && !acc.length) return pre + '{}';
  return pre + '{ ' + [...ks.map(k => k + ': ' + fmt(v[k], true, next)), ...acc.map(k => k + ': [Getter/Setter]')].join(', ') + ' }';
}
/** what Object.prototype.toString prints */
const tagOf = v => '[object ' + (v instanceof GenObj ? 'Generator' : v instanceof Collection ? v.kind : 'Object') + ']';
function str(v) {
  if (Array.isArray(v)) return v.map(x => x == null ? '' : str(x)).join(',');
  if (v && typeof v === 'object' && !isFn(v) && !(v instanceof SimPromise) && !v.__err && !isHost(v)) return tagOf(v);
  return fmt(v, false);
}

class Runtime {
  constructor(src, opts = {}) {
    this.detail = !!opts.detail; this.autoGc = !!opts.gc;
    this.src = src; this.steps = []; this.stack = []; this.webapis = []; this.micro = []; this.macro = []; this.out = [];
    this.now = 0; this.idc = 0; this.line = 0; this.phase = 'sync'; this.noteBuf = null; this.pendingRejections = [];
    this.timerHandles = new Map(); this.timerSeq = 0;
    this.plist = []; this.coros = []; this.mods = []; this.hold = []; this.uses = []; this.ids = new WeakMap(); this.known = new Map(); this.knownEnvs = new Map(); this.captures = new WeakMap();
    this.global = new Env(null, 'global'); this.setupGlobals();
    this.builtins = new Set(this.global.vars.keys());
    for (const [n, v] of this.global.vars) if (isObj(v) && !isFn(v) && v !== this.win) { const m = metaOf(v); m.builtin = m.global = true; m.label = n; } // console, Math, JSON…
  }
  uid(p) { return p + (++this.idc); }
  snap(note, tag = 'line', focus) {
    const max = this.detail ? MAX_DETAIL_STEPS : MAX_STEPS;
    if (this.steps.length >= max) throw new SimError('Stopped after ' + max + ' steps. Is there an infinite loop? Try a shorter example.');
    const step = {
      note, line: this.line, phase: this.phase, now: this.now,
      stack: this.stack.map(f => ({ id: f.id, label: f.label, kind: f.kind, sub: f.sub })),
      webapis: this.webapis.map(w => ({ id: w.id, label: w.label, kind: w.kind, sub: w.sub })),
      micro: this.micro.map(t => ({ id: t.id, label: t.label, kind: t.kind, sub: t.sub })),
      macro: this.macro.map(t => ({ id: t.id, label: t.label, kind: t.kind, sub: t.sub })),
      out: this.out.slice()
    };
    if (this.detail) {
      const refs = (cards, list) => cards.forEach((c, i) => { c.refs = ((list[i].task || list[i]).refs || []).map(v => this.idOf(v instanceof Coroutine ? v.promise : v)).filter(Boolean); });
      refs(step.webapis, this.webapis); refs(step.micro, this.micro); refs(step.macro, this.macro);
      step.tag = tag; if (focus) step.focus = focus; step.uses = this.uses; this.uses = []; this.peek = true; Object.assign(step, this.inspect()); this.peek = false;
    }
    this.steps.push(step);
    this.hold = [];
  }
  /** a step that only detail mode records */
  d(tag, note, focus) { if (this.detail && !this.quiet) this.say(note, tag, focus); }
  // Notes produced while a native function is on the stack get merged into its "pop" step.
  say(note, tag, focus) { if (this.noteBuf) this.noteBuf.push(note); else this.snap(note, tag, focus); }
  src_(node) { return this.src.slice(node.start, node.end); }
  short(s, n = 30) { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  /** ends a sentence once, also when the message already has a full stop */
  dot(s) { return /[.!?]$/.test(s) ? s : s + '.'; }
  fnLabel(fn) {
    if (fn instanceof Native && fn.bound) return this.fnLabel(fn.bound);
    if (fn instanceof Closure) return fn.name ? fn.name : this.short(this.src_(fn.node), 28);
    if (fn instanceof Native) return fn.name;
    return 'callback';
  }
  push(frame) {
    if (this.detail && this.stack.length >= MAX_DETAIL_DEPTH) throw new RangeError('Maximum call stack size exceeded');
    this.stack.push(frame);
  }
  pop(id) { const i = this.stack.findIndex(f => f.id === id); if (i >= 0) this.stack.splice(i, 1); }
  log(text, level = 'log') { this.out.push({ id: this.uid('o'), text, level }); }

  // ---------- queues ----------
  queueMicro(task, note) { task.id = task.id || this.uid('m'); task.kind = 'micro'; task.sub = task.sub || (task.internal ? 'internal job' : 'microtask'); this.micro.push(task); this.say(note, 'queue'); }
  queueReaction(r, state, value) {
    const rt = this;
    if (r.type === 'internal') {
      this.queueMicro({ refs: [value, r.target], internal: true, label: r.label, note: 'Internal microtask: ' + (r.label === 'settle promise' ? 'the outer promise takes on the inner promise\u2019s result.' : 'promise bookkeeping step.'),
        run() { (state === 'fulfilled' ? r.onF : r.onR)(value); } },
        'A promise settled, so an internal “' + r.label + '” job is queued as a microtask.');
      return;
    }
    if (r.type === 'await') {
      this.queueMicro({ refs: [value, r.co], label: 'resume ' + r.fnLabel, sub: 'after await', run(t) { r.resume(t, value, state === 'rejected'); } },
        'The awaited value is ready, so “resume ' + r.fnLabel + '” is queued in the microtask queue.');
      return;
    }
    // .then / .catch / .finally reaction
    const handler = state === 'fulfilled' ? r.onF : r.onR;
    const callable = isFn(handler);
    if (!callable) {
      this.queueMicro({ refs: [value, r.derived], internal: true, label: state === 'fulfilled' ? 'pass value' : 'pass error',
        note: 'There is no handler for this outcome, so the ' + (state === 'fulfilled' ? 'value' : 'error') + ' passes through to the next promise in the chain.',
        run() { if (state === 'fulfilled') r.derived.resolveFn(value); else r.derived.rejectFn(value); } },
        'The promise ' + (state === 'fulfilled' ? 'fulfilled' : 'rejected') + ', but this link of the chain has no matching handler. A pass-through job is queued.');
      return;
    }
    const lab = this.fnLabel(handler);
    this.queueMicro({ refs: [handler, value, r.derived], label: lab, sub: '.' + r.method + '() callback', run(t) {
      rt.settles = r.method === 'finally' ? [r.derived, value] : [r.derived];
      try {
        const args = r.method === 'finally' ? [] : [value];
        const res = rt.runSync(rt.callFn(handler, args, undefined, { frameId: t.id, kind: 'micro', sub: 'microtask',
          rule: 'callback', enterNote: 'The event loop takes the .' + r.method + '() callback from the microtask queue and pushes it onto the call stack.' }));
        if (r.method === 'finally') { if (state === 'fulfilled') r.derived.resolveFn(value); else r.derived.rejectFn(value); }
        else r.derived.resolveFn(res);
      } catch (e) { if (e instanceof ThrowSignal) r.derived.rejectFn(e.value); else throw e; }
      finally { rt.settles = null; }
    } }, 'The promise is ' + state + ', so its .' + r.method + '() callback is queued in the microtask queue.');
  }
  addTimer(cb, delay, args) {
    const id = this.uid('t'); const handle = ++this.timerSeq; const rt = this;
    const label = this.fnLabel(cb);
    const task = { refs: [cb, ...args], id, kind: 'timer', label, sub: delay + 'ms timer', run(t) {
      rt.timerHandles.delete(handle);
      rt.runSync(rt.callFn(cb, args, undefined, { frameId: t.id, kind: 'timer', sub: 'macrotask', rule: 'callback',
        enterNote: 'The event loop takes the timer callback from the macrotask queue and pushes it onto the call stack.' }));
    } };
    this.webapis.push({ id, kind: 'timer', label, sub: delay + 'ms timer', fireAt: this.now + delay, seq: this.idc, task,
      doneNote: 'The ' + delay + 'ms timer is done. Its callback moves from Web APIs to the macrotask queue, where it waits for the call stack to be empty.' });
    this.timerHandles.set(handle, id);
    return handle;
  }

  // ---------- globals ----------
  setupGlobals() {
    const rt = this, g = this.global;
    const logger = level => new Native('console.' + level, function (args) {
      rt.log(args.map(a => fmt(a, false)).join(' '), level);
      rt.say('Prints “' + rt.short(args.map(a => fmt(a, false)).join(' '), 40) + '” to the console.', 'log');
    }, { show: true });
    this.win = {}; metaOf(this.win).window = true; g.win = this.win;
    g.declare('window', this.win); g.declare('globalThis', this.win);
    g.declare('console', { log: logger('log'), info: logger('log'), warn: logger('warn'), error: logger('error') });
    g.declare('undefined', undefined); g.declare('NaN', NaN); g.declare('Infinity', Infinity);
    g.declare('this', this.win);
    g.declare('setTimeout', new Native('setTimeout', function (args) {
      const [cb, d = 0, ...rest] = args; const delay = Math.max(0, Number(d) || 0);
      if (!isFn(cb)) throw jsError('TypeError', 'setTimeout needs a function');
      const h = rt.addTimer(cb, delay, rest);
      rt.say('setTimeout hands the callback to the browser\u2019s timer (Web APIs) for ' + delay + 'ms and returns right away. JavaScript does not wait for it.', 'timer');
      return h;
    }, { show: true }));
    g.declare('clearTimeout', new Native('clearTimeout', function ([h]) {
      const id = rt.timerHandles.get(h);
      if (id) { rt.webapis = rt.webapis.filter(w => w.id !== id); rt.macro = rt.macro.filter(t => t.id !== id); rt.timerHandles.delete(h); rt.say('clearTimeout cancels the timer, so its callback will never run.', 'timer'); }
      else rt.say('clearTimeout: that timer already ran or never existed, so nothing happens.', 'timer');
    }, { show: true }));
    g.declare('setInterval', new Native('setInterval', function () { throw new SimError('setInterval isn\u2019t supported in this visualizer yet. Use setTimeout instead.'); }));
    g.declare('queueMicrotask', new Native('queueMicrotask', function ([cb]) {
      rt.queueMicro({ refs: [cb], label: rt.fnLabel(cb), sub: 'microtask', run(t) {
        rt.runSync(rt.callFn(cb, [], undefined, { frameId: t.id, kind: 'micro', sub: 'microtask', rule: 'callback', enterNote: 'The event loop takes the callback from the microtask queue and pushes it onto the call stack.' }));
      } }, 'queueMicrotask puts the callback straight into the microtask queue.');
    }, { show: true }));
    g.declare('fetch', new Native('fetch', function ([url]) {
      const p = new SimPromise(rt, 'fetch', { label: 'fetch()' }); const id = rt.uid('n'); const delay = 120;
      const u = String(url);
      const task = { refs: [p], id, kind: 'net', label: 'response ' + rt.short(u, 18), sub: 'network task', internal: true,
        note: 'The event loop runs the network task: the fetch promise is fulfilled with the response.',
        run() {
          const resp = { ok: true, status: 200, url: u };
          resp.json = new Native('json', function () {
            const jp = new SimPromise(rt, 'json', { label: 'res.json()' }); rt.say('res.json() returns a promise that resolves with the parsed data.', 'promise');
            jp.resolveFn({ id: 1, name: 'Ada Lovelace', role: 'programmer' }); return jp;
          }, { show: true });
          resp.text = new Native('text', function () { const jp = new SimPromise(rt, 'json', { label: 'res.text()' }); jp.resolveFn('{"id":1,"name":"Ada Lovelace"}'); return jp; }, { show: true });
          p.resolveFn(resp);
        } };
      rt.webapis.push({ id, kind: 'net', label: 'fetch ' + rt.short(u, 18), sub: 'network ' + delay + 'ms', fireAt: rt.now + delay, seq: rt.idc, task,
        doneNote: 'The network response arrived. A task to deliver it moves from Web APIs to the macrotask queue.' });
      rt.say('fetch starts a network request in the browser (Web APIs) and immediately returns a pending promise.', 'promise');
      return p;
    }, { show: true }));
    const errCtor = name => new Native(name, function ([m]) { return makeErr(name, m === undefined ? '' : str(m)); });
    for (const n of ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError']) g.declare(n, errCtor(n));
    const PromiseObj = new Native('Promise', function () { throw jsError('TypeError', "Promise constructor cannot be invoked without 'new'"); });
    PromiseObj.statics = {
      resolve: new Native('Promise.resolve', function ([v]) {
        if (v instanceof SimPromise) { rt.say('Promise.resolve returns the same promise it was given.', 'promise'); return v; }
        const p = new SimPromise(rt, 'resolve', { label: 'Promise.resolve()' }); p.resolveFn(v); rt.say('Promise.resolve creates a promise that is already fulfilled with ' + fmt(v, true) + '.', 'promise'); return p;
      }, { show: true }),
      reject: new Native('Promise.reject', function ([e]) { const p = new SimPromise(rt, 'reject', { label: 'Promise.reject()' }); p.rejectFn(e); rt.say('Promise.reject creates a promise that is already rejected.', 'promise'); return p; }, { show: true }),
      all: new Native('Promise.all', function* ([arr]) {
        const [items, wrapped, p] = yield* rt.combine('all', arr); const res = p.partial = new Array(items.length); let left = items.length;
        if (!left) p.resolveFn([]);
        wrapped.forEach((it, i) => it.addReaction({ type: 'internal', label: 'Promise.all item', target: p, onF: v => { res[i] = v; if (--left === 0) p.resolveFn(res); }, onR: e => p.rejectFn(e) }));
        rt.say('Promise.all waits for every promise. It fulfills once all of them have fulfilled.', 'promise');
        return p;
      }, { show: true, gen: true }),
      allSettled: new Native('Promise.allSettled', function* ([arr]) {
        const [items, wrapped, p] = yield* rt.combine('allSettled', arr); const res = p.partial = new Array(items.length); let left = items.length;
        const put = (i, o) => { res[i] = o; if (--left === 0) p.resolveFn(res); };
        if (!left) p.resolveFn([]);
        wrapped.forEach((it, i) => it.addReaction({ type: 'internal', label: 'Promise.allSettled item', target: p, onF: value => put(i, { status: 'fulfilled', value }), onR: reason => put(i, { status: 'rejected', reason }) }));
        rt.say('Promise.allSettled waits until every promise has settled, and never rejects.', 'promise');
        return p;
      }, { show: true, gen: true }),
      race: new Native('Promise.race', function* ([arr]) {
        const [, wrapped, p] = yield* rt.combine('race', arr);
        wrapped.forEach(it => it.addReaction({ type: 'internal', label: 'Promise.race item', target: p, onF: v => p.resolveFn(v), onR: e => p.rejectFn(e) }));
        rt.say('Promise.race settles the same way as the first promise to settle. The others keep running, but their results are ignored.', 'promise');
        return p;
      }, { show: true, gen: true }),
      any: new Native('Promise.any', function* ([arr]) {
        const [items, wrapped, p] = yield* rt.combine('any', arr); let left = items.length;
        const fail = () => p.rejectFn(makeErr('AggregateError', 'All promises were rejected'));
        if (!left) fail();
        wrapped.forEach(it => it.addReaction({ type: 'internal', label: 'Promise.any item', target: p, onF: v => p.resolveFn(v), onR: () => { if (--left === 0) fail(); } }));
        rt.say('Promise.any fulfills with the first promise that fulfills. It rejects only if all of them reject.', 'promise');
        return p;
      }, { show: true, gen: true }),
    };
    g.declare('Promise', PromiseObj);
    const M = {}; for (const k of Object.getOwnPropertyNames(Math)) { const v = Math[k]; M[k] = typeof v === 'function' ? new Native('Math.' + k, a => v(...a)) : v; }
    g.declare('Math', M);
    g.declare('JSON', { stringify: new Native('JSON.stringify', ([v, , sp]) => JSON.stringify(v, function (k, x) { return isFn(x) || META.get(this)?.hidden?.has(k) || k === '__err' ? undefined : isExotic(x) ? bagOf(x) || {} : x; }, sp)), parse: new Native('JSON.parse', ([t]) => JSON.parse(t)) });
    const ObjectN = new Native('Object', ([v]) => (isObj(v) ? v : {}));
    ObjectN.statics = {
      keys: new Native('Object.keys', ([o]) => enumKeysOf(o)),
      values: new Native('Object.values', ([o]) => ownKeys(bagOf(o) || {}).map(k => bagOf(o)[k])),
      entries: new Native('Object.entries', ([o]) => ownKeys(bagOf(o) || {}).map(k => [k, bagOf(o)[k]])),
      assign: new Native('Object.assign', ([t, ...srcs]) => { for (const x of srcs) if (isObj(x)) for (const k of ownKeys(bagOf(x) || {})) rt.setProp(t, k, bagOf(x)[k]); return t; }),
      create: new Native('Object.create', function ([proto]) {
        if (proto !== null && !isObj(proto)) throw jsError('TypeError', 'Object prototype may only be an Object or null: ' + fmt(proto));
        const o = {}; metaOf(o).proto = proto; rt.hold = [o]; rt.d('proto', 'Object.create makes a new empty object and links it to ' + rt.objName(proto) + '.', { type: 'proto', id: rt.idOf(o) }); return o;
      }),
      getPrototypeOf: new Native('Object.getPrototypeOf', ([o]) => rt.protoOf(o)),
      setPrototypeOf: new Native('Object.setPrototypeOf', ([o, p]) => { rt.setProto(o, p); return o; }),
      freeze: new Native('Object.freeze', ([o]) => { if (isObj(o)) metaOf(o).frozen = true; return o; }),
      isFrozen: new Native('Object.isFrozen', ([o]) => !isObj(o) || !!META.get(o)?.frozen),
      getOwnPropertyNames: new Native('Object.getOwnPropertyNames', ([o]) => Object.keys(bagOf(o) || {}).filter(k => !k.startsWith('#') && k !== '__err')),
      hasOwn: new Native('Object.hasOwn', ([o, k]) => rt.hasOwnProp(o, k)),
      fromEntries: new Native('Object.fromEntries', function* ([v]) { const o = {}; for (const [k, x] of yield* rt.toList(v)) o[toKey(k)] = x; return o; }, { gen: true }),
      defineProperty: new Native('Object.defineProperty', ([o, k, d]) => {
        k = toKey(k); const b = bagOf(o), get = (d || {}).get, set = (d || {}).set;
        if (get || set) rt.defineAccessor(o, k, get ? 'get' : 'set', get || set, !d.enumerable); if (get && set) rt.defineAccessor(o, k, 'set', set, !d.enumerable);
        if (!get && !set && b) { b[k] = d.value; if (!d.enumerable) hide(b, k); }
        return o;
      }),
      is: new Native('Object.is', ([a, b]) => Object.is(a, b)),
    };
    g.declare('Object', ObjectN);
    g.declare('Reflect', { ownKeys: ObjectN.statics.getOwnPropertyNames, getPrototypeOf: ObjectN.statics.getPrototypeOf });
    const DateN = new Native('Date', a => (a.length ? new Date(...a.map(x => (x instanceof Date ? +x : x))) : new Date(Date.UTC(2026, 0, 1) + rt.now)));
    DateN.statics = { now: new Native('Date.now', () => rt.now), parse: new Native('Date.parse', ([x]) => Date.parse(x)), UTC: new Native('Date.UTC', a => Date.UTC(...a)) };
    g.declare('Date', DateN);
    for (const f of [isNaN, isFinite, encodeURIComponent, decodeURIComponent]) g.declare(f.name, new Native(f.name, ([v]) => f(v)));
    const clone = (v, seen = new Map()) => {
      if (!isObj(v) || isHost(v)) return v;
      if (isFn(v) || (isExotic(v) && !(v instanceof Collection))) throw jsError('DataCloneError', fmt(v) + ' could not be cloned.');
      if (seen.has(v)) return seen.get(v);
      const c = Array.isArray(v) ? [] : v instanceof Collection ? new Collection(v.kind) : v.__err ? makeErr(v.name, v.message) : {}; seen.set(v, c);
      if (v instanceof Collection) for (const [k, x] of v.m) c.m.set(clone(k, seen), clone(x, seen)); else for (const k of ownKeys(v)) c[k] = clone(v[k], seen);
      return c;
    };
    g.declare('structuredClone', new Native('structuredClone', ([v]) => clone(v)));
    g.declare('String', new Native('String', function* ([v]) { return typeof v === 'symbol' ? String(v) : str(yield* rt.prim(v, 'string')); }, { gen: true }));
    const NumberN = new Native('Number', function* ([v]) { return Number(yield* rt.prim(v, 'number')); }, { gen: true });
    NumberN.statics = Object.fromEntries(Object.getOwnPropertyNames(Number).filter(k => !['prototype', 'length', 'name'].includes(k)).map(k => [k, typeof Number[k] === 'function' ? new Native('Number.' + k, a => Number[k](...a)) : Number[k]]));
    g.declare('Number', NumberN); g.declare('Boolean', new Native('Boolean', ([v]) => truthy(v)));
    const ArrayN = new Native('Array', a => (a.length === 1 && typeof a[0] === 'number' ? new Array(a[0]).fill(undefined) : a.slice()));
    ArrayN.statics = {
      isArray: new Native('Array.isArray', ([v]) => Array.isArray(v)),
      of: new Native('Array.of', a => a.slice()),
      from: new Native('Array.from', function* ([v, cb]) {
        const xs = isObj(v) && !(yield* rt.hasIterator(v)) ? Array.from({ length: Number(v.length) || 0 }, (_, i) => v[i]) : yield* rt.toList(v);
        if (isFn(cb)) for (let i = 0; i < xs.length; i++) xs[i] = yield* rt.callFn(cb, [xs[i], i], undefined, { rule: 'callback' });
        return xs;
      }, { gen: true }),
    };
    g.declare('Array', ArrayN);
    const FunctionN = new Native('Function', () => { throw new SimError('Building functions from strings isn\u2019t supported here.'); });
    g.declare('Function', FunctionN);
    const SymbolN = new Native('Symbol', ([d]) => Symbol(d)); SymbolN.statics = { iterator: Symbol.iterator, asyncIterator: Symbol.asyncIterator };
    g.declare('Symbol', SymbolN);
    for (const kind of ['Map', 'Set', 'WeakMap', 'WeakSet']) g.declare(kind, new Native(kind, function* ([src]) {
      const c = new Collection(kind);
      if (src != null) for (const x of yield* rt.toList(src)) { if (kind.endsWith('Map')) c.m.set(x[0], x[1]); else c.m.set(x, x); }
      return c;
    }, { gen: true }));
    g.declare('WeakRef', new Native('WeakRef', ([t]) => new WeakRefObj(t)));
    if (this.detail) g.declare('gc', new Native('gc', () => { rt.collect(); }));

    // built-in prototypes: what a chain ends in. HOST knows which method names each one has.
    const P = (this.protos = {}); this.host = {};
    const add = (name, host, ctor, parent) => { const p = (P[name] = {}); const m = metaOf(p); m.builtin = true; m.label = name + '.prototype'; if (parent) m.proto = parent; this.host[name] = host; if (ctor) { p.constructor = ctor; hide(p, 'constructor'); } };
    add('Object', Object.prototype, ObjectN); metaOf(P.Object).proto = null;
    add('Function', Function.prototype, FunctionN); add('Array', Array.prototype, ArrayN); add('Promise', Promise.prototype, PromiseObj);
    add('Error', Error.prototype, g.vars.get('Error')); for (const n of ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError']) add(n, {}, g.vars.get(n), P.Error);
    for (const n of ['Map', 'Set', 'WeakMap', 'WeakSet']) add(n, globalThis[n].prototype, g.vars.get(n));
    add('Generator', Object.getPrototypeOf(function* () {}).prototype); add('Iterator', {});
    add('String', String.prototype, g.vars.get('String')); add('Number', Number.prototype, g.vars.get('Number')); add('Boolean', Boolean.prototype, g.vars.get('Boolean'));
    g.declare('parseInt', new Native('parseInt', a => parseInt(...a))); g.declare('parseFloat', new Native('parseFloat', a => parseFloat(...a)));
  }

  // ---------- running ----------
  runSync(gen) { const r = gen.next(); if (!r.done) throw new SimError(this.mods.length ? 'Top-level await isn\u2019t supported here yet. Wrap it in an async function.' : 'await can only be used inside an async function.'); return r.value; }

  run(ast) {
    this.global.node = ast; this.global.label = 'Global'; this.global.strict = this.useStrict(ast.body);
    this.push({ id: 'main', label: 'main()', kind: 'global', sub: 'global script', ctx: { env: this.global, temps: [] }, self: { rule: 'global', value: this.win } });
    this.line = 0;
    this.snap('The script starts. The global execution context, main(), is pushed onto the call stack. Everything runs from here, one line at a time.', 'start');
    try {
      this.hoist(ast.body, this.global, true);
      this.noteHoist(this.global, 'the script');
      this.runSync(this.execList(ast.body, this.global));
      this.pop('main'); this.line = 0;
      this.snap('All synchronous code has finished. main() is popped and the call stack is empty. Now the event loop takes over.', 'end');
    } catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      this.stack = []; this.log('Uncaught ' + fmt(e.value), 'error'); this.line = 0;
      this.snap((this.detail ? this.dot(fmt(e.value)) + ' Nothing catches this error' : 'An error was thrown and nothing caught it') + ', so the script stops. Queued callbacks still run afterwards.', 'error');
    }
    this.loop();
    return this.steps;
  }

  loop() {
    let afterMacro = false;
    while (true) {
      if (this.micro.length) {
        this.phase = 'loop'; this.line = 0;
        this.snap(afterMacro ? 'The macrotask is done and the stack is empty. Before the next macrotask, the event loop empties the whole microtask queue.'
          : 'The call stack is empty, so the event loop checks the microtask queue first. It runs every microtask, including ones added along the way, before anything else.', 'loop');
        while (this.micro.length) this.runTask(this.micro.shift(), 'micro');
      }
      this.reportRejections();
      this.phase = 'loop'; this.line = 0;
      let moved = this.flushTimers('');
      if (!this.macro.length && this.webapis.length) {
        const next = Math.min(...this.webapis.map(w => w.fireAt));
        const waited = next - this.now; this.now = next;
        moved = this.flushTimers('Nothing is ready yet, so the event loop waits ' + waited + 'ms. ');
      }
      if (!this.macro.length) break;
      if (!moved) this.snap('The microtask queue is empty, so the event loop takes the oldest task from the macrotask queue.', 'loop');
      this.runTask(this.macro.shift(), 'macro');
      afterMacro = true;
    }
    this.phase = 'done'; this.line = 0;
    if (this.autoGc) this.collect();
    this.snap('The stack and both queues are empty and nothing is waiting in Web APIs. The program is done.', 'done');
  }
  flushTimers(prefix) {
    const due = this.webapis.filter(w => w.fireAt <= this.now).sort((a, b) => a.fireAt - b.fireAt || a.seq - b.seq);
    for (const w of due) {
      this.webapis = this.webapis.filter(x => x !== w);
      this.macro.push(w.task);
      this.snap(prefix + w.doneNote, 'timer'); prefix = '';
    }
    return due.length > 0;
  }
  runTask(t, which) {
    this.phase = which; this.line = 0;
    try {
      if (t.internal) {
        this.noteBuf = [];
        t.run(t);
        const extra = this.noteBuf; this.noteBuf = null;
        this.snap(t.note + (extra.length ? ' ' + extra.join(' ') : ''), 'internal');
      } else t.run(t);
    } catch (e) {
      this.noteBuf = null;
      if (!(e instanceof ThrowSignal)) throw e;
      this.stack = []; this.log('Uncaught ' + fmt(e.value), 'error'); this.line = 0;
      this.snap('The callback threw an error that nothing caught. It is reported, and the event loop keeps going.', 'error');
    }
    this.phase = 'loop';
  }
  reportRejections() {
    const ps = this.pendingRejections; this.pendingRejections = [];
    for (const p of ps) if (!p.handled) { this.log('Uncaught (in promise) ' + fmt(p.value), 'error'); this.line = 0; this.snap('A promise was rejected and no .catch() handled it, so the browser reports an unhandled rejection.', 'error'); }
  }

  // ---------- calling ----------
  *callFn(fn, args, thisVal, opts = {}) {
    if (fn instanceof Native && fn.bound) return yield* this.callFn(fn.bound, [...fn.boundArgs, ...args], fn.boundThis, { ...opts, rule: 'bind' });
    if (fn instanceof Closure) { const site = this.site; try { return yield* this.callClosure(fn, args, thisVal, opts); } finally { this.site = site; } }
    if (fn instanceof Native) {
      const id = opts.frameId || this.uid('f');
      const savedBuf = this.noteBuf;
      if (!this.stack.some(f => f.ctx)) this.hold.push(...args); // called straight from a queue: no frame holds its arguments
      const show = fn.show && !this.detail; // detail mode tells built-ins in one step instead of push + pop
      if (show) {
        this.push({ id, label: fn.name + '()', kind: opts.kind || 'native', sub: opts.sub || 'built-in' });
        this.snap(opts.enterNote || (fn.name + '() is called and pushed onto the call stack.'));
        this.noteBuf = [];
      }
      try {
        const r = fn.gen ? yield* fn.fn.call(this, args, thisVal) : fn.fn.call(this, args, thisVal);
        if (show) {
          const notes = this.noteBuf; this.noteBuf = savedBuf; this.pop(id);
          this.snap((notes.length ? notes.join(' ') + ' ' : '') + fn.name + '() returns and is popped off the stack.');
        }
        return r;
      } catch (e) {
        if (show) { this.noteBuf = savedBuf; this.pop(id); }
        // a real error from a built-in method becomes a simulated one the program can catch
        if (e instanceof Error && !(e instanceof SimError)) throw jsError(e.name, e.message);
        throw e;
      }
    }
    throw jsError('TypeError', fmt(fn) + ' is not a function');
  }

  *callClosure(fn, args, thisVal, opts = {}) {
    if (fn.isClass) throw jsError('TypeError', "Class constructor " + fn.name + " cannot be invoked without 'new'");
    const env = new Env(fn.env, 'function', fn.node, fn.name || 'anonymous');
    const block = fn.node.body.type === 'BlockStatement';
    env.fn = fn;
    env.strict = fn.strict || (block && this.useStrict(fn.node.body.body));
    if (!fn.isArrow) {
      if (thisVal == null && !env.isStrict()) thisVal = this.win;
      env.declare('this', thisVal);
      env.info = { fn, args, newTarget: opts.newTarget };
    }
    if (opts.box) opts.box.env = env;
    const ctx = { env, fn: fn.cls || fn, temps: args.slice() };
    const thisEnv = env.find('this');
    const self = { rule: fn.isArrow ? 'arrow' : opts.rule || 'default', value: thisEnv ? thisEnv.vars.get('this') : undefined, via: opts.via };
    if (this.detail && this.site && !opts.frameId) { self.call = this.short(this.src_(this.site), 200); self.callLine = this.site.loc.start.line; }
    this.site = null; // calls made without a call expression (getters, iterators) have no site of their own
    if (fn.isGen) return this.makeGenerator(fn, args, env, ctx, self);
    yield* this.bindParamsGen(fn, args, env);
    if (block) this.hoist(fn.node.body.body, env, true);
    const label = (this.detail && opts.rule === 'new' ? 'new ' : '') + (fn.name || 'anonymous') + '()';
    const frameId = opts.frameId || this.uid('f');
    const savedLine = this.line;
    this.line = fn.node.loc.start.line;
    if (fn.isAsync) {
      const promise = new SimPromise(this, 'async', { label });
      const gen = this.runBody(fn, env);
      const co = new Coroutine('async', label, ctx); co.state = 'running'; co.line = this.line; co.promise = ctx.promise = promise; co.self = self; this.coros.push(co);
      this.push({ id: frameId, label, kind: opts.kind || 'async', sub: opts.sub || 'async function', ctx, self });
      this.snap(opts.enterNote ? opts.enterNote + ' It is an async function, so it runs synchronously until its first await.'
        : 'The async function ' + label + ' is called and pushed onto the call stack. It runs synchronously until its first await.', 'call');
      this.noteHoist(env, label);
      this.stepAsync(gen, promise, fn, frameId, undefined, false, co);
      this.line = savedLine;
      return promise;
    }
    this.push({ id: frameId, label: fn.name ? label : this.short(this.fnLabel(fn), 22), kind: opts.kind || 'fn', sub: opts.sub || 'function', ctx, self });
    this.snap(opts.enterNote || (label + ' is called and pushed onto the call stack.'), 'call');
    this.noteHoist(env, label);
    let value;
    try {
      value = yield* this.runBody(fn, env);
    } catch (e) {
      if (e instanceof ThrowSignal) { this.pop(frameId); this.line = savedLine; this.hold = [e.value]; this.snap((fn.name || 'The function') + ' throws ' + fmt(e.value) + ' and is popped off the stack.', 'throw'); }
      throw e;
    }
    this.pop(frameId); this.line = savedLine; this.hold = opts.rule === 'new' ? [env.vars.get('this')] : [value];
    this.snap((fn.name ? label : 'The callback') + ' returns' + (value !== undefined ? ' ' + this.short(fmt(value, true), 30) : '') + ' and is popped off the call stack.', 'return');
    return value;
  }
  *bindParamsGen(fn, args, env) {
    for (let i = 0; i < fn.node.params.length; i++) {
      const p = fn.node.params[i];
      if (p.type === 'RestElement') yield* this.bindPatternGen(p.argument, args.slice(i), env, 'param');
      else yield* this.bindPatternGen(p, args[i], env, 'param');
    }
  }
  *runBody(fn, env) {
    if (fn.node.body.type !== 'BlockStatement') return yield* this.eval(fn.node.body, env);
    try { yield* this.execList(fn.node.body.body, env); }
    catch (e) { if (e instanceof ReturnSignal) return e.value; throw e; }
    return undefined;
  }
  stepAsync(gen, promise, fn, frameId, input, isThrow, co) {
    const label = (fn.name || 'async callback') + '()';
    let r;
    try { r = isThrow ? gen.throw(new ThrowSignal(input)) : gen.next(input); }
    catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      this.pop(frameId); co.state = 'failed'; this.hold = [e.value, promise];
      this.snap(label + ' throws, so it is popped off the stack and its promise is rejected.', 'throw');
      promise.rejectFn(e.value); return;
    }
    if (r.done) {
      this.pop(frameId); co.state = 'done'; this.hold = [r.value, promise];
      this.snap(label + ' reaches the end and is popped off the stack. Its promise resolves' + (r.value !== undefined ? ' with ' + this.short(fmt(r.value, true), 24) : '') + '.', 'return');
      promise.resolveFn(r.value); return;
    }
    if (r.value.yield) throw new SimError('Async generators aren\u2019t supported here yet.');
    const awaited = r.value.value;
    const awaitLine = r.value.line;
    const p = awaited instanceof SimPromise ? awaited : SimPromise.resolved(this, awaited);
    this.pop(frameId); co.state = 'suspended'; co.line = awaitLine; co.awaiting = p; this.hold = [p, co];
    this.snap('await pauses ' + label + ' and takes it off the call stack. The rest of the function will continue later as a microtask, once the awaited ' + (awaited instanceof SimPromise ? 'promise settles' : 'value is ready') + '. Meanwhile the caller carries on.', 'await');
    const rt = this;
    p.addReaction({ type: 'await', fnLabel: label, co, resume(t, value, threw) {
      co.state = 'running'; co.awaiting = null;
      rt.push({ id: t.id, label, kind: 'micro', sub: 'resumed after await', ctx: co.ctx, self: co.self });
      rt.line = awaitLine; rt.hold = [value];
      rt.snap('The event loop takes the microtask and puts ' + label + ' back on the call stack. It continues right after the await' + (threw ? ', where the awaited promise throws.' : ' with ' + rt.short(fmt(value, true), 24) + '.'), 'resume');
      rt.stepAsync(gen, promise, fn, t.id, value, threw, co);
    } });
  }

  // ---------- hoisting & patterns ----------
  useStrict(body) { for (const st of body) { if (!st.directive) return false; if (st.directive === 'use strict') return true; } return false; }
  hoist(stmts, env, fnLevel) {
    // let, const, class and function belong to the block they are written in
    for (const st of stmts) {
      const node = (st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration ? st.declaration : st;
      if (node.type === 'ClassDeclaration') env.declare(node.id ? node.id.name : '*default*', TDZ, 'class');
      else if (node.type === 'VariableDeclaration' && node.kind !== 'var') for (const d of node.declarations) this.patternNames(d.id).forEach(n => env.declare(n, TDZ, node.kind));
      else if (st.type === 'ExportDefaultDeclaration' && node.type !== 'FunctionDeclaration') env.declare('*default*', TDZ, 'const');
    }
    // var climbs out of every block, up to the nearest function
    const lexical = new Set([...env.kinds].filter(([, k]) => ['let', 'const', 'class', 'param'].includes(k)).map(([n]) => n));
    const sloppy = fnLevel && !env.isStrict();
    const addVar = n => { if (!env.kinds.has(n)) { if (!env.vars.has(n)) env.vars.set(n, undefined); env.kinds.set(n, 'var'); } };
    const visit = (st, i, list) => {
      if (!st) return;
      switch (st.type) {
        case 'FunctionDeclaration': if (sloppy && list !== stmts && !st.async && !st.generator && !lexical.has(st.id.name)) addVar(st.id.name); break;
        case 'VariableDeclaration': if (st.kind === 'var') for (const d of st.declarations) this.patternNames(d.id).forEach(addVar); break;
        case 'ExportNamedDeclaration': visit(st.declaration); break;
        case 'BlockStatement': st.body.forEach(visit); break;
        case 'IfStatement': visit(st.consequent); visit(st.alternate); break;
        case 'ForStatement': visit(st.init); visit(st.body); break;
        case 'ForOfStatement': case 'ForInStatement': visit(st.left); visit(st.body); break;
        case 'WhileStatement': case 'DoWhileStatement': visit(st.body); break;
        case 'SwitchStatement': st.cases.forEach(c => c.consequent.forEach(visit)); break;
        case 'TryStatement': visit(st.block); if (st.handler) visit(st.handler.body); visit(st.finalizer); break;
      }
    };
    if (fnLevel) stmts.forEach(visit);
    for (const st of stmts) {
      const node = (st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration ? st.declaration : st;
      if (node.type === 'FunctionDeclaration') { const name = node.id ? node.id.name : '*default*'; env.declare(name, new Closure(node, env, node.id ? name : 'default'), 'function'); }
    }
  }
  noteHoist(env, where) {
    if (!this.detail) return;
    const of = (...ks) => [...env.kinds].filter(([n, k]) => ks.includes(k) && n !== '*default*').map(([n]) => '`' + n + '`');
    const fns = of('function'), vars = of('var'), lex = [...env.kinds].filter(([n, k]) => ['let', 'const', 'class'].includes(k) && env.vars.get(n) === TDZ && n !== '*default*').map(([n]) => '`' + n + '`');
    const parts = [];
    if (fns.length) parts.push(fns.join(', ') + (fns.length > 1 ? ' are' : ' is') + ' ready to call');
    if (vars.length) parts.push(vars.join(', ') + (vars.length > 1 ? ' start' : ' starts') + ' as undefined');
    if (lex.length) parts.push(lex.join(', ') + (lex.length > 1 ? ' exist but can\u2019t be used until their lines run' : ' exists but can\u2019t be used until its line runs'));
    if (parts.length) this.d('hoist', 'Before running ' + where + ', JavaScript registers its declarations: ' + parts.join('; ') + '.', { type: 'hoist', scope: this.envId(env) });
  }
  patternNames(p) {
    switch (p.type) {
      case 'Identifier': return [p.name];
      case 'ObjectPattern': return p.properties.flatMap(q => this.patternNames(q.type === 'RestElement' ? q.argument : q.value));
      case 'ArrayPattern': return p.elements.filter(Boolean).flatMap(e => this.patternNames(e));
      case 'AssignmentPattern': return this.patternNames(p.left);
      case 'RestElement': return this.patternNames(p.argument);
    }
    return [];
  }
  bindPattern(p, v, env, kind) { this.runSync(this.bindPatternGen(p, v, env, kind)); }
  *bindPatternGen(p, v, env, kind) {
    switch (p.type) {
      case 'Identifier':
        if (this.detail && kind === 'assign') this.noteUse(p.name, env, env.find(p.name), true);
        if (kind === 'var' || kind === 'assign') env.set(p.name, v); else env.declare(p.name, v, kind);
        if (this.detail && isObj(v)) { const m = metaOf(v); if (!m.name) m.name = p.name; }
        return;
      case 'AssignmentPattern': if (v === undefined) v = yield* this.eval(p.right, env); return yield* this.bindPatternGen(p.left, v, env, kind);
      case 'ObjectPattern': {
        if (v == null) throw jsError('TypeError', 'Cannot destructure ' + fmt(v));
        const used = [];
        for (const q of p.properties) {
          if (q.type === 'RestElement') { const rest = {}; for (const k of ownKeys(bagOf(v) || {})) if (!used.includes(k)) rest[k] = bagOf(v)[k]; yield* this.bindPatternGen(q.argument, rest, env, kind); continue; }
          const key = q.computed ? toKey(yield* this.eval(q.key, env)) : (q.key.name ?? String(q.key.value));
          used.push(key);
          yield* this.bindPatternGen(q.value, yield* this.getG(v, key), env, kind);
        }
        return;
      }
      case 'ArrayPattern': {
        const arr = yield* this.toList(v, p.elements.some(e => e?.type === 'RestElement') ? Infinity : p.elements.length);
        for (let i = 0; i < p.elements.length; i++) {
          const e = p.elements[i]; if (!e) continue;
          if (e.type === 'RestElement') yield* this.bindPatternGen(e.argument, arr.slice(i), env, kind);
          else yield* this.bindPatternGen(e, arr[i], env, kind);
        }
        return;
      }
      case 'MemberExpression': { const o = p.object.type === 'Super' ? env.get('this') : yield* this.eval(p.object, env); const k = yield* this.memberKey(p, env); yield* this.setG(o, k, v, env.isStrict()); return; }
    }
    throw new SimError('Unsupported pattern: ' + p.type);
  }

  // ---------- statements ----------
  quietExpr(e) { return e && (e.type === 'CallExpression' || e.type === 'NewExpression' || e.type === 'AwaitExpression' || (e.type === 'ChainExpression')); }
  mark(node) {
    this.line = node.loc.start.line;
    if (this.detail) return; // detail mode records what the line did, after it ran
    let quiet = false;
    if (node.type === 'ExpressionStatement') quiet = this.quietExpr(node.expression) || (node.expression.type === 'AssignmentExpression' && this.quietExpr(node.expression.right));
    if (node.type === 'VariableDeclaration') quiet = node.declarations.every(d => d.init && this.quietExpr(d.init));
    if (node.type === 'ReturnStatement') quiet = this.quietExpr(node.argument);
    if (!quiet) this.snap('Runs line ' + this.line + ': ' + this.short(this.src.split('\n')[this.line - 1] || '', 48));
  }
  *execList(list, env) { const t = this.temps(), n = t.length; for (const s of list) { yield* this.exec(s, env); t.length = Math.min(t.length, n); } }
  *exec(node, env) {
    switch (node.type) {
      case 'FunctionDeclaration':
        if (env.kind === 'block' && !env.isStrict()) { const e = env.parent.find(node.id.name); if (e && e.kinds.get(node.id.name) === 'var') e.vars.set(node.id.name, env.get(node.id.name)); }
        return;
      case 'EmptyStatement': case 'ImportDeclaration': case 'ExportAllDeclaration': return;
      case 'ExportNamedDeclaration': if (node.declaration) yield* this.exec(node.declaration, env); return;
      case 'ExportDefaultDeclaration': {
        this.line = node.loc.start.line;
        if (node.declaration.type === 'FunctionDeclaration') return;
        if (node.declaration.type === 'ClassDeclaration' && node.declaration.id) return yield* this.exec(node.declaration, env);
        const v = yield* this.eval(node.declaration, env);
        if (v instanceof Closure && !v.name) v.name = 'default';
        env.declare('*default*', v, 'const');
        this.d('declare', 'The default export is now ' + this.short(fmt(v, true), 30) + '.');
        return;
      }
      case 'ClassDeclaration': {
        this.line = node.loc.start.line;
        const C = yield* this.makeClass(node, env);
        env.declare(node.id ? node.id.name : '*default*', C, 'class');
        this.noteClass(C);
        return;
      }
      case 'SwitchStatement': {
        this.line = node.loc.start.line;
        const v = yield* this.eval(node.discriminant, env); const e = new Env(env, 'block', node, 'switch'); this.hoist(node.cases.flatMap(c => c.consequent), e, false);
        let from = -1;
        for (let i = 0; i < node.cases.length && from < 0; i++) if (node.cases[i].test && (yield* this.eval(node.cases[i].test, e)) === v) from = i;
        if (from < 0) from = node.cases.findIndex(c => !c.test);
        if (from < 0) return;
        const rt = this;
        yield* this.within(e, function* () {
          try { for (const c of node.cases.slice(from)) yield* rt.execList(c.consequent, e); }
          catch (x) { if (!(x instanceof BreakSignal)) throw x; }
        });
        return;
      }
      case 'ExpressionStatement': this.mark(node); yield* this.eval(node.expression, env); return;
      case 'VariableDeclaration': {
        this.mark(node);
        for (const d of node.declarations) {
          const v = d.init ? yield* this.eval(d.init, env) : undefined;
          if (d.init && d.id.type === 'Identifier' && v instanceof Closure && !v.name) v.name = d.id.name;
          if (node.kind === 'var' && !d.init) continue;
          yield* this.bindPatternGen(d.id, v, env, node.kind);
          this.line = node.loc.start.line;
          if (this.detail) this.noteDeclare(d, node.kind, env);
        }
        return;
      }
      case 'ReturnStatement': this.mark(node); throw new ReturnSignal(node.argument ? yield* this.eval(node.argument, env) : undefined);
      case 'BlockStatement': {
        const e = new Env(env, 'block', node, 'block'); this.hoist(node.body, e, false);
        const rt = this;
        yield* this.within(e, function* () { rt.noteHoist(e, 'this block'); yield* rt.execList(node.body, e); });
        if (e.kinds.size) { this.line = node.loc.end.line; this.d('block-end', 'The block ends, so its own variables (' + [...e.kinds.keys()].join(', ') + ') go out of scope.'); }
        return;
      }
      case 'IfStatement': {
        this.mark(node);
        const yes = truthy(yield* this.eval(node.test, env));
        this.d('branch', 'The condition ' + this.short(this.src_(node.test), 36) + ' is ' + yes + ', so ' + (yes ? 'the if branch runs.' : node.alternate ? 'the else branch runs.' : 'the if branch is skipped.'));
        if (yes) yield* this.exec(node.consequent, env);
        else if (node.alternate) yield* this.exec(node.alternate, env);
        return;
      }
      case 'ForStatement': {
        let iter = new Env(env, 'loop', node, 'for loop'); const init = node.init;
        let perIter = [];
        if (init) {
          if (init.type === 'VariableDeclaration') { const q = this.quiet; this.quiet = true; try { yield* this.exec(init, iter); } finally { this.quiet = q; } if (init.kind !== 'var') perIter = init.declarations.flatMap(d => this.patternNames(d.id)); }
          else { this.line = node.loc.start.line; yield* this.eval(init, iter); }
        }
        const copy = () => { const e = new Env(env, 'loop', node, 'for loop'); for (const n of perIter) e.declare(n, iter.get(n), init.kind); iter = e; };
        const names = init && init.type === 'VariableDeclaration' ? init.declarations.flatMap(d => this.patternNames(d.id)) : [];
        copy();
        let guard = 0; const temps = this.temps(), depth = temps.length;
        while (true) {
          if (++guard > 500) throw new SimError('Loop ran more than 500 times. Try a smaller loop.');
          this.line = node.loc.start.line; temps.length = Math.min(temps.length, depth);
          if (node.test && !truthy(yield* this.eval(node.test, iter))) { this.d('iter', 'The condition ' + this.short(this.src_(node.test), 30) + ' is false, so the loop ends.'); break; }
          const cur = iter, rt = this;
          try { yield* this.within(cur, function* () {
            if (names.length) rt.d('iter', 'Loop pass ' + guard + ': ' + names.map(n => n + ' is ' + rt.short(fmt(cur.get(n), true), 20)).join(', ') + '. ' + (perIter.length ? 'Each pass gets its own copy of ' + names.join(', ') + '.' : 'Every pass shares the same ' + names.join(', ') + '.'));
            yield* rt.exec(node.body, cur);
          }); }
          catch (e) { if (e instanceof BreakSignal) break; if (!(e instanceof ContinueSignal)) throw e; }
          copy();
          if (node.update) { this.line = node.loc.start.line; const q = this.quiet; this.quiet = true; try { yield* this.eval(node.update, iter); } finally { this.quiet = q; } }
        }
        return;
      }
      case 'ForOfStatement': case 'ForInStatement': {
        this.line = node.loc.start.line;
        const coll = yield* this.eval(node.right, env);
        const it = node.type === 'ForInStatement' ? this.listIter(this.enumKeys(coll)) : yield* this.iter(coll);
        this.keep(coll); this.keep(it.src);
        const rt = this; let guard = 0;
        while (true) {
          const r = yield* it.next();
          this.line = node.loc.start.line;
          if (r.done) { if (it.close) this.d('iter', 'The iterator says done: true, so the loop ends.'); break; }
          if (++guard > 500) throw new SimError('Loop ran more than 500 times. Try a smaller loop.');
          const e = new Env(env, 'loop', node, node.type === 'ForInStatement' ? 'for…in' : 'for…of');
          try {
            yield* this.within(e, function* () {
              if (node.left.type === 'VariableDeclaration') yield* rt.bindPatternGen(node.left.declarations[0].id, r.value, e, node.left.kind);
              else yield* rt.bindPatternGen(node.left, r.value, e, 'assign');
              rt.d('iter', 'Loop pass ' + guard + ': ' + rt.short(rt.src_(node.left).replace(/^(const|let|var)\s+/, ''), 20) + ' is ' + rt.short(fmt(r.value, true), 30) + '.');
              yield* rt.exec(node.body, e);
            });
          } catch (x) {
            if (x instanceof ContinueSignal) continue;
            if (it.close) yield* it.close();
            if (x instanceof BreakSignal) break;
            throw x;
          }
        }
        return;
      }
      case 'WhileStatement': case 'DoWhileStatement': {
        let guard = 0, first = node.type === 'DoWhileStatement'; const temps = this.temps(), depth = temps.length;
        while (true) {
          if (++guard > 500) throw new SimError('Loop ran more than 500 times. Try a smaller loop.');
          this.line = node.test.loc.start.line; temps.length = Math.min(temps.length, depth);
          if (!first && !truthy(yield* this.eval(node.test, env))) break;
          first = false;
          try { yield* this.exec(node.body, env); }
          catch (e) { if (e instanceof BreakSignal) break; if (!(e instanceof ContinueSignal)) throw e; }
        }
        return;
      }
      case 'BreakStatement': throw new BreakSignal();
      case 'ContinueStatement': throw new ContinueSignal();
      case 'ThrowStatement': { this.mark(node); const v = yield* this.eval(node.argument, env); this.keep(v); this.d('throw', 'throw stops this function here and sends ' + this.short(fmt(v, true), 40) + ' up to the nearest catch.'); throw new ThrowSignal(v); }
      case 'TryStatement': {
        try {
          try { yield* this.exec(node.block, env); }
          catch (e) {
            this.keep(e.value);
            if (!(e instanceof ThrowSignal) || !node.handler) throw e;
            const ce = new Env(env, 'block', node.handler, 'catch');
            if (node.handler.param) yield* this.bindPatternGen(node.handler.param, e.value, ce, 'param');
            this.line = node.handler.loc.start.line;
            const rt = this;
            yield* this.within(ce, function* () { rt.snap('The error is caught by the catch block.' + (rt.detail ? ' It is ' + rt.dot(fmt(e.value)) : ''), 'catch'); yield* rt.exec(node.handler.body, ce); });
          }
        } finally {
          if (node.finalizer) yield* this.exec(node.finalizer, env);
        }
        return;
      }
    }
    throw new SimError('This visualizer doesn\u2019t support “' + node.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() + '” yet (line ' + node.loc.start.line + ').');
  }

  /** runs a block with `env` as the current scope of the running function (only used to draw scopes) */
  *within(env, run) {
    let c = null;
    for (let i = this.stack.length - 1; i >= 0 && !c; i--) c = this.stack[i].ctx;
    if (!c) return yield* run();
    const prev = c.env; c.env = env;
    try { return yield* run(); } finally { c.env = prev; }
  }
  /** object → primitive, the way operators and template strings do it */
  *prim(v, hint = 'default') {
    if (!isObj(v) || isFn(v) || isExotic(v)) return isObj(v) ? str(v) : v;
    if (v instanceof Date) return hint === 'number' ? +v : fmt(v);
    const custom = yield* this.getQuiet(v, Symbol.toPrimitive);
    if (isFn(custom)) return yield* this.callFn(custom, [hint], v, { rule: 'method' });
    for (const k of hint === 'string' ? ['toString', 'valueOf'] : ['valueOf', 'toString']) {
      const hit = this.findProp(v, k);
      if (hit && isFn(hit.value) && hit.value instanceof Closure) { const r = yield* this.callFn(hit.value, [], v, { rule: 'method' }); if (!isObj(r)) return r; }
    }
    return str(v);
  }
  *getQuiet(o, k) { const q = this.quiet; this.quiet = true; try { return yield* this.getG(o, k); } finally { this.quiet = q; } }
  /** keeps a value reachable until the current statement ends */
  keep(v) { if (isObj(v)) this.temps().push(v); return v; }
  temps() { for (let i = this.stack.length - 1; i >= 0; i--) if (this.stack[i].ctx) return this.stack[i].ctx.temps; return this.hold; }

  // ---------- promises helpers ----------
  promiseName(p) { return (p.name ? p.name + ' (' + (p.label || 'promise') + ')' : p.label ? 'The ' + p.label + ' promise' : 'The promise'); }
  *combine(name, arr) {
    const items = yield* this.toList(arr);
    const p = new SimPromise(this, name, { label: 'Promise.' + name + '()', parents: items.filter(i => i instanceof SimPromise) });
    return [items, items.map(i => SimPromise.resolved(this, i)), p];
  }

  // ---------- iteration ----------
  listIter(list) { let i = 0; return { *next() { return i < list.length ? { value: list[i++], done: false } : { value: undefined, done: true }; } }; }
  *hasIterator(v) { return typeof v === 'string' || Array.isArray(v) || v instanceof GenObj || v instanceof IterObj || (v instanceof Collection && !v.kind.startsWith('Weak')) || (isObj(v) && !isExotic(v) && isFn(yield* this.getG(v, Symbol.iterator))); }
  /** the iteration protocol behind for...of, spread and destructuring */
  *iter(v) {
    const rt = this;
    if (typeof v === 'string') return this.listIter([...v]);
    if (Array.isArray(v)) return this.listIter(v.slice());
    if (v instanceof Collection && !v.kind.startsWith('Weak')) return this.listIter(v.kind === 'Map' ? [...v.m].map(e => [e[0], e[1]]) : [...v.m.keys()]);
    if (v instanceof IterObj) return { *next() { return v.it.next(); } };
    if (v instanceof GenObj) return { src: v, *next(x) { return rt.resume(v, 'next', x); }, *close() { rt.resume(v, 'return', undefined); }, *send(mode, x) { return rt.resume(v, mode, x); } };
    const make = isObj(v) ? yield* this.getG(v, Symbol.iterator) : undefined;
    if (!isFn(make)) throw jsError('TypeError', this.short(fmt(v, true), 30) + ' is not iterable');
    const it = yield* this.callFn(make, [], v, { rule: 'method' });
    if (it instanceof GenObj || it instanceof IterObj || Array.isArray(it)) return yield* this.iter(it);
    if (!isObj(it)) throw jsError('TypeError', 'Result of the Symbol.iterator method is not an object');
    const call = function* (f, args) { const r = yield* rt.callFn(f, args, it, { rule: 'method' }); if (!isObj(r)) throw jsError('TypeError', 'Iterator result ' + fmt(r) + ' is not an object'); return { value: yield* rt.getG(r, 'value'), done: truthy(yield* rt.getG(r, 'done')) }; };
    return {
      src: it,
      *next(x) { return yield* call(yield* rt.getG(it, 'next'), x === undefined ? [] : [x]); },
      /** passes on return() or throw(); undefined when the iterator has no such method */
      *send(mode, x) { const f = yield* rt.getG(it, mode); return isFn(f) ? yield* call(f, [x]) : undefined; },
      *close() { const f = yield* rt.getG(it, 'return'); if (isFn(f)) yield* rt.callFn(f, [], it, { rule: 'method' }); },
    };
  }
  /** reads values until the source is done, or until `max` values were read */
  *toList(v, max = Infinity) {
    const it = yield* this.iter(v), out = []; this.keep(it.src);
    while (out.length < max) {
      const r = yield* it.next();
      if (r.done) return out;
      out.push(this.keep(r.value));
      if (out.length > 1000) throw new SimError('Read more than 1000 values from an iterator. Is it infinite?');
    }
    if (it.close) yield* it.close();
    return out;
  }
  enumKeys(o) {
    if (o instanceof Namespace) return enumKeysOf(o);
    const keys = [];
    for (let c = isObj(o) ? o : null; c; c = this.protoOf(c)) for (const k of ownKeys(bagOf(c) || {})) if (!keys.includes(k) && k !== '__err') keys.push(k);
    return typeof o === 'string' ? Object.keys(o) : keys;
  }

  // ---------- generators ----------
  makeGenerator(fn, args, env, ctx, self) {
    const rt = this, label = (fn.name || 'generator') + '()';
    const co = new Coroutine('generator', label, ctx); co.line = fn.node.loc.start.line; co.self = self;
    const body = (function* () {
      yield* rt.bindParamsGen(fn, args, env);
      rt.hoist(fn.node.body.body, env, true);
      rt.noteHoist(env, label);
      return yield* rt.runBody(fn, env);
    })();
    const g = new GenObj(fn, co, body); co.gen = g; this.coros.push(co);
    this.hold = [g];
    this.say('Calling ' + label + ' runs none of its code yet. It returns a generator object that is paused at the very start.', 'gen-create', { type: 'gen', id: this.detail ? this.idOf(g) : undefined });
    return g;
  }
  /** drives a generator for one next(), return() or throw() call. Everything up to the next yield runs right here. */
  resume(g, mode, arg, sent = arg !== undefined) {
    const co = g.co, label = co.label;
    if (co.state === 'running') throw jsError('TypeError', 'Generator is already running');
    if (co.state === 'ready' && mode !== 'next') co.state = 'done';
    if (co.state === 'done') {
      if (mode === 'throw') throw new ThrowSignal(arg);
      this.d('gen-done', label + ' has already finished, so ' + mode + '() returns done: true.', { type: 'gen', id: this.idOf(g) });
      return { value: mode === 'return' ? arg : undefined, done: true };
    }
    const id = this.uid('f'), saved = this.line, first = co.state === 'ready';
    co.state = 'running'; this.line = co.line; this.hold = [arg];
    this.push({ id, label, kind: 'fn', sub: 'generator', ctx: co.ctx, self: co.self });
    this.snap(first ? 'next() starts ' + label + '. It runs until the first yield.' + (sent ? ' The value passed in, ' + this.short(fmt(arg, true), 20) + ', is ignored, because no yield is waiting for it.' : '')
      : mode === 'next' ? 'next(' + (arg === undefined ? '' : this.short(fmt(arg, true), 20)) + ') wakes ' + label + ' up right where it paused' + (arg === undefined ? '.' : '. The paused yield expression becomes ' + this.short(fmt(arg, true), 20) + '.')
        : mode + '() wakes ' + label + ' up at the paused yield' + (mode === 'throw' ? ', where the error is thrown.' : ' and makes it finish there.'), 'resume', { type: 'gen', id: this.detail ? this.idOf(g) : undefined, mode, sent: sent && this.detail ? this.view(arg) : undefined });
    let r;
    try { r = mode === 'next' ? g.gen.next(arg) : mode === 'throw' ? g.gen.throw(new ThrowSignal(arg)) : g.gen.throw(new ReturnSignal(arg)); }
    catch (e) {
      co.state = 'done'; this.pop(id); this.line = saved;
      if (e instanceof ThrowSignal) this.snap(label + ' throws ' + fmt(e.value) + ', so the generator is finished.', 'throw');
      throw e;
    }
    this.pop(id);
    if (!r.done && !r.value.yield) throw new SimError('await inside a generator (async generators) isn\u2019t supported here yet.');
    const value = r.done ? r.value : r.value.value;
    co.state = r.done ? 'done' : 'suspended'; co.last = value; co.hasLast = true; if (!r.done) co.line = r.value.line;
    this.hold = [value];
    this.snap(r.done ? label + ' reaches its end. ' + mode + '() returns { value: ' + this.short(fmt(value, true), 24) + ', done: true }.'
      : 'yield hands ' + this.short(fmt(value, true), 24) + ' to the caller and pauses ' + label + '. Its variables stay alive until the next next().', r.done ? 'gen-done' : 'yield', { type: 'gen', id: this.detail ? this.idOf(g) : undefined });
    this.line = saved;
    return { value, done: !!r.done };
  }

  // ---------- classes and new ----------
  *makeClass(node, env) {
    const e = new Env(env, 'init', node, 'class'); e.strict = true;
    const parent = node.superClass ? yield* this.eval(node.superClass, env) : undefined;
    if (node.superClass && parent !== null && !isFn(parent)) throw jsError('TypeError', 'Class extends value ' + fmt(parent) + ' is not a constructor or null');
    const name = node.id ? node.id.name : '';
    const C = new Closure({ type: 'FunctionExpression', params: [], body: { type: 'BlockStatement', body: [] }, loc: node.loc, start: node.start, end: node.end }, e, name);
    C.isClass = true; C.parent = parent; C.fields = []; C.classNode = node;
    if (node.id) e.vars.set(name, C);
    if (parent) metaOf(C).proto = parent;
    const proto = this.protoObj(C);
    if (parent) metaOf(proto).proto = parent instanceof Native ? this.protos[parent.name] : this.protoObj(parent);
    for (const m of node.body.body) {
      if (m.type === 'StaticBlock') throw new SimError('Static blocks aren\u2019t supported here yet (line ' + m.loc.start.line + ').');
      const key = m.key.type === 'PrivateIdentifier' ? '#' + m.key.name : m.computed ? toKey(yield* this.eval(m.key, e)) : (m.key.name ?? String(m.key.value));
      const home = m.static ? C : proto;
      if (m.type === 'PropertyDefinition') { if (m.static) { C.props[key] = m.value ? yield* this.fieldValue(C, m, C) : undefined; if (key[0] === '#') hide(C.props, key); } else C.fields.push({ key, node: m }); continue; }
      const f = new Closure(m.value, e, m.kind === 'constructor' ? name : String(key.description ?? key)); f.home = home; f.isMethod = true; f.strict = true;
      if (m.kind === 'constructor') { f.cls = C; C.ctor = f; }
      else if (m.kind === 'get' || m.kind === 'set') this.defineAccessor(home, key, m.kind, f, true);
      else { const b = bagOf(home); b[key] = f; hide(b, key); }
    }
    return C;
  }
  noteClass(C) {
    const methods = Object.keys(this.protoObj(C)).filter(k => k !== 'constructor');
    this.d('class', 'class ' + C.name + ' creates a constructor and ' + C.name + '.prototype' + (methods.length ? ', which holds ' + methods.map(m => m + '()').join(', ') : '') + '.' + (C.parent ? ' extends links ' + C.name + '.prototype to ' + (C.parent.name || 'its parent') + '.prototype.' : ''), { type: 'proto', id: this.idOf(this.protoObj(C)) });
  }
  defineAccessor(o, key, kind, f, hidden) { const m = metaOf(o); m.accessors = m.accessors || new Map(); const a = m.accessors.get(key) || {}; a[kind] = f; m.accessors.set(key, a); if (hidden) hide(o, key); }
  *fieldValue(C, m, self) { const e = new Env(C.env, 'init', m, 'field'); e.declare('this', self); e.info = { fn: { home: self === C ? C : this.protoObj(C) }, args: [] }; const v = yield* this.eval(m.value, e); if (v instanceof Closure && !v.name) v.name = m.key.name || ''; return v; }
  *initFields(C, obj) { for (const f of C.fields) { obj[f.key] = f.node.value ? yield* this.fieldValue(C, f.node, obj) : undefined; if (String(f.key)[0] === '#') hide(obj, f.key); } }
  *construct(C, args, newTarget = C) {
    if (C instanceof Native) {
      if (C.bound) return yield* this.construct(C.bound, [...C.boundArgs, ...args]);
      const r = C.name === 'Promise' ? yield* this.newPromise(args[0]) : C.gen ? yield* C.fn.call(this, args) : C.fn.call(this, args);
      if (newTarget !== C && isObj(r)) metaOf(r).proto = this.protoObj(newTarget);
      return r;
    }
    if (!(C instanceof Closure) || C.isArrow || C.isAsync || C.isGen || C.isMethod) throw jsError('TypeError', (C && C.name ? C.name : fmt(C)) + ' is not a constructor');
    if (C.isClass && C.parent) {
      if (!C.ctor) { const obj = yield* this.construct(C.parent, args, newTarget); yield* this.initFields(C, obj); return obj; }
      const box = {};
      const r = yield* this.callClosure(C.ctor, args, TDZ, { rule: 'new', newTarget, box });
      return isObj(r) ? r : box.env.get('this');
    }
    const obj = {}; const proto = this.protoObj(newTarget); if (isObj(proto)) metaOf(obj).proto = proto;
    this.temps().push(obj);
    this.d('new', 'new creates an empty object and links it to ' + this.objName(this.protoOf(obj)) + '. Inside the constructor, this is that new object.', { type: 'proto', id: this.detail ? this.idOf(obj) : undefined });
    if (C.isClass) yield* this.initFields(C, obj);
    const body = C.isClass ? C.ctor : C;
    if (!body) return obj;
    const r = yield* this.callClosure(body, args, obj, { rule: 'new', newTarget });
    return isObj(r) ? r : obj;
  }

  // ---------- objects and prototypes ----------
  /** the object a function's instances are linked to (Fn.prototype), created the first time it is needed */
  protoObj(fn) {
    if (fn instanceof Native) return this.protos[fn.name];
    if (!(fn instanceof Closure) || fn.isArrow || fn.isMethod || (fn.isAsync && !fn.isGen)) return undefined;
    if (!('proto_' in fn)) {
      const p = {}; const m = metaOf(p); m.label = (fn.name || 'anonymous') + '.prototype'; m.isProto = true;
      if (fn.isGen) m.proto = this.protos.Generator; else { p.constructor = fn; hide(p, 'constructor'); }
      fn.proto_ = p;
    }
    return fn.proto_;
  }
  protoOf(v) {
    if (v === null || v === undefined) return null;
    const m = META.get(v); if (m && 'proto' in m) return m.proto;
    const P = this.protos;
    if (typeof v === 'string') return P.String; if (typeof v === 'number') return P.Number; if (typeof v === 'boolean') return P.Boolean;
    if (Array.isArray(v)) return P.Array;
    if (isFn(v)) return P.Function;
    if (v instanceof SimPromise) return P.Promise;
    if (v instanceof GenObj) return this.protoObj(v.fn) || P.Generator;
    if (v instanceof Collection) return P[v.kind];
    if (v instanceof IterObj) return P.Iterator;
    if (v instanceof Namespace) return null;
    if (v.__err) return P[v.name] || P.Error;
    return P.Object;
  }
  setProto(o, p) {
    if (!isObj(o)) return;
    for (let c = p; c; c = this.protoOf(c)) if (c === o) throw jsError('TypeError', 'Cyclic __proto__ value');
    metaOf(o).proto = p;
    this.d('proto', this.objName(o) + ' is now linked to ' + (p === null ? 'null' : this.objName(p)) + '. Missing properties will be looked up there.', { type: 'proto', id: this.idOf(o) });
  }
  hasOwnProp(o, k) { k = toKey(k); return (o instanceof Closure && k === 'prototype') || !!META.get(o)?.accessors?.has(k) || hasOwn(bagOf(o) || {}, k); }
  /** walks the prototype chain: { holder, value } or { holder, accessor }, or null */
  findProp(o, k) {
    for (let c = o; c; c = this.protoOf(c)) {
      const accessor = META.get(c)?.accessors?.get(k);
      if (accessor) return { holder: c, accessor };
      const b = bagOf(c);
      if (b && k !== '__err' && hasOwn(b, k)) return { holder: c, value: b[k] };
    }
    return null;
  }
  objName(v) {
    if (v === null || v === undefined) return 'null';
    const m = META.get(v);
    if (m?.window) return 'window';
    if (m?.label) return m.label;
    if (m?.name) return m.name;
    if (v instanceof Closure || v instanceof Native) return v.name || 'a function';
    const c = isObj(v) && !isExotic(v) && !Array.isArray(v) && !v.__err ? className(v) : '';
    return c ? 'the ' + c + ' object' : Array.isArray(v) ? 'the array' : this.short(fmt(v, true), 24);
  }
  /** the objects a lookup of `k` visits, and the one that has it (built-in methods included) */
  chainOf(o, k, hit) {
    const chain = []; let found = null;
    for (let c = o; c && !found; c = this.protoOf(c)) {
      chain.push(c);
      const b = META.get(c)?.builtin && Object.keys(this.protos).find(n => this.protos[n] === c);
      if ((hit && hit.holder === c) || (!hit && b && hasOwn(this.host[b], k)) || (!hit && c === o && c instanceof Closure && ['prototype', 'name', 'length'].includes(k))) found = c;
    }
    return { chain, found };
  }
  /** detail mode: how a property was found (or not) along the prototype chain */
  noteProp(o, k, hit) {
    if (!this.detail || this.quiet || !isObj(o) || o instanceof Native || typeof k === 'symbol' || o === this.win || o instanceof Namespace || META.get(o)?.global) return; // console, Math, JSON…
    if (!(o instanceof Closure) && !isExotic(o) && !Array.isArray(o) && Object.values(o).some(x => x instanceof Native) && !META.get(o)) return; // fetch responses
    const { chain, found } = this.chainOf(o, k, hit), names = chain.map(c => this.objName(c)), focus = { type: 'prop', key: String(k), path: chain.map(c => this.idOf(c)), found: found && this.idOf(found) };
    if (found === o) this.d('prop-own', k + ' is found directly on ' + names[0] + '.', focus);
    else if (found) this.d('prop', k + ' is not on ' + names[0] + ' itself. JavaScript follows the prototype chain (' + names.join(' → ') + ') and finds it on ' + names.at(-1) + '.', focus);
    else this.d('prop', k + ' is not on ' + names[0] + ' or anywhere on its prototype chain (' + names.join(' → ') + ' → null), so the result is undefined.', focus);
  }
  *getG(o, k) {
    if (o === null || o === undefined) return this.getProp(o, k);
    const hit = isObj(o) ? this.findProp(o, k) : null;
    this.noteProp(o, k, hit);
    if (hit?.accessor) return hit.accessor.get ? yield* this.callFn(hit.accessor.get, [], o, { rule: 'method', via: this.objName(o) }) : undefined;
    return this.getProp(o, k);
  }
  *setG(o, k, v, strict) {
    if (isObj(o)) {
      const hit = this.findProp(o, k);
      if (hit?.accessor) { if (hit.accessor.set) yield* this.callFn(hit.accessor.set, [v], o, { rule: 'method', via: this.objName(o) }); else if (strict) throw jsError('TypeError', 'Cannot set property ' + String(k) + ' of ' + fmt(o) + ' which has only a getter'); return; }
      if (META.get(o)?.frozen) { if (strict) throw jsError('TypeError', "Cannot assign to read only property '" + String(k) + "' of object"); this.d('assign', this.objName(o) + ' is frozen, so the change is silently ignored. In strict mode this would throw.'); return; }
    }
    this.setProp(o, k, v);
  }
  *memberKey(node, env) { return node.computed ? toKey(yield* this.eval(node.property, env)) : node.property.type === 'PrivateIdentifier' ? '#' + node.property.name : node.property.name; }
  /** super.x: look the name up on the parent of the object the method was defined on */
  *superProp(node, env) {
    const e = env.find('this'); const home = e?.info?.fn.home;
    if (!home) throw new SimError('super can only be used inside a method.');
    const k = yield* this.memberKey(node, env); const self = env.get('this'); const from = this.protoOf(home);
    const hit = this.findProp(from, k), { chain, found } = this.chainOf(from, k, hit), names = chain.map(c => this.objName(c));
    this.d('prop', 'super.' + String(k) + ' starts the search one step up, at ' + this.objName(from) + ', and keeps the same this. ' + (found ? 'It is found on ' + names.at(-1) + '.' : 'It is not found anywhere, so the result is undefined.'), { type: 'prop', key: String(k), path: chain.map(c => this.idOf(c)), found: found && this.idOf(found) });
    return [hit?.accessor ? (hit.accessor.get ? yield* this.callFn(hit.accessor.get, [], self, { rule: 'method' }) : undefined) : from ? this.getProp(from, k) : undefined, self];
  }
  bind(fn, self, args) { const b = new Native('bound ' + (fn.name || ''), () => undefined); b.bound = fn; b.boundThis = self; b.boundArgs = args; b.refs = [fn, self, ...args]; return b; }

  // ---------- expressions ----------
  getProp(o, k) {
    if (o === null || o === undefined) throw jsError('TypeError', "Cannot read properties of " + o + " (reading '" + String(k) + "')");
    const rt = this;
    if (k === '__proto__') return this.protoOf(o);
    if (o === this.win && this.global.vars.has(k) && !['let', 'const', 'class'].includes(this.global.kinds.get(k)) && k !== 'this') return this.global.vars.get(k);
    const hit = isObj(o) ? this.findProp(o, k) : null;
    if (hit && !hit.accessor) return hit.value;
    if (o instanceof Namespace) { const b = this.resolveExport(o.mod, k); return b ? b.env.get(b.name) : undefined; }
    if (isFn(o)) {
      if (k === 'prototype') return this.protoObj(o);
      if (k === 'name') return o.name;
      if (k === 'length') { if (!(o instanceof Closure)) return 0; const ps = (o.isClass ? o.ctor?.node.params : o.node.params) || [], i = ps.findIndex(p => p.type === 'AssignmentPattern' || p.type === 'RestElement'); return i < 0 ? ps.length : i; }
      if (k === 'call') return new Native('call', function* (a) { return yield* rt.callFn(o, a.slice(1), a[0], { rule: 'call' }); }, { gen: true });
      if (k === 'apply') return new Native('apply', function* (a) { return yield* rt.callFn(o, a[1] ? yield* rt.toList(a[1]) : [], a[0], { rule: 'apply' }); }, { gen: true });
      if (k === 'bind') return new Native('bind', a => { const b = rt.bind(o, a[0], a.slice(1)); rt.d('bind', 'bind() returns a new function whose this is fixed to ' + rt.objName(a[0]) + '. The original function is unchanged.'); return b; });
    }
    if (o instanceof GenObj) {
      if (k === 'next' || k === 'return' || k === 'throw') return new Native(k, a => { const r = rt.resume(o, k, a[0], a.length > 0); return { value: r.value, done: r.done }; });
      if (k === Symbol.iterator) return new Native('[Symbol.iterator]', () => o);
    }
    if (o instanceof IterObj) {
      if (k === 'next') return new Native('next', () => { const r = o.it.next(); rt.d('iter', 'next() returns { value: ' + rt.short(fmt(r.value, true), 24) + ', done: ' + !!r.done + ' }.'); return { value: r.value, done: !!r.done }; });
      if (k === Symbol.iterator) return new Native('[Symbol.iterator]', () => o);
    }
    if (isHost(o)) { const v = o[k]; return typeof v === 'function' ? new Native(String(k), a => v.apply(o, a)) : v; }
    if (o instanceof WeakRefObj) return k === 'deref' ? new Native('deref', () => o.target) : undefined;
    if (o instanceof Collection) return this.collectionProp(o, k);
    if (o instanceof SimPromise) {
      const mk = (method) => new Native('.' + method, function (args) {
        const derived = new SimPromise(rt, method, { label: '.' + method + '()', parents: [o] });
        let onF, onR;
        if (method === 'then') { onF = args[0]; onR = args[1]; }
        else if (method === 'catch') { onR = args[0]; }
        else { onF = args[0]; onR = args[0]; }
        const was = o.state;
        o.addReaction({ type: 'then', method, onF, onR, derived });
        if (was === 'pending') rt.say('The promise is still pending, so the callback is stored on the promise. It goes to the microtask queue only when the promise settles.', 'promise');
        return derived;
      }, { show: true });
      if (k === 'then' || k === 'catch' || k === 'finally') return mk(k);
      return this.objectMethod(o, k);
    }
    if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean') {
      if (k === Symbol.iterator && typeof o === 'string') return new Native('[Symbol.iterator]', () => new IterObj('String Iterator', o[Symbol.iterator]()));
      if (!(k in Object(o))) { const h = this.findProp(this.protoOf(o), k); if (h && !h.accessor) return h.value; }
      if ((k === 'replace' || k === 'replaceAll') && typeof o === 'string') return new Native(k, function* ([what, by]) {
        if (!isFn(by)) return o[k](what, str(by));
        const hits = []; o[k](what, (...m) => { hits.push(m); return ''; });
        let out = '', at = 0;
        for (const m of hits) { const i = m.findLast(x => typeof x === 'number'); out += o.slice(at, i) + str(yield* rt.callFn(by, m, undefined, { rule: 'callback' })); at = i + m[0].length; }
        return out + o.slice(at);
      }, { gen: true });
      const v = o[k]; if (typeof v === 'function') return new Native(String(k), a => v.apply(o, a)); return v;
    }
    if (Array.isArray(o)) {
      if (k === Symbol.iterator || k === 'values' || k === 'keys' || k === 'entries') return new Native(String(k), () => new IterObj('Array Iterator', k === 'keys' ? o.keys() : k === 'entries' ? o.entries() : o.values()));
      if (k === 'toSorted') return new Native(k, function* (a) { const c = o.slice(); return yield* rt.callFn(rt.getProp(c, 'sort'), a, c); }, { gen: true });
      if (k === 'reduceRight') return new Native(k, function* (a) { const c = o.slice().reverse(); return yield* rt.callFn(rt.getProp(c, 'reduce'), a, c); }, { gen: true });
      if (k === 'findLast') return new Native(k, function* (a) { const c = o.slice().reverse(); return yield* rt.callFn(rt.getProp(c, 'find'), a, c); }, { gen: true });
      if (k === 'sort') return new Native('sort', function* ([cb]) {
        if (!isFn(cb)) return o.sort();
        for (let i = 1; i < o.length; i++) { const x = o[i]; let j = i - 1; while (j >= 0 && Number(yield* rt.callFn(cb, [o[j], x], undefined, { rule: 'callback' })) > 0) { o[j + 1] = o[j]; j--; } o[j + 1] = x; }
        return o;
      }, { gen: true });
      const hof = { forEach: 1, map: 1, filter: 1, find: 1, some: 1, every: 1, findIndex: 1, reduce: 1, flatMap: 1 };
      if (hasOwn(hof, k)) {
        return new Native(String(k), function* (args) {
          const cb = args[0]; const arr = o.slice();
          if (k === 'reduce') { let acc = args.length > 1 ? args[1] : arr.shift(); const off = args.length > 1 ? 0 : 1; for (let i = 0; i < arr.length; i++) acc = yield* rt.callFn(cb, [acc, arr[i], i + off, o], undefined, { rule: 'callback' }); return acc; }
          const res = [];
          for (let i = 0; i < arr.length; i++) {
            const r = rt.keep(yield* rt.callFn(cb, [arr[i], i, o], args[1], { rule: 'callback' }));
            if (k === 'map') res.push(r);
            else if (k === 'flatMap') res.push(...(Array.isArray(r) ? r : [r]));
            else if (k === 'filter' && truthy(r)) res.push(arr[i]);
            else if (k === 'find' && truthy(r)) return arr[i];
            else if (k === 'findIndex' && truthy(r)) return i;
            else if (k === 'some' && truthy(r)) return true;
            else if (k === 'every' && !truthy(r)) return false;
          }
          return k === 'map' || k === 'filter' || k === 'flatMap' ? res : k === 'find' ? undefined : k === 'findIndex' ? -1 : k === 'some' ? false : k === 'every' ? true : undefined;
        }, { gen: true });
      }
      const v = o[k]; if (typeof v === 'function' && hasOwn(Array.prototype, k)) return new Native(String(k), a => { if (a.some(isFn) && !['push', 'unshift', 'includes', 'indexOf', 'lastIndexOf', 'splice', 'concat', 'fill', 'with', 'toSpliced'].includes(k)) throw new SimError(String(k) + '() with a callback isn\u2019t supported here yet.'); return v.apply(o, a); }); return typeof v === 'function' ? this.objectMethod(o, k) : v;
    }
    if (o.__err && k === 'stack') return o.name + ': ' + o.message;
    return this.objectMethod(o, k);
  }
  /** methods every object gets from Object.prototype */
  objectMethod(o, k) {
    let c = o; while (c && c !== this.protos.Object) c = this.protoOf(c);
    if (!c) return undefined;
    if (k === 'hasOwnProperty') return new Native(k, ([x]) => this.hasOwnProp(o, x));
    if (k === 'isPrototypeOf') return new Native(k, ([x]) => { for (let p = this.protoOf(x); p; p = this.protoOf(p)) if (p === o) return true; return false; });
    if (k === 'toString' || k === 'toLocaleString') return new Native(k, () => (o.__err ? fmt(o) : isFn(o) ? fmt(o) : tagOf(o)));
    if (k === 'valueOf') return new Native(k, () => o);
    return undefined;
  }
  collectionProp(c, k) {
    const rt = this, isMap = c.kind.endsWith('Map'), weak = c.kind.startsWith('Weak');
    if (k === 'has') return new Native(k, ([x]) => c.m.has(x));
    if (k === 'delete') return new Native(k, ([x]) => c.m.delete(x));
    if ((k === 'set' && isMap) || (k === 'add' && !isMap)) return new Native(k, ([x, v]) => { if (weak && !isObj(x)) throw jsError('TypeError', 'Invalid value used ' + (isMap ? 'as weak map key' : 'in weak set')); c.m.set(x, isMap ? v : x); rt.d('assign', rt.objName(c) + '.' + k + '() stores ' + rt.short(fmt(x, true), 24) + (isMap ? ' → ' + rt.short(fmt(v, true), 24) : '') + '.' + (weak ? ' The reference is weak: it does not keep the object alive.' : '')); return c; });
    if (k === 'get' && isMap) return new Native(k, ([x]) => c.m.get(x));
    if (weak) return this.objectMethod(c, k);
    if (k === 'size') return c.m.size;
    if (k === 'clear') return new Native(k, () => { c.m.clear(); });
    if (k === 'forEach') return new Native(k, function* ([cb]) { for (const [x, v] of [...c.m]) yield* rt.callFn(cb, [v, x, c], undefined, { rule: 'callback' }); }, { gen: true });
    const kind = k === Symbol.iterator ? (isMap ? 'entries' : 'values') : k;
    if (kind === 'keys' || kind === 'values' || kind === 'entries') return new Native(String(k), () => new IterObj(c.kind + ' Iterator', kind === 'keys' ? c.m.keys() : kind === 'values' ? c.m.values() : [...c.m].map(e => [e[0], e[1]])[Symbol.iterator]()));
    return this.objectMethod(c, k);
  }
  setProp(o, k, v) {
    if (o == null) throw jsError('TypeError', 'Cannot set properties of ' + o + " (setting '" + String(k) + "')");
    if (k === '__proto__') return this.setProto(o, v);
    if (o instanceof Closure) { if (k === 'prototype') { o.proto_ = v; if (isObj(v) && !META.get(v)?.label) metaOf(v).label = o.name + '.prototype'; } else o.props[k] = v; return; }
    if (o instanceof Native) { (o.statics = o.statics || {})[k] = v; return; }
    if (isExotic(o) || isHost(o)) { if (o instanceof RegExp && k === 'lastIndex') { o.lastIndex = v; return; } if (o instanceof Namespace) throw jsError('TypeError', "Cannot assign to read only property '" + String(k) + "' of object '[object Module]'"); const m = metaOf(o); (m.bag = m.bag || {})[k] = v; return; }
    if (!isObj(o)) return;
    if (o === this.win && this.global.kinds.has(k) && ['var', 'function', 'implicit'].includes(this.global.kinds.get(k))) { this.global.vars.set(k, v); return; }
    o[k] = v;
  }

  *eval(node, env) {
    switch (node.type) {
      case 'Literal': return node.regex ? new RegExp(node.regex.pattern, node.regex.flags) : node.value;
      case 'Identifier': {
        const e = env.find(node.name);
        if (this.detail) this.noteUse(node.name, env, e);
        if (!e && node.name === 'arguments') { for (let x = env; x; x = x.parent) if (x.info) return x.info.args; }
        if (e && this.detail && e.kinds.has(node.name)) this.noteLookup(node.name, env, e);
        return env.get(node.name);
      }
      case 'ThisExpression': return env.find('this') ? env.get('this') : undefined;
      case 'TemplateLiteral': { let s = ''; for (let i = 0; i < node.quasis.length; i++) { s += node.quasis[i].value.cooked; if (i < node.expressions.length) { const v = yield* this.eval(node.expressions[i], env); if (typeof v === 'symbol') throw jsError('TypeError', 'Cannot convert a Symbol value to a string'); s += str(yield* this.prim(v, 'string')); } } return s; }
      case 'ArrayExpression': { const a = []; for (const el of node.elements) { if (!el) a.push(undefined); else if (el.type === 'SpreadElement') a.push(...(yield* this.toList(yield* this.eval(el.argument, env)))); else a.push(yield* this.eval(el, env)); } return a; }
      case 'ObjectExpression': {
        const o = {};
        for (const p of node.properties) {
          if (p.type === 'SpreadElement') { const x = yield* this.eval(p.argument, env); if (isObj(x)) for (const k of enumKeysOf(x)) o[k] = yield* this.getG(x, k); else if (typeof x === 'string') Object.assign(o, x); continue; }
          const k = p.computed ? toKey(yield* this.eval(p.key, env)) : (p.key.name ?? String(p.key.value));
          const v = yield* this.eval(p.value, env);
          if (v instanceof Closure && !v.name) v.name = typeof k === 'symbol' ? '[' + k.description + ']' : k;
          if (p.kind === 'get' || p.kind === 'set') { v.isMethod = true; v.home = o; this.defineAccessor(o, k, p.kind, v); continue; }
          if (p.method) { v.isMethod = true; v.home = o; }
          if (k === '__proto__' && !p.computed && !p.shorthand) { if (v === null || isObj(v)) metaOf(o).proto = v; continue; }
          o[k] = v;
        }
        return o;
      }
      case 'FunctionExpression': case 'ArrowFunctionExpression': {
        if (!node.id || node.type === 'ArrowFunctionExpression') return new Closure(node, env, '');
        const e = new Env(env, 'init', node, 'name'); const f = new Closure(node, e, node.id.name); e.vars.set(node.id.name, f); return f;
      }
      case 'ClassExpression': { const C = yield* this.makeClass(node, env); this.noteClass(C); return C; }
      case 'SequenceExpression': { let v; for (const e of node.expressions) v = yield* this.eval(e, env); return v; }
      case 'ParenthesizedExpression': return yield* this.eval(node.expression, env);
      case 'ChainExpression': return yield* this.eval(node.expression, env);
      case 'UnaryExpression': {
        if (node.operator === 'typeof' && node.argument.type === 'Identifier' && !env.find(node.argument.name)) { if (this.detail) this.noteUse(node.argument.name, env, null); return 'undefined'; }
        if (node.operator === 'delete') {
          const t = node.argument.type === 'ChainExpression' ? node.argument.expression : node.argument;
          if (t.type !== 'MemberExpression') return false;
          const o = yield* this.eval(t.object, env), k = yield* this.memberKey(t, env);
          if (o == null) throw jsError('TypeError', 'Cannot convert undefined or null to object');
          if (META.get(o)?.frozen) { if (env.isStrict()) throw jsError('TypeError', "Cannot delete property '" + String(k) + "' of " + fmt(o)); return false; }
          const b = bagOf(o); if (b && isObj(b)) delete b[k]; META.get(o)?.accessors?.delete(k);
          this.d('assign', 'delete removes ' + String(k) + ' from ' + this.objName(o) + '.');
          return true;
        }
        const v = yield* this.eval(node.argument, env);
        switch (node.operator) {
          case 'typeof': return isFn(v) ? 'function' : v === null ? 'object' : typeof v;
          case '!': return !truthy(v); case '-': return -(yield* this.prim(v, 'number')); case '+': return +(yield* this.prim(v, 'number')); case '~': return ~(yield* this.prim(v, 'number')); case 'void': return undefined;
        }
        break;
      }
      case 'BinaryExpression': {
        if (node.left.type === 'PrivateIdentifier') { const o = yield* this.eval(node.right, env); return isObj(o) && !!this.findProp(o, '#' + node.left.name); }
        let l = yield* this.eval(node.left, env), r = yield* this.eval(node.right, env);
        const loose = node.operator === '==' || node.operator === '!=';
        if (!['===', '!==', 'in', 'instanceof'].includes(node.operator) && (!loose || (isObj(l) !== isObj(r) && l != null && r != null))) { const hint = node.operator === '+' || loose ? 'default' : 'number'; l = yield* this.prim(l, hint); r = yield* this.prim(r, hint); }
        switch (node.operator) {
          case '+': return typeof l === 'string' || typeof r === 'string' ? str(l) + str(r) : l + r;
          case '-': return l - r; case '*': return l * r; case '/': return l / r; case '%': return l % r; case '**': return l ** r;
          case '==': return l == r; case '!=': return l != r; case '===': return l === r; case '!==': return l !== r;
          case '<': return l < r; case '>': return l > r; case '<=': return l <= r; case '>=': return l >= r;
          case '&': return l & r; case '|': return l | r; case '^': return l ^ r; case '<<': return l << r; case '>>': return l >> r; case '>>>': return l >>> r;
          case 'in': if (!isObj(r)) throw jsError('TypeError', "Cannot use 'in' operator to search for '" + fmt(l) + "' in " + fmt(r)); return !!this.findProp(r, toKey(l)) || this.getProp(r, toKey(l)) !== undefined;
          case 'instanceof': {
            if (!isFn(r)) throw jsError('TypeError', "Right-hand side of 'instanceof' is not callable");
            const target = this.protoObj(r.bound || r); let yes = false; const path = [];
            for (let c = isObj(l) ? l : null; c && !yes; c = this.protoOf(c)) { path.push(this.detail ? this.idOf(c) : ''); if (c !== l && c === target) yes = true; }
            this.d('prop', 'instanceof walks the prototype chain of ' + this.objName(l) + ' looking for ' + (r.name || 'the') + '.prototype. ' + (yes ? 'It is there, so the answer is true.' : 'It is not there, so the answer is false.'), { type: 'prop', key: 'instanceof', path, found: yes ? path.at(-1) : null });
            return yes;
          }
        }
        break;
      }
      case 'LogicalExpression': {
        const l = yield* this.eval(node.left, env);
        if (node.operator === '&&') return truthy(l) ? yield* this.eval(node.right, env) : l;
        if (node.operator === '||') return truthy(l) ? l : yield* this.eval(node.right, env);
        return l ?? (yield* this.eval(node.right, env));
      }
      case 'ConditionalExpression': return truthy(yield* this.eval(node.test, env)) ? yield* this.eval(node.consequent, env) : yield* this.eval(node.alternate, env);
      case 'AssignmentExpression': {
        let v;
        if (node.operator === '=') {
          v = yield* this.eval(node.right, env);
          if (node.left.type === 'Identifier' && v instanceof Closure && !v.name) v.name = node.left.name;
        } else {
          let cur = yield* this.eval(node.left, env);
          const op = node.operator.slice(0, -1);
          if (op === '&&' || op === '||' || op === '??') { if (op === '&&' ? !truthy(cur) : op === '||' ? truthy(cur) : cur != null) return cur; v = yield* this.eval(node.right, env); }
          else {
            let r = yield* this.eval(node.right, env); cur = yield* this.prim(cur); r = yield* this.prim(r);
            v = op === '+' ? ((typeof cur === 'string' || typeof r === 'string') ? str(cur) + str(r) : cur + r) : { '-': cur - r, '*': cur * r, '/': cur / r, '%': cur % r, '**': cur ** r, '&': cur & r, '|': cur | r, '^': cur ^ r, '<<': cur << r, '>>': cur >> r, '>>>': cur >>> r }[op];
          }
        }
        const before = this.detail && node.left.type === 'Identifier' ? env.find(node.left.name)?.vars.get(node.left.name) : undefined;
        yield* this.bindPatternGen(node.left, v, env, 'assign');
        if (this.detail) { this.line = node.loc.start.line; this.noteAssign(node.left, v, before, env); }
        return v;
      }
      case 'YieldExpression': {
        if (node.delegate) {
          const it = yield* this.iter(yield* this.eval(node.argument, env)); let sent; this.keep(it.src);
          this.d('gen-delegate', 'yield* hands over to another iterator and passes on every value it yields.');
          for (let mode = 'next'; ;) {
            let r = mode === 'next' ? yield* it.next(sent) : it.send ? yield* it.send(mode, sent) : undefined;
            this.line = node.loc.start.line;
            if (!r && mode === 'throw') { if (it.close) yield* it.close(); throw jsError('TypeError', "The iterator does not provide a 'throw' method."); }
            if (mode === 'return' && (!r || r.done)) throw new ReturnSignal(r ? r.value : sent);
            if (r.done) return r.value;
            try { sent = yield { yield: true, value: r.value, line: node.loc.start.line }; mode = 'next'; }
            catch (e) { if (!(e instanceof ThrowSignal || e instanceof ReturnSignal)) throw e; mode = e instanceof ThrowSignal ? 'throw' : 'return'; sent = e.value; }
          }
        }
        const v = node.argument ? yield* this.eval(node.argument, env) : undefined;
        const got = this.keep(yield { yield: true, value: v, line: node.loc.start.line });
        this.line = node.loc.start.line;
        return got;
      }
      case 'MetaProperty': {
        if (node.meta.name === 'new') { for (let e = env; e; e = e.parent) if (e.info) return e.info.newTarget; return undefined; }
        const m = this.moduleOf(env); return { url: 'https://example.com/' + (m ? m.name : '') };
      }
      case 'ImportExpression': return this.importLater(String(yield* this.eval(node.source, env)), this.moduleOf(env));
      case 'UpdateExpression': {
        const old = Number(yield* this.prim(yield* this.eval(node.argument, env), 'number'));
        const nv = node.operator === '++' ? old + 1 : old - 1;
        yield* this.bindPatternGen(node.argument, nv, env, 'assign');
        if (this.detail) { this.line = node.loc.start.line; this.noteAssign(node.argument, nv, old, env); }
        return node.prefix ? nv : old;
      }
      case 'MemberExpression': {
        if (node.object.type === 'Super') return (yield* this.superProp(node, env))[0];
        const o = yield* this.eval(node.object, env);
        if (node.optional && o == null) return undefined;
        return yield* this.getG(o, yield* this.memberKey(node, env));
      }
      case 'CallExpression': {
        const temps = this.temps(), depth = temps.length;
        let fn, thisVal, rule = 'default', via;
        if (node.callee.type === 'Super') {
          const e = env.find('this'), info = e?.info, C = info?.fn.cls;
          if (!C || !C.parent) throw new SimError('super() can only be called in the constructor of a class that extends another.');
          const args = yield* this.args(node.arguments, env);
          this.d('super', 'super() runs the parent constructor. It creates the object that this will point to.');
          const site = this.site; this.site = node; let obj;
          try { obj = yield* this.construct(C.parent, args, info.newTarget); } finally { this.site = site; }
          if (e.vars.get('this') !== TDZ) throw jsError('ReferenceError', 'Super constructor may only be called once');
          e.vars.set('this', obj);
          yield* this.initFields(C, obj);
          return obj;
        }
        if (node.callee.type === 'MemberExpression') {
          rule = 'method';
          if (node.callee.object.type === 'Super') [fn, thisVal] = yield* this.superProp(node.callee, env);
          else {
            thisVal = yield* this.eval(node.callee.object, env); temps.push(thisVal);
            if (node.callee.optional && thisVal == null) return undefined;
            via = this.short(this.src_(node.callee.object), 24);
            fn = yield* this.getG(thisVal, yield* this.memberKey(node.callee, env));
          }
        } else fn = yield* this.eval(node.callee, env);
        if (node.optional && fn == null) return undefined;
        temps.push(fn);
        const args = yield* this.args(node.arguments, env);
        if (!isFn(fn)) throw jsError('TypeError', this.short(this.src_(node.callee), 30) + ' is not a function');
        const line = this.line, site = this.site; this.site = node;
        if (this.detail && node.callee.type === 'MemberExpression') this.line = node.callee.property.loc.start.line;
        let out;
        try { return out = yield* this.callFn(fn, args, thisVal, { rule, via }); }
        finally { this.site = site; temps.length = Math.min(temps.length, depth); this.keep(out); if (this.detail) this.line = line; }
      }
      case 'NewExpression': {
        const temps = this.temps(), depth = temps.length;
        const ctor = yield* this.eval(node.callee, env);
        const args = yield* this.args(node.arguments, env);
        if (!isFn(ctor)) throw jsError('TypeError', this.short(this.src_(node.callee), 30) + ' is not a constructor');
        const site = this.site; this.site = node; let out;
        try { return out = yield* this.construct(ctor, args); } finally { this.site = site; temps.length = Math.min(temps.length, depth); this.keep(out); }
      }
      case 'AwaitExpression': {
        const v = yield* this.eval(node.argument, env);
        this.line = node.loc.start.line;
        return this.keep(yield { value: v, line: node.loc.start.line });
      }
      case 'SpreadElement': return yield* this.eval(node.argument, env);
    }
    throw new SimError('This visualizer doesn\u2019t support “' + node.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() + '” yet (line ' + node.loc.start.line + ').');
  }

  *args(nodes, env) {
    const temps = this.temps(), args = [];
    for (const a of nodes) {
      if (a.type === 'SpreadElement') args.push(...(yield* this.toList(yield* this.eval(a.argument, env)))); else args.push(yield* this.eval(a, env));
      temps.push(args[args.length - 1]);
    }
    return args;
  }

  *newPromise(executor) {
    const p = this.keep(new SimPromise(this, 'new', { label: 'new Promise()' })); const rt = this;
    const id = this.uid('f');
    this.push({ id, label: 'new Promise()', kind: 'native', sub: 'built-in' });
    this.snap('new Promise() is pushed onto the stack. It runs its executor function immediately, synchronously, right now.', 'promise');
    const resolve = new Native('resolve', function ([v]) {
      const waiting = p.reactions.length;
      if (p.locked) { rt.say('The promise is already settled, so this call does nothing.', 'promise'); return; }
      p.resolveFn(v);
      if (rt.detail) { if (p.state === 'pending') rt.say('resolve() was given another promise, so this one waits for that promise.', 'promise'); return; }
      if (p.state === 'fulfilled' && !waiting) rt.say('resolve() fulfills the promise with ' + rt.short(fmt(v, true), 24) + '. No .then() callbacks are registered yet, so nothing is queued.');
      else if (p.state === 'fulfilled') rt.say('resolve() fulfills the promise with ' + rt.short(fmt(v, true), 24) + '.');
    }, { show: true, refs: [p] });
    const reject = new Native('reject', function ([e]) {
      if (p.locked) { rt.say('The promise is already settled, so this call does nothing.', 'promise'); return; }
      p.rejectFn(e); if (!rt.detail) rt.say('reject() rejects the promise with ' + rt.short(fmt(e, true), 24) + '.');
    }, { show: true, refs: [p] });
    try {
      if (executor instanceof Closure || executor instanceof Native) yield* this.callFn(executor, [resolve, reject], undefined, { rule: 'callback' });
    } catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      p.rejectFn(e.value);
    }
    this.pop(id); this.hold = [p];
    this.snap('The executor is done. new Promise() returns the promise (' + (p.state === 'pending' ? 'still pending' : p.state) + ') and is popped off the stack.', 'promise');
    return p;
  }

  // ---------- detail mode: what a line did ----------
  /** remember where a name was looked for, and where it was found (built-ins such as console are left out) */
  noteUse(name, env, e, write) {
    if (e && !e.kinds.has(name)) return;
    const path = [];
    for (let x = env; x; x = x.parent) { if (this.shows(x)) path.push(this.envId(x)); if (x === e) break; }
    this.uses.push({ name, path, found: e ? this.envId(e) : null, tdz: !!e && e.vars.get(name) === TDZ, write: !!write });
  }
  noteLookup(name, env, e) {
    let crossed = false; const path = [];
    for (let x = env; x !== e; x = x.parent) { if (x.kind === 'function') crossed = true; path.push(x); }
    path.push(e);
    if (!crossed) return;
    const target = e.vars.get(name) instanceof Link ? e.vars.get(name).env : e;
    const ids = path.filter(x => this.shows(x)).map(x => this.envId(x));
    const top = e.kind === 'global' || e.kind === 'module';
    const where = e.kind === 'global' ? 'the global scope' : e.kind === 'module' ? 'the module scope' : e.kind === 'function' ? 'the scope of ' + e.label + '()' : 'the enclosing ' + e.label + ' scope';
    this.d(top ? 'lookup-global' : 'lookup', '`' + name + '` is not in this function’s own scope, so JavaScript looks outward and finds it in ' + where + '.', { type: 'scope', name, path: ids, found: this.envId(target) });
  }
  noteDeclare(d, kind, env) {
    if (d.id.type !== 'Identifier') { this.d('declare', 'Destructuring creates ' + this.patternNames(d.id).map(n => '`' + n + '`').join(', ') + '.'); return; }
    const n = d.id.name, v = env.find(n).vars.get(n), t = this.short(fmt(v, true), 36);
    if (v instanceof SimPromise && !v.name) v.name = n;
    const e = env.find(n);
    this.d('declare', kind === 'var' ? 'var `' + n + '` already existed as undefined. Now it is set to ' + t + '.' : '`' + n + '` gets its value: ' + t + '. From this line on it can be used.', { type: 'var', name: n, scope: this.envId(e) });
  }
  noteAssign(left, v, before, env) {
    const t = this.short(fmt(v, true), 36);
    if (left.type === 'Identifier') {
      const e = env.find(left.name);
      const lost = isObj(before) && !isObj(v) ? ' It no longer points to ' + (this.objName(before) === left.name ? 'that ' + (isFn(before) ? 'function' : 'object') : this.objName(before)) + '.' : '';
      this.d('assign', '`' + left.name + '` is now ' + t + '.' + lost, { type: 'var', name: left.name, scope: e ? this.envId(e) : undefined });
    } else if (left.type === 'MemberExpression') this.d('assign', this.short(this.src_(left), 30) + ' is now ' + t + '.');
    else this.d('assign', 'Destructuring updates ' + this.patternNames(left).join(', ') + '.');
  }

  // ---------- detail mode: scopes, heap, reachability ----------
  idOf(o) { if (!isObj(o)) return undefined; let id = this.ids.get(o); if (!id) this.ids.set(o, id = this.uid('h')); return id; }
  envId(e) { let id = this.ids.get(e); if (!id) this.ids.set(e, id = this.uid('s')); return id; }
  userVars(e) { return [...e.vars].filter(([n]) => e.kinds.has(n)); }
  shows(e) { return e.kind === 'global' || e.kind === 'module' || (e.kind === 'function' && !!e.node) || e.kinds.size > 0; }
  /** names used by functions written inside `node`. Like V8, a finished scope keeps only these alive. */
  captured(node) {
    if (!node) return null;
    let names = this.captures.get(node);
    if (names) return names;
    this.captures.set(node, names = new Set());
    const walk = (n, inner) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(x => walk(x, inner)); return; }
      if (typeof n.type !== 'string') return;
      if (inner && n.type === 'Identifier') names.add(n.name);
      if (inner && (n.type === 'ThisExpression' || n.type === 'Super')) names.add('this');
      const nested = n !== node && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' || n.type === 'PropertyDefinition');
      for (const k in n) if (k !== 'loc' && k !== 'start' && k !== 'end') walk(n[k], inner || nested);
    };
    walk(node, false);
    return names;
  }
  /** everything reachable from the roots, each with the path that keeps it alive */
  reach() {
    const objs = new Map(), envs = new Map(), active = new Set(), q = [];
    const visitCtx = (c, path) => {
      if (!c) return;
      // the function's own scopes are whole; the ones around it only keep what inner functions use
      let own = true;
      for (let e = c.env; e; e = e.parent) { active.add(e); if (own) visitEnv(e, path, true); if (e.kind === 'function') own = false; }
      c.temps.forEach(v => push(v, [...path, 'value in use']));
      if (c.fn) push(c.fn, [...path, 'running function']);
      if (c.promise) push(c.promise, [...path, 'its promise']);
    };
    const push = (v, path) => { if (v instanceof Link) v = v.env.vars.get(v.name); if (isObj(v)) q.push([v, path]); };
    const visitEnv = (e, path, full) => {
      full = full || e.kind === 'global' || e.kind === 'module';
      const old = envs.get(e);
      if (old && (old.full || !full)) return;
      envs.set(e, { path: old ? old.path : path, full });
      const keep = full ? null : this.captured(e.node);
      const here = e.kind === 'global' ? ['global'] : e.kind === 'module' ? [e.label] : [...path, 'scope of ' + e.label];
      for (const [n, v] of e.vars) if (!(e.kind === 'global' && this.builtins.has(n) && !e.kinds.has(n)) && (!keep || keep.has(n))) push(v, [...here, n]);
      if (e.parent) visitEnv(e.parent, path, false);
    };
    visitEnv(this.global, ['global'], true);
    if (Object.keys(this.win).length) for (const k of Object.keys(this.win)) push(this.win[k], ['window', k]);
    const added = (o, name) => { const b = bagOf(o); if (b) for (const k of Reflect.ownKeys(b)) if (!(b[k] instanceof Native)) push(b[k], [name, String(k)]); };
    for (const n of Object.keys(this.protos)) added(this.protos[n], n + '.prototype');
    for (const n of this.builtins) { const v = this.global.vars.get(n); if (isObj(v) && v !== this.win) added(v, n); }
    for (const m of this.mods) if (m.env) visitEnv(m.env, [m.name], true);
    for (const f of this.stack) visitCtx(f.ctx, ['call stack', f.label]);
    this.hold.forEach(v => v instanceof Coroutine ? visitCtx(v.ctx, [v.label]) : push(v, ['return value']));
    (this.settles || []).forEach(v => push(v, ['running callback', 'next promise']));
    for (const w of this.webapis) (w.task.refs || []).forEach(v => v instanceof Coroutine ? visitCtx(v.ctx, [v.label]) : push(v, [w.kind === 'net' ? 'pending request' : 'pending timer']));
    for (const [list, name] of [[this.micro, 'microtask queue'], [this.macro, 'macrotask queue']]) for (const t of list) (t.refs || []).forEach(v => v instanceof Coroutine ? visitCtx(v.ctx, [name, v.label]) : push(v, [name]));
    const drain = () => {
      for (let i = 0; i < q.length; i++) {
        const [o, path] = q[i];
        if (objs.has(o) || META.get(o)?.window) continue;
        objs.set(o, { path });
        const m = META.get(o);
        if (m && 'proto' in m && m.proto) push(m.proto, [...path, '[[Prototype]]']);
        if (m?.accessors) for (const [k, a] of m.accessors) { push(a.get, [...path, 'get ' + String(k)]); push(a.set, [...path, 'set ' + String(k)]); }
        if (o instanceof Native) { (o.refs || []).forEach(v => push(v, [...path, o.name])); continue; }
        if (o instanceof Closure) {
          visitEnv(o.env, [...path, 'closure'], false);
          if (o.proto_) push(o.proto_, [...path, 'prototype']);
          if (o.ctor) visitEnv(o.ctor.env, path, false);
        } else if (o instanceof SimPromise) {
          if (o.state !== 'pending') push(o.value, [...path, 'result']);
          if (o.adopts) push(o.adopts, [...path, 'waiting for']);
          if (o.partial && o.state === 'pending') o.partial.forEach(v => push(v, [...path, 'results so far']));
          for (const r of [...o.reactions, ...(o.firing || [])]) { if (r.co) visitCtx(r.co.ctx, [...path, r.co.label]); push(r.derived || r.target, [...path, 'next promise']); if (r.type === 'then') { push(r.onF, [...path, 'callback']); push(r.onR, [...path, 'callback']); } }
        } else if (o instanceof GenObj) { if (o.co.state !== 'done') visitCtx(o.co.ctx, [...path, o.co.label]); push(o.fn, [...path, 'function']); push(this.protoOf(o), [...path, '[[Prototype]]']); }
        else if (o instanceof Collection) { if (!o.kind.startsWith('Weak')) for (const [k, v] of o.m) { push(k, [...path, 'key']); push(v, [...path, typeof k === 'object' ? 'value' : String(k)]); } }
        else if (o instanceof Namespace) { if (o.mod.env) visitEnv(o.mod.env, path, true); }
        const b = bagOf(o);
        if (b && isObj(b)) { const ks = Object.keys(b); for (const k of ks.slice(0, 100)) push(b[k], [...path, Array.isArray(o) ? '[' + k + ']' : k]); for (const y of Object.getOwnPropertySymbols(b)) push(b[y], [...path, String(y)]); }
      }
      q.length = 0;
    };
    drain();
    // a WeakMap entry lives only while its key is reachable some other way
    for (let more = true; more;) { more = false; for (const [o, i] of [...objs]) if (o instanceof Collection && o.kind === 'WeakMap') for (const [k, v] of o.m) if (objs.has(k) && isObj(v) && !objs.has(v)) { push(v, [...i.path, 'weak value']); more = true; } drain(); }
    return { objs, envs, active };
  }
  view(v) { if (v === TDZ) return { text: 'not ready' }; if (v instanceof Link) return this.view(v.env.vars.get(v.name)); return isObj(v) ? { text: META.get(v)?.window ? 'window' : this.short(fmt(v, true), 40), ref: META.get(v)?.window ? 'window' : this.idOf(v) } : { text: typeof v === 'symbol' ? String(v) : this.short(fmt(v, true), 40) }; }
  kindOf(o) {
    if (o instanceof Closure) return o.isClass ? 'class' : 'function'; if (o instanceof Native) return 'function'; if (Array.isArray(o)) return 'array';
    if (o instanceof SimPromise) return 'promise'; if (o instanceof GenObj) return 'generator'; if (o instanceof Collection) return o.kind.toLowerCase(); if (o instanceof WeakRefObj) return 'weakref';
    if (o instanceof IterObj) return 'iterator'; if (o instanceof Namespace) return 'namespace'; if (o.__err) return 'error'; return 'object';
  }
  sizeOf(o) {
    const of = v => (typeof v === 'string' ? 16 + v.length * 2 : 8);
    if (o instanceof Closure) return 64; if (Array.isArray(o)) { let n = 16; for (const v of o) n += of(v); return n; }
    if (o instanceof Collection) return 48 + o.m.size * 32;
    const b = bagOf(o); return 16 + (b && isObj(b) ? Object.keys(b).reduce((n, k) => n + 8 + of(b[k]), 0) : 32);
  }
  entries(o) {
    const out = [], m = META.get(o), b = bagOf(o);
    if (o instanceof SimPromise) { out.push({ key: '[[state]]', value: { text: o.state }, internal: true }); if (o.state !== 'pending') out.push({ key: '[[result]]', value: this.view(o.value), internal: true }); }
    if (o instanceof Collection) for (const [k, v] of [...o.m].slice(0, 20)) out.push({ key: isObj(k) ? this.view(k).text : fmt(k, true), keyRef: isObj(k) ? this.idOf(k) : undefined, value: o.kind.endsWith('Map') ? this.view(v) : this.view(k) });
    if (o instanceof WeakRefObj) out.push({ key: 'target', value: o.target ? this.view(o.target) : { text: 'collected' }, internal: true });
    if (b && isObj(b)) for (const k of Object.keys(b).slice(0, 20)) if (k !== '__err') out.push({ key: k, value: this.view(b[k]), hidden: !!META.get(b)?.hidden?.has(k) || undefined });
    if (b && isObj(b)) for (const y of Object.getOwnPropertySymbols(b)) out.push({ key: '[' + y.description + ']', value: this.view(b[y]) });
    if (m?.accessors) for (const [k, a] of m.accessors) out.push({ key: String(k), value: { text: [a.get && 'getter', a.set && 'setter'].filter(Boolean).join(' / '), ref: this.idOf(a.get || a.set) }, accessor: true });
    if (o instanceof Closure && o.proto_ && isObj(o.proto_)) out.push({ key: 'prototype', value: { text: this.objName(o.proto_), ref: this.idOf(o.proto_) }, internal: true });
    return out;
  }
  inspect() {
    const live = this.reach();
    for (const o of live.objs.keys()) if (!this.known.has(o) && !(o instanceof Native && !o.bound) && !META.get(o)?.global) this.known.set(o, { line: this.line });
    for (const e of live.envs.keys()) if (!this.knownEnvs.has(e)) this.knownEnvs.set(e, { line: this.line });
    // built-in prototypes appear once something links to them
    const chain = new Set(); for (const o of this.known.keys()) for (let p = this.protoOf(o); p; p = this.protoOf(p)) chain.add(p);
    const shown = e => { while (e && !this.shows(e)) e = e.parent; return e; };
    const top = [...this.stack].reverse().find(f => f.ctx)?.ctx.env;
    const scopes = [...this.knownEnvs].filter(([e]) => this.shows(e)).map(([e, i]) => {
      const keep = this.captured(e.node), on = live.active.has(e) || e.kind === 'global' || e.kind === 'module', p = shown(e.parent);
      return {
        id: this.envId(e), kind: e.kind, label: e.label || 'Global', parent: p ? this.envId(p) : null, line: e.node?.loc ? e.node.loc.start.line : i.line, fn: e.fn ? this.idOf(e.fn) : undefined,
        active: on, current: !!top && shown(top) === e, reachable: live.envs.has(e),
        vars: this.userVars(e).filter(([n]) => n !== '*default*').map(([n, v]) => ({ name: n, kind: e.kinds.get(n), value: this.view(v), tdz: v === TDZ, captured: !!keep?.has(n), kept: !!live.envs.get(e)?.full || (live.envs.has(e) && !!keep?.has(n)) })),
      };
    });
    const heapOf = (o, i) => {
      const m = META.get(o), r = live.objs.get(o), p = this.protoOf(o);
      return {
        id: this.idOf(o), kind: this.kindOf(o), label: m?.label || (isFn(o) ? (o.name || 'anonymous') : className(o) || (m?.name ?? '')), name: m?.name, text: this.short(fmt(o, true), 60),
        entries: m?.builtin ? this.entries(o).filter(x => x.key !== 'constructor') : this.entries(o), proto: p ? this.idOf(p) : null, builtin: m?.builtin || o instanceof Native || undefined, isPrototype: m?.isProto || m?.builtin || undefined,
        scope: o instanceof Closure ? (() => { const e = shown(o.env); return e ? this.envId(e) : undefined; })() : undefined,
        reachable: !!r || !!m?.builtin, path: r ? r.path : null, size: this.sizeOf(o), line: i ? i.line : 0,
      };
    };
    const heap = [...this.known].map(([o, i]) => heapOf(o, i));
    for (const p of chain) if (!this.known.has(p)) heap.push(heapOf(p));
    return {
      scopes, heap,
      frames: this.stack.map(f => ({ id: f.id, label: f.label, kind: f.kind, scope: f.ctx ? this.envId(shown(f.ctx.env)) : null, this: f.self ? { rule: f.self.rule, via: f.self.via, call: f.self.call, callLine: f.self.callLine, value: f.ctx ? this.view(f.ctx.env.find('this')?.vars.get('this')) : this.view(f.self.value) } : null })),
      promises: this.plist.filter(p => p.origin !== 'internal').map(p => ({ id: this.idOf(p), origin: p.origin, label: p.label, name: p.name, line: p.line, state: p.state, value: p.state === 'pending' ? null : this.view(p.value), parents: p.parents.map(x => this.idOf(x)), adopts: p.adopts && p.state === 'pending' ? this.idOf(p.adopts) : null, handled: p.handled, waiting: p.reactions.map(r => (r.type === 'then' ? '.' + r.method + '(' + this.fnLabel(r.onF || r.onR) + ')' : r.type === 'await' ? 'await in ' + r.fnLabel : r.label)) })),
      coros: this.coros.map(c => ({ id: this.ids.get(c) || (this.ids.set(c, this.uid('c')), this.ids.get(c)), kind: c.kind, label: c.label, name: c.gen ? META.get(c.gen)?.name : c.promise?.name, state: c.state, line: c.line, scope: this.envId(shown(c.ctx.env)), awaiting: c.awaiting ? { promise: c.awaiting.origin === 'internal' ? null : this.idOf(c.awaiting), text: this.short(fmt(c.awaiting.state === 'pending' ? c.awaiting : c.awaiting.value, true), 30) } : null, promise: c.promise ? this.idOf(c.promise) : null, last: c.hasLast ? this.view(c.last) : null })),
      modules: this.mods.map(m => ({ name: m.name, status: m.status, order: m.order, line: m.line, scope: m.env ? this.envId(m.env) : null, dynamic: !!m.dynamic, imports: m.imports.map(i => ({ from: i.from, names: i.names })), exports: [...m.exports].map(([name, b]) => { const r = m.env ? this.resolveExport(m, name) : null; return { name, value: r ? this.view(r.env.vars.get(r.name)) : null, tdz: r ? r.env.vars.get(r.name) === TDZ : true, from: b.from }; }) })),
    };
  }
  /** one garbage collection: mark what the roots can reach, then remove the rest */
  collect() {
    this.peek = true;
    const live = this.reach();
    const dead = [...this.known.keys()].filter(o => !live.objs.has(o) && !META.get(o)?.builtin);
    const bytes = dead.reduce((n, o) => n + this.sizeOf(o), 0), many = dead.length !== 1;
    this.peek = false;
    this.snap('The garbage collector starts at the roots (global variables, the call stack, waiting callbacks) and marks everything it can reach. ' + (dead.length ? dead.length + (many ? ' objects were' : ' object was') + ' not reached.' : 'Everything was reached.'), 'gc-mark', { type: 'gc', ids: dead.map(o => this.idOf(o)) });
    for (const o of live.objs.keys()) { if (o instanceof WeakRefObj && o.target && !live.objs.has(o.target)) o.target = undefined; if (o instanceof Collection && o.kind.startsWith('Weak')) for (const k of [...o.m.keys()]) if (!live.objs.has(k)) o.m.delete(k); }
    for (const o of dead) this.known.delete(o);
    for (const e of [...this.knownEnvs.keys()]) if (!live.envs.has(e)) this.knownEnvs.delete(e);
    this.snap(dead.length ? 'Sweep: the unreachable ' + (many ? 'objects are' : 'object is') + ' removed and about ' + bytes + ' bytes are free again.' : 'Sweep: there is nothing to remove, so no memory is freed.', 'gc-sweep', { type: 'gc', ids: dead.map(o => this.idOf(o)), bytes });
  }

  // ---------- modules ----------
  moduleOf(env) { for (let e = env; e; e = e.parent) if (e.mod) return e.mod; return null; }
  resolvePath(from, spec) {
    if (!/^\.{0,2}\//.test(spec)) throw jsError('TypeError', 'Failed to resolve module specifier "' + spec + '". Relative references must start with either "/", "./", or "../".');
    const parts = spec.startsWith('/') ? [] : from.split('/').slice(0, -1);
    for (const p of spec.split('/')) { if (p === '..') parts.pop(); else if (p !== '.' && p !== '') parts.push(p); }
    return parts.join('/');
  }
  modName(n) { return n.type === 'Literal' ? String(n.value) : n.name; }
  /** step 1: fetch and parse this file, then everything it imports */
  loadModule(name, by, dynamic) {
    const have = this.mods.find(m => m.name === name);
    if (have) { this.snap(by + ' also imports ' + name + '. It is already in the module map, so it is not loaded again.', 'module', { type: 'module', name }); return have; }
    const file = this.files.find(f => f.name === name);
    const mod = { name, status: 'fetching', imports: [], exports: new Map(), stars: [], line: file ? file.line : 0, dynamic };
    this.mods.push(mod); this.line = 0;
    this.snap(by ? by + ' imports ' + name + ', so the browser fetches it.' : 'The browser starts with the entry file, ' + name + ', and fetches it.', 'module', { type: 'module', name });
    if (!file) { mod.status = 'failed'; throw jsError('TypeError', 'Failed to load ' + name + ': 404 (Not Found)'); }
    try { mod.ast = this.acorn.parse(file.code, { ecmaVersion: 2022, sourceType: 'module', locations: true }); }
    catch (e) { mod.status = 'failed'; throw new SimError(syntaxMessage(e, name)); }
    for (const n of mod.ast.body) {
      if (n.type === 'ImportDeclaration') mod.imports.push({ from: this.resolvePath(name, n.source.value), node: n, names: n.specifiers.map(x => ({ imported: x.type === 'ImportDefaultSpecifier' ? 'default' : x.type === 'ImportNamespaceSpecifier' ? '*' : this.modName(x.imported), local: x.local.name })) });
      else if (n.type === 'ExportAllDeclaration') { const from = this.resolvePath(name, n.source.value); mod.imports.push({ from, node: n, names: [{ imported: '*', local: n.exported ? this.modName(n.exported) : '*' }] }); if (n.exported) mod.exports.set(this.modName(n.exported), { from, name: '*' }); else mod.stars.push(from); }
      else if (n.type === 'ExportDefaultDeclaration') mod.exports.set('default', { name: (n.declaration.type === 'FunctionDeclaration' || n.declaration.type === 'ClassDeclaration') && n.declaration.id ? n.declaration.id.name : '*default*' });
      else if (n.type === 'ExportNamedDeclaration') {
        if (n.source) { const from = this.resolvePath(name, n.source.value); mod.imports.push({ from, node: n, names: n.specifiers.map(x => ({ imported: this.modName(x.local), local: this.modName(x.exported) })) }); for (const x of n.specifiers) mod.exports.set(this.modName(x.exported), { from, name: this.modName(x.local) }); }
        else if (n.declaration) (n.declaration.type === 'VariableDeclaration' ? n.declaration.declarations.flatMap(d => this.patternNames(d.id)) : [n.declaration.id.name]).forEach(x => mod.exports.set(x, { name: x }));
        else for (const x of n.specifiers) mod.exports.set(this.modName(x.exported), { name: this.modName(x.local) });
      }
    }
    mod.status = 'parsed'; this.line = file.line;
    const froms = [...new Set(mod.imports.map(i => i.from))];
    this.snap(name + ' is parsed but not run. ' + (froms.length ? 'Its import lines say it needs ' + froms.join(' and ') + '.' : 'It imports nothing.'), 'module', { type: 'module', name });
    for (const f of froms) { this.line = mod.imports.find(i => i.from === f).node.loc.start.line; this.loadModule(f, name, dynamic); }
    return mod;
  }
  resolveExport(mod, name, seen = []) {
    if (seen.some(([m, n]) => m === mod && n === name)) return null;
    seen.push([mod, name]);
    const e = mod.exports.get(name), at = f => this.mods.find(m => m.name === f);
    if (e && !e.from) { const v = mod.env.vars.get(e.name); return v instanceof Link ? { env: v.env, name: v.name } : { env: mod.env, name: e.name }; }
    if (e) return e.name === '*' ? { env: { get: () => this.namespace(at(e.from)), vars: new Map([['*', this.namespace(at(e.from))]]) }, name: '*' } : this.resolveExport(at(e.from), e.name, seen);
    if (name !== 'default') {
      let found = null;
      for (const s of mod.stars) {
        const r = this.resolveExport(at(s), name, seen);
        if (r && found && (r.env !== found.env || r.name !== found.name)) return null; // two files export different things under this name
        found = found || r;
      }
      return found;
    }
    return null;
  }
  /** every name a module exports, `export *` included, in the order a namespace object lists them */
  exportNames(mod, seen = new Set()) {
    if (seen.has(mod)) return []; seen.add(mod);
    const stars = mod.stars.flatMap(f => this.exportNames(this.mods.find(m => m.name === f), seen)).filter(n => n !== 'default');
    return [...new Set([...mod.exports.keys(), ...stars])].filter(n => this.resolveExport(mod, n)).sort();
  }
  namespace(mod) {
    if (mod.ns) return mod.ns;
    const ns = mod.ns = new Namespace(mod), bag = metaOf(ns).bag = {}, rt = this;
    // live: each read goes to the exporter's variable. Snapshots may look at one that is not ready yet, the program may not.
    for (const n of this.exportNames(mod)) Object.defineProperty(bag, n, { enumerable: true, get() { const b = rt.resolveExport(mod, n); return rt.peek ? b.env.vars.get(b.name) : b.env.get(b.name); } });
    return ns;
  }
  /** step 2: create every module's scope, then connect imports to the exporters' bindings */
  linkModules(mods) {
    for (const m of mods) {
      m.env = new Env(this.global, 'module', m.ast, m.name); m.env.strict = true; m.env.mod = m; m.env.declare('this', undefined);
      this.hoist(m.ast.body, m.env, true);
    }
    const seen = new Set();
    const link = m => {
      if (seen.has(m) || !mods.includes(m)) return; seen.add(m); // files from an earlier load are linked already
      for (const i of m.imports) link(this.mods.find(x => x.name === i.from));
      for (const i of m.imports) {
        const from = this.mods.find(x => x.name === i.from); this.line = i.node.loc.start.line;
        for (const n of i.names) {
          if (n.imported === '*') { if (i.node.type === 'ImportDeclaration') m.env.declare(n.local, this.namespace(from), 'import'); continue; }
          const r = this.resolveExport(from, n.imported);
          if (!r) { m.status = 'failed'; throw jsError('SyntaxError', "The requested module './" + i.from + "' does not provide an export named '" + n.imported + "'"); }
          if (i.node.type === 'ImportDeclaration') m.env.declare(n.local, new Link(r.env, r.name), 'import');
        }
      }
      m.status = 'linked'; this.line = this.files.find(f => f.name === m.name).line;
      const names = m.imports.filter(i => i.node.type === 'ImportDeclaration').flatMap(i => i.names.map(n => n.local));
      this.snap(m.name + ' is linked. ' + (names.length ? 'Its imports (' + names.join(', ') + ') now point straight at the variables in the exporting files. They are live links, not copies.' : 'Its exports exist, but have no values until the file runs.'), 'link', { type: 'module', name: m.name });
    };
    mods.forEach(link);
  }
  /** step 3: run each file once, dependencies first */
  evaluateModule(mod) {
    if (mod.status === 'evaluated') return;
    if (mod.status === 'failed') throw new ThrowSignal(mod.error);
    if (mod.status === 'evaluating') { this.d('module', 'This is a circular import: ' + mod.name + ' is already waiting for its own imports. JavaScript does not start it again and moves on.', { type: 'module', name: mod.name }); return; }
    mod.status = 'evaluating';
    for (const from of [...new Set(mod.imports.map(i => i.from))]) this.evaluateModule(this.mods.find(m => m.name === from));
    this.order = (this.order || 0) + 1; mod.order = this.order;
    const id = this.uid('f'), saved = this.line; this.line = this.files.find(f => f.name === mod.name).line;
    this.push({ id, label: mod.name, kind: 'global', sub: 'module code', ctx: { env: mod.env, temps: [] }, self: { rule: 'module', value: undefined } });
    this.snap(mod.name + ' runs now, from top to bottom.' + (!mod.imports.length ? '' : mod.imports.every(i => this.mods.find(m => m.name === i.from).status === 'evaluated') ? ' Everything it imports has already run.' : ' One of its imports is waiting for this file, so that one has not run yet.'), 'evaluate', { type: 'module', name: mod.name });
    this.noteHoist(mod.env, mod.name);
    try { this.runSync(this.execList(mod.ast.body, mod.env)); }
    catch (e) { if (e instanceof ThrowSignal) { mod.status = 'failed'; mod.error = e.value; } this.pop(id); throw e; }
    mod.status = 'evaluated'; this.pop(id); this.line = saved;
    this.snap(mod.name + ' has finished. It will never run again, however many files import it.', 'evaluated', { type: 'module', name: mod.name });
  }
  importLater(spec, from) {
    const p = new SimPromise(this, 'import', { label: 'import(' + spec + ')' }), rt = this;
    if (!from) { p.rejectFn(makeErr('TypeError', 'import() works only in the Modules lab.')); return p; }
    let name; try { name = this.resolvePath(from.name, spec); } catch (e) { p.rejectFn(e.value); return p; }
    const id = this.uid('n'), delay = 100;
    const task = { refs: [p], id, kind: 'net', label: 'load ' + name, sub: 'network task', run() {
      const old = rt.mods.length; rt.settles = [p];
      try {
        const m = rt.mods.find(x => x.name === name) || rt.loadModule(name, from.name + ' (import())', true);
        rt.linkModules(rt.mods.slice(old)); rt.evaluateModule(m); p.resolveFn(rt.namespace(m));
      } catch (e) { if (!(e instanceof ThrowSignal)) throw e; p.rejectFn(e.value); }
      finally { rt.settles = null; }
    } };
    this.webapis.push({ id, kind: 'net', label: 'load ' + name, sub: 'network ' + delay + 'ms', fireAt: this.now + delay, seq: this.idc, task, doneNote: name + ' has arrived, so the task that loads it joins the macrotask queue.' });
    this.say('import() asks for ' + name + ' while the program is running. It returns a promise right away, and the file loads in the background.', 'module', { type: 'module', name });
    return p;
  }
  runModules(files) {
    this.files = files; this.global.label = 'Global'; this.line = 0;
    try {
      const entry = this.loadModule(files[0].name, '');
      this.linkModules(this.mods.slice());
      this.evaluateModule(entry);
      this.line = 0; this.snap('Every module has run once. The module graph is complete.', 'end');
    } catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      this.stack = []; this.log('Uncaught ' + fmt(e.value), 'error');
      const ran = this.mods.some(m => m.order);
      this.snap(this.dot(fmt(e.value)) + ' ' + (ran ? 'Nothing catches this error, so the program stops.' : 'The problem is found before any code runs, so none of the files run.'), 'error');
    }
    this.loop();
    return this.steps;
  }
}

const syntaxMessage = (e, file) => 'Syntax error: ' + e.message.replace(/\s*\(\d+:\d+\)$/, '') + (e.loc ? ' (' + (file ? file + ', ' : '') + 'line ' + e.loc.line + ')' : '');

/** splits "// @file main.js" sections. Every section keeps its original line numbers. */
function splitFiles(src) {
  const re = /^[ \t]*\/\/[ \t]*@file[ \t]+(\S+)[ \t]*$/gm, marks = [...src.matchAll(re)];
  if (!marks.length) return [{ name: 'main.js', line: 1, code: src }];
  return marks.map((m, i) => {
    const from = m.index, to = i + 1 < marks.length ? marks[i + 1].index : src.length;
    return { name: m[1].replace(/^\.?\//, ''), line: src.slice(0, from).split('\n').length, code: src.slice(0, from).replace(/[^\n]/g, ' ') + src.slice(from, to) };
  });
}

function simulate(src, acornLib, opts = {}) {
  const rt = new Runtime(src, opts);
  let ast;
  if (!opts.modules) {
    try { ast = acornLib.parse(src, { ecmaVersion: 2022, sourceType: 'script', locations: true }); }
    catch (e) { return { error: syntaxMessage(e) }; }
  }
  rt.acorn = acornLib;
  try { return { steps: opts.modules ? rt.runModules(splitFiles(src)) : rt.run(ast) }; }
  catch (e) {
    if (e instanceof SimError) return { error: e.message, steps: rt.steps };
    if (e instanceof RangeError) return { error: 'Too much recursion. Is a function calling itself forever?', steps: rt.steps };
    return { error: 'The simulator can\u2019t run this code: ' + (e instanceof Error ? e.message : 'unexpected ' + e.constructor?.name), steps: rt.steps };
  }
}
export { simulate, splitFiles };
