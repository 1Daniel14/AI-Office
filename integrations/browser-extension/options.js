'use strict';
const $ = id => document.getElementById(id);
const DEF_URL = 'http://127.0.0.1:8765';
// Firefox: browser.* (проміси); Chrome/Edge: chrome.*
const ext = globalThis.browser || globalThis.chrome;
const HOSTS = ['http://127.0.0.1/*', 'http://localhost/*'];

/** Firefox (до 127) не надає host_permissions MV3 під час встановлення — запитуємо за кліком.
 *  Викликати синхронно в обробнику кліку (до будь-якого await), інакше Firefox відхилить запит.
 *  У Chrome/Edge дозволи вже надані — проміс одразу повертає true без діалогу. */
function requestHosts() {
  const has = () => ext.permissions.contains({ origins: HOSTS }).catch(() => false);
  let req;
  try { req = ext.permissions.request({ origins: HOSTS }).catch(() => false); } catch { req = Promise.resolve(false); }
  // запит без жесту (або відхилений) — достатньо, якщо дозвіл уже надано раніше
  return req.then(granted => granted || has());
}

function show(ok, text) {
  const s = $('status');
  s.className = ok ? 'ok' : 'bad';
  s.textContent = (ok ? '● ' : '○ ') + text;
}
const base = () => ($('url').value.trim() || DEF_URL).replace(/\/+$/, '');

async function load() {
  const v = await ext.storage.local.get(['url', 'token', 'debug']);
  $('url').value = v.url || DEF_URL;
  $('token').value = v.token || '';
  $('debug').checked = !!v.debug;
  await refresh();
}

function cell(text, cls) {
  const td = document.createElement('td');
  if (cls) td.className = cls;
  td.textContent = text;
  return td;
}

async function refresh() {
  const { status: st, diag } = await ext.storage.session.get(['status', 'diag']);
  if (st) show(st.ok, `${st.text} (${new Date(st.at).toLocaleTimeString()})`);
  else if (!$('status').dataset.manual) show(false, 'ще не було подій');
  const body = $('diag');
  const rows = Object.values(diag || {});
  body.textContent = '';
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = cell('немає відкритих вкладок ChatGPT / Gemini / Claude'); td.colSpan = 4;
    tr.appendChild(td); body.appendChild(tr);
    return;
  }
  for (const d of rows) {
    const tr = document.createElement('tr');
    tr.appendChild(cell(`${d.site || '?'} …${d.session || ''}`));
    tr.appendChild(cell(d.busy ? 'генерує' : 'очікує', d.busy ? 'busy' : ''));
    const rule = cell(''); const code = document.createElement('code');
    code.textContent = d.rule || (d.busy ? '?' : 'ознак немає'); rule.appendChild(code); tr.appendChild(rule);
    tr.appendChild(cell(`${d.lastEvent || '—'} → ${d.lastResult || '—'} (${d.at ? new Date(d.at).toLocaleTimeString() : ''})`));
    body.appendChild(tr);
  }
}

$('save').onclick = async () => {
  await ext.storage.local.set({ url: base(), urlManual: base() !== DEF_URL, token: $('token').value.trim() });
  $('status').dataset.manual = '1';
  show(true, 'збережено');
};
$('debug').onchange = () => ext.storage.local.set({ debug: $('debug').checked });
$('pair').onclick = async () => {
  const granted = requestHosts();     // синхронно, у межах жесту користувача
  $('status').dataset.manual = '1';
  if (!await granted) { show(false, 'немає дозволу на доступ до 127.0.0.1 — дозвольте його в діалозі браузера'); return; }
  const tryPair = async url => {
    const res = await fetch(url + '/api/pair', { method: 'POST', headers: { 'X-AI-Office-Extension': 'ai-office-tracker@local' } });   // v3.0: маркер нашого розширення
    const j = await res.json();
    if (!res.ok || !j.token) throw new Error(j.error || 'HTTP ' + res.status);
    return j;
  };
  let url = base(), j = null, lastErr = null;
  for (const u of [url].concat(Array.from({ length: 11 }, (_, i) => `http://127.0.0.1:${8765 + i}`).filter(u => u !== url))) {
    try { j = await tryPair(u); url = u; break; } catch (e) { lastErr = e; }
  }
  if (!j) { show(false, 'не вдалося: ' + (lastErr && lastErr.message) + ' — чи запущено AI Office?'); return; }
  await ext.storage.local.set({ url, token: j.token });
  $('url').value = url; $('token').value = j.token;
  show(true, `підключено до AI Office v${j.version} (${url})`);
};
$('check').onclick = async () => {
  const granted = requestHosts();
  $('status').dataset.manual = '1';
  await granted;
  try {
    const res = await fetch(base() + '/api/health');
    const j = await res.json();
    show(!!j.ok, j.ok ? `трекер працює (v${j.version || '?'})` : 'невідома відповідь');
  } catch (e) {
    show(false, 'трекер недоступний: ' + e.message);
  }
};
load();
setInterval(refresh, 1000);
