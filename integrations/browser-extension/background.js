'use strict';
/* AI OFFICE v2.1 — service worker розширення.
 * Приймає події від content.js і пересилає їх на локальний трекер
 * (POST http://127.0.0.1:8765/api/event) з токеном. Токен отримується
 * автоматично через POST /api/pair або вводиться вручну в налаштуваннях.
 *
 * Надійність:
 *  - кожна вкладка/завантаження сторінки — окрема сесія (session_id від content.js);
 *  - закриття вкладки -> session_end (tabs.onRemoved), оновлення -> нова сесія,
 *    попередня сесія тієї ж вкладки закривається;
 *  - heartbeat кожні 15 с несе поточний стан (busy), тож після падіння зв'язку
 *    або перезапуску трекера стан відновлюється сам;
 *  - якщо трекер недоступний, події не накопичуються (лише останній стан важливий).
 */
const DEFAULTS = { url: 'http://127.0.0.1:8765', token: '' };
const TAB_KEY = 'tabSessions';

async function cfg() {
  const v = await chrome.storage.local.get(['url', 'token']);
  return { url: (v.url || DEFAULTS.url).replace(/\/+$/, ''), token: v.token || '' };
}

async function setStatus(ok, text) {
  try { await chrome.storage.session.set({ status: { ok, text, at: Date.now() } }); } catch { /* ignore */ }
}

async function pair(url) {
  const res = await fetch(url + '/api/pair', { method: 'POST' });
  if (!res.ok) throw new Error('pair HTTP ' + res.status);
  const j = await res.json();
  if (!j.token) throw new Error('немає токена');
  await chrome.storage.local.set({ token: j.token });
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
      await chrome.storage.local.remove('token');
      return post(payload, false);
    }
    await setStatus(res.ok, res.ok ? 'підключено' : 'HTTP ' + res.status);
    return res.ok;
  } catch (e) {
    await setStatus(false, 'трекер недоступний');
    return false;
  }
}

async function tabSessions() {
  try { return (await chrome.storage.session.get(TAB_KEY))[TAB_KEY] || {}; } catch { return {}; }
}
async function saveTabSessions(m) {
  try { await chrome.storage.session.set({ [TAB_KEY]: m }); } catch { /* ignore */ }
}

const ALLOWED = new Set(['session_start', 'task_start', 'task_end', 'heartbeat', 'session_end']);
const AGENTS = new Set(['GPT', 'GEMINI', 'CLAUDE']);

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.kind !== 'aio-event' || !sender.tab || sender.id !== chrome.runtime.id) return;
  if (!ALLOWED.has(msg.event) || !AGENTS.has(msg.agent) || !/^[A-Za-z0-9_\-.:]{1,128}$/.test(msg.session_id || '')) return;
  (async () => {
    const tabId = sender.tab.id;
    const map = await tabSessions();
    const prev = map[tabId];
    if (msg.event === 'session_end') {
      if (prev && prev.session_id === msg.session_id) delete map[tabId];
    } else {
      if (prev && prev.session_id !== msg.session_id) {
        await post({ event: 'session_end', agent: prev.agent, session_id: prev.session_id, source: 'browser', detail: 'сторінку оновлено' });
      }
      map[tabId] = { session_id: msg.session_id, agent: msg.agent };
    }
    await saveTabSessions(map);
    const payload = {
      event: msg.event, agent: msg.agent, session_id: msg.session_id, source: 'browser',
      ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
      event_id: `${msg.event}-${msg.ts || Date.now()}`,
      client: 'ext-' + String(msg.site || '').slice(0, 12),
      detail: typeof msg.detail === 'string' ? msg.detail.slice(0, 40) : '',
    };
    if (msg.event === 'heartbeat') payload.busy = !!msg.busy;
    await post(payload);
  })();
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const map = await tabSessions();
  const s = map[tabId];
  if (!s) return;
  delete map[tabId];
  await saveTabSessions(map);
  await post({ event: 'session_end', agent: s.agent, session_id: s.session_id, source: 'browser', detail: 'вкладку закрито' });
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
