'use strict';
/* AI OFFICE v2.1.1 — service worker розширення.
 * Приймає події від content.js і пересилає їх на локальний трекер
 * (POST http://127.0.0.1:8765/api/event) з токеном. Токен отримується
 * автоматично через POST /api/pair або вводиться вручну в налаштуваннях.
 *
 * Надійність:
 *  - кожне завантаження сторінки у вкладці — окрема сесія (session_id від content.js);
 *    кілька вкладок можуть генерувати одночасно — це різні сесії;
 *  - закриття вкладки -> session_end (tabs.onRemoved), оновлення -> нова сесія,
 *    попередня сесія тієї ж вкладки закривається;
 *  - ext.alarms кожні 30 с «опитує» кожну відому вкладку (tabs.sendMessage): content
 *    script синхронно перевіряє сторінку й повертає стан. Так фонові вкладки, чиї
 *    таймери Chrome троттлить до 1/хв, і перезапуск service worker не губять сесію;
 *  - вкладка не відповідає (скрипт вивантажено) -> session_end;
 *  - зв'язок із трекером втрачено -> події не накопичуються; heartbeat/опитування
 *    несе поточний стан (busy), тож після відновлення стан стає правильним сам;
 *  - трекер на іншому порту (8765 зайнятий) -> автоматичний пошук 8765…8775.
 * Діагностика (сторінка налаштувань): стан генерації кожної вкладки, яка ознака
 * спрацювала (CSS-селектор), результат останнього надсилання. Без тексту розмов.
 */
// Firefox: простір імен browser.* (проміси); Chrome/Edge: chrome.*
const ext = globalThis.browser || globalThis.chrome;
const DEFAULT_URL = 'http://127.0.0.1:8765';
const PORTS = Array.from({ length: 11 }, (_, i) => 8765 + i);
const TAB_KEY = 'tabSessions';
const DIAG_KEY = 'diag';
const PROBE_ALARM = 'aio-probe';

// Послідовна обробка: кілька вкладок одночасно не затирають спільну мапу сесій у storage.session
let queueTail = Promise.resolve();
function serial(fn) { const p = queueTail.then(fn, fn); queueTail = p.catch(() => {}); return p; }

async function cfg() {
  const v = await ext.storage.local.get(['url', 'token', 'urlManual']);
  return { url: (v.url || DEFAULT_URL).replace(/\/+$/, ''), token: v.token || '', manual: !!v.urlManual };
}

async function setStatus(ok, text) {
  try { await ext.storage.session.set({ status: { ok, text, at: Date.now() } }); } catch { /* ignore */ }
}

async function health(url) {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 1200);
    const res = await fetch(url + '/api/health', { signal: ctl.signal });
    clearTimeout(t);
    const j = await res.json();
    return !!(j && j.ok && (j.app === 'AI Office' || j.version));
  } catch { return false; }
}

/** Шукає трекер на типових портах (якщо адресу не задано вручну). */
async function discover() {
  const c = await cfg();
  if (await health(c.url)) return c.url;
  if (c.manual) return null;
  for (const p of PORTS) {
    const u = `http://127.0.0.1:${p}`;
    if (u !== c.url && await health(u)) {
      await ext.storage.local.set({ url: u });
      return u;
    }
  }
  return null;
}

async function pair(url) {
  const res = await fetch(url + '/api/pair', { method: 'POST', headers: { 'X-AI-Office-Extension': 'ai-office-tracker@local' } });   // v3.0: маркер нашого розширення
  if (!res.ok) throw new Error('pair HTTP ' + res.status);
  const j = await res.json();
  if (!j.token) throw new Error('немає токена');
  await ext.storage.local.set({ token: j.token });
  return j.token;
}

async function post(payload, retry = true) {
  const c = await cfg();
  let token = c.token;
  try {
    if (!token) token = await pair(c.url);
    const res = await fetch(c.url + '/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Office-Token': token },
      body: JSON.stringify(payload),
    });
    if (res.status === 401 && retry) {           // токен змінився (новий профіль трекера)
      await ext.storage.local.remove('token');
      return post(payload, false);
    }
    await setStatus(res.ok, res.ok ? 'підключено' : 'HTTP ' + res.status);
    return res.ok ? 'ok' : 'HTTP ' + res.status;
  } catch (e) {
    // можливо, трекер перезапустився на іншому порту
    if (retry && await discover()) return post(payload, false);
    await setStatus(false, 'трекер недоступний');
    return 'трекер недоступний';
  }
}

async function getMap(key) {
  try { return (await ext.storage.session.get(key))[key] || {}; } catch { return {}; }
}
async function setMap(key, m) {
  try { await ext.storage.session.set({ [key]: m }); } catch { /* ignore */ }
}

