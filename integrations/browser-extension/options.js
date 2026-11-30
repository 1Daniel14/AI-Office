'use strict';
const $ = id => document.getElementById(id);
const DEF_URL = 'http://127.0.0.1:8765';

function show(ok, text) {
  const s = $('status');
  s.className = ok ? 'ok' : 'bad';
  s.textContent = (ok ? '● ' : '○ ') + text;
}
const base = () => ($('url').value.trim() || DEF_URL).replace(/\/+$/, '');

async function load() {
  const v = await chrome.storage.local.get(['url', 'token', 'debug']);
  $('url').value = v.url || DEF_URL;
  $('token').value = v.token || '';
  $('debug').checked = !!v.debug;
  const st = (await chrome.storage.session.get('status')).status;
  if (st) show(st.ok, `${st.text} (${new Date(st.at).toLocaleTimeString()})`);
  else show(false, 'ще не було подій');
}

$('save').onclick = async () => {
  await chrome.storage.local.set({ url: base(), token: $('token').value.trim() });
  show(true, 'збережено');
};
$('debug').onchange = () => chrome.storage.local.set({ debug: $('debug').checked });
$('pair').onclick = async () => {
  try {
    const res = await fetch(base() + '/api/pair', { method: 'POST' });
    const j = await res.json();
    if (!res.ok || !j.token) throw new Error(j.error || 'HTTP ' + res.status);
    await chrome.storage.local.set({ url: base(), token: j.token });
    $('token').value = j.token;
    show(true, `підключено до AI Office v${j.version}`);
  } catch (e) {
    show(false, 'не вдалося: ' + e.message + ' — чи запущено AI Office?');
  }
};
$('check').onclick = async () => {
  try {
    const res = await fetch(base() + '/api/health');
    const j = await res.json();
    show(!!j.ok, j.ok ? `трекер працює (v${j.version || '?'})` : 'невідома відповідь');
  } catch (e) {
    show(false, 'трекер недоступний: ' + e.message);
  }
};
load();
