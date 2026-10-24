// ===== Simulated JavaScript runtime that records event-loop steps =====
const MAX_STEPS = 1500;

class SimError extends Error {}
class ReturnSignal { constructor(v) { this.value = v; } }
class BreakSignal {}
class ContinueSignal {}
class ThrowSignal { constructor(v) { this.value = v; } }

class Env {
  constructor(parent) { this.parent = parent; this.vars = new Map(); }
  declare(n, v) { this.vars.set(n, v); }
  find(n) { let e = this; while (e) { if (e.vars.has(n)) return e; e = e.parent; } return null; }
  get(n) { const e = this.find(n); if (!e) throw jsError('ReferenceError', n + ' is not defined'); return e.vars.get(n); }
  set(n, v) { const e = this.find(n); if (e) e.vars.set(n, v); else { let g = this; while (g.parent) g = g.parent; g.vars.set(n, v); } }
}

class Closure { constructor(node, env, name) { this.node = node; this.env = env; this.name = name || ''; this.isAsync = !!node.async; this.isArrow = node.type === 'ArrowFunctionExpression'; } }
class Native { constructor(name, fn, opts = {}) { this.name = name; this.fn = fn; this.show = !!opts.show; this.gen = !!opts.gen; } }

function makeErr(name, message) { return { __err: true, name, message }; }
function jsError(name, message) { return new ThrowSignal(makeErr(name, message)); }

class SimPromise {
  constructor(rt) { this.rt = rt; this.state = 'pending'; this.value = undefined; this.reactions = []; this.handled = false; this.locked = false; }
  resolveFn(x) { if (this.locked) return; this.locked = true; this._resolve(x); }
  rejectFn(e) { if (this.locked) return; this.locked = true; this._reject(e); }
  _resolve(x) {
    if (x === this) return this._reject(makeErr('TypeError', 'Chaining cycle detected for promise'));
    if (x instanceof SimPromise) {
      const outer = this;
      this.rt.queueMicro({
        kind: 'micro', internal: true, label: 'adopt promise',
        note: 'Internal microtask: the outer promise subscribes to the promise it was resolved with. This hidden step is why returning a promise from .then() costs extra ticks.',
        run() { x.addReaction({ type: 'internal', label: 'settle promise', onF: v => outer._fulfill(v), onR: e => outer._reject(e) }); }
      }, 'The promise was resolved with another promise, so an internal “adopt promise” job is queued as a microtask.');
      return;
    }
    this._fulfill(x);
  }
  _fulfill(v) { if (this.state !== 'pending') return; this.state = 'fulfilled'; this.value = v; this._trigger(); }
  _reject(e) {
    if (this.state !== 'pending') return; this.state = 'rejected'; this.value = e;
    if (!this.reactions.length && !this.handled) this.rt.pendingRejections.push(this);
    this._trigger();
  }
  _trigger() { const rs = this.reactions; this.reactions = []; for (const r of rs) this.rt.queueReaction(r, this.state, this.value); }
  addReaction(r) { this.handled = true; if (this.state === 'pending') this.reactions.push(r); else this.rt.queueReaction(r, this.state, this.value); }
  static resolved(rt, v) { if (v instanceof SimPromise) return v; const p = new SimPromise(rt); p.resolveFn(v); return p; }
}

function truthy(v) { return !!(v instanceof Closure || v instanceof Native || v instanceof SimPromise ? true : v); }

function fmt(v, nested) {
  if (typeof v === 'string') return nested ? "'" + v + "'" : v;
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Closure) return 'ƒ ' + (v.name || 'anonymous') + '()';
  if (v instanceof Native) return 'ƒ ' + v.name + '() { [native code] }';
  if (v instanceof SimPromise) return v.state === 'pending' ? 'Promise {<pending>}' : 'Promise {<' + v.state + '>: ' + fmt(v.value, true) + '}';
  if (Array.isArray(v)) return '[' + v.map(x => fmt(x, true)).join(', ') + ']';
  if (v && v.__err) return v.name + ': ' + v.message;
  if (typeof v === 'object') {
    const ks = Object.keys(v).filter(k => !(v[k] instanceof Native));
    if (!ks.length) return '{}';
    return '{ ' + ks.map(k => k + ': ' + fmt(v[k], true)).join(', ') + ' }';
  }
  return String(v);
}
function str(v) { if (Array.isArray(v)) return v.map(x => x == null ? '' : str(x)).join(','); if (v && typeof v === 'object' && !(v instanceof Closure) && !(v instanceof SimPromise) && !v.__err) return '[object Object]'; return fmt(v, false); }

