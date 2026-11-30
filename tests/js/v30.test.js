'use strict';
/* v3.0: режим живих шпалер (Wallpaper Engine) — ?wallpaper=1 і перемикач, схована панель, обмеження FPS,
 * пауза, властивості Wallpaper Engine, плавне очікування й пошук трекера, без heartbeat у шпалерах;
 * project.json, кнопка «Скинути прив'язку розширення», маркер розширення для /api/pair, версія 3.0. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGame } = require('./game_harness.js');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const WP = { protocol: 'file:', search: '?wallpaper=1' };

/** Підміняє update/render лічильником і проганяє кадри в моменти times (мс). */
function frames(g, times) {
  g.run('globalThis.__n = 0; update = () => { globalThis.__n++; }; render = () => {};');
  for (const t of times) g.run(`frame(${t})`);
  return g.run('globalThis.__n');
}

// ------------------------------------------------------------- увімкнення --
test('?wallpaper=1: режим шпалер, панель схована, перемикач заблоковано', () => {
  const g = loadGame({ location: WP });
  assert.equal(g.run('WP_URL'), true);
  assert.equal(g.run('wallpaperOn()'), true);
  assert.equal(g.run('settings.collapsed'), true, 'бічна панель схована');
  assert.equal(g.run('settings.wallpaper'), false, 'адреса не змінює збережене налаштування');
  const plain = loadGame();
  assert.equal(plain.run('WP_URL'), false);
  assert.equal(plain.run('wallpaperOn()'), false);
  assert.equal(loadGame({ location: { protocol: 'file:', search: '?wallpaperx=1' } }).run('WP_URL'), false);
});

test('перемикач «Режим шпалер» зберігається й ховає панель; H / подвійний клік повертають її', () => {
  const g = loadGame();
  g.run('setCollapsed(false)');
  assert.equal(g.run('setWallpaperMode(true)'), true);
  assert.equal(g.run('settings.collapsed'), true);
  assert.equal(JSON.parse(g.store['ai-office']).wallpaper, true);
  assert.equal(g.run('wpHint.text.includes("⚙️")'), true, 'підказка, як повернути панель');
  g.run('setCollapsed(false)');   // те, що роблять H і подвійний клік по порожньому місцю
  assert.equal(g.run('wallpaperOn()'), true, 'відкрита панель не вимикає режим');
  assert.equal(g.run('setWallpaperMode(false)'), false);
  assert.equal(JSON.parse(g.store['ai-office']).wallpaper, false);
  const src = read('game.js');
  assert.match(src, /!h && !itemAt\(p\.x, p\.y\) && settings\.collapsed\) setCollapsed\(false\)/, 'подвійний клік по порожньому');
  assert.match(src, /e\.key === 'h' \|\| e\.key === 'H'/, 'клавіша H');
});

test('шпалери: панель — кнопка ⚙️ і властивість show_panel (H і подвійний клік перехоплює Windows); 60 FPS з панеллю', () => {
  const g = loadGame({ location: WP });
  const L = 'window.wallpaperPropertyListener';
  assert.equal(g.run('settings.collapsed'), true);
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 30) < 1e-9, 'панель схована — 30 FPS');
  g.run(`${L}.applyUserProperties({ show_panel: { value: true } })`);
  assert.equal(g.run('settings.collapsed'), false, 'show_panel: true — панель одразу відкрита');
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 60) < 1e-9, 'панель відкрита — 60 FPS');
  g.run('perf.focused = false');
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 60) < 1e-9, 'робочий стіл без фокусу — все одно 60');
  g.run(`${L}.applyUserProperties({ season: { value: 'autumn' } })`);
  assert.equal(g.run('settings.collapsed'), false, 'інші властивості не чіпають панель');
  g.run(`${L}.applyUserProperties({ show_panel: { value: false } })`);
  assert.equal(g.run('settings.collapsed'), true);
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 30) < 1e-9);
  // звичайне вікно з відкритою панеллю — як раніше (без обмеження / 30 у фоні)
  const n = loadGame();
  n.run('setCollapsed(false)');
  assert.equal(n.run('frameInterval()'), 0);
  // кнопка ⚙️: поруч із панеллю, видима лише в шпалерах, відкриває панель лівим кліком
  const html = read('index.html'), src = read('game.js');
  assert.match(html, /<button id="wpGear" class="btn hidden"[^>]*>⚙️<\/button>/);
  assert.match(html, /#wpGear \{ display: none;[^}]*opacity: \.25/);
  assert.match(html, /body\.wallpaper #wpGear:not\(\.hidden\) \{ display: block; \}/);
  assert.match(html, /#wpGear:hover[^{]*\{ opacity: \.95; \}/);
  assert.match(src, /\$\('#wpGear'\)\.onclick = \(\) => setCollapsed\(false\)/);
  assert.match(src, /\$\('#wpGear'\)\.classList\.toggle\('hidden', !v\)/);
  const sp = JSON.parse(read('project.json')).general.properties.show_panel;
  assert.deepEqual([sp.type, sp.value, sp.text], ['bool', false, 'Панель керування / Show office panel']);
});

// ------------------------------------------------------------------- FPS --
test('FPS: без обмеження у звичайному вікні, 30 — у шпалерах і коли вікно у фоні', () => {
  const g = loadGame();
  assert.equal(g.run('frameInterval()'), 0);
  g.run('perf.focused = false');
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 30) < 1e-9);
  const w = loadGame({ location: WP });
  assert.ok(Math.abs(w.run('frameInterval()') - 1000 / 30) < 1e-9);
  // монітор 60 Гц: кожен другий кадр
  const ts = Array.from({ length: 13 }, (_, i) => +(i * 1000 / 60).toFixed(2));
  assert.equal(frames(w, ts), 7);
  assert.equal(frames(loadGame(), ts), 13, 'звичайне вікно — кожен кадр');
});

