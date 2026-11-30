'use strict';
/* v2.4: репліки з dialogues.json, випадкові події в офісі, звуковий рушій (Web Audio) і його налаштування. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGame } = require('./game_harness.js');

const ROOT = path.join(__dirname, '..', '..');
const SoundLib = require(path.join(ROOT, 'sound.js'));

function setup() {
  const g = loadGame();
  g.run('officeEv.next = 1e9');      // автоматичні події не заважають тестам
  const step = (sec, dt = 0.05) => { for (let t = 0; t < sec; t += dt) g.run(`update(${dt})`); };
  const bot = k => g.run(`robots.find(o => o.key === "${k}")`);
  return { g, step, bot };
}
const json = v => JSON.parse(JSON.stringify(v));    // об'єкти з VM -> звичайні (для deepEqual)

// ---------------------------------------------------------------- репліки --
test('dialogues.json у корені: коректний, усі категорії, фірмові репліки агентів', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'dialogues.json'), 'utf8'));
  const { g } = setup();
  const p = json(g.ctx.parseDialogues(raw));
  assert.equal(p.ok, true, p.error);
  for (const cat of ['working', 'thinking', 'tool_use', 'idle', 'coffee', 'error', 'chat']) {
    assert.ok(p.data[cat] && p.data[cat].default.length, cat);
  }
  for (const k of ['CLAUDE', 'GEMINI', 'GPT', 'custom']) assert.ok(p.data.working[k], k);
  assert.ok(p.data.chat.default.every(d => Array.isArray(d) && d.length >= 2));
  assert.ok(typeof raw._help === 'string' && raw._help.length > 50, 'є підказка _help');
  assert.ok(p.count > 80);
});

test('парсинг реплік: чистка, обмеження, невідомі категорії, «_»-ключі, діалоги', () => {
  const { g } = setup();
  const p = json(g.ctx.parseDialogues({
    _help: 'x', _version: 1, unknown: { default: ['a'] },
    idle: { default: ['  Привіт\n\tсвіт  ', '', 42, null, 'x'.repeat(200)], gpt: ['Мала літера в імені'], _note: ['ні'] },
    chat: { default: [['Один'], ['А', 'Б', 'В', 'Г', 'Ґ', 'Д', 'Е', 'Є'], 'не діалог', ['  ', 'Б', 'В']] },
    error: 'не об\'єкт',
  }));
  assert.equal(p.ok, true);
  assert.deepEqual(Object.keys(p.data).sort(), ['chat', 'idle']);
  assert.deepEqual(p.data.idle.default, ['Привіт світ', 'x'.repeat(80)]);
  assert.deepEqual(p.data.idle.GPT, ['Мала літера в імені'], 'ім\'я агента — великими літерами');
  assert.equal(p.data.idle._note, undefined);
  assert.deepEqual(p.data.chat.default, [['А', 'Б', 'В', 'Г', 'Ґ', 'Д'], ['Б', 'В']]);
  for (const bad of [null, [], 'рядок', 5, {}, { idle: { default: [] } }]) {
    assert.equal(g.ctx.parseDialogues(bad).ok, false, JSON.stringify(bad));
  }
});

test('репліки: власні для агента + загальні, кастомні агенти, вбудований фолбек', () => {
  const { g, bot } = setup();
  const st = json(g.ctx.applyDialogues({
    working: { default: ['Загальна'], CLAUDE: ['Лише Claude'], custom: ['Кастомна'], 'NOVA': ['Лише Nova'] },
  }));
  assert.deepEqual(st, { source: 'file', count: 4, error: '' });
  const claude = json(g.run('linesFor("working", robots.find(o => o.key === "CLAUDE"))'));
  assert.ok(claude.includes('Загальна') && claude.includes('Лише Claude'));
  assert.ok(!claude.includes('Кастомна'));
  assert.deepEqual(json(g.run('linesFor("working", robots.find(o => o.key === "GPT"))')), ['Загальна']);
  g.run('spawnRobot({ name: "NOVA", color: "#e05a8a", custom: true }, false)');
  g.run('spawnRobot({ name: "ZED", color: "#30b8c8", custom: true }, false)');
  assert.ok(json(g.run('linesFor("working", robots.find(o => o.key === "NOVA"))')).includes('Лише Nova'));
  assert.ok(json(g.run('linesFor("working", robots.find(o => o.key === "ZED"))')).includes('Кастомна'));
  // категорії, яких немає у файлі, — вбудовані
  assert.ok(json(g.run('linesFor("coffee", null)')).includes('Подвійне еспресо'));
  assert.ok(g.run('chatFor(robots[0], robots[1])').length >= 2);
  // пошкоджений файл → вбудовані репліки
  const bad = json(g.ctx.applyDialogues(null, 'помилка JSON у dialogues.json'));
  assert.equal(bad.source, 'builtin');
  assert.match(bad.error, /JSON/);
  assert.ok(json(g.run('linesFor("working", null)')).includes('Погнали!'));
  assert.ok(bot('CLAUDE'));
});

test('↻ Репліки: завантаження з трекера, пошкоджений JSON і відсутній файл — фолбек', async () => {
  const { g } = setup();
  const respond = (status, text) => { g.ctx.fetch = () => Promise.resolve({ ok: status === 200, status, text: () => Promise.resolve(text) }); };
  respond(200, '﻿' + JSON.stringify({ idle: { default: ['З файлу'] } }));
  let st = json(await g.run('loadDialogues()'));
  assert.equal(st.source, 'file');
  assert.deepEqual(json(g.run('linesFor("idle", null)')), ['З файлу']);
  respond(200, '{ "idle": [ зламано');
  st = json(await g.run('loadDialogues()'));
  assert.equal(st.source, 'builtin');
  assert.match(st.error, /JSON/);
  assert.ok(json(g.run('linesFor("idle", null)')).includes('Бі-біп!'));
  respond(404, '{}');
  st = json(await g.run('loadDialogues()'));
  assert.equal(st.error, 'файл не знайдено');
});

test('репліки на зміну стану ШІ: роздуми / інструменти за столом, помилка', () => {
  const { g, step, bot } = setup();
  const r = bot('CLAUDE');
  g.ctx.applyDialogues({ thinking: { default: ['ДУМАЮ'] }, tool_use: { default: ['ІНСТРУМЕНТ'] }, error: { default: ['ПОМИЛКА'] } });
  r.manual = 'work'; step(40);
  assert.equal(r.atDesk, true);
  r.ai = { state: 'WORKING' }; r.aiMutter(0);
  r.mutterT = 0; g.ctx.Math.random = () => 0.1;
  try {
    r.ai = { state: 'THINKING' };
    assert.equal(r.aiMutter(0), 'thinking');
    assert.equal(r.bubble.text, 'ДУМАЮ');
    r.ai = { state: 'TOOL_USE' };
    assert.equal(r.aiMutter(0), null, 'пауза між репліками');
    r.mutterT = 0; r.ai = { state: 'WORKING' }; r.aiMutter(0);
    r.ai = { state: 'TOOL_USE' };
    assert.equal(r.aiMutter(0), 'tool_use');
    r.ai = { state: 'ERROR' };
    assert.equal(r.aiMutter(0), 'error');
    assert.equal(r.bubble.text, 'ПОМИЛКА');
  } finally { g.ctx.Math.random = Math.random; }
});

// ----------------------------------------------------------------- події --
test('піца: кур\'єр приносить коробку, вільні персонажі підходять, працюючий — ні', () => {
  const { g, step, bot } = setup();
  const worker = bot('GPT');
  worker.manual = 'work'; step(40);
  assert.equal(worker.atDesk, true);
  const e = g.run('startEvent("pizza")');
  assert.equal(e.kind, 'pizza');
  assert.equal(g.run('startEvent("storm")'), null, 'одночасно лише одна подія');
  assert.ok(g.run('officeEv.courier'), 'кур\'єр іде');
  let delivered = false;
  for (let t = 0; t < 30 && !delivered; t += 0.5) { step(0.5); delivered = g.run('officeEv.box'); }
  assert.ok(delivered, 'коробка на столі');
  const eaters = g.run('robots.filter(r => r.tasks.some(t => t.pizzaSpot))');
  assert.ok(eaters.length >= 1, 'вільні персонажі йдуть до піци');
  assert.ok(!eaters.includes(worker), 'працюючий лишається за столом');
  assert.equal(worker.atDesk, true);
  step(12);
  assert.ok(g.run('officeEv.pizza') < g.run('PIZZA_SLICES'), 'шматочки з\'їдено');
  assert.ok(g.run('robots.some(r => r.react && ["heart", "smile"].includes(r.react.emote)) || officeEv.pizza < PIZZA_SLICES'));
  step(80);
  assert.equal(g.run('officeEv.cur'), null, 'подія завершилась');
  assert.equal(g.run('officeEv.box'), false);
  assert.equal(g.run('officeEv.courier'), null, 'кур\'єр пішов');
});

test('вимкнення світла: 20–30 с, плавне згасання, лампи столів, світло повертається', () => {
  const { g, step } = setup();
  const e = g.run('startEvent("blackout")');
  assert.ok(e.dur >= 20 && e.dur <= 30);
  step(2);
  assert.equal(g.run('blackoutK()'), 1);
  assert.ok(g.run('robots.some(r => r.bubble)'), 'агенти дивуються');
  step(e.dur);
  assert.equal(g.run('blackoutK()'), 0);
  assert.equal(g.run('officeEv.cur'), null);
});

test('злива з грозою: дощ лише на час події, рідкісний спалах, налаштування погоди не змінюються', () => {
  const { g, step } = setup();
  g.run('settings.weather = "clear"');
  const e = g.run('startEvent("storm")');
  assert.ok(e.dur >= 35 && e.dur <= 55);
  assert.equal(g.run('weatherNow()'), 'rain');
  let flashes = 0, prev = 0;
  for (let t = 0; t < e.dur + 1; t += 0.1) {
    step(0.1, 0.1);
    const f = g.run('officeEv.flash');
    if (f > prev + 0.5) flashes++;
    prev = f;
  }
  assert.ok(flashes >= 1 && flashes <= 8, `спалахів: ${flashes}`);
  assert.equal(g.run('weatherNow()'), 'clear');
  assert.equal(g.run('settings.weather'), 'clear');
});

test('кава-брейк і натхнення: вільний агент заварює каву (пара) або ловить «еврику»', () => {
  const { g, step, bot } = setup();
  const e = g.run('startEvent("coffee")');
  assert.ok(e && e.bot, 'є вільний агент');
  const r = e.bot;
  assert.equal(r.tasks[1].event, 'brew');
  let aroma = false;
  for (let t = 0; t < 25 && !aroma; t += 0.25) { step(0.25); aroma = g.run('officeEv.aroma') > 0; }
  assert.ok(aroma, 'ароматна пара над кавомашиною');
  step(30);
  assert.equal(g.run('officeEv.cur'), null);
  const e2 = g.run('startEvent("eureka")');
  assert.equal(e2.bot.react.emote, 'bulb');
  assert.ok(e2.bot.bubble);
  step(5);
  assert.equal(g.run('officeEv.cur'), null);
  assert.ok(bot('CLAUDE'));
});

test('події: випадковий запуск кнопкою, автотаймер, без подій під час сценки «Звільнити»', () => {
  const { g, step, bot } = setup();
  const e = g.run('triggerRandomEvent()');
  assert.ok(g.run('EVENT_KINDS').includes(e.kind));
  g.run('officeEv.cur = null; officeEv.courier = null; officeEv.box = false');
  g.run('requestRaid(robots.find(o => o.key === "GEMINI"))'); step(0.1);
  assert.ok(g.run('raid'));
  assert.equal(g.run('triggerRandomEvent()'), null, 'сценка ТЦК — без подій');
  assert.equal(g.run('startEvent("blackout")'), null);
  g.run('raid = null; raidQueue.length = 0'); bot('GEMINI').busy = false;
  // автотаймер
  g.run('officeEv.next = 0.1');
  step(0.2);
  assert.ok(g.run('officeEv.cur'), 'автоматична подія');
  assert.ok(g.run('officeEv.next') >= g.run('EVENT_GAP[0]'));
  assert.equal(g.run('startEvent("nonsense")'), null);
});

// ------------------------------------------------------------------- звук --
function fakeStorage(init) {
  const m = new Map(init ? [[SoundLib.KEY, init]] : []);
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}
function fakeAC(log) {
  const param = () => new Proxy({}, { get: (t, k) => (k === 'value' ? t.v || 0 : (k in t ? t[k] : (...a) => log.push(k))), set: (t, k, v) => { t[k === 'value' ? 'v' : k] = v; return true; } });
  const node = () => ({ connect() {}, start() { log.push('start'); }, stop() {}, frequency: param(), detune: param(), gain: param(), Q: param(), type: '', loop: false, buffer: null });
  return class {
    constructor() { this.currentTime = 0; this.sampleRate = 8000; this.state = 'running'; this.destination = {}; log.push('ctx'); }
    createOscillator() { return node(); } createGain() { return node(); } createBiquadFilter() { return node(); }
    createBufferSource() { return node(); }
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
    resume() {}
  };
}

test('звук: налаштування — нормалізація, збереження в localStorage', () => {
  assert.deepEqual(SoundLib.normalizeSettings(null), { enabled: true, volume: 0.6, ambient: true });
  assert.deepEqual(SoundLib.normalizeSettings({ enabled: false, volume: 7, ambient: 'так' }), { enabled: false, volume: 1, ambient: true });
  assert.equal(SoundLib.normalizeSettings({ volume: -1 }).volume, 0);
  assert.equal(SoundLib.normalizeSettings({ volume: 'abc' }).volume, 0.6);
  assert.equal(SoundLib.loadSettings(fakeStorage('{зламано')).volume, 0.6);
  const st = fakeStorage(JSON.stringify({ enabled: false, volume: 0.25, ambient: false }));
  const s = SoundLib.createSound({ storage: st, getAC: () => null });
  assert.deepEqual(s.settings, { enabled: false, volume: 0.25, ambient: false });
  s.setEnabled(true); s.setVolume(0.8); s.setAmbient(true);
  assert.deepEqual(JSON.parse(st.m.get(SoundLib.KEY)), { enabled: true, volume: 0.8, ambient: true });
  const s2 = SoundLib.createSound({ storage: st, getAC: () => null });
  assert.equal(s2.settings.volume, 0.8, 'налаштування відновлюються після перезапуску');
  assert.equal(s2.play('chime'), false, 'без Web Audio — тихо й без помилок');
  assert.equal(s2.tick(1, { typing: 2, rain: 1 }), 0);
});

test('звук: синтез усіх звуків, «без звуку», ембієнт клавіш і дощу, контекст лише після жесту', () => {
  const log = [];
  const s = SoundLib.createSound({ storage: fakeStorage(), getAC: () => fakeAC(log) });
  assert.equal(s.play('chime'), false, 'до жесту користувача AudioContext не створюється');
  assert.ok(!log.includes('ctx'));
  assert.equal(s.unlock(), true);
  for (const n of ['chime', 'coffee', 'notify', 'ui', 'key', 'meow', 'thunder']) {
    const before = log.length;
    assert.equal(s.play(n), true, n);
    assert.ok(log.slice(before).includes('start'), `${n}: синтезовано`);
  }
  assert.equal(s.play('нема-такого'), false);
  // ембієнт: дощ і клавіші
  let clicks = 0;
  for (let i = 0; i < 60; i++) clicks += s.tick(0.05, { typing: 2, rain: 1 });
  assert.ok(s.rainOn, 'шум дощу');
  assert.ok(clicks > 0, 'клацання клавіш');
  s.tick(0.05, { typing: 0, rain: 0 });
  assert.equal(s.rainOn, false, 'дощ закінчився — шум згасає');
  s.setAmbient(false);
  assert.equal(s.tick(3, { typing: 3, rain: 2 }), 0, 'ембієнт вимкнено');
  assert.equal(s.rainOn, false);
  s.setAmbient(true);
  s.setEnabled(false);
  assert.equal(s.play('chime'), false, '«Без звуку»');
  assert.equal(s.tick(3, { typing: 3, rain: 2 }), 0);
  s.setEnabled(true); s.setVolume(0);
  assert.equal(s.play('ui'), false, 'гучність 0');
});

test('звук у грі: дзвіночок на завершення завдання, сповіщення події, кнопки панелі', () => {
  const { g, step } = setup();
  const log = [];
  g.ctx.AudioContext = fakeAC(log);
  assert.equal(g.run('Sound.unlock()'), true);
  const st = (w, state) => ({ agents: { CLAUDE: { working: w, state }, GEMINI: null, GPT: null } });
  g.ctx.applyStatus(st(true, 'WORKING'));
  assert.equal(g.ctx.applyStatus(st(false, 'IDLE')), 1, 'завдання завершено — дзвіночок');
  g.ctx.applyStatus(st(true, 'WORKING'));
  assert.equal(g.ctx.applyStatus(st(false, 'ERROR')), 0, 'помилка — без дзвіночка');
  const before = log.filter(x => x === 'start').length;
  g.run('startEvent("blackout")');
  assert.ok(log.filter(x => x === 'start').length > before, 'сповіщення про подію');
  // ембієнт клавіш, коли персонаж друкує за столом
  g.run('robots.find(o => o.key === "GPT").manual = "work"'); step(40);
  const b2 = log.filter(x => x === 'start').length;
  step(2);
  assert.ok(log.filter(x => x === 'start').length > b2, 'клацання клавіш');
  g.run('Sound.setEnabled(false)');
  assert.equal(g.run('meow()'), false);
});

test('index.html: sound.js перед game.js, блок «ЗВУК», кнопки «🎲 Подія» і «↻ Репліки»', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.indexOf('src="sound.js"') > 0 && html.indexOf('src="sound.js"') < html.indexOf('src="game.js"'));
  for (const id of ['sndToggle', 'sndVol', 'sndAmb', 'eventBtn', 'dlgBtn', 'officeNote']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /<div class="sec">Звук<\/div>/);
  assert.match(html, /↻ Репліки/);
});