class Runtime {
  constructor(src) {
    this.src = src; this.steps = []; this.stack = []; this.webapis = []; this.micro = []; this.macro = []; this.out = [];
    this.now = 0; this.idc = 0; this.line = 0; this.phase = 'sync'; this.noteBuf = null; this.pendingRejections = [];
    this.timerHandles = new Map(); this.timerSeq = 0;
    this.global = new Env(null); this.setupGlobals();
  }
  uid(p) { return p + (++this.idc); }
  snap(note) {
    if (this.steps.length >= MAX_STEPS) throw new SimError('Stopped after ' + MAX_STEPS + ' steps. Is there an infinite loop? Try a shorter example.');
    this.steps.push({
      note, line: this.line, phase: this.phase, now: this.now,
      stack: this.stack.map(f => ({ id: f.id, label: f.label, kind: f.kind, sub: f.sub })),
      webapis: this.webapis.map(w => ({ id: w.id, label: w.label, kind: w.kind, sub: w.sub })),
      micro: this.micro.map(t => ({ id: t.id, label: t.label, kind: t.kind, sub: t.sub })),
      macro: this.macro.map(t => ({ id: t.id, label: t.label, kind: t.kind, sub: t.sub })),
      out: this.out.slice()
    });
  }
  // Notes produced while a native function is on the stack get merged into its "pop" step.
  say(note) { if (this.noteBuf) this.noteBuf.push(note); else this.snap(note); }
  src_(node) { return this.src.slice(node.start, node.end); }
  short(s, n = 30) { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  fnLabel(fn) {
    if (fn instanceof Closure) return fn.name ? fn.name : this.short(this.src_(fn.node), 28);
    if (fn instanceof Native) return fn.name;
    return 'callback';
  }
  push(frame) { this.stack.push(frame); }
  pop(id) { const i = this.stack.findIndex(f => f.id === id); if (i >= 0) this.stack.splice(i, 1); }
  log(text, level = 'log') { this.out.push({ id: this.uid('o'), text, level }); }

  // ---------- queues ----------
  queueMicro(task, note) { task.id = task.id || this.uid('m'); task.kind = 'micro'; task.sub = task.sub || (task.internal ? 'internal job' : 'microtask'); this.micro.push(task); this.say(note); }
  queueReaction(r, state, value) {
    const rt = this;
    if (r.type === 'internal') {
      this.queueMicro({ internal: true, label: r.label, note: 'Internal microtask: ' + (r.label === 'settle promise' ? 'the outer promise takes on the inner promise\u2019s result.' : 'promise bookkeeping step.'),
        run() { (state === 'fulfilled' ? r.onF : r.onR)(value); } },
        'A promise settled, so an internal “' + r.label + '” job is queued as a microtask.');
      return;
    }
    if (r.type === 'await') {
      this.queueMicro({ label: 'resume ' + r.fnLabel, sub: 'after await', run(t) { r.resume(t, value, state === 'rejected'); } },
        'The awaited value is ready, so “resume ' + r.fnLabel + '” is queued in the microtask queue.');
      return;
    }
    // .then / .catch / .finally reaction
    const handler = state === 'fulfilled' ? r.onF : r.onR;
    const callable = handler instanceof Closure || handler instanceof Native;
    if (!callable) {
      this.queueMicro({ internal: true, label: state === 'fulfilled' ? 'pass value' : 'pass error',
        note: 'There is no handler for this outcome, so the ' + (state === 'fulfilled' ? 'value' : 'error') + ' passes through to the next promise in the chain.',
        run() { if (state === 'fulfilled') r.derived.resolveFn(value); else r.derived.rejectFn(value); } },
        'The promise ' + (state === 'fulfilled' ? 'fulfilled' : 'rejected') + ', but this link of the chain has no matching handler. A pass-through job is queued.');
      return;
    }
    const lab = this.fnLabel(handler);
    this.queueMicro({ label: lab, sub: '.' + r.method + '() callback', run(t) {
      try {
        const args = r.method === 'finally' ? [] : [value];
        const res = rt.runSync(rt.callFn(handler, args, undefined, { frameId: t.id, kind: 'micro', sub: 'microtask',
          enterNote: 'The event loop takes the .' + r.method + '() callback from the microtask queue and pushes it onto the call stack.' }));
        if (r.method === 'finally') { if (state === 'fulfilled') r.derived.resolveFn(value); else r.derived.rejectFn(value); }
        else r.derived.resolveFn(res);
      } catch (e) { if (e instanceof ThrowSignal) r.derived.rejectFn(e.value); else throw e; }
    } }, 'The promise is ' + state + ', so its .' + r.method + '() callback is queued in the microtask queue.');
  }
  addTimer(cb, delay, args) {
    const id = this.uid('t'); const handle = ++this.timerSeq; const rt = this;
    const label = this.fnLabel(cb);
    const task = { id, kind: 'timer', label, sub: delay + 'ms timer', run(t) {
      rt.timerHandles.delete(handle);
      rt.runSync(rt.callFn(cb, args, undefined, { frameId: t.id, kind: 'timer', sub: 'macrotask',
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
      rt.say('Prints “' + rt.short(args.map(a => fmt(a, false)).join(' '), 40) + '” to the console.');
    }, { show: true });
    g.declare('console', { log: logger('log'), info: logger('log'), warn: logger('warn'), error: logger('error') });
    g.declare('undefined', undefined); g.declare('NaN', NaN); g.declare('Infinity', Infinity);
    g.declare('this', undefined);
    g.declare('setTimeout', new Native('setTimeout', function (args) {
      const [cb, d = 0, ...rest] = args; const delay = Math.max(0, Number(d) || 0);
      if (!(cb instanceof Closure || cb instanceof Native)) throw jsError('TypeError', 'setTimeout needs a function');
      const h = rt.addTimer(cb, delay, rest);
      rt.say('setTimeout hands the callback to the browser\u2019s timer (Web APIs) for ' + delay + 'ms and returns right away. JavaScript does not wait for it.');
      return h;
    }, { show: true }));
    g.declare('clearTimeout', new Native('clearTimeout', function ([h]) {
      const id = rt.timerHandles.get(h);
      if (id) { rt.webapis = rt.webapis.filter(w => w.id !== id); rt.macro = rt.macro.filter(t => t.id !== id); rt.timerHandles.delete(h); rt.say('clearTimeout cancels the timer, so its callback will never run.'); }
      else rt.say('clearTimeout: that timer already ran or never existed, so nothing happens.');
    }, { show: true }));
    g.declare('setInterval', new Native('setInterval', function () { throw new SimError('setInterval isn\u2019t supported in this visualizer yet. Use setTimeout instead.'); }));
    g.declare('queueMicrotask', new Native('queueMicrotask', function ([cb]) {
      rt.queueMicro({ label: rt.fnLabel(cb), sub: 'microtask', run(t) {
        rt.runSync(rt.callFn(cb, [], undefined, { frameId: t.id, kind: 'micro', sub: 'microtask', enterNote: 'The event loop takes the callback from the microtask queue and pushes it onto the call stack.' }));
      } }, 'queueMicrotask puts the callback straight into the microtask queue.');
    }, { show: true }));
    g.declare('fetch', new Native('fetch', function ([url]) {
      const p = new SimPromise(rt); const id = rt.uid('n'); const delay = 120;
      const u = String(url);
      const task = { id, kind: 'net', label: 'response ' + rt.short(u, 18), sub: 'network task', internal: true,
        note: 'The event loop runs the network task: the fetch promise is fulfilled with the response.',
        run() {
          const resp = { ok: true, status: 200, url: u };
          resp.json = new Native('json', function () {
            const jp = new SimPromise(rt); rt.say('res.json() returns a promise that resolves with the parsed data.');
            jp.resolveFn({ id: 1, name: 'Ada Lovelace', role: 'programmer' }); return jp;
          }, { show: true });
          resp.text = new Native('text', function () { const jp = new SimPromise(rt); jp.resolveFn('{"id":1,"name":"Ada Lovelace"}'); return jp; }, { show: true });
          p.resolveFn(resp);
        } };
      rt.webapis.push({ id, kind: 'net', label: 'fetch ' + rt.short(u, 18), sub: 'network ' + delay + 'ms', fireAt: rt.now + delay, seq: rt.idc, task,
        doneNote: 'The network response arrived. A task to deliver it moves from Web APIs to the macrotask queue.' });
      rt.say('fetch starts a network request in the browser (Web APIs) and immediately returns a pending promise.');
      return p;
    }, { show: true }));
    const errCtor = name => new Native(name, function ([m]) { return makeErr(name, m === undefined ? '' : str(m)); });
    g.declare('Error', errCtor('Error')); g.declare('TypeError', errCtor('TypeError')); g.declare('RangeError', errCtor('RangeError'));
    const PromiseObj = new Native('Promise', function () { throw jsError('TypeError', "Promise constructor cannot be invoked without 'new'"); });
    PromiseObj.statics = {
      resolve: new Native('Promise.resolve', function ([v]) {
        if (v instanceof SimPromise) { rt.say('Promise.resolve returns the same promise it was given.'); return v; }
        const p = new SimPromise(rt); p.resolveFn(v); rt.say('Promise.resolve creates a promise that is already fulfilled with ' + fmt(v, true) + '.'); return p;
      }, { show: true }),
      reject: new Native('Promise.reject', function ([e]) { const p = new SimPromise(rt); p.rejectFn(e); rt.say('Promise.reject creates a promise that is already rejected.'); return p; }, { show: true }),
      all: new Native('Promise.all', function ([arr]) {
        const p = new SimPromise(rt); const items = Array.isArray(arr) ? arr : []; const res = new Array(items.length); let left = items.length;
        if (!left) p.resolveFn([]);
        items.forEach((it, i) => SimPromise.resolved(rt, it).addReaction({ type: 'internal', label: 'Promise.all item', onF: v => { res[i] = v; if (--left === 0) p.resolveFn(res); }, onR: e => p.rejectFn(e) }));
        rt.say('Promise.all waits for every promise. It fulfills once all of them have fulfilled.');
        return p;
      }, { show: true }),
    };
    g.declare('Promise', PromiseObj);
    const M = {}; for (const k of Object.getOwnPropertyNames(Math)) { const v = Math[k]; M[k] = typeof v === 'function' ? new Native('Math.' + k, a => v(...a)) : v; }
    g.declare('Math', M);
    g.declare('JSON', { stringify: new Native('JSON.stringify', ([v]) => JSON.stringify(v, (k, x) => x instanceof Native || x instanceof Closure ? undefined : x)), parse: new Native('JSON.parse', ([s]) => JSON.parse(s)) });
    g.declare('Object', { keys: new Native('Object.keys', ([o]) => Object.keys(o || {})), values: new Native('Object.values', ([o]) => Object.values(o || {})), entries: new Native('Object.entries', ([o]) => Object.entries(o || {})) });
    g.declare('Date', { now: new Native('Date.now', () => rt.now) });
    g.declare('String', new Native('String', ([v]) => str(v))); g.declare('Number', new Native('Number', ([v]) => Number(v)));
    g.declare('Array', { isArray: new Native('Array.isArray', ([v]) => Array.isArray(v)), from: new Native('Array.from', ([v]) => Array.from(v)) });
    g.declare('parseInt', new Native('parseInt', a => parseInt(...a))); g.declare('parseFloat', new Native('parseFloat', a => parseFloat(...a)));
  }

  // ---------- running ----------
  runSync(gen) { const r = gen.next(); if (!r.done) throw new SimError('await can only be used inside an async function.'); return r.value; }

  run(ast) {
    this.push({ id: 'main', label: 'main()', kind: 'global', sub: 'global script' });
    this.line = 0;
    this.snap('The script starts. The global execution context, main(), is pushed onto the call stack. Everything runs from here, one line at a time.');
    try {
      this.hoist(ast.body, this.global, true);
      this.runSync(this.execList(ast.body, this.global));
      this.pop('main'); this.line = 0;
      this.snap('All synchronous code has finished. main() is popped and the call stack is empty. Now the event loop takes over.');
    } catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      this.stack = []; this.log('Uncaught ' + fmt(e.value), 'error'); this.line = 0;
      this.snap('An error was thrown and nothing caught it, so the script stops. Queued callbacks still run afterwards.');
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
          : 'The call stack is empty, so the event loop checks the microtask queue first. It runs every microtask, including ones added along the way, before anything else.');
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
      if (!moved) this.snap('The microtask queue is empty, so the event loop takes the oldest task from the macrotask queue.');
      this.runTask(this.macro.shift(), 'macro');
      afterMacro = true;
    }
    this.phase = 'done'; this.line = 0;
    this.snap('The stack and both queues are empty and nothing is waiting in Web APIs. The program is done.');
  }
  flushTimers(prefix) {
    const due = this.webapis.filter(w => w.fireAt <= this.now).sort((a, b) => a.fireAt - b.fireAt || a.seq - b.seq);
    for (const w of due) {
      this.webapis = this.webapis.filter(x => x !== w);
      this.macro.push(w.task);
      this.snap(prefix + w.doneNote); prefix = '';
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
        this.snap(t.note + (extra.length ? ' ' + extra.join(' ') : ''));
      } else t.run(t);
    } catch (e) {
      this.noteBuf = null;
      if (!(e instanceof ThrowSignal)) throw e;
      this.stack = []; this.log('Uncaught ' + fmt(e.value), 'error'); this.line = 0;
      this.snap('The callback threw an error that nothing caught. It is reported, and the event loop keeps going.');
    }
    this.phase = 'loop';
  }
  reportRejections() {
    const ps = this.pendingRejections; this.pendingRejections = [];
    for (const p of ps) if (!p.handled) { this.log('Uncaught (in promise) ' + fmt(p.value), 'error'); this.line = 0; this.snap('A promise was rejected and no .catch() handled it, so the browser reports an unhandled rejection.'); }
  }

  // ---------- calling ----------
  *callFn(fn, args, thisVal, opts = {}) {
    if (fn instanceof Closure) return yield* this.callClosure(fn, args, thisVal, opts);
    if (fn instanceof Native) {
      const id = opts.frameId || this.uid('f');
      const savedBuf = this.noteBuf;
      if (fn.show) {
        this.push({ id, label: fn.name + '()', kind: opts.kind || 'native', sub: opts.sub || 'built-in' });
        this.snap(opts.enterNote || (fn.name + '() is called and pushed onto the call stack.'));
        this.noteBuf = [];
      }
      try {
        const r = fn.gen ? yield* fn.fn.call(this, args, thisVal) : fn.fn.call(this, args, thisVal);
        if (fn.show) {
          const notes = this.noteBuf; this.noteBuf = savedBuf; this.pop(id);
          this.snap((notes.length ? notes.join(' ') + ' ' : '') + fn.name + '() returns and is popped off the stack.');
        }
        return r;
      } catch (e) {
        if (fn.show) { this.noteBuf = savedBuf; this.pop(id); }
        throw e;
      }
    }
    throw jsError('TypeError', fmt(fn) + ' is not a function');
  }

  bindParams(fn, args, env) {
    fn.node.params.forEach((p, i) => {
      if (p.type === 'RestElement') this.bindPattern(p.argument, args.slice(i), env, 'let');
      else this.bindPattern(p, args[i], env, 'let');
    });
  }

  *callClosure(fn, args, thisVal, opts = {}) {
    const env = new Env(fn.env);
    if (!fn.isArrow) env.declare('this', thisVal);
    yield* this.bindParamsGen(fn, args, env);
    if (fn.node.body.type === 'BlockStatement') this.hoist(fn.node.body.body, env, true);
    const label = (fn.name || 'anonymous') + '()';
    const frameId = opts.frameId || this.uid('f');
    const savedLine = this.line;
    this.line = fn.node.loc.start.line;
    if (fn.isAsync) {
      const promise = new SimPromise(this);
      const gen = this.runBody(fn, env);
      this.push({ id: frameId, label, kind: opts.kind || 'async', sub: opts.sub || 'async function' });
      this.snap(opts.enterNote ? opts.enterNote + ' It is an async function, so it runs synchronously until its first await.'
        : 'The async function ' + label + ' is called and pushed onto the call stack. It runs synchronously until its first await.');
      this.stepAsync(gen, promise, fn, frameId, undefined, false);
      this.line = savedLine;
      return promise;
    }
    this.push({ id: frameId, label: fn.name ? label : this.short(this.fnLabel(fn), 22), kind: opts.kind || 'fn', sub: opts.sub || 'function' });
    this.snap(opts.enterNote || (label + ' is called and pushed onto the call stack.'));
    let value;
    try {
      value = yield* this.runBody(fn, env);
    } catch (e) {
      if (e instanceof ThrowSignal) { this.pop(frameId); this.line = savedLine; this.snap((fn.name || 'The function') + ' throws ' + fmt(e.value) + ' and is popped off the stack.'); }
      throw e;
    }
    this.pop(frameId); this.line = savedLine;
    this.snap((fn.name ? label : 'The callback') + ' returns' + (value !== undefined ? ' ' + this.short(fmt(value, true), 30) : '') + ' and is popped off the call stack.');
    return value;
  }
  *bindParamsGen(fn, args, env) {
    for (let i = 0; i < fn.node.params.length; i++) {
      const p = fn.node.params[i];
      if (p.type === 'RestElement') yield* this.bindPatternGen(p.argument, args.slice(i), env, 'let');
      else yield* this.bindPatternGen(p, args[i], env, 'let');
    }
  }
  *runBody(fn, env) {
    if (fn.node.body.type !== 'BlockStatement') return yield* this.eval(fn.node.body, env);
    try { yield* this.execList(fn.node.body.body, env); }
    catch (e) { if (e instanceof ReturnSignal) return e.value; throw e; }
    return undefined;
  }
  stepAsync(gen, promise, fn, frameId, input, isThrow) {
    const label = (fn.name || 'async callback') + '()';
    let r;
    try { r = isThrow ? gen.throw(new ThrowSignal(input)) : gen.next(input); }
    catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      this.pop(frameId);
      this.snap(label + ' throws, so it is popped off the stack and its promise is rejected.');
      promise.rejectFn(e.value); return;
    }
    if (r.done) {
      this.pop(frameId);
      this.snap(label + ' reaches the end and is popped off the stack. Its promise resolves' + (r.value !== undefined ? ' with ' + this.short(fmt(r.value, true), 24) : '') + '.');
      promise.resolveFn(r.value); return;
    }
    const awaited = r.value.value;
    const awaitLine = r.value.line;
    const p = awaited instanceof SimPromise ? awaited : SimPromise.resolved(this, awaited);
    this.pop(frameId);
    this.snap('await pauses ' + label + ' and takes it off the call stack. The rest of the function will continue later as a microtask, once the awaited ' + (awaited instanceof SimPromise ? 'promise settles' : 'value is ready') + '. Meanwhile the caller carries on.');
    const rt = this;
    p.addReaction({ type: 'await', fnLabel: label, resume(t, value, threw) {
      rt.push({ id: t.id, label, kind: 'micro', sub: 'resumed after await' });
      rt.line = awaitLine;
      rt.snap('The event loop takes the microtask and puts ' + label + ' back on the call stack. It continues right after the await' + (threw ? ', where the awaited promise throws.' : ' with ' + rt.short(fmt(value, true), 24) + '.'));
      rt.stepAsync(gen, promise, fn, t.id, value, threw);
    } });
  }

