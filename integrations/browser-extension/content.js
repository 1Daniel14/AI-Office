'use strict';
/* AI OFFICE v2.3 — content script: стежить за ознаками генерації на сторінці
 * й повідомляє service worker (background.js). Сам нічого не надсилає в мережу.
 *
 * Сесія = одне завантаження сторінки у вкладці (новий id після оновлення).
 * Події: session_start, task_start, task_end, heartbeat (кожні 15 с, з полем busy),
 * session_end (pagehide). Дані: лише тип події, id сесії, агент, сайт і (для діагностики)
 * CSS-селектор ознаки, що спрацювала. Service worker також опитує вкладку кожні 30 с
 * (aio-probe) — це працює й у фонових вкладках, де Chrome троттлить таймери.
 *
 * v2.3: крім кнопки «Стоп» — окремий MutationObserver на контейнері ОСТАННЬОЇ відповіді
 * (childList + characterData). Рахується лише факт змін; текст вузлів не читається.
 */
(function () {
  const START_DELAY = 300;    // мс: ознака генерації має протриматися, щоб рахуватися стартом
  const END_DELAY = 1800;     // мс: кнопка «Стоп» зникає між кроками — не завершуємо одразу
  const HEARTBEAT_MS = 15000;
  const CHECK_MS = 2000;      // запасне опитування на випадок, якщо MutationObserver щось пропустив

  /** Чиста логіка дебаунсу (тестується в Node). */
  function createDebouncer(startDelay = START_DELAY, endDelay = END_DELAY) {
    let busy = false, since = null, pending = null;
    return {
      get busy() { return busy; },
      /** raw — сирий стан сторінки; now — мс. Повертає 'start' | 'end' | null. */
      feed(raw, now) {
        if (raw === busy) { pending = null; since = null; return null; }
        if (pending !== raw) { pending = raw; since = now; }
        if (now - since >= (raw ? startDelay : endDelay)) {
          busy = raw; pending = null; since = null;
          return busy ? 'start' : 'end';
        }
        return null;
      },
    };
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { createDebouncer }; return; }

  const A = globalThis.AIO_ADAPTERS;
  const adapter = A && A.forHost(location.hostname);
  // Firefox: browser.* (проміси); Chrome/Edge: chrome.*
  const ext = globalThis.browser || globalThis.chrome;
  if (!adapter || !ext || !ext.runtime || !ext.runtime.id) return;

  const sessionId = `${adapter.id}-${crypto.randomUUID()}`;
  const deb = createDebouncer();
  const stream = A.createStreamWatch();
  let debug = false, dead = false, lastRule = null, timer = 0;
  let respEl = null, respSel = null, respMo = null, started = false;

  /** Перепідключає спостерігач, якщо з'явився новий контейнер останньої відповіді. */
  function trackResponse() {
    const r = A.lastResponse(adapter, document);
    const el = r ? r.el : null;
    if (el === respEl) return;
    if (respMo) respMo.disconnect();
    respMo = null;
    respEl = el; respSel = r ? r.selector : null;
    if (!el) return;
    respMo = new MutationObserver(() => { stream.mutate(Date.now()); schedule(); });
    respMo.observe(el, { subtree: true, childList: true, characterData: true });
    // новий контейнер після старту = початок/продовження відповіді (сайт може перестворювати вузол);
    // історія, відмальована до старту, не рахується. Коротке перемальовування (інший чат) не дасть
    // серії потрібної тривалості — див. STREAM_MIN_SPAN_MS.
    if (started) stream.mutate(Date.now());
  }

  function check() {
    trackResponse();
    return A.detect(adapter, document, { stream, now: Date.now(), selector: respSel });
  }

  try { ext.storage.local.get('debug').then(v => { debug = !!v.debug; }).catch(() => {}); } catch { /* ignore */ }

  function send(event, extra) {
    if (dead) return;
    try {
      ext.runtime.sendMessage(Object.assign({
        kind: 'aio-event', event, agent: adapter.agent, site: adapter.id, session_id: sessionId, ts: Date.now(),
      }, extra || {})).catch(() => {});
    } catch {
      // розширення оновили/вимкнули — контекст недійсний, тихо зупиняємось
      dead = true; stop();
    }
  }

  function evaluate() {
    timer = 0;
    if (dead) return;
    const r = check();
    if (debug && r.rule !== lastRule) console.debug('[AI Office] ознака генерації:', r.rule || 'немає');
    lastRule = r.rule;
    const change = deb.feed(r.busy, Date.now());
    if (change === 'start') send('task_start', { detail: 'генерує відповідь', rule: r.rule });
    else if (change === 'end') send('task_end', { detail: 'відповідь готова', rule: null });
    // якщо стан ще «в дорозі» — перевіримо ще раз після затримки
    if (r.busy !== deb.busy) schedule(r.busy ? START_DELAY + 50 : END_DELAY + 50);
    // «дописування» згасає саме по собі (без мутацій) — перевіримо після тиші
    else if (r.rule && r.rule.startsWith('stream:')) schedule(stream.quietMs + 50);
  }
  function schedule(ms = 200) { if (!timer) timer = setTimeout(evaluate, ms); }

  const mo = new MutationObserver(() => schedule());
  mo.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['aria-label', 'data-testid', 'data-is-streaming', 'class', 'disabled', 'fonticon'],
  });
  const poll = setInterval(evaluate, CHECK_MS);
  const hb = setInterval(() => send('heartbeat', { busy: deb.busy, rule: lastRule }), HEARTBEAT_MS);

  // Опитування від service worker: синхронна перевірка сторінки (не залежить від троттлінгу таймерів)
  ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (dead || !msg || msg.kind !== 'aio-probe' || sender.id !== ext.runtime.id) return;
    const r = check();
    lastRule = r.rule;
    const change = deb.feed(r.busy, Date.now());
    if (change === 'start') send('task_start', { detail: 'генерує відповідь', rule: r.rule });
    else if (change === 'end') send('task_end', { detail: 'відповідь готова', rule: null });
    sendResponse({ session_id: sessionId, busy: deb.busy, rule: r.rule });
  });

  function stop() { if (respMo) respMo.disconnect(); mo.disconnect(); clearInterval(poll); clearInterval(hb); clearTimeout(timer); }

  send('session_start', { detail: adapter.id });
  evaluate();
  started = true;   // історія, відмальована до старту, не вважається генерацією
  window.addEventListener('pagehide', () => { send('session_end', { detail: 'вкладку закрито/оновлено' }); });
  // повернення зі сторінки bfcache — нова сесія не потрібна, просто підтверджуємо стан
  window.addEventListener('pageshow', e => { if (e.persisted) send('heartbeat', { busy: deb.busy }); });
})();
