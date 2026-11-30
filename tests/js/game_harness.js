'use strict';
/* Завантажує sound.js + editor.js + progression.js + game.js у Node VM із заглушками DOM/canvas, щоб тестувати логіку
 * персонажів (Robot.update, planIdle, poll-стан) без браузера. Рендер не викликається. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function stub(name = 'stub') {
  const fn = function () {};
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'then') return undefined;            // не «промісоподібний»
      if (k === 'length') return 0;
      if (k === Symbol.iterator) return function* () {};
      if (!(k in t)) t[k] = stub(String(k));
      return t[k];
    },
    set(t, k, v) { t[k] = v; return true; },
    apply() { return stub(name + '()'); },
    construct() { return stub('new ' + name); },
  });
}

function loadGame(opts = {}) {   // v3.0: opts.location / opts.fetch — режим шпалер, heartbeat
  const timers = [];
  const store = {};
  const el = () => {
    const e = stub('el');
    e.querySelectorAll = () => [];
    e.querySelector = () => el();
    e.classList = { toggle() {}, add() {}, remove() {} };
    return e;
  };
  const canvas = () => { const c = el(); c.getContext = () => stub('ctx'); return c; };
  const sandbox = {
    console, Math, Date, JSON, Promise, Set, Map, Array, Object, String, Number, Boolean, Symbol, Error, isFinite, parseInt,
    innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1,
    location: opts.location || { protocol: 'file:' },
    navigator: { sendBeacon() {} },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    document: {
      getElementById: id => (id === 'screen' ? canvas() : el()),
      createElement: t => (t === 'canvas' ? canvas() : el()),
      querySelector: () => el(),
      querySelectorAll: () => [],
      addEventListener() {},
      activeElement: { tagName: 'BODY' },
      hidden: false,
    },
    addEventListener() {},
    requestAnimationFrame() {},
    performance: { now: () => 0 },
    setTimeout: (f, ms) => { timers.push(f); return timers.length; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    fetch: opts.fetch || (() => Promise.reject(new Error('offline'))),
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  // v2.4–2.6: звуковий рушій, модель планування й прогресія завантажуються перед game.js (як у index.html)
  for (const f of ['sound.js', 'editor.js', 'progression.js', 'game.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
    vm.runInContext(src, ctx, { filename: f });
  }
  const run = code => vm.runInContext(code, ctx);
  return { ctx, run, store };
}

module.exports = { loadGame };
