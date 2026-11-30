'use strict';
/* v2.7: ліва кімната в плануванні, скасування вибору, пресети стилю, 15 нових меблів (хом'як, вініл, пошта,
 * Kanban-дошка), камера в редакторі й стеження, корона MVP, втома, «няв», знімок, вивіска, версія. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGame } = require('./game_harness.js');
const LAY = require('../../editor.js');
const SoundLib = require('../../sound.js');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const json = v => JSON.stringify(v);
const step = (g, sec, dt = 0.05) => g.run(`for (let i = 0; i < ${Math.round(sec / dt)}; i++) update(${dt})`);
const NEW15 = ['hamster', 'vinyl', 'taskboard', 'mailbox', 'printer3d', 'retro_pc', 'beanbag', 'window_pano', 'hanging_plant',
  'trophy_shelf', 'pizza_boxes', 'lamp_vintage', 'rug_cat', 'espresso', 'string_lights'];

// ------------------------------------------------------------ ліва кімната --
test('ліва кімната: у сітці (GX0 < 0), меблі — предмети планування, прохід до залу відкритий і захищений', () => {
  assert.ok(LAY.GX0 < 0 && LAY.cellX(LAY.GX0) === 0 && LAY.cellToX(LAY.cellX(-100)) <= -100);
  const d = LAY.defaultLayout();
  assert.equal(LAY.validate(d).ok, true);
  const wing = d.items.filter(it => LAY.itemRect(it).x + LAY.itemRect(it).w <= 0);
  for (const t of ['rack', 'cabinet', 'archive_shelf', 'bookshelf']) assert.ok(wing.some(it => it.type === t), t);
  const v = LAY.validate(d);
  assert.ok(LAY.wingDoorOpen(v.grid, v.reach), 'прохід відкритий');
  // перемістити / видалити / замінити
  const rack = wing.find(it => it.type === 'rack');
  const moved = Object.assign({}, rack, { x: -152, y: 96 });
  assert.equal(LAY.canPlace(d, moved).ok, true, 'стійку можна пересунути');
  const del = Object.assign({}, d, { items: d.items.filter(it => it.id !== rack.id) });
  assert.equal(LAY.validate(del).ok, true, 'і видалити');
  // замурувати прохід не можна
  let cur = d, res = null;
  for (const y of [128, 136, 144, 152]) {   // стовпчик тумб упритул до проходу
    const it = { id: 'c' + y, type: 'cabinet', x: -16, y, rot: 0 };
    res = LAY.canPlace(cur, it);
    if (!res.ok) break;
    cur = Object.assign({}, cur, { items: cur.items.concat([it]) });
  }
  assert.equal(res.ok, false);
  assert.match(res.reason, /лівою кімнатою/);
  // свої підлога й стіни; формат 1 мігрує
  assert.equal(d.floor3, 'walnut');
  const old = JSON.parse(LAY.serialize(d)); old.v = 1; old.items = old.items.filter(it => it.x >= 0 && it.type !== 'mailbox');
  const p = LAY.parse(JSON.stringify(old));
  assert.ok(!p.error && p.layout.items.some(it => it.type === 'archive_shelf') && p.layout.items.some(it => it.type === 'mailbox'));
});

test('ліва кімната в грі: персонажі ходять туди, стиль підлоги / стін лівої кімнати, ПК-оверлей без помилок', () => {
  const g = loadGame();
  const p = g.run('findPath(240, 150, -100, 170)');
  assert.ok(p && p.length && Math.abs(p[p.length - 1].x + 100) < 1, 'шлях до лівої кімнати');
  g.run('edit.room = "wing"');
  assert.equal(g.run('editStyle("floor", "stone")'), true);
  assert.equal(g.run('layout.floor3'), 'stone');
  assert.equal(g.run('layout.floor'), 'parquet', 'зал не змінився');
  g.run('setEditor(true); edit.hover = { x: -80, y: 120 }; render(); setEditor(false)');
});

// ------------------------------------------------------- скасування вибору --
test('редактор: «🚫 Скасувати вибір» і Esc прибирають предмет із курсора, не вимикаючи редактор', () => {
  const g = loadGame();
  assert.ok(g.run('editStartPlace("pizza_boxes")'));
  const n = g.run('layout.items.length');
  assert.equal(g.run('editClearSelection()'), true);
  assert.equal(g.run('edit.place'), null);
  assert.equal(g.run('edit.on'), true, 'редактор лишається');
  assert.equal(g.run('layout.items.length'), n);
  // піднятий предмет повертається на місце
  const id = g.run('layout.items.find(i => i.type === "arcade").id');
  const r0 = g.run(`JSON.stringify(AIOfficeLayout.itemRect(layoutItem(${json(id)})))`);
  g.run(`editLift(layoutItem(${json(id)}), { x: 400, y: 150 }); editMove({ x: 300, y: 120 })`);
  g.run('editClearSelection()');
  assert.equal(g.run(`JSON.stringify(AIOfficeLayout.itemRect(layoutItem(${json(id)})))`), r0);
  assert.equal(g.run('edit.sel'), null);
  assert.match(read('index.html'), /id="edCancel"[^>]*>🚫 Скасувати вибір/);
  assert.match(read('game.js'), /k === 'Escape'[\s\S]{0,200}editClearSelection\(\)/);
});

// ----------------------------------------------------------------- пресети --
test('пресети: 3 стилі, валідне планування на будь-якому рівні, столи й прив\'язки лишаються, підтвердження', () => {
  assert.deepEqual(Object.keys(LAY.PRESETS), ['stardew', 'loft', 'classic']);
  const d = LAY.defaultLayout();
  for (const k of Object.keys(LAY.PRESETS)) for (const lvl of [1, 10]) {
    const r = LAY.applyPreset(k, d, lvl);
    assert.equal(LAY.validate(r.layout).ok, true, `${k} рів. ${lvl}`);
    assert.ok(r.added >= 5, `${k}: додано ${r.added}`);
    assert.ok(r.layout.items.every(it => LAY.typeLevel(it.type) <= lvl || d.items.some(o => o.id === it.id)));
    assert.deepEqual(r.layout.items.filter(LAY.isDesk).map(it => [it.id, it.agent]), d.items.filter(LAY.isDesk).map(it => [it.id, it.agent]));
  }
  assert.equal(LAY.applyPreset('loft', d, 10).layout.floor, 'loft');
  assert.equal(LAY.applyPreset('loft', d, 1).layout.floor, 'parquet', 'закритий рівнем стиль не застосовується');
  const g = loadGame();
  assert.equal(g.run('applyStylePreset("stardew")'), 'armed', 'перший клік — підтвердження');
  assert.equal(g.run('layout.wall'), 'paper');
  g.run('applyStylePreset("stardew")');
  assert.equal(g.run('layout.wall'), 'wood');
  assert.ok(g.run('layout.items.some(i => i.type === "hamster")'));
});

// ------------------------------------------------------------- нові меблі --
test('каталог v2.7: 15 нових предметів, кожен ставиться й малюється без помилок', () => {
  for (const k of NEW15) assert.ok(LAY.TYPES[k] && LAY.CATALOG_ORDER.includes(k), k);
  const g = loadGame();
  g.run('Prog.add(13000)');
  for (const k of NEW15) {
    let id = g.run(`layout.items.some(i => i.type === ${json(k)}) ? 'x' : null`);
    if (!id) {
      id = g.run(`(() => { const t = AIOfficeLayout.TYPES[${json(k)}];
        const ys = t.wall ? [4, 8, 12, 16, 20, 24, 30, 38] : [64, 72, 80, 96, 120, 160, 184];
        for (const y of ys) for (let x = -160; x < 470; x += 4) { const it = { id: AIOfficeLayout.nextId(layout, ${json(k)}), type: ${json(k)}, x, y, rot: 0 };
          if (AIOfficeLayout.canPlace(layout, it).ok) { commitItem(it); return it.id; } } return null; })()`);
    }
    assert.ok(id, 'не вдалося поставити ' + k);
  }
  for (const tod of ['day', 'night']) g.run(`settings.tod = "${tod}"; ambHour = null; update(0.05); render()`);
});

test('хом\'як: спить, коли всі IDLE; біжить швидше, коли працює більше ШІ', () => {
  const g = loadGame();
  g.run('for (const r of robots) r.manual = "rest"; updateHamster(0.1)');
  assert.equal(g.run('hamster.asleep'), true);
  assert.equal(g.run('hamster.speed'), 0);
  g.run('robots[0].manual = "work"; updateHamster(0.1)');
  const s1 = g.run('hamster.speed');
  g.run('robots[1].manual = "work"; robots[2].manual = "work"; updateHamster(0.1)');
  const s3 = g.run('hamster.speed');
  assert.ok(s1 > 0 && s3 > s1, `${s1} < ${s3}`);
  assert.equal(g.run('hamster.asleep'), false);
  const ph = g.run('hamster.phase'); g.run('updateHamster(0.5)');
  assert.ok(g.run('hamster.phase') > ph, 'колесо крутиться');
});

test('поштова скринька: лист приходить (прапорець), відкривається кліком — +XP, жарт або сувенір', () => {
  const g = loadGame();
  assert.ok(g.run('!!mailboxItem()'), 'скринька біля входу в стандартному плануванні');
  assert.equal(g.run('openMail()'), null, 'порожня');
  g.run('mail.nextT = 0.01'); step(g, 0.1);
  assert.ok(g.run('!!mail.pending'), 'лист прийшов');
  const xp0 = g.run('Prog.xp');
  g.run('mail.pending = null; deliverMail("xp")');
  const m = g.run('openMail()');
  assert.ok(m.xp >= 10 && g.run('Prog.xp') === xp0 + m.xp);
  assert.equal(g.run('mail.pending'), null);
  g.run('deliverMail("souvenir")');
  const s = g.run('openMail()');
  assert.ok(s.souvenir && g.run('mail.souvenirs.length') === 1);
  assert.ok(JSON.parse(g.store['ai-office-mail']).souvenirs.length === 1, 'колекція зберігається');
  g.run('deliverMail("joke")'); assert.equal(g.run('openMail().kind'), 'joke');
  // клік по скриньці
  g.run('deliverMail("joke")');
  const mb = g.run('JSON.stringify(mailboxItem())'), it = JSON.parse(mb);
  assert.equal(g.run(`interactAt(${it.x + 4}, ${it.y})`), 'mailbox');
  assert.equal(g.run('mail.pending'), null);
});

test('Kanban-дошка: задачі на день, «Виконано» — конфеті й радість ШІ, новий день прибирає виконані', () => {
  const g = loadGame();
  const a = g.run('todoAdd("  Написати тести \\u0007  ")');
  assert.equal(a.text, 'Написати тести');
  assert.equal(g.run('todoAdd("")'), null);
  g.run('todoAdd("Рев\'ю PR")');
  g.run('particles = []; for (const r of robots) r.react = null');
  assert.equal(g.run(`todoToggle(${json(a.id)})`), true);
  assert.ok(g.run('particles.filter(p => p.k === "confetti").length') > 20, 'конфеті');
  assert.ok(g.run('robots.some(r => r.react && r.react.emote === "smile")'), 'ШІ радіють');
  assert.equal(g.run('todo.doneToday'), 1);
  const saved = JSON.parse(g.store['ai-office-todo']);
  assert.equal(saved.items.length, 2);
  const next = JSON.parse(g.run(`JSON.stringify(normalizeTodo(${json(saved)}, "2099-01-01"))`));
  assert.deepEqual(next.items.map(i => i.text), ['Рев\'ю PR'], 'новий день: лишаються невиконані');
  assert.equal(next.doneToday, 0);
  assert.equal(g.run('normalizeTodo({ items: [{ text: "<b>x</b>" }] }).items[0].text'), '<b>x</b>');   // текст, екранується при виводі
  // клік по дошці відкриває список
  g.run('Prog.add(13000)');
  g.run('commitItem({ id: "tb1", type: "taskboard", x: 82, y: 8, rot: 0, ...{} })');
  if (g.run('!!layoutItem("tb1")')) assert.equal(g.run('interactAt(95, 18)'), 'taskboard');
  assert.ok(read('game.js').includes('esc(i.text)'), 'текст задач екранується');
});

test('вініл: клік перемикає 3 мелодії й вимикає; Web Audio, без аудіофайлів', () => {
  const log = [];
  const AC = class { constructor() { this.currentTime = 0; this.sampleRate = 8000; this.state = 'running'; this.destination = {}; }
    createOscillator() { return this.n(); } createGain() { return this.n(); } createBiquadFilter() { return this.n(); } createBufferSource() { return this.n(); }
    createBuffer(c, len) { return { getChannelData: () => new Float32Array(len) }; } resume() {}
    n() { const p = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} });
      return { connect() {}, start() { log.push('start'); }, stop() {}, frequency: p(), detune: p(), gain: p(), Q: p() }; } };
  const store = {};
  const S = SoundLib.createSound({ storage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } }, getAC: () => AC });
  assert.deepEqual(S.tracks.length, 3);
  assert.equal(S.musicNext({ gesture: true }), 0);
  assert.ok(S.musicNotes > 0, 'ноти заплановано');
  assert.equal(S.musicNext(), 1); assert.equal(S.musicNext(), 2); assert.equal(S.musicNext(), -1);
  assert.equal(S.musicTrack, -1);
  assert.equal(S.musicNext(), 0); S.setEnabled(false); assert.equal(S.musicTrack, -1, 'вимкнений звук зупиняє музику');
  assert.ok(S.play('meow') === false);
  S.setEnabled(true); assert.equal(S.play('meow', { gesture: true }), true);
  const src = read('sound.js');
  for (const s of ["'sawtooth'", "'triangle'", '800', '1800', '420', '620', '320', 'lfo']) assert.ok(src.includes(s), 'няв: ' + s);
});

// -------------------------------------------------------- камера й деталі --
test('камера: подвійний клік — стеження за персонажем, ручний рух відкріплює; A/D у редакторі', () => {
  const g = loadGame();
  assert.equal(g.run('camFollow(robots[1])'), 'follow');
  g.run('robots[1].x = -120'); step(g, 3);
  const x = g.run('cam.x');
  assert.ok(Math.abs(x + 120 - g.run('freeViewW()') / 2) < 30 || x === g.run('camClamp(-1e9)'), 'камера поїхала за персонажем');
  g.run('panCamera(20)');
  assert.equal(g.run('cam.mode'), 'user');
  g.run('camFollow(robots[0]); camUnfollow()');
  assert.equal(g.run('cam.mode'), 'user');
  g.run('setEditor(true); camKeys.set("d", 1)'); const c0 = g.run('cam.x'); step(g, 0.5); g.run('camKeys.clear()');
  assert.ok(g.run('cam.x') > c0 || g.run('cam.x') === g.run('camClamp(1e9)'));
  const src = read('game.js');
  assert.match(src, /e\.button === 1 \|\| e\.button === 2 \|\| \(e\.button === 0 && edit\.on && spaceHeld\)/, 'ПКМ / СКМ / Пробіл+ЛКМ');
  assert.match(src, /addEventListener\('dblclick'/);
});

test('корона MVP дня, втома після 30 хв роботи й бажання кави', () => {
  const g = loadGame();
  const stats = { periods: { today: { office: { most_active_agent: 'GEMINI' }, agents: { GEMINI: { work_seconds: 100 } } } } };
  assert.equal(g.run(`updateMVP(${json(stats)})`), 'GEMINI');
  assert.equal(g.run(`updateMVP(${json({ periods: { today: { office: { most_active_agent: 'GPT' }, agents: { GPT: { work_seconds: 0 } } } } })})`), null);
  g.run(`updateMVP(${json(stats)}); render()`);
  const r = 'robots[0]';
  g.run(`${r}.manual = "work"; ${r}.atDesk = true; ${r}.workT = 30 * 60 + 1; ${r}.yawnT = 0`);
  g.run(`updateFatigue(${r}, 0.05)`);
  assert.equal(g.run(`${r}.react.emote`), 'yawn');
  assert.equal(g.run(`${r}.wantCoffee`), true);
  g.run(`${r}.manual = "rest"; ${r}.atDesk = false; ${r}.tasks = []; planIdle(${r})`);
  assert.ok(g.run(`${r}.tasks.some(t => t.spot && t.spot.k === "coffee")`), 'іде по каву');
  assert.equal(g.run(`${r}.workT`), 0);
});

test('знімок, вивіска «AI OFFICE», «Скинути сесію», узгоджена версія', () => {
  const g = loadGame();
  assert.match(g.run('snapshotOffice()'), /^ai-office_.*\.png$/);
  assert.equal(g.run('drawSignText()'), 'AI OFFICE');
  assert.ok(!/i === 4/.test(read('game.js').slice(read('game.js').indexOf('function drawSignText'), read('game.js').indexOf('function drawSignText') + 1200)),
    'немає «вигорілої» літери');
  g.run('resetSession(robots[0])');
  assert.equal(g.run('robots[0].resetArm > 0'), true, 'перший клік — лише підтвердження');
  const html = read('index.html');
  for (const id of ['snapBtn', 'todoBtn', 'todoModal', 'todoList', 'todoAdd', 'todoText', 'edCancel', 'edPresets']) assert.equal(html.split(`id="${id}"`).length, 2, id);
  assert.ok(html.includes('data-room="wing"') && html.includes('data-v="walnut"'));
  // v3.0: версія зростає — тут перевіряється узгодженість (конкретне число — у тесті поточної версії)
  const ver = read('game.js').match(/const VERSION = '([\d.]+)'/)[1];
  assert.ok(html.includes('AI OFFICE v' + ver));
  assert.ok(read('tracker.py').includes(`__version__ = "${ver}"`));
  assert.equal(JSON.parse(read('integrations/browser-extension/manifest.json')).version, ver);
  assert.ok(read('CHANGELOG.md').includes('## 2.7'), 'історія v2.7 збережена');
});
