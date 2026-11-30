'use strict';
/* v2.3: детектор «дописування» відповіді, зовнішність персонажів, анімації станів, кліки по коту й персонажах. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadGame } = require('./game_harness.js');

const ROOT = path.join(__dirname, '..', '..');
const adapters = require(path.join(ROOT, 'integrations/browser-extension/adapters.js'));
const { createDebouncer } = require(path.join(ROOT, 'integrations/browser-extension/content.js'));

// ---------------------------------------------------------------- розширення --
test('стрімінг: серія змін DOM відповіді = генерація, тиша ≥ порогу = кінець', () => {
  const w = adapters.createStreamWatch(700, 800, 3);
  assert.equal(w.active(0), false);
  for (let t = 0; t <= 1200; t += 150) w.mutate(t);
  assert.equal(w.active(1300), true, 'дописування триває');
  assert.equal(w.active(1900), true, 'коротка пауза < 700 мс — ще генерує');
  assert.equal(w.active(1901), false, 'тиша — серія завершилася');
});

test('стрімінг: коротке перемальовування історії не вважається генерацією', () => {
  const w = adapters.createStreamWatch(700, 800, 3);
  w.mutate(0); w.mutate(40); w.mutate(90);           // рендер чату за 90 мс
  assert.equal(w.active(100), false);
  w.reset();
  w.mutate(5000); w.mutate(5900);                    // лише 2 пачки
  assert.equal(w.active(5950), false);
});

test('стрімінг + дебаунс: кінець генерації ~2.5 с після останньої зміни', () => {
  const w = adapters.createStreamWatch(), deb = createDebouncer(300, 1800);
  const gpt = adapters.forHost('chatgpt.com');
  const doc = { querySelector: () => null, querySelectorAll: () => [] };   // кнопки «Стоп» немає
  let start = null, end = null;
  for (let t = 0; t <= 10000; t += 50) {
    if (t <= 4000 && t % 100 === 0) w.mutate(t);     // відповідь «друкується» 4 с
    const r = adapters.detect(gpt, doc, { stream: w, now: t, selector: 'x' });
    const ch = deb.feed(r.busy, t);
    if (ch === 'start') { start = t; assert.match(r.rule, /^stream:/); }
    if (ch === 'end') end = t;
  }
  assert.ok(start !== null && start < 1500, `старт ${start}`);
  assert.ok(end - 4000 >= 2400 && end - 4000 <= 2700, `кінець через ${end - 4000} мс`);
});

test('адаптери: контейнер останньої відповіді для ChatGPT / Claude / Gemini', () => {
  for (const host of ['chatgpt.com', 'claude.ai', 'gemini.google.com']) {
    const a = adapters.forHost(host);
    assert.ok(Array.isArray(a.responses) && a.responses.length, host);
    const sel = a.responses[0], els = [{ id: 1 }, { id: 2 }];
    const doc = { querySelectorAll: s => (s === sel ? els : []) };
    assert.deepEqual(adapters.lastResponse(a, doc), { el: els[1], selector: sel });
  }
  assert.equal(adapters.lastResponse(adapters.forHost('claude.ai'), { querySelectorAll: () => [] }), null);
  // кнопка «Стоп» і далі має пріоритет і працює без стрімінгу
  const gpt = adapters.forHost('chatgpt.com');
  const doc = { querySelector: s => (s === 'button[data-testid="stop-button"]' ? {} : null), querySelectorAll: () => [] };
  assert.equal(adapters.detect(gpt, doc).busy, true);
});

// ------------------------------------------------------------------- гра --
function setup() {
  const g = loadGame();
  const step = (sec, dt = 0.05) => { for (let t = 0; t < sec; t += dt) g.run(`update(${dt})`); };
  const bot = k => g.run(`robots.find(o => o.key === "${k}")`);
  return { g, step, bot };
}

test('зовнішність: фірмові образи пресетів і унікальні кастомні агенти', () => {
  const { g } = setup();
  const c = g.run('lookFor("CLAUDE")'), ge = g.run('lookFor("GEMINI")'), p = g.run('lookFor("GPT")');
  assert.equal(c.outfit, 'sweater'); assert.equal(c.acc, 'glasses'); assert.ok(c.phones);
  assert.equal(ge.acc, 'star'); assert.equal(ge.outfit, 'scarf');
  assert.equal(p.outfit, 'overalls'); assert.equal(p.acc, 'goggles');
  // детермінованість і різноманіття
  assert.deepEqual(g.run('lookFor("NOVA", "#e05a8a")'), g.run('lookFor("nova", "#e05a8a")'));
  const names = ['NOVA', 'MISTRAL', 'LLAMA', 'QWEN', 'DEEPSEEK', 'GROK', 'PHI', 'COPILOT'];
  const sig = new Set(names.map(n => { const l = g.run(`lookFor("${n}", "#30b8c8")`); return [l.style, l.hair, l.acc, l.skin].join('|'); }));
  assert.equal(sig.size, names.length, 'кожен агент виглядає по-своєму');
  const l = g.run('lookFor("NOVA", "#e05a8a")');
  assert.equal(l.top, '#e05a8a', 'одяг — у кольорі агента');
  assert.ok(g.run('HAIR_STYLES').includes(l.style));
});

test('анімації: стан ШІ → друк / роздуми / паніка; сон і потягування', () => {
  const { g, step, bot } = setup();
  const r = bot('CLAUDE');
  r.manual = 'work'; step(40);
  assert.equal(r.atDesk, true);
  for (const [st, anim] of [['WORKING', 'type'], ['TOOL_USE', 'tool'], ['THINKING', 'think'], ['WAITING', 'wait']]) {
    r.ai = { state: st };
    assert.equal(g.run('animOf(robots.find(o => o.key === "CLAUDE"))'), anim, st);
  }
  // після роботи — потягнутися біля столу
  r.manual = 'rest'; r.ai = { state: 'IDLE' }; step(0.1);
  assert.equal(r.pose, 'stretch');
  assert.equal(g.run('animOf(robots.find(o => o.key === "CLAUDE"))'), 'stretch');
  r.ai = { state: 'ERROR' };
  assert.equal(g.run('animOf(robots.find(o => o.key === "CLAUDE"))'), 'panic');
  // довгий IDLE → дрімота на дивані з zZz
  r.ai = null; r.idleT = 0; step(1);
  assert.ok(r.idleT > 0.5);
  r.manual = 'work'; step(0.1);
  assert.equal(r.idleT, 0, 'робота скидає лічильник відпочинку');
  r.manual = 'rest';
  const tasks = g.run('planNap(robots.find(o => o.key === "CLAUDE"))');
  assert.ok(tasks, 'є вільне місце на дивані');
  assert.equal(tasks[1].pose, 'sleep');
  assert.equal(tasks[1].spot.occ, r);
  r.clearTasks(); r.tasks = tasks; step(60);
  assert.ok(r.pose === 'sleep' || r.tasks[0] !== tasks[1], 'дійшов і заснув або вже прокинувся');
});

test('кава біля кавомашини: заварити, потім пити з чашкою', () => {
  const { g, step, bot } = setup();
  const r = bot('GPT');
  r.manual = 'rest';
  const coffee = g.run('ACTIVITIES.find(a => a.spots === "coffee")');
  const tasks = g.run('planActivity(robots.find(o => o.key === "GPT"), ACTIVITIES.find(a => a.spots === "coffee"))');
  assert.ok(coffee && tasks);
  const drink = tasks[tasks.length - 1];
  assert.equal(drink.pose, 'drink'); assert.equal(drink.cup, 'mug'); assert.equal(drink.dir, 'down');
  assert.equal(tasks[1].dir, 'up', 'спершу обличчям до машини');
  r.clearTasks(); r.tasks = tasks; step(30);
  assert.ok(r.pose === 'drink' || !r.tasks.includes(drink), 'п\'є каву або вже допив');
  // за 30 с персонаж може вже допити й піти до кулера (паперовий стаканчик) — перевіряємо саме каву
  if (r.pose === 'drink' && r.tasks[0] === drink) assert.equal(r.cup, 'mug');
});

test('клік по персонажу: реакція не збиває завдання й маршрут', () => {
  const { g, step, bot } = setup();
  const r = bot('GEMINI');
  r.manual = 'rest'; step(3);
  const tasks = r.tasks, len = tasks.length, first = tasks[0], path = r.path.slice();
  const x = r.x, y = r.y;
  const re = g.run('pokeRobot(robots.find(o => o.key === "GEMINI"))');
  assert.ok(['wave', 'jump', 'emote'].includes(re.kind));
  assert.ok(['heart', 'smile', 'bulb'].includes(re.emote));
  assert.equal(r.tasks, tasks); assert.equal(r.tasks.length, len); assert.equal(r.tasks[0], first);
  assert.deepEqual(r.path, path); assert.equal(r.x, x); assert.equal(r.y, y);
  step(3);
  assert.equal(r.react, null, 'реакція згасає сама');

  // за роботою — крапля поту (або лампочка в роздумах), стіл не залишає
  r.manual = 'work'; step(40);
  assert.equal(r.atDesk, true);
  r.ai = { state: 'WORKING' };
  assert.equal(g.run('pokeRobot(robots.find(o => o.key === "GEMINI"))').emote, 'sweat');
  r.ai = { state: 'THINKING' };
  assert.equal(g.run('pokeRobot(robots.find(o => o.key === "GEMINI"))').emote, 'bulb');
  step(2);
  assert.equal(r.atDesk, true); assert.equal(r.pose, 'sit'); assert.equal(r.mode(), 'WORKING');
  // сценка «Звільнити» — персонаж не реагує
  r.busy = true;
  assert.equal(g.run('pokeRobot(robots.find(o => o.key === "GEMINI"))'), null);
});

test('клік по коту: зупинка, мурчання, сердечко, «няв» через Web Audio', () => {
  const { g, step } = setup();
  const calls = [];
  const param = () => new Proxy({}, { get: (t, k) => (k === 'value' ? 0 : (...a) => calls.push(k)) });
  const node = () => ({ connect() {}, start() { calls.push('start'); }, stop() {}, frequency: param(), detune: param(), gain: param(), Q: param(), type: '' });
  g.ctx.AudioContext = class { constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    createOscillator() { return node(); } createGain() { return node(); } createBiquadFilter() { return node(); } };
  // персонажі блукають випадково — відводимо їх, щоб жоден не опинився під курсором замість кота
  g.run('for (const r of robots) { r.x = 20; r.y = 236; r.path = []; }');
  g.run('cat.x = 300; cat.y = 150; catGo(100, 150, { state: "sit", t: 3 })');
  assert.equal(g.run('cat.state'), 'walk');
  assert.equal(g.run('interactAt(300, 146)'), 'cat');
  assert.equal(g.run('cat.state'), 'purr');
  assert.equal(g.run('cat.path.length'), 0, 'кіт зупинився');
  assert.ok(g.run('cat.bubble'));
  assert.ok(g.run('cat.pet'), 'злітає сердечко');
  assert.ok(g.run('catHop()') >= 0);
  assert.ok(calls.filter(c => c === 'start').length >= 1, 'звук синтезовано');
  assert.ok(calls.includes('exponentialRampToValueAtTime'), 'огинаюча «м-я-у»');
  step(0.2);
  assert.ok(g.run('catHop()') > 0, 'підстрибує');
  step(2);
  assert.equal(g.run('cat.pet'), null);
  // без Web Audio (старий браузер) — без помилок
  g.ctx.AudioContext = undefined; g.run('audioCtx = null');
  assert.equal(g.run('meow()'), false);
});

test('влучання курсора: персонажі й кіт, передній план, порожнє місце', () => {
  const { g, bot } = setup();
  const r = bot('GPT');
  g.run('for (const o of robots) { o.x = -100; o.y = -100; } cat.x = -200; cat.y = -200');
  r.x = 200; r.y = 150; r.pose = 'stand';
  assert.equal(g.run('hitTest(200, 140)').r, r);
  assert.equal(g.run('hitTest(200, 120)'), null, 'над головою — порожньо');
  g.run('cat.x = 204; cat.y = 156');                // кіт попереду (нижче на екрані)
  assert.equal(g.run('hitTest(203, 150)').kind, 'cat');
  assert.equal(g.run('interactAt(10, 10)'), null);
  r.hidden = true;
  assert.equal(g.run('hitTest(200, 140)'), null);
  // перетворення координат екрана у світ і назад
  const p = g.run('toWorld(sx(120) / (window.devicePixelRatio || 1), sy(80) / (window.devicePixelRatio || 1))');
  assert.ok(Math.abs(p.x - 120) < 1e-6 && Math.abs(p.y - 80) < 1e-6);
});