test('Wallpaper Engine: пауза зупиняє рендер, fps із загальних налаштувань', () => {
  const g = loadGame({ location: WP });
  g.run('window.wallpaperPropertyListener.setPaused(true)');
  assert.equal(frames(g, [0, 100, 200]), 0);
  g.run('window.wallpaperPropertyListener.setPaused(false)');
  g.run('window.wallpaperPropertyListener.applyGeneralProperties({ fps: 15 })');
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 15) < 1e-9);
  g.run('window.wallpaperPropertyListener.applyGeneralProperties({ fps: 60 })');
  assert.ok(Math.abs(g.run('frameInterval()') - 1000 / 30) < 1e-9, 'у шпалерах — не більше 30');
});

test('Wallpaper Engine: властивості з project.json застосовуються й вмикають режим', () => {
  const g = loadGame();
  assert.equal(g.run('wallpaperOn()'), false);
  g.run(`window.wallpaperPropertyListener.applyUserProperties({ season: { value: 'winter' }, weather: { value: 'snow' },
    tod: { value: 'night' }, voenkomat: { value: false }, sound: { value: false }, bogus: { value: 1 } })`);
  assert.equal(g.run('wallpaperOn() && wpEngine.active'), true);
  assert.equal(g.run('settings.season + "/" + settings.weather + "/" + settings.tod'), 'winter/snow/night');
  assert.equal(g.run('vkOn()'), false);
  g.run(`window.wallpaperPropertyListener.applyUserProperties({ season: { value: 'lava' }, tod: { value: 42 } })`);
  assert.equal(g.run('settings.season + "/" + settings.tod'), 'winter/night', 'невідомі значення ігноруються');
  const props = JSON.parse(read('project.json')).general.properties;
  for (const k of ['season', 'weather', 'tod', 'voenkomat', 'sound', 'show_panel']) assert.ok(props[k], k);
});

// --------------------------------------------------------------- трекер --
test('плавне очікування трекера: у шпалерах опитування рідшає до 5 с, у вікні — 1 с', () => {
  const g = loadGame({ location: WP });
  g.run('backend.online = false; backend.fails = 1');
  assert.equal(g.run('pollDelay(false)'), 1250);
  g.run('backend.fails = 100');
  assert.equal(g.run('pollDelay(false)'), 5000);
  assert.equal(g.run('pollDelay(true)'), 1000);
  const p = loadGame();
  p.run('backend.online = false; backend.fails = 100');
  assert.equal(p.run('pollDelay(false)'), 1000);
});

test('пошук трекера на резервному порту (лише справжній AI Office)', async () => {
  const fetch = async url => {
    if (url === 'http://127.0.0.1:8766/api/health') return { ok: true, json: async () => ({ ok: true, app: 'Other' }) };
    if (url === 'http://127.0.0.1:8768/api/health') return { ok: true, json: async () => ({ ok: true, app: 'AI Office' }) };
    throw new Error('ECONNREFUSED');
  };
  const g = loadGame({ location: WP, fetch });
  assert.equal(await g.run('discoverApi()'), 'http://127.0.0.1:8768');
  assert.equal(g.run('API_BASE'), 'http://127.0.0.1:8768');
});

test('шпалери не надсилають heartbeat (не тримають і не вимикають трекер), звичайне вікно — надсилає', () => {
  const urls = [];
  const fetch = url => { urls.push(String(url)); return Promise.reject(new Error('offline')); };
  loadGame({ location: { protocol: 'http:', search: '?wallpaper=1' }, fetch });
  assert.ok(!urls.some(u => u.includes('/api/heartbeat')), urls.join());
  urls.length = 0;
  loadGame({ location: { protocol: 'http:', search: '' }, fetch });
  assert.ok(urls.some(u => u.includes('/api/heartbeat')));
});

// --------------------------------------------------------- файли релізу --
test('project.json для Wallpaper Engine, кнопки панелі, маркер розширення, версія 3.0', () => {
  const pj = JSON.parse(read('project.json'));
  assert.equal(pj.type, 'web');
  assert.equal(pj.file, 'index.html?wallpaper=1');
  assert.match(pj.description, /UA:/);
  assert.match(pj.description, /EN:/);
  assert.match(pj.description, /--headless/);
  const html = read('index.html');
  for (const id of ['wpToggle', 'pairReset', 'wpWait']) assert.equal(html.split(`id="${id}"`).length, 2, id);
  assert.ok(html.indexOf('id="wpToggle"') > html.indexOf('data-pane="world"'), 'перемикач у вкладці «Світ і Звук»');
  for (const f of ['background.js', 'options.js']) {
    assert.match(read('integrations/browser-extension/' + f), /'X-AI-Office-Extension': 'ai-office-tracker@local'/, f);
  }
  const manifest = JSON.parse(read('integrations/browser-extension/manifest.json'));
  assert.equal(manifest.browser_specific_settings.gecko.id, 'ai-office-tracker@local');
  assert.equal(manifest.version, '3.0');
  assert.match(read('game.js'), /const VERSION = '3\.0'/);
  assert.match(html, /AI OFFICE v3\.0/);
  assert.match(read('tracker.py'), /__version__ = "3\.0"/);
  assert.match(read('CHANGELOG.md'), /^# Історія змін AI Office\s+## 3\.0/);
  assert.match(read('README.md'), /Wallpaper Engine/);
});
