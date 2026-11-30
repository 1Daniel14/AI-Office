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
  await refresh();
}

function cell(text, cls) {
  const td = document.createElement('td');
  if (cls) td.className = cls;
  td.textContent = text;
  return td;
}

async function refresh() {
  const { status: st, diag } = await chrome.storage.session.get(['status', 'diag']);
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
  await chrome.storage.local.set({ url: base(), urlManual: base() !== DEF_URL, token: $('token').value.trim() });
  $('status').dataset.manual = '1';
  show(true, 'збережено');
};
$('debug').onchange = () => chrome.storage.local.set({ debug: $('debug').checked });
$('pair').onclick = async () => {
  $('status').dataset.manual = '1';
  const tryPair = async url => {
    const res = await fetch(url + '/api/pair', { method: 'POST' });
    const j = await res.json();
    if (!res.ok || !j.token) throw new Error(j.error || 'HTTP ' + res.status);
    return j;
  };
  let url = base(), j = null, lastErr = null;
  for (const u of [url].concat(Array.from({ length: 11 }, (_, i) => `http://127.0.0.1:${8765 + i}`).filter(u => u !== url))) {
    try { j = await tryPair(u); url = u; break; } catch (e) { lastErr = e; }
  }
  if (!j) { show(false, 'не вдалося: ' + (lastErr && lastErr.message) + ' — чи запущено AI Office?'); return; }
  await chrome.storage.local.set({ url, token: j.token });
  $('url').value = url; $('token').value = j.token;
  show(true, `підключено до AI Office v${j.version} (${url})`);
};
$('check').onclick = async () => {
  $('status').dataset.manual = '1';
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