  // ---------- hoisting & patterns ----------
  hoist(stmts, env, top) {
    const visit = (s, fnLevel) => {
      if (!s) return;
      switch (s.type) {
        case 'FunctionDeclaration': if (fnLevel) env.declare(s.id.name, new Closure(s, env, s.id.name)); break;
        case 'VariableDeclaration': if (s.kind === 'var') for (const d of s.declarations) this.patternNames(d.id).forEach(n => { if (!env.vars.has(n)) env.declare(n, undefined); }); break;
        case 'BlockStatement': s.body.forEach(x => visit(x, false)); break;
        case 'IfStatement': visit(s.consequent, false); visit(s.alternate, false); break;
        case 'ForStatement': visit(s.init, false); visit(s.body, false); break;
        case 'ForOfStatement': case 'ForInStatement': visit(s.left, false); visit(s.body, false); break;
        case 'WhileStatement': case 'DoWhileStatement': visit(s.body, false); break;
        case 'TryStatement': visit(s.block, false); if (s.handler) visit(s.handler.body, false); visit(s.finalizer, false); break;
      }
    };
    stmts.forEach(s => visit(s, top));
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
      case 'Identifier': if (kind === 'var') env.set(p.name, v); else if (kind === 'assign') env.set(p.name, v); else env.declare(p.name, v); return;
      case 'AssignmentPattern': if (v === undefined) v = yield* this.eval(p.right, env); return yield* this.bindPatternGen(p.left, v, env, kind);
      case 'ObjectPattern': {
        if (v == null) throw jsError('TypeError', 'Cannot destructure ' + fmt(v));
        const used = [];
        for (const q of p.properties) {
          if (q.type === 'RestElement') { const rest = {}; for (const k of Object.keys(v)) if (!used.includes(k)) rest[k] = v[k]; yield* this.bindPatternGen(q.argument, rest, env, kind); continue; }
          const key = q.computed ? str(yield* this.eval(q.key, env)) : (q.key.name ?? String(q.key.value));
          used.push(key);
          yield* this.bindPatternGen(q.value, this.getProp(v, key), env, kind);
        }
        return;
      }
      case 'ArrayPattern': {
        const arr = Array.isArray(v) ? v : (typeof v === 'string' ? [...v] : []);
        for (let i = 0; i < p.elements.length; i++) {
          const e = p.elements[i]; if (!e) continue;
          if (e.type === 'RestElement') yield* this.bindPatternGen(e.argument, arr.slice(i), env, kind);
          else yield* this.bindPatternGen(e, arr[i], env, kind);
        }
        return;
      }
      case 'MemberExpression': { const o = yield* this.eval(p.object, env); const k = p.computed ? yield* this.eval(p.property, env) : p.property.name; this.setProp(o, k, v); return; }
    }
    throw new SimError('Unsupported pattern: ' + p.type);
  }

  // ---------- statements ----------
  quietExpr(e) { return e && (e.type === 'CallExpression' || e.type === 'NewExpression' || e.type === 'AwaitExpression' || (e.type === 'ChainExpression')); }
  mark(node) {
    this.line = node.loc.start.line;
    let quiet = false;
    if (node.type === 'ExpressionStatement') quiet = this.quietExpr(node.expression) || (node.expression.type === 'AssignmentExpression' && this.quietExpr(node.expression.right));
    if (node.type === 'VariableDeclaration') quiet = node.declarations.every(d => d.init && this.quietExpr(d.init));
    if (node.type === 'ReturnStatement') quiet = this.quietExpr(node.argument);
    if (!quiet) this.snap('Runs line ' + this.line + ': ' + this.short(this.src.split('\n')[this.line - 1] || '', 48));
  }
  *execList(list, env) { for (const s of list) yield* this.exec(s, env); }
  *exec(node, env) {
    switch (node.type) {
      case 'FunctionDeclaration': case 'EmptyStatement': return;
      case 'ExpressionStatement': this.mark(node); yield* this.eval(node.expression, env); return;
      case 'VariableDeclaration': {
        this.mark(node);
        for (const d of node.declarations) {
          const v = d.init ? yield* this.eval(d.init, env) : undefined;
          if (d.init && d.id.type === 'Identifier' && v instanceof Closure && !v.name) v.name = d.id.name;
          if (node.kind === 'var' && !d.init) continue;
          yield* this.bindPatternGen(d.id, v, env, node.kind);
        }
        return;
      }
      case 'ReturnStatement': this.mark(node); throw new ReturnSignal(node.argument ? yield* this.eval(node.argument, env) : undefined);
      case 'BlockStatement': { const e = new Env(env); this.hoist(node.body, e, true); return yield* this.execList(node.body, e); }
      case 'IfStatement': {
        this.mark(node);
        if (truthy(yield* this.eval(node.test, env))) yield* this.exec(node.consequent, env);
        else if (node.alternate) yield* this.exec(node.alternate, env);
        return;
      }
      case 'ForStatement': {
        let iter = new Env(env); const init = node.init;
        let perIter = [];
        if (init) {
          if (init.type === 'VariableDeclaration') { yield* this.exec(init, iter); if (init.kind !== 'var') perIter = init.declarations.flatMap(d => this.patternNames(d.id)); }
          else { this.line = node.loc.start.line; yield* this.eval(init, iter); }
        }
        const copy = () => { const e = new Env(env); for (const n of perIter) e.declare(n, iter.get(n)); iter = e; };
        copy();
        let guard = 0;
        while (true) {
          if (++guard > 500) throw new SimError('Loop ran more than 500 times. Try a smaller loop.');
          this.line = node.loc.start.line;
          if (node.test && !truthy(yield* this.eval(node.test, iter))) break;
          try { yield* this.exec(node.body, iter); }
          catch (e) { if (e instanceof BreakSignal) break; if (!(e instanceof ContinueSignal)) throw e; }
          copy();
          if (node.update) { this.line = node.loc.start.line; yield* this.eval(node.update, iter); }
        }
        return;
      }
      case 'ForOfStatement': case 'ForInStatement': {
        this.line = node.loc.start.line;
        const coll = yield* this.eval(node.right, env);
        const items = node.type === 'ForInStatement' ? Object.keys(coll || {}) : (Array.isArray(coll) ? coll.slice() : typeof coll === 'string' ? [...coll] : null);
        if (!items) throw jsError('TypeError', fmt(coll) + ' is not iterable');
        for (const it of items) {
          const e = new Env(env);
          if (node.left.type === 'VariableDeclaration') yield* this.bindPatternGen(node.left.declarations[0].id, it, e, node.left.kind);
          else yield* this.bindPatternGen(node.left, it, e, 'assign');
          try { yield* this.exec(node.body, e); }
          catch (x) { if (x instanceof BreakSignal) break; if (!(x instanceof ContinueSignal)) throw x; }
        }
        return;
      }
      case 'WhileStatement': case 'DoWhileStatement': {
        let guard = 0, first = node.type === 'DoWhileStatement';
        while (true) {
          if (++guard > 500) throw new SimError('Loop ran more than 500 times. Try a smaller loop.');
          this.line = node.test.loc.start.line;
          if (!first && !truthy(yield* this.eval(node.test, env))) break;
          first = false;
          try { yield* this.exec(node.body, env); }
          catch (e) { if (e instanceof BreakSignal) break; if (!(e instanceof ContinueSignal)) throw e; }
        }
        return;
      }
      case 'BreakStatement': throw new BreakSignal();
      case 'ContinueStatement': throw new ContinueSignal();
      case 'ThrowStatement': { this.mark(node); throw new ThrowSignal(yield* this.eval(node.argument, env)); }
      case 'TryStatement': {
        try {
          try { yield* this.exec(node.block, env); }
          catch (e) {
            if (!(e instanceof ThrowSignal) || !node.handler) throw e;
            const ce = new Env(env);
            if (node.handler.param) yield* this.bindPatternGen(node.handler.param, e.value, ce, 'let');
            this.line = node.handler.loc.start.line;
            this.snap('The error is caught by the catch block.');
            yield* this.exec(node.handler.body, ce);
          }
        } finally {
          if (node.finalizer) yield* this.exec(node.finalizer, env);
        }
        return;
      }
    }
    throw new SimError('This visualizer doesn\u2019t support “' + node.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() + '” yet (line ' + node.loc.start.line + ').');
  }

  // ---------- expressions ----------
  getProp(o, k) {
    if (o === null || o === undefined) throw jsError('TypeError', "Cannot read properties of " + o + " (reading '" + String(k) + "')");
    const rt = this;
    if (o instanceof SimPromise) {
      const mk = (method) => new Native('.' + method, function (args) {
        const derived = new SimPromise(rt);
        let onF, onR;
        if (method === 'then') { onF = args[0]; onR = args[1]; }
        else if (method === 'catch') { onR = args[0]; }
        else { onF = args[0]; onR = args[0]; }
        const was = o.state;
        o.addReaction({ type: 'then', method, onF, onR, derived });
        if (was === 'pending') rt.say('The promise is still pending, so the callback is stored on the promise. It goes to the microtask queue only when the promise settles.');
        return derived;
      }, { show: true });
      if (k === 'then' || k === 'catch' || k === 'finally') return mk(k);
      return undefined;
    }
    if (o instanceof Native) return o.statics ? o.statics[k] : (k === 'name' ? o.name : undefined);
    if (o instanceof Closure) return k === 'name' ? o.name : k === 'length' ? o.node.params.length : undefined;
    if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean') {
      const v = o[k]; if (typeof v === 'function') return new Native(String(k), a => v.apply(o, a)); return v;
    }
    if (Array.isArray(o)) {
      const hof = { forEach: 1, map: 1, filter: 1, find: 1, some: 1, every: 1, findIndex: 1, reduce: 1 };
      if (hof[k]) {
        return new Native(String(k), function* (args) {
          const cb = args[0]; const arr = o.slice();
          if (k === 'reduce') { let acc = args.length > 1 ? args[1] : arr.shift(); const off = args.length > 1 ? 0 : 1; for (let i = 0; i < arr.length; i++) acc = yield* rt.callFn(cb, [acc, arr[i], i + off, o]); return acc; }
          const res = [];
          for (let i = 0; i < arr.length; i++) {
            const r = yield* rt.callFn(cb, [arr[i], i, o]);
            if (k === 'map') res.push(r);
            else if (k === 'filter' && truthy(r)) res.push(arr[i]);
            else if (k === 'find' && truthy(r)) return arr[i];
            else if (k === 'findIndex' && truthy(r)) return i;
            else if (k === 'some' && truthy(r)) return true;
            else if (k === 'every' && !truthy(r)) return false;
          }
          return k === 'map' || k === 'filter' ? res : k === 'find' ? undefined : k === 'findIndex' ? -1 : k === 'some' ? false : k === 'every' ? true : undefined;
        }, { gen: true });
      }
      const v = o[k]; if (typeof v === 'function') return new Native(String(k), a => v.apply(o, a)); return v;
    }
    if (o.__err) return k === 'message' ? o.message : k === 'name' ? o.name : k === 'stack' ? o.name + ': ' + o.message : o[k];
    return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
  }
  setProp(o, k, v) { if (o == null) throw jsError('TypeError', 'Cannot set properties of ' + o); if (o instanceof SimPromise || o instanceof Closure || o instanceof Native) return; o[k] = v; }

  *eval(node, env) {
    switch (node.type) {
      case 'Literal': return node.regex ? new RegExp(node.regex.pattern, node.regex.flags) : node.value;
      case 'Identifier': return env.get(node.name);
      case 'ThisExpression': { const e = env.find('this'); return e ? e.vars.get('this') : undefined; }
      case 'TemplateLiteral': { let s = ''; for (let i = 0; i < node.quasis.length; i++) { s += node.quasis[i].value.cooked; if (i < node.expressions.length) s += str(yield* this.eval(node.expressions[i], env)); } return s; }
      case 'ArrayExpression': { const a = []; for (const el of node.elements) { if (!el) a.push(undefined); else if (el.type === 'SpreadElement') a.push(...(yield* this.eval(el.argument, env))); else a.push(yield* this.eval(el, env)); } return a; }
      case 'ObjectExpression': {
        const o = {};
        for (const p of node.properties) {
          if (p.type === 'SpreadElement') { Object.assign(o, yield* this.eval(p.argument, env)); continue; }
          const k = p.computed ? str(yield* this.eval(p.key, env)) : (p.key.name ?? String(p.key.value));
          const v = yield* this.eval(p.value, env);
          if (v instanceof Closure && !v.name) v.name = k;
          o[k] = v;
        }
        return o;
      }
      case 'FunctionExpression': case 'ArrowFunctionExpression': return new Closure(node, env, node.id ? node.id.name : '');
      case 'SequenceExpression': { let v; for (const e of node.expressions) v = yield* this.eval(e, env); return v; }
      case 'ParenthesizedExpression': return yield* this.eval(node.expression, env);
      case 'ChainExpression': return yield* this.eval(node.expression, env);
      case 'UnaryExpression': {
        if (node.operator === 'typeof' && node.argument.type === 'Identifier' && !env.find(node.argument.name)) return 'undefined';
        const v = yield* this.eval(node.argument, env);
        switch (node.operator) {
          case 'typeof': return v instanceof Closure || v instanceof Native ? 'function' : v === null ? 'object' : typeof v;
          case '!': return !truthy(v); case '-': return -v; case '+': return +v; case '~': return ~v; case 'void': return undefined;
        }
        break;
      }
      case 'BinaryExpression': {
        const l = yield* this.eval(node.left, env), r = yield* this.eval(node.right, env);
        switch (node.operator) {
          case '+': return (typeof l === 'object' && l !== null) || (typeof r === 'object' && r !== null) || typeof l === 'string' || typeof r === 'string' ? str(l) + str(r) : l + r;
          case '-': return l - r; case '*': return l * r; case '/': return l / r; case '%': return l % r; case '**': return l ** r;
          case '==': return l == r; case '!=': return l != r; case '===': return l === r; case '!==': return l !== r;
          case '<': return l < r; case '>': return l > r; case '<=': return l <= r; case '>=': return l >= r;
          case '&': return l & r; case '|': return l | r; case '^': return l ^ r; case '<<': return l << r; case '>>': return l >> r; case '>>>': return l >>> r;
          case 'in': return r != null && Object.prototype.hasOwnProperty.call(r, l);
          case 'instanceof': return false;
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
          const cur = yield* this.eval(node.left, env); const r = yield* this.eval(node.right, env);
          const op = node.operator.slice(0, -1);
          if (op === '&&' || op === '||' || op === '??') { v = op === '&&' ? (truthy(cur) ? r : cur) : op === '||' ? (truthy(cur) ? cur : r) : (cur ?? r); }
          else v = op === '+' ? ((typeof cur === 'string' || typeof r === 'string') ? str(cur) + str(r) : cur + r) : new Function('a', 'b', 'return a ' + op + ' b')(cur, r);
        }
        yield* this.bindPatternGen(node.left, v, env, 'assign');
        return v;
      }
      case 'UpdateExpression': {
        const old = Number(yield* this.eval(node.argument, env));
        const nv = node.operator === '++' ? old + 1 : old - 1;
        yield* this.bindPatternGen(node.argument, nv, env, 'assign');
        return node.prefix ? nv : old;
      }
      case 'MemberExpression': {
        const o = yield* this.eval(node.object, env);
        if (node.optional && o == null) return undefined;
        const k = node.computed ? yield* this.eval(node.property, env) : node.property.name;
        return this.getProp(o, k);
      }
      case 'CallExpression': {
        let fn, thisVal;
        if (node.callee.type === 'MemberExpression') {
          thisVal = yield* this.eval(node.callee.object, env);
          if (node.callee.optional && thisVal == null) return undefined;
          const k = node.callee.computed ? yield* this.eval(node.callee.property, env) : node.callee.property.name;
          fn = this.getProp(thisVal, k);
        } else fn = yield* this.eval(node.callee, env);
        if (node.optional && fn == null) return undefined;
        const args = [];
        for (const a of node.arguments) { if (a.type === 'SpreadElement') args.push(...(yield* this.eval(a.argument, env))); else args.push(yield* this.eval(a, env)); }
        if (!(fn instanceof Closure || fn instanceof Native)) throw jsError('TypeError', this.short(this.src_(node.callee), 30) + ' is not a function');
        return yield* this.callFn(fn, args, thisVal);
      }
      case 'NewExpression': {
        const ctor = yield* this.eval(node.callee, env);
        const args = []; for (const a of node.arguments) args.push(yield* this.eval(a, env));
        if (ctor instanceof Native && ctor.name === 'Promise') return yield* this.newPromise(args[0]);
        if (ctor instanceof Native) return ctor.fn.call(this, args);
        if (ctor instanceof Closure) { const obj = {}; yield* this.callClosure(ctor, args, obj); return obj; }
        throw jsError('TypeError', fmt(ctor) + ' is not a constructor');
      }
      case 'AwaitExpression': {
        const v = yield* this.eval(node.argument, env);
        this.line = node.loc.start.line;
        return yield { value: v, line: node.loc.start.line };
      }
      case 'SpreadElement': return yield* this.eval(node.argument, env);
    }
    throw new SimError('This visualizer doesn\u2019t support “' + node.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() + '” yet (line ' + node.loc.start.line + ').');
  }

  *newPromise(executor) {
    const p = new SimPromise(this); const rt = this;
    const id = this.uid('f');
    this.push({ id, label: 'new Promise()', kind: 'native', sub: 'built-in' });
    this.snap('new Promise() is pushed onto the stack. It runs its executor function immediately, synchronously, right now.');
    const resolve = new Native('resolve', function ([v]) {
      const waiting = p.reactions.length;
      if (p.locked) { rt.say('The promise is already settled, so this call does nothing.'); return; }
      p.resolveFn(v);
      if (p.state === 'fulfilled' && !waiting) rt.say('resolve() fulfills the promise with ' + rt.short(fmt(v, true), 24) + '. No .then() callbacks are registered yet, so nothing is queued.');
      else if (p.state === 'fulfilled') rt.say('resolve() fulfills the promise with ' + rt.short(fmt(v, true), 24) + '.');
    }, { show: true });
    const reject = new Native('reject', function ([e]) {
      if (p.locked) { rt.say('The promise is already settled, so this call does nothing.'); return; }
      p.rejectFn(e); rt.say('reject() rejects the promise with ' + rt.short(fmt(e, true), 24) + '.');
    }, { show: true });
    try {
      if (executor instanceof Closure || executor instanceof Native) yield* this.callFn(executor, [resolve, reject], undefined);
    } catch (e) {
      if (!(e instanceof ThrowSignal)) throw e;
      p.rejectFn(e.value);
    }
    this.pop(id);
    this.snap('The executor is done. new Promise() returns the promise (' + (p.state === 'pending' ? 'still pending' : p.state) + ') and is popped off the stack.');
    return p;
  }
}

function simulate(src, acornLib) {
  let ast;
  try { ast = acornLib.parse(src, { ecmaVersion: 2022, sourceType: 'script', locations: true }); }
  catch (e) { return { error: 'Syntax error: ' + e.message.replace(/\s*\(\d+:\d+\)$/, '') + (e.loc ? ' (line ' + e.loc.line + ')' : '') }; }
  const rt = new Runtime(src);
  try { return { steps: rt.run(ast) }; }
  catch (e) { if (e instanceof SimError) return { error: e.message, steps: rt.steps }; throw e; }
}
if (typeof module !== 'undefined') module.exports = { simulate };
