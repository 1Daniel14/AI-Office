'use strict';
/* v2.5: вкладки панелі, модель планування (editor.js), збереження / імпорт / скидання,
 * прохідність маршрутів після перестановки меблів, освітлення за часом доби. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGame } = require('./game_harness.js');
const LAY = require('../../editor.js');

const ROOT = path.join(__dirname, '..', '..');
const step = (g, sec, dt = 0.05) => g.run(`for (let i = 0; i < ${Math.round(sec / dt)}; i++) update(${dt})`);
const json = v => JSON.stringify(v);
const plain = v => JSON.parse(JSON.stringify(v));   // об'єкти з VM — в об'єкти тестового контексту

// ---------- вкладки ----------
test('index.html: 3 вкладки на CSS-класах, усі id / data-атрибути v2.4 збережено, editor.js перед game.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const t of ['office', 'design', 'world']) {
    assert.ok(html.includes(`data-tab="${t}"`), 'tab ' + t);
    assert.ok(html.includes(`data-pane="${t}"`), 'pane ' + t);
  }
  assert.match(html, /👥 Офіс/); assert.match(html, /🏗️ Дизайн/); assert.match(html, /⚙️ Світ і Звук/);
  const v24ids = ['screen', 'mini', 'panel', 'conn', 'winbtns', 'wMin', 'wClose', 'collapse', 'agents', 'newName', 'newColor',
    'addAgent', 'statsBtn', 'eventBtn', 'dlgBtn', 'officeNote', 'integ', 'season', 'weather', 'tod', 'sndToggle', 'sndAmb',
    'sndVol', 'sndVolV', 'statsModal', 'statsTitle', 'statsClose', 'statsPeriod', 'statsOffice', 'statsAgents', 'statsNote',
    'statsJson', 'statsCsv'];
  for (const id of v24ids) assert.equal(html.split(`id="${id}"`).length, 2, 'id ' + id);
  for (const v of ['summer', 'autumn', 'winter', 'clear', 'snow', 'rain', 'auto', 'day', 'evening', 'night']) assert.ok(html.includes(`data-v="${v}"`), v);
  for (const p of ['today', 'week', 'all_time']) assert.ok(html.includes(`data-p="${p}"`), p);
  for (const id of ['edToggle', 'edCatalog', 'edRotate', 'edDelete', 'edFloor', 'edWall', 'edReset', 'edExport', 'edImport', 'helpBtn', 'helpBox', 'statsTip'])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /<div class="hint hidden" id="helpBox">/, 'довідка схована під «? Підказка»');
  assert.match(html, /\.tab-pane \{ display: none; \} \.tab-pane\.active \{ display: block; \}/);
  const i = s => html.indexOf(`src="${s}"`);
  assert.ok(i('sound.js') > 0 && i('sound.js') < i('editor.js') && i('editor.js') < i('game.js'));
});

test('вкладки: перемикання, збереження в налаштуваннях, невідома вкладка → «Офіс», вихід із «Дизайну» вимикає редактор', () => {
  const g = loadGame();
  assert.equal(g.run('setTab("design")'), 'design');
  assert.equal(JSON.parse(g.store['ai-office']).tab, 'design');
  g.run('setEditor(true)');
  assert.equal(g.run('edit.on'), true);
  assert.equal(g.run('setTab("world")'), 'world');
  assert.equal(g.run('edit.on'), false, 'редактор вимкнено');
  assert.equal(g.run('setTab("bogus")'), 'office');
  // вкладка пам'ятається (налаштування ai-office)
  g.run('setTab("world")');
  assert.equal(JSON.parse(g.store['ai-office']).tab, 'world');
});

test('картка агента: один український бейдж стану (без IDLE / «ШІ:»), ручний режим і трекер офлайн', () => {
  const g = loadGame();
  const NOW = 1_700_000_000;
  const badge = () => g.run('(() => { const r = robots[0]; return agentBadge(r, aiView(r, ' + NOW + '), raidCountdown(r)); })()');
  assert.equal(badge().label, 'Відпочиває');               // трекер офлайн → ігровий стан
  g.run(`applyStatus({ server_time: ${NOW}, agents: { CLAUDE: { working: true, state: 'TOOL_USE', confidence: 'exact', source: 'claude-hooks', task_started: ${NOW - 5}, active_sessions: 1, sessions: 1 } } }, ${NOW})`);
  assert.deepEqual([badge().label, badge().cls], ['Інструменти', 'tool']);
  g.run(`applyStatus({ server_time: ${NOW}, agents: { CLAUDE: { working: true, state: 'THINKING', confidence: 'exact', source: 'claude-hooks', task_started: ${NOW - 5} } } }, ${NOW})`);
  assert.equal(badge().label, 'Думає');
  g.run('robots[0].manual = "rest"');
  assert.equal(badge().label, 'Відпочиває');
  assert.equal(badge().title, 'Ручний режим');
  g.run('robots[0].manual = "auto"; requestRaid(robots[0])');
  assert.equal(badge().label, 'На перевірці');
  const src = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
  assert.ok(!src.includes("st.textContent = 'IDLE'") && !src.includes("'ШІ: ' + v.label"), 'дубль статусів прибрано');
});

test('гістограма статистики: підказка для кожної години, ієрархія «значення над підписом»', () => {
  const g = loadGame();
  assert.equal(g.run('hourTip(14, 3725, true)'), '14:00–15:00 · 01:02:05 · пік');
  assert.equal(g.run('hourTip(23, 0, false)'), '23:00–00:00 · без активності');
  const cell = g.run('statCell("⏱", "Час", "00:01:00")');
  assert.ok(cell.indexOf('<b>') < cell.indexOf('<span>'), 'велике значення зверху');
});

// ---------- модель планування ----------
test('editor.js: стандартне планування коректне й відтворює офіс v2.4 (місця активностей, столи, вікна)', () => {
  const d = LAY.defaultLayout(), v = LAY.validate(d);
  assert.equal(v.ok, true, json(v.errors));
  assert.equal(d.items.filter(i => i.type === 'desk').length, 6);
  const spots = LAY.usableSpots(d, v.grid, v.reach), at = k => spots.filter(s => s.k === k).map(s => [s.x, s.y, s.dir]);
  assert.deepEqual(at('coffee'), [[386, 82, 'up']]);
  assert.deepEqual(at('couch'), [[400, 196, 'down'], [424, 196, 'down']]);
  assert.deepEqual(at('donut'), [[384, 146, 'right'], [441, 146, 'left']]);
  assert.deepEqual(at('cooler'), [[448, 132, 'right']]);
  assert.deepEqual(at('window'), [[50, 68, 'up'], [138, 68, 'up']], 'третє вікно за шафою — без місця, як у v2.4');
  assert.deepEqual(d.items.filter(i => i.type === 'desk').map(i => LAY.seatOf(i)).slice(0, 3), [{ x: 56, y: 117 }, { x: 148, y: 117 }, { x: 240, y: 117 }]);
});

test('editor.js: експорт / імпорт JSON без втрат, нормалізація, відхилення пошкоджених файлів', () => {
  const d = LAY.defaultLayout();
  d.floor = 'stone'; d.wall = 'brick';
  const back = LAY.parse(LAY.serialize(d));
  assert.equal(back.error, undefined);
  assert.deepEqual(back.layout, d);
  assert.match(LAY.parse('{ broken').error, /JSON/);
  assert.match(LAY.parse('[]').error, /об'єкт/);
  assert.match(LAY.parse(json({ items: [{ type: 'ufo', x: 1, y: 1 }] })).error, /невідомий/);
  assert.match(LAY.parse(json({ items: [{ type: 'desk', x: 'a', y: 1 }] })).error, /координати/);
  // накладання меблів і об'єкт за межами кімнати
  const over = LAY.defaultLayout(); over.items.push({ id: 'x1', type: 'plant', x: 30, y: 84, rot: 0, v: 0 });
  assert.match(LAY.parse(json(over)).error, /накладається/);
  const out = LAY.defaultLayout(); out.items.push({ id: 'x2', type: 'aquarium', x: 200, y: 260, rot: 0 });
  assert.match(LAY.parse(json(out)).error, /за межами/);
  // невідомі стилі → типові, недозволений поворот → 0, дубль прив'язки агента прибрано
  const n = LAY.normalize({ floor: 'lava', wall: 'x', items: [{ type: 'fridge', x: 444, y: 40, rot: 2 },
    { type: 'desk', x: 28, y: 82, agent: 'claude' }, { type: 'desk', x: 120, y: 82, agent: 'CLAUDE' }] }).layout;
  assert.deepEqual([n.floor, n.wall, n.items[0].rot, n.items[1].agent, n.items[2].agent], ['parquet', 'paper', 0, 'CLAUDE', undefined]);
});

test('editor.js: перевірка проходу — не можна закрити крісло, двері чи кавомашину', () => {
  const d = LAY.defaultLayout();
  // диван прямо на місці крісла першого столу
  let c = LAY.canPlace(d, { id: 'n1', type: 'couch', x: 24, y: 112, rot: 0 });
  assert.equal(c.ok, false); assert.match(c.reason, /крісла|накладається/);
  // шафа у дверях
  c = LAY.canPlace(d, { id: 'n2', type: 'bookshelf', x: 224, y: 192, rot: 0 });
  assert.equal(c.ok, false); assert.match(c.reason, /двері/);
  // шафа впритул перед кухонною стійкою — до кави не підійти
  c = LAY.canPlace(d, { id: 'n3', type: 'bookshelf', x: 372, y: 76, rot: 0 });
  assert.equal(c.ok, false); assert.match(c.reason, /підходу|накладається/);
  // вільне місце — можна
  assert.equal(LAY.canPlace(d, { id: 'n4', type: 'aquarium', x: 296, y: 120, rot: 0 }).ok, true);
  // настінний декор — лише на стіні й не на вивісці
  assert.equal(LAY.canPlace(d, { id: 'n5', type: 'painting', x: 200, y: 36, rot: 0, v: 0 }).ok, true);
  assert.match(LAY.canPlace(d, { id: 'n6', type: 'painting', x: 200, y: 10, rot: 0, v: 0 }).reason, /вивіска/);
  assert.match(LAY.canPlace(d, { id: 'n7', type: 'poster', x: 200, y: 120, rot: 0, v: 0 }).reason, /стіні/);
});

// ---------- редактор у грі: збереження, маршрути ----------
test('редактор: перестановка зберігається в localStorage і відновлюється після перезапуску; «Скинути» повертає стандарт', () => {
  const g = loadGame();
  const plantId = g.run('layout.items.find(i => i.type === "plant").id');
  g.run(`commitItem(Object.assign({}, layoutItem(${json(plantId)}), { x: 160, y: 176 }))`);
  g.run('editStyle("floor", "carpet"); editStyle("wall", "wood")');
  const saved = JSON.parse(g.store['ai-office-layout']);
  assert.equal(saved.floor, 'carpet'); assert.equal(saved.wall, 'wood');
  assert.deepEqual(saved.items.find(i => i.id === plantId).x, 160);
  // перезапуск із тим самим localStorage
  const g2 = loadGame();
  g2.store['ai-office-layout'] = g.store['ai-office-layout'];
  g2.run(`layout = AIOfficeLayout.load(localStorage).layout; syncLayout()`);
  assert.equal(g2.run(`layoutItem(${json(plantId)}).x`), 160);
  assert.equal(g2.run('layout.floor'), 'carpet');
  // пошкоджений запис → стандартне планування з поясненням
  const g3 = loadGame();
  g3.store['ai-office-layout'] = '{"items": 5}';
  const ld = g3.run('AIOfficeLayout.load(localStorage)');
  assert.equal(ld.source, 'default'); assert.match(ld.error, /items/);
  // скидання
  g.run('resetLayout()');
  assert.equal(g.run('layout.floor'), 'parquet');
  assert.equal(g.run(`layoutItem(${json(plantId)}).x`), 292 - 0);
  assert.ok(!g.store['ai-office-layout'], 'збережене планування очищено');
});

test('редактор: експорт / імпорт у грі; імпорт із нестачею столів або пошкоджений — відхилено', () => {
  const g = loadGame();
  g.run('editStyle("floor", "laminate")');
  const text = g.run('exportLayoutText()');
  g.run('resetLayout()');
  assert.equal(json(g.run(`importLayoutText(${json(text)})`)), json({ ok: true, error: '' }));
  assert.equal(g.run('layout.floor'), 'laminate');
  const few = LAY.defaultLayout(); few.items = few.items.filter((it, i) => it.type !== 'desk' || i < 2);
  const r = g.run(`importLayoutText(${json(LAY.serialize(few))})`);
  assert.equal(r.ok, false); assert.match(r.error, /столів 2/);
  assert.equal(g.run('importLayoutText("nope")').ok, false);
  assert.equal(g.run('layout.floor'), 'laminate', 'невдалий імпорт нічого не змінює');
});

test('редактор: каталог, привид, R / варіант / видалення; стіл не видаляється, якщо агентам не вистачить', () => {
  const g = loadGame();
  g.run('setEditor(true)');
  const pl = g.run('editStartPlace("lamp")');
  assert.equal(pl.it.type, 'lamp');
  g.run('editMove({ x: 300, y: 130 })');
  assert.equal(g.run('edit.place.ok'), true);
  assert.equal(g.run('editPlaceCommit()'), true);
  const id = g.run('edit.sel');
  assert.equal(g.run(`layoutItem(${json(id)}).type`), 'lamp');
  // перетягування мишею: down → move → up
  const r0 = g.run(`AIOfficeLayout.itemRect(layoutItem(${json(id)}))`);
  g.run(`editDown({ x: ${r0.x + 4}, y: ${r0.y + 3} }); editMove({ x: ${r0.x + 4 + 40}, y: ${r0.y + 3} }); editUp()`);
  assert.equal(g.run(`layoutItem(${json(id)}).x`), r0.x + 40);
  // заборонене місце — об'єкт лишається, де був
  g.run(`edit.sel = ${json(id)}; editDown({ x: ${r0.x + 44}, y: ${r0.y + 3} }); editMove({ x: 56, y: 117 }); editUp()`);
  assert.equal(g.run(`layoutItem(${json(id)}).x`), r0.x + 40);
  assert.match(g.run('edit.note'), /Не можна/);
  // R — дзеркало дивана (місця сидіння теж віддзеркалюються)
  const couch = g.run('layout.items.find(i => i.type === "couch").id');
  g.run(`edit.sel = ${json(couch)}`);
  assert.equal(g.run('editRotate()'), true);
  assert.equal(g.run(`layoutItem(${json(couch)}).rot`), 2);
  assert.deepEqual(plain(g.run('SPOTS.couch.map(s => s.x)')).sort(), [400, 424]);
  // варіант рослини
  const plant = g.run('layout.items.find(i => i.type === "plant" && i.v === 0).id');
  g.run(`edit.sel = ${json(plant)}`);
  assert.equal(g.run('editVariant()'), true);
  assert.equal(g.run(`layoutItem(${json(plant)}).v`), 1);
  // видалення столів: 6 столів, 3 агенти → три можна прибрати, четвертий — ні
  for (let k = 0; k < 3; k++) { g.run('edit.sel = DESKS.find(d => !d.owner).id'); assert.equal(g.run('editDelete()'), true); }
  g.run('edit.sel = DESKS[0].id');
  assert.equal(g.run('editDelete()'), false);
  assert.equal(g.run('DESKS.length'), 3);
  assert.equal(g.run('robots.every(r => r.desk && DESKS.includes(r.desk))'), true);
});

test('маршрути після перестановки: персонажі доходять до столу, кави, дивана й виходу; кіт — до дивана', () => {
  const g = loadGame();
  // переставити стіл CLAUDE, кавомашину-стійку й диван
  const desk = g.run('robots.find(r => r.key === "CLAUDE").desk.id');
  const moves = [[desk, 360, 96], [g.run('layout.items.find(i => i.type === "counter").id'), 168, 40],
    [g.run('layout.items.find(i => i.type === "couch").id'), 152, 176]];
  for (const [id, x, y] of moves) {
    const c = g.run(`AIOfficeLayout.canPlace(layout, Object.assign({}, layoutItem(${json(id)}), { x: ${x}, y: ${y} }))`);
    assert.ok(c.ok, `не вдалося поставити ${id}: ${c.reason}`);
    g.run(`commitItem(Object.assign({}, layoutItem(${json(id)}), { x: ${x}, y: ${y} }))`);
  }
  const ok = g.run(`(() => {
    const res = [];
    const to = (from, p) => { const path = findPath(from.x, from.y, p.x, p.y); return !!path && path.every(q => isFinite(q.x)); };
    for (const r of robots) {
      res.push(to(r, seatOf(r.desk)));
      for (const s of SPOTS.coffee.concat(SPOTS.couch)) res.push(to(r, s));
      res.push(to(r, AIOfficeLayout.EXIT));
    }
    res.push(!!CAT_BED && to(cat, CAT_BED));
    return res;
  })()`);
  assert.ok(ok.length > 6 && ok.every(Boolean), json(ok));
  assert.deepEqual(plain(g.run('SPOTS.coffee.map(s => [s.x, s.y])')), [[182, 82]]);
  // CLAUDE працює: доходить до нового столу й сідає саме там
  g.run('const r = robots.find(o => o.key === "CLAUDE"); r.manual = "work"');
  step(g, 40);
  const st = g.run('(() => { const r = robots.find(o => o.key === "CLAUDE"); const s = seatOf(r.desk); return { at: r.atDesk, dx: Math.abs(r.x - s.x), dy: Math.abs(r.y - s.y), sx: s.x }; })()');
  assert.equal(st.at, true); assert.ok(st.dx < 1 && st.dy < 1); assert.equal(st.sx, 388);
  // стіл переставили, поки агент сидить, — встає й іде на нове місце
  g.run(`commitItem(Object.assign({}, layoutItem(${json(desk)}), { x: 296, y: 120 }))`);
  assert.equal(g.run('robots.find(o => o.key === "CLAUDE").atDesk'), false);
  step(g, 40);
  assert.equal(g.run('robots.find(o => o.key === "CLAUDE").atDesk'), true);
  assert.equal(g.run('seatOf(robots.find(o => o.key === "CLAUDE").desk).x'), 324);
  // вільні персонажі після будь-якої зміни не «застрягають»: ходять лише досяжними клітинками
  g.run('robots.find(o => o.key === "CLAUDE").manual = "rest"');
  step(g, 30);
  assert.equal(g.run('robots.every(r => { const c = AIOfficeLayout.cellX(r.x), d = Math.floor(r.y / T); return r.moving || r.busy || free(c, d) || r.pose !== "stand"; })'), true);
});

test('закріплення столу за агентом: прив\'язка з редактора, переїзд агента, збереження прив\'язки', () => {
  const g = loadGame();
  const free = g.run('DESKS.find(d => !d.owner).id');
  g.run(`edit.sel = ${json(free)}; editBindAgent("GPT")`);
  assert.equal(g.run('robots.find(r => r.key === "GPT").desk.id'), free);
  assert.equal(g.run(`layoutItem(${json(free)}).agent`), 'GPT');
  assert.equal(g.run('layout.items.filter(i => i.agent === "GPT").length'), 1, 'старий стіл відв\'язано');
  assert.equal(JSON.parse(g.store['ai-office-layout']).items.find(i => i.id === free).agent, 'GPT');
  assert.equal(new Set(g.run('robots.map(r => r.desk.id)')).size, 3, 'у кожного свій стіл');
});

// ---------- освітлення ----------
test('освітлення: світанок / день / захід / ніч, плавні переходи без стрибків', () => {
  const g = loadGame();
  const phase = h => g.run(`computeAmbient(${h}).phase`);
  assert.deepEqual([6.1, 13, 18.8, 23.5, 2].map(phase), ['dawn', 'day', 'sunset', 'night', 'night']);
  assert.ok(g.run('computeAmbient(18.8).golden') > 0.8, 'теплий помаранчевий захід');
  assert.ok(g.run('computeAmbient(2).night') === 1 && g.run('computeAmbient(13).day') === 1);
  // неперервність: за 3 хвилини доби колір інтер'єру змінюється мало
  const maxJump = g.run(`(() => { let m = 0, p = computeAmbient(0).inn;
    for (let h = 0.05; h < 24; h += 0.05) { const c = computeAmbient(h).inn; m = Math.max(m, ...c.map((v, i) => Math.abs(v - p[i]))); p = c; } return m; })()`);
  assert.ok(maxJump < 12, 'max jump ' + maxJump);
  // ручне перемикання — плавно, найкоротшим шляхом по колу доби
  g.run('settings.tod = "day"; ambHour = null; stepAmbient(0.1)');
  assert.equal(g.run('ambHour'), 13);
  g.run('settings.tod = "night"; stepAmbient(0.1)');
  const mid = g.run('ambHour');
  assert.ok(mid > 13 && mid < 23.5, 'перехід поступовий: ' + mid);
  for (let i = 0; i < 40; i++) g.run('stepAmbient(0.1)');
  assert.ok(Math.abs(g.run('ambHour') - 23.5) < 0.05);
  g.run('settings.tod = "morning"; for (let i = 0; i < 60; i++) stepAmbient(0.1)');
  assert.equal(g.run('computeAmbient().phase'), 'dawn');
});

test('рендер: світіння, віньєтка, редактор (сітка, привид, повернуті й віддзеркалені меблі) — без помилок', () => {
  const g = loadGame();
  for (const tod of ['morning', 'day', 'evening', 'night']) g.run(`settings.tod = "${tod}"; ambHour = null; update(0.05); render()`);
  g.run('setEditor(true); edit.hover = { x: 200, y: 150 }; render()');
  g.run('editStartPlace("aquarium"); editMove({ x: 300, y: 130 }); render(); editPlaceCommit()');
  for (const t of ['chair', 'coffee', 'bookshelf', 'painting', 'poster', 'clock']) {
    g.run(`editStartPlace("${t}"); render(); edit.place = null`);
  }
  // візерунковий килим — у центр кімнати й поворот на 90° (біля дивана він би не вмістився по висоті)
  g.run('const rl = layout.items.find(i => i.type === "rug_lounge"); commitItem(Object.assign({}, rl, { x: 200, y: 96 })); edit.sel = rl.id; editRotate(); render()');
  assert.equal(g.run('layout.items.find(i => i.type === "rug_lounge").rot'), 1);
  g.run('edit.sel = layout.items.find(i => i.type === "desk").id; editRotate(); render(); buildStatic()');
  // світло, додане спрайтом повернутого об'єкта, переноситься разом із ним
  g.run('lights = []; drawItem(ctx, Object.assign({}, layout.items.find(i => i.type === "rack"), { rot: 2 }))');
  assert.ok(g.run('lights.length') > 0);
  assert.equal(g.run('setEditor(false)'), false);
});

test('збірка: editor.js у AI-Office.spec, build_exe.bat, run_tests.bat; одна версія всюди', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(read('AI-Office.spec'), /\('editor\.js', '\.'\)/);
  assert.match(read('build_exe.bat'), /--add-data "editor\.js;\."/);
  assert.match(read('run_tests.bat'), /editor\.js/);
  // v2.6: версія зростає — тут перевіряється узгодженість (конкретне число — у тесті поточної версії)
  const ver = read('game.js').match(/const VERSION = '([\d.]+)'/)[1];
  assert.ok(read('index.html').includes('AI OFFICE v' + ver));
  assert.ok(read('tracker.py').includes(`__version__ = "${ver}"`));
  assert.equal(JSON.parse(read('integrations/browser-extension/manifest.json')).version, ver);
});