/** Діагностика вкладки (без тексту розмов): сайт, стан, ознака, результат надсилання. */
async function diag(tabId, patch) {
  const d = await getMap(DIAG_KEY);
  if (patch === null) delete d[tabId];
  else d[tabId] = Object.assign(d[tabId] || {}, patch, { at: Date.now() });
  await setMap(DIAG_KEY, d);
}

const ALLOWED = new Set(['session_start', 'task_start', 'task_end', 'heartbeat', 'session_end']);
const AGENTS = new Set(['GPT', 'GEMINI', 'CLAUDE']);
const SID_RE = /^[A-Za-z0-9_\-.:]{1,128}$/;

async function forward(tabId, msg) {
  const map = await getMap(TAB_KEY);
  const prev = map[tabId];
  if (msg.event === 'session_end') {
    if (prev && prev.session_id === msg.session_id) delete map[tabId];
  } else {
    if (prev && prev.session_id !== msg.session_id) {
      await post({ event: 'session_end', agent: prev.agent, session_id: prev.session_id, source: 'browser', detail: 'сторінку оновлено' });
    }
    map[tabId] = { session_id: msg.session_id, agent: msg.agent, site: msg.site };
  }
  await setMap(TAB_KEY, map);
  const payload = {
    event: msg.event, agent: msg.agent, session_id: msg.session_id, source: 'browser',
    ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
    event_id: `${msg.event}-${typeof msg.ts === 'number' ? msg.ts : Date.now()}`,
    client: 'ext-' + String(msg.site || '').slice(0, 12),
    detail: typeof msg.detail === 'string' ? msg.detail.slice(0, 40) : '',
  };
  if (msg.event === 'heartbeat') payload.busy = !!msg.busy;
  const result = await post(payload);
  if (msg.event === 'session_end') await diag(tabId, null);
  else {
    await diag(tabId, {
      site: msg.site, session: String(msg.session_id).slice(-8),
      busy: msg.event === 'task_start' ? true : msg.event === 'task_end' ? false : !!msg.busy,
      rule: typeof msg.rule === 'string' ? msg.rule.slice(0, 80) : (msg.rule === null ? null : undefined),
      lastEvent: msg.event, lastResult: result,
    });
  }
  return result;
}

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || sender.id !== ext.runtime.id) return;
  if (msg.kind === 'aio-event') {
    if (!sender.tab || !ALLOWED.has(msg.event) || !AGENTS.has(msg.agent) || !SID_RE.test(msg.session_id || '')) return;
    serial(() => forward(sender.tab.id, msg)).then(r => { try { sendResponse(r); } catch { /* ignore */ } });
    return true;
  }
});

// --- періодичне опитування вкладок (стійке до троттлінгу й перезапуску service worker) ---
async function probeAll() {
  const map = await getMap(TAB_KEY);
  for (const [tabIdStr, s] of Object.entries(map)) {
    const tabId = Number(tabIdStr);
    let r = null;
    try { r = await ext.tabs.sendMessage(tabId, { kind: 'aio-probe' }); } catch { r = null; }
    if (!r || r.session_id !== s.session_id) {
      // вкладку закрито, скрипт вивантажено або сторінка вже має нову сесію
      if (!r) {
        await post({ event: 'session_end', agent: s.agent, session_id: s.session_id, source: 'browser', detail: 'вкладка не відповідає' });
        const m = await getMap(TAB_KEY); delete m[tabId]; await setMap(TAB_KEY, m);
        await diag(tabId, null);
      }
      continue;
    }
    await forward(tabId, { event: 'heartbeat', agent: s.agent, site: s.site, session_id: s.session_id, busy: !!r.busy, rule: r.rule, ts: Date.now() });
  }
}

function ensureAlarm() {
  ext.alarms.get(PROBE_ALARM).then(a => { if (!a) ext.alarms.create(PROBE_ALARM, { periodInMinutes: 0.5 }); }).catch(() => {});
}
ext.alarms.onAlarm.addListener(a => { if (a.name === PROBE_ALARM) serial(probeAll); });
ext.runtime.onInstalled.addListener(ensureAlarm);
ext.runtime.onStartup.addListener(ensureAlarm);
ensureAlarm();

ext.tabs.onRemoved.addListener(tabId => serial(async () => {
  const map = await getMap(TAB_KEY);
  const s = map[tabId];
  if (!s) return;
  delete map[tabId];
  await setMap(TAB_KEY, map);
  await diag(tabId, null);
  await post({ event: 'session_end', agent: s.agent, session_id: s.session_id, source: 'browser', detail: 'вкладку закрито' });
}));

ext.action.onClicked.addListener(() => ext.runtime.openOptionsPage());
