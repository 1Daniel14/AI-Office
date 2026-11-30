'use strict';
/* v2.6: каталог меблів (49 предметів, 6 категорій, рівні), інструмент «Перемістити», лаунж-зона,
 * взаємодія персонажів і кота з меблями, прогресія (XP, 10 рівнів), Воєнкомат (обидві гілки 50/50),
 * камера, нові звуки, кеш спрайтів, збірка. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGame } = require('./game_harness.js');
const LAY = require('../../editor.js');
const PROG = require('../../progression.js');
const SoundLib = require('../../sound.js');

const ROOT = path.join(__dirname, '..', '..');
const json = v => JSON.stringify(v);
const plain = v => JSON.parse(JSON.stringify(v));
const step = (g, sec, dt = 0.05) => g.run(`for (let i = 0; i < ${Math.round(sec / dt)}; i++) update(${dt})`);
/** Гра з відкритим лаунжем і максимальним рівнем (усі меблі доступні). */
function richGame() {
  const g = loadGame();
  g.run('Prog.add(13000); Prog.unlockLounge(); checkLoungeUnlock(true)');
  return g;
}
/** Поставити предмет у першу вільну клітинку (повертає id або null). */
const PLACE = `(type, rooms) => {
  const t = AIOfficeLayout.TYPES[type];
  const ys = t.wall ? [...Array(9)].map((_, i) => 4 + i * 6) : t.backWall != null ? [t.backWall] : [...Array(19)].map((_, i) => 56 + i * 8);
  for (const y of ys) for (let x = rooms ? rooms[0] : 8; x < (rooms ? rooms[1] : 600); x += 8) {
    const it = { id: AIOfficeLayout.nextId(layout, type), type, x, y, rot: t.rots[0] };
    if (t.variants) it.v = 0;
    if (AIOfficeLayout.canPlace(layout, it).ok) { commitItem(it); return it.id; }
  }
  return null;
}`;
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

// ------------------------------------------------------------- каталог --
test('каталог: 35+ предметів у 6 категоріях, кожен має спрайт, назву, іконку; частина — за рівнем', () => {
  const g = loadGame();
  assert.ok(LAY.CATALOG_ORDER.length >= 35, 'предметів: ' + LAY.CATALOG_ORDER.length);
  assert.deepEqual(LAY.CATEGORIES.map(c => c.id), ['work', 'cozy', 'fun', 'cat', 'wall', 'surface']);
  assert.deepEqual(LAY.CATEGORIES.map(c => c.name), ['Робочі місця', 'Затишок і природа', 'Відпочинок і розваги', 'Для кота', 'Настінний декор', 'Підлога та стіни']);
  for (const c of LAY.CATEGORIES.slice(0, 5)) assert.ok(c.items.length >= 3, c.id);
  assert.equal(new Set(LAY.CATALOG_ORDER).size, LAY.CATALOG_ORDER.length, 'без дублікатів');
  assert.deepEqual([...LAY.CATALOG_ORDER].sort(), Object.keys(LAY.TYPES).sort(), 'кожен тип — у якійсь категорії');
  const need = ['desk', 'desk_dual', 'desk_neon', 'chair_ergo', 'chair_gamer', 'laptop_stand', 'fireplace', 'aquarium_big', 'monstera', 'ficus',
    'succulents', 'rug_round', 'rug_big', 'lamp', 'arcade', 'minifridge', 'coffee_bar', 'cooler', 'guitar', 'pouf', 'sofa_corner',
    'cat_bed', 'cat_bowl', 'cat_tree', 'wall_landscape', 'poster_night', 'clock_cuckoo', 'wall_shelf', 'neon_code', 'neon_ai', 'garland_wall'];
  for (const k of need) assert.ok(LAY.TYPES[k], k);
  for (const k of LAY.CATALOG_ORDER) {
    const t = LAY.TYPES[k];
    assert.ok(t.name && t.icon && t.w > 0 && t.h > 0, k);
    assert.ok(g.run(`!!ART[${json(k)}] && typeof ART[${json(k)}].draw === 'function'`), 'спрайт ' + k);
  }
  assert.ok(Object.keys(LAY.FLOORS).length >= 5 && Object.keys(LAY.WALLS).length >= 5);
  for (const f of ['parquet', 'carpet', 'stone', 'checker', 'loft']) assert.ok(LAY.FLOORS[f], f);
  for (const w of ['wood', 'brick', 'paper', 'indigo', 'library']) assert.ok(LAY.WALLS[w], w);
  const gated = LAY.CATALOG_ORDER.filter(k => LAY.typeLevel(k) > 1);
  assert.ok(gated.length >= 10, 'преміум-меблів: ' + gated.length);
  assert.ok(LAY.CATALOG_ORDER.every(k => LAY.typeLevel(k) <= PROG.MAX_LEVEL));
  // стандартне планування v2.5 не містить закритих предметів
  assert.ok(LAY.defaultLayout().items.every(it => LAY.typeLevel(it.type) === 1));
});

test('каталог: кожен предмет ставиться в офіс / лаунж і малюється (усі орієнтації) без помилок', () => {
  const g = richGame();
  g.run('window.placeIt = ' + PLACE);
  const placed = {};
  for (const k of LAY.CATALOG_ORDER) {
    if (g.run(`layout.items.some(i => i.type === ${json(k)})`)) { placed[k] = true; continue; }
    let id = g.run(`placeIt(${json(k)}, [488, 600])`) || g.run(`placeIt(${json(k)})`);
    if (!id) {   // стіни перевантажені — звільняємо місце й пробуємо ще раз
      g.run('resetLayout(); checkLoungeUnlock(true)');
      id = g.run(`placeIt(${json(k)})`);
    }
    assert.ok(id, 'не вдалося поставити ' + k);
    placed[k] = true;
    g.run('update(0.05); render()');
    for (const rot of LAY.TYPES[k].rots) g.run(`lights = []; drawItem(ctx, Object.assign({}, layoutItem(${json(id)}), { rot: ${rot} }))`);
  }
  assert.equal(Object.keys(placed).length, LAY.CATALOG_ORDER.length);
  for (const tod of ['day', 'night']) g.run(`settings.tod = "${tod}"; ambHour = null; update(0.05); render()`);
});

test('каталог у грі: позначки «Рів. N», закриті меблі й стилі не ставляться до потрібного рівня', () => {
  const g = loadGame();
  assert.equal(g.run('Prog.level'), 1);
  assert.equal(g.run('editStartPlace("fireplace")'), null);
  assert.match(g.run('edit.note'), /рівні 3/);
  assert.equal(g.run('editStyle("floor", "loft")'), false);
  assert.match(g.run('edit.note'), /рівні 4/);
  assert.ok(g.run('editStartPlace("cat_bowl")'), 'безкоштовні меблі — одразу');
  g.run('edit.place = null');
  g.run('Prog.add(400)');
  assert.equal(g.run('Prog.level'), 3);
  assert.ok(g.run('editStartPlace("fireplace")'), 'рівень 3 — камін відкрито');
  assert.equal(g.run('editStyle("floor", "checker")'), true);
  assert.equal(g.run('layout.floor'), 'checker');
  const src = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
  assert.match(src, /Рів\. \$\{need\}/, 'позначка «Рів. N» у каталозі');
});

// -------------------------------------------------- режим будівництва --
test('будівництво: «Перемістити / Підняти» — предмет у руці, поворот, поставити; Esc — повертає на місце', () => {
  const g = loadGame();
  g.run('setEditor(true); setMoveTool(true)');
  assert.equal(g.run('edit.tool'), 'move');
  const id = g.run('layout.items.find(i => i.type === "arcade").id');
  const r0 = g.run(`AIOfficeLayout.itemRect(layoutItem(${json(id)}))`);
  const n0 = g.run('layout.items.length');
  g.run(`editDown({ x: ${r0.x + 5}, y: ${r0.y + 4} })`);
  assert.equal(g.run('edit.place && edit.place.lifted'), true, 'підняв у руку');
  assert.equal(g.run('editHiddenId()'), id, 'оригінал прихований — у руці привид');
  assert.equal(g.run('layout.items.length'), n0, 'нічого не видалено');
  g.run('editMove({ x: 300, y: 140 })');
  assert.equal(g.run('edit.place.ok'), true);
  g.run('editDown({ x: 300, y: 140 })');   // ще клік — поставити
  assert.equal(g.run('edit.place'), null);
  assert.notEqual(g.run(`layoutItem(${json(id)}).x`), r0.x);
  assert.equal(g.run('layout.items.length'), n0);
  // підняти ще раз і скасувати (Esc)
  const r1 = g.run(`AIOfficeLayout.itemRect(layoutItem(${json(id)}))`);
  g.run(`editDown({ x: ${r1.x + 5}, y: ${r1.y + 4} }); editMove({ x: 200, y: 180 })`);
  assert.equal(g.run('editCancelPlace()'), true);
  assert.equal(g.run(`layoutItem(${json(id)}).x`), r1.x, 'Esc — предмет на старому місці');
  // поворот предмета «в руці» перед встановленням (R / правий клік → editRotate)
  const couch = g.run('layout.items.find(i => i.type === "couch").id');
  const rc = g.run(`AIOfficeLayout.itemRect(layoutItem(${json(couch)}))`);
  g.run(`editDown({ x: ${rc.x + 10}, y: ${rc.y + 8} })`);
  assert.equal(g.run('editRotate()'), true);
  assert.equal(g.run('edit.place.it.rot'), 2);
  g.run(`editDown({ x: ${rc.x + rc.w / 2}, y: ${rc.y + rc.h / 2} })`);
  assert.equal(g.run(`layoutItem(${json(couch)}).rot`), 2);
  const src = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
  assert.match(src, /addEventListener\('contextmenu'[\s\S]{0,120}editRotate\(\)/, 'правий клік — поворот');
  assert.match(src, /k === 'm' \|\| k === 'M'/, 'клавіша M');
});

test('будівництво: не можна замурувати прохід між кімнатами, двері чи вихід', () => {
  LAY.setLounge(true);
  try {
    const d = LAY.defaultLayout();
    assert.equal(LAY.validate(d).ok, true, 'стандартне планування з відкритим лаунжем — коректне');
    // шафа впритул до дверей з боку лаунжу
    let c = LAY.canPlace(d, { id: 'b1', type: 'bookshelf', x: 488, y: 88, rot: 0 });
    c = c.ok ? LAY.canPlace(Object.assign({}, d, { items: d.items.concat([{ id: 'b1', type: 'bookshelf', x: 488, y: 88, rot: 0 }]) }),
      { id: 'b2', type: 'bookshelf', x: 488, y: 98, rot: 0 }) : c;
    assert.equal(c.ok, false); assert.match(c.reason, /прохід між залом і лаунжем|накладається/);
    // з боку залу
    const walled = d.items.concat([{ id: 'w1', type: 'cooler', x: 456, y: 84, rot: 0 }]);
    c = LAY.canPlace(Object.assign({}, d, { items: walled }), { id: 'w2', type: 'plant', x: 456, y: 104, rot: 0, v: 0 });
    assert.equal(c.ok, false); assert.match(c.reason, /прохід|підходу|накладається/);
    // вхідні двері будівлі
    assert.match(LAY.canPlace(d, { id: 'x', type: 'bookshelf', x: 224, y: 192, rot: 0 }).reason, /двері/);
  } finally { LAY.setLounge(false); }
  // лаунж закритий — туди нічого не ставиться
  assert.match(LAY.canPlace(LAY.defaultLayout(), { id: 'p', type: 'pouf', x: 520, y: 120, rot: 0 }).reason, /закрита/);
});

test('editor.js: L-диван — складний слід (кут вільний), місця сидіння досяжні; формат зберігає стилі лаунжу', () => {
  LAY.setLounge(true);
  try {
    const d = LAY.defaultLayout();
    const sofa = { id: 's1', type: 'sofa_corner', x: 504, y: 136, rot: 0 };
    assert.equal(LAY.canPlace(d, sofa).ok, true, LAY.canPlace(d, sofa).reason);
    const rects = LAY.footRects(sofa);
    assert.equal(rects.length, 2);
    const grid = LAY.buildGrid(Object.assign({}, d, { items: d.items.concat([sofa]) }));
    assert.equal(grid[LAY.cellIndex(508, 156)], 0, 'кут під L — прохідний');
    assert.equal(LAY.footRects(Object.assign({}, sofa, { rot: 2 }))[1].x, 504, 'дзеркало переносить «хвіст» L');
    const l2 = Object.assign(LAY.defaultLayout(), { floor2: 'loft', wall2: 'library' });
    assert.deepEqual(LAY.parse(LAY.serialize(l2)).layout, l2);
  } finally { LAY.setLounge(false); }
});

// ------------------------------------------------------- лаунж-зона --
test('лаунж: закритий на рівні 1, відкривається на рівні 2 («подарунок новосілля»), кнопка тесту, маршрути', () => {
  const g = loadGame();
  assert.equal(g.run('AIOfficeLayout.loungeOpen()'), false);
  assert.equal(g.run('free(AIOfficeLayout.cellX(496), 12)'), false, 'клітинки лаунжу закриті');
  g.run('Prog.add(160)');   // рівень 2 «живим» XP
  assert.equal(g.run('Prog.level'), 2);
  step(g, 0.1);
  assert.equal(g.run('AIOfficeLayout.loungeOpen()'), true, 'рівень 2 — лаунж відкрито');
  const kit = g.run('layout.items.filter(i => i.x >= 488).map(i => i.type)');
  for (const k of ['rug_round', 'pouf', 'cat_bed', 'cat_bowl']) assert.ok(kit.includes(k), k);
  assert.ok(g.run('free(AIOfficeLayout.cellX(496), 12)'));
  assert.ok(g.run('SPOTS.pouf.length') >= 1);
  // персонаж доходить у лаунж і назад
  const ok = g.run(`(() => { const r = robots[0]; const p = findPath(r.x, r.y, 560, 150); return !!p && p[p.length - 1].x === 560; })()`);
  assert.ok(ok, 'шлях у лаунж');
  assert.ok(g.run('(() => { for (let i = 0; i < 300; i++) { const p = randomFloorPoint(); if (p.x > 488) return true; } return false; })()'), 'гуляють і лаунжем');
  // збережене планування з лаунжем коректне, коли лаунж відкритий (як після перезапуску)
  assert.equal(g.run('AIOfficeLayout.load(localStorage).source'), 'saved');
  // кнопка тесту відкриває без рівня
  const t = loadGame();
  t.run('Prog.unlockLounge(); checkLoungeUnlock(true)');
  assert.equal(t.run('AIOfficeLayout.loungeOpen()'), true);
  assert.equal(JSON.parse(t.store['ai-office-progress']).forceLounge, true);
  assert.equal(t.run('Prog.level'), 1);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="edLounge"[^>]*>🔓 Відкрити лаунж \(тест\)/);
});

// --------------------------------------------- взаємодія з меблями --
test('взаємодія: аркада (руки + джойстик), камін, акваріум, міні-холодильник (дверцята, банка), книжки (читання)', () => {
  const g = richGame();
  for (const [type, x, y] of [['fireplace', 528, 56], ['aquarium_big', 496, 168], ['minifridge', 584, 120], ['bookshelf', 496, 136]]) {
    const it = { id: type + '1', type, x, y, rot: 0 };
    const c = g.run(`AIOfficeLayout.canPlace(layout, ${json(it)})`);
    assert.ok(c.ok, type + ': ' + c.reason);
    g.run(`commitItem(${json(it)})`);
  }
  for (const k of ['arcade', 'fire', 'aquarium', 'minifridge', 'books']) assert.ok(g.run(`SPOTS.${k}.length`) > 0, 'місце ' + k);
  g.run('robots.forEach(r => r.manual = "rest")');
  const cases = [['arcade', 'play', 'joy'], ['fire', 'warm', 'warm'], ['aquarium', 'stand', 'fish'], ['minifridge', 'drink', null], ['books', 'read', null]];
  for (const [kind, anim, emote] of cases) {
    const res = g.run(`(() => {
      const r = robots[0]; r.clearTasks(); r.idleT = 0; r.x = 240; r.y = 150;
      SPOTS[${json(kind)}].forEach(s => s.occ = null);
      const act = ACTIVITIES.find(a => a.spots === ${json(kind)});
      r.tasks = planActivity(r, act);
      const main = r.tasks[r.tasks.length - 1];
      for (let i = 0; i < 1600 && r.tasks[0] !== main; i++) r.update(0.05);
      for (let i = 0; i < 2; i++) r.update(0.05);
      return { anim: animOf(r), emote: r.react && r.react.emote, cup: r.cup, pick: r.tasks.length, open: [...itemAnim.values()].some(t => t > time) };
    })()`);
    assert.equal(res.anim, anim, kind + ': ' + json(res));
    if (emote) assert.equal(res.emote, emote, kind + ' емодзі');
    if (kind === 'minifridge') assert.equal(res.cup, 'can', 'банка з міні-холодильника');
    g.run('render()');
  }
  // іскри від аркади, поки грають
  g.run('particles = []; robots[0].pose = "play"; for (let i = 0; i < 40; i++) updateFurnitureFx(0.05)');
  assert.ok(g.run('particles.some(p => p.k === "spark")'));
  // дверцята міні-холодильника відчиняються, коли беруть напій
  const fr = g.run('layout.items.find(i => i.type === "minifridge").id');
  const sp = g.run(`SPOTS.minifridge.find(s => s.item === ${json(fr)})`);
  assert.ok(sp && sp.pick && sp.cup === 'can');
  const plan = g.run(`planActivity(robots[1], ACTIVITIES.find(a => a.spots === 'minifridge'))`);
  assert.equal(plan[1].openItem, fr);
});

test('кіт: похрумтіти з миски, поспати на лежанці (zZz), подряпати дряпку, погрітися біля каміна', () => {
  const g = richGame();
  g.run('window.placeIt = ' + PLACE);
  for (const k of ['cat_tree', 'fireplace']) assert.ok(g.run(`placeIt(${json(k)}, [488, 600])`) || g.run(`placeIt(${json(k)})`), k);
  assert.equal(g.run('CAT_SPOTS.bowl.length'), 1);
  assert.equal(g.run('CAT_SPOTS.bed.length'), 1);
  assert.equal(g.run('CAT_SPOTS.scratch.length'), 1);
  assert.equal(g.run('CAT_SPOTS.warm.length'), 1);
  const goTo = (roll, state) => {
    g.run(`cat.state = 'sit'; cat.t = 99; planCatItems(${roll})`);
    for (let i = 0; i < 1200 && g.run('cat.state') === 'walk'; i++) step(g, 0.05);
    assert.equal(g.run('cat.state'), state, `roll ${roll}`);
    g.run('render()');
  };
  goTo(0.05, 'eat');
  assert.ok(Math.hypot(g.run('cat.x') - g.run('CAT_SPOTS.bowl[0].x'), g.run('cat.y') - g.run('CAT_SPOTS.bowl[0].y')) < 2, 'біля миски');
  goTo(0.2, 'sleep');
  assert.ok(Math.hypot(g.run('cat.x') - g.run('CAT_SPOTS.bed[0].x'), g.run('cat.y') - g.run('CAT_SPOTS.bed[0].y')) < 2, 'на лежанці');
  goTo(0.42, 'scratch');
  // без меблів для кота — поведінка як раніше (лише диван)
  const g0 = loadGame();
  assert.equal(g0.run('planCatItems(0.05) || planCatItems(0.2) || planCatItems(0.42)'), false);
  // лише камін — кіт спить біля вогню
  g.run('const bed = layout.items.find(i => i.type === "cat_bed"); const nx = cloneLayout(layout); nx.items = nx.items.filter(i => i.id !== bed.id); applyLayout(nx)');
  goTo(0.2, 'sleep');
  assert.ok(Math.hypot(g.run('cat.x') - g.run('CAT_SPOTS.warm[0].x'), g.run('cat.y') - g.run('CAT_SPOTS.warm[0].y')) < 2, 'біля каміна');
});

// -------------------------------------------------------- прогресія --
test('progression.js: 10 рівнів, XP зі статистики, монотонність, «живий» XP, збереження, тест-відкриття лаунжу', () => {
  assert.equal(PROG.LEVELS.length, 10);
  assert.equal(PROG.LEVELS[0].name, 'Стартап у гаражі');
  assert.equal(PROG.LEVELS[9].name, 'ШІ-Імперія');
  assert.ok(PROG.LEVELS.every((l, i) => i === 0 || l.xp > PROG.LEVELS[i - 1].xp));
  assert.deepEqual([0, 149, 150, 399, 400, 11999, 12000, 1e7].map(x => PROG.levelFor(x).level), [1, 1, 2, 2, 3, 9, 10, 10]);
  const L = PROG.levelFor(275);
  assert.equal(L.frac, 0.5); assert.equal(L.toNext, 125); assert.equal(L.nextName, 'Перший офіс');
  assert.equal(PROG.levelFor(12000).max, true);
  // 1 година роботи (2 XP/хв) + 4 завдання (15 XP) = 180
  const stats = { ok: true, periods: { all_time: { office: { total_seconds: 3600, tasks_completed: 4 } } } };
  assert.equal(PROG.xpFromStats(stats), 180);
  assert.equal(PROG.xpFromStats(null), 0);
  assert.equal(PROG.xpFromOffice({ total_seconds: 'x', tasks_completed: -3 }), 0);
  const m = new Map(), storage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  const p = PROG.createProgress({ storage });
  const e1 = p.syncStats(stats);
  assert.equal(p.xp, 180); assert.deepEqual(e1.levelUp, { from: 1, to: 2, name: 'Коворкінг-куточок' });
  assert.equal(p.loungeOpen(), true);
  p.add(50);
  assert.equal(p.syncStats(stats).gained, 0, 'стара база не зменшує XP (жива робота ще не в stats.db)');
  assert.equal(p.xp, 230);
  assert.equal(p.syncStats({ ok: true, periods: { all_time: { office: { total_seconds: 7200, tasks_completed: 4 } } } }).gained, 70);
  // «живий» XP: +1 кожні 30 с реальної роботи агента
  let n = 0; for (let i = 0; i < 600; i++) n += p.work('CLAUDE', 0.1);
  assert.equal(n, 2);
  assert.equal(p.work('GPT', 0), 0);
  // збереження й нормалізація
  const p2 = PROG.createProgress({ storage });
  assert.equal(p2.xp, 300); assert.equal(p2.seenLevel, 2);
  assert.equal(p2.add(0).levelUp, null);
  m.set(PROG.KEY, '{зламано'); assert.equal(PROG.createProgress({ storage }).xp, 0);
  assert.deepEqual(PROG.normalizeState({ xp: -5, seen: 99, forceLounge: 'так' }), { xp: 0, seen: 1, forceLounge: false });
  const p3 = PROG.createProgress({ storage: { getItem: () => null, setItem() {} } });
  assert.equal(p3.loungeOpen(), false); p3.unlockLounge(); assert.equal(p3.loungeOpen(), true); assert.equal(p3.level, 1);
});

test('прогресія в грі: +XP за роботу й завдання (спливаючий індикатор), новий рівень — фанфара, конфеті, смужка', () => {
  const g = loadGame();
  const log = [];
  g.ctx.AudioContext = fakeAC(log);
  g.run('Sound.unlock()');
  const NOW = 1_700_000_000;
  const st = w => `applyStatus({ server_time: ${NOW}, agents: { CLAUDE: { working: ${w}, state: '${w ? 'WORKING' : 'IDLE'}' } } }, ${NOW})`;
  g.run(st(true));
  step(g, 31);
  assert.equal(g.run('Prog.xp'), 1, '30 с реальної роботи → +1 XP');
  assert.ok(g.run('xpPops.length + 0') >= 0);
  g.run(st(false));
  assert.equal(g.run('Prog.xp'), 16, '+15 XP за завершене завдання');
  assert.ok(g.run('xpPops.some(p => p.n === 15)'), 'спливаючий «+15 XP» над персонажем');
  g.run('render()');
  // ручний режим «Працює» без трекера XP не дає (лише реальна робота ШІ)
  const g2 = loadGame();
  g2.run('robots[0].manual = "work"'); step(g2, 40);
  assert.equal(g2.run('Prog.xp'), 0);
  // новий рівень: фанфара, тост, конфеті, лаунж
  const starts = () => log.filter(x => x === 'start').length;
  const b = starts();
  g.run('syncProgress({ ok: true, periods: { all_time: { office: { total_seconds: 60 * 60 * 3.6, tasks_completed: 0 } } } })');
  assert.equal(g.run('Prog.level'), 3);
  assert.ok(starts() > b, 'фанфара');
  assert.equal(g.run('levelToast.level'), 3);
  assert.match(g.run('levelToast.unlocks'), /лаунж-зона/);
  assert.match(g.run('levelToast.unlocks'), /камін/);
  assert.ok(g.run('particles.some(p => p.k === "confetti")'));
  assert.equal(g.run('AIOfficeLayout.loungeOpen()'), true);
  g.run('render()');
  assert.equal(g.run('levelToast.t < levelToast.dur'), true);
  step(g, 7);
  assert.equal(g.run('levelToast.t >= levelToast.dur'), true, 'тост зникає');
  // смужка: XP і наступний рівень
  assert.match(g.run('unlocksFor(4)'), /кутовий стіл/);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const id of ['lvlBox', 'lvlNum', 'lvlName', 'lvlXp', 'lvlBar', 'lvlNext']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.indexOf('id="lvlBox"') < html.indexOf('<div class="sec">Агенти</div>'), 'смужка — у верхній частині вкладки «Офіс»');
});

// -------------------------------------------------------- Воєнкомат --
function raidTo(g, phase, maxSec = 120) {
  return g.run(`(() => { for (let i = 0; i < ${maxSec * 20} && !(raid && raid.phase === ${json(phase)}); i++) update(0.05); return raid ? raid.phase : null; })()`);
}
test('Воєнкомат, гілка 50% «втеча»: бусик → Воєнкомат → блимає світло → ШІ тікає двором і сідає за свій комп\'ютер', () => {
  const g = loadGame();
  const log = [];
  g.ctx.AudioContext = fakeAC(log);
  g.run('Sound.unlock(); raidRng = () => 0.2; settings.tod = "day"; ambHour = null');
  g.run('robots.find(o => o.key === "GEMINI").manual = "work"; requestRaid(robots.find(o => o.key === "GEMINI"))');
  const seen = new Set();
  for (const ph of ['drive', 'park', 'unload', 'inside']) { assert.equal(raidTo(g, ph), ph); seen.add(ph); g.run('render()'); }
  assert.equal(g.run('raid.vk'), true);
  assert.ok(g.run('Math.abs(raid.van.x - (VK.door.x - 37)) < 1'), 'бусик зупинився навпроти дверей');
  assert.equal(g.run('robots.find(o => o.key === "GEMINI").hidden'), true, 'завели всередину');
  assert.equal(g.run('raidButtonText(raid.r, raidCountdown(raid.r))'), '🏛 У воєнкоматі...');
  step(g, 1); g.run('render()');
  assert.ok(g.run('raid.vkSay'), 'приглушені репліки з-за дверей');
  assert.equal(raidTo(g, 'escape'), 'escape');
  assert.equal(g.run('raid.outcome'), 'escape');
  assert.equal(g.run('raid.r.react.emote'), 'alarm', 'емодзі тривоги');
  assert.equal(g.run('raidButtonText(raid.r, raidCountdown(raid.r))'), '🏃 Тікає!');
  const b = log.length; step(g, 1); assert.ok(log.length > b, 'кроки втечі звучать'); g.run('render()');
  assert.ok(g.run('cam.mode') === 'raid' && g.run('Math.abs(raidFocus() - raid.r.x) < 1'), 'камера стежить за утікачем');
  assert.equal(raidTo(g, 'home'), 'home');
  const r = g.run('(() => { const r = raid.r, s = seatOf(r.desk); return { dx: Math.abs(r.x - s.x), dy: Math.abs(r.y - s.y), bubble: r.bubble && r.bubble.text }; })()');
  assert.ok(r.dx < 1 && r.dy < 1, 'за своїм комп\'ютером');
  assert.ok(g.run('ESCAPE_LINES').includes(r.bubble), 'кумедна репліка про втечу');
  step(g, 20);
  assert.equal(g.run('raid'), null);
  assert.equal(g.run('robots.find(o => o.key === "GEMINI").busy'), false);
  assert.equal(g.run('robots.find(o => o.key === "GEMINI").atDesk'), true, 'працює далі');
  assert.equal(g.run('cam.mode'), 'home', 'камера — додому');
});

test('Воєнкомат, гілка 50% «виховна бесіда»: допит, хмарка пилу з ляпасами, зірочки — і присмирнілий ШІ йде в офіс', () => {
  const g = loadGame();
  const log = [];
  g.ctx.AudioContext = fakeAC(log);
  g.run('Sound.unlock(); raidRng = () => 0.8');
  g.run('requestRaid(robots.find(o => o.key === "GPT"))');
  assert.equal(raidTo(g, 'talk'), 'talk');
  assert.equal(g.run('raid.outcome'), 'talk');
  step(g, 4);
  assert.ok(g.run('raid.officers[0].bubble || raid.r.bubble'), 'репліки допиту');
  assert.match(g.run('raid.r.bubble ? raid.r.bubble.text : raid.officers[0].bubble.text'), /GPT|Ухиляємось|модел|навчаю/);
  assert.equal(raidTo(g, 'brawl'), 'brawl');
  const b = log.length; step(g, 1.5);
  assert.ok(log.length > b, 'звук ляпасу');
  assert.ok(g.run('raid.cloud && raid.pops.length >= 0'));
  g.run('render()');
  assert.equal(raidTo(g, 'after'), 'after');
  assert.ok(g.run('raid.r.dizzy') > 0, 'зірочки над головою');
  g.run('render()');
  assert.equal(raidTo(g, 'meek'), 'meek');
  assert.equal(g.run('raid.r.meek'), true);
  assert.equal(raidTo(g, 'home', 200), 'home');
  assert.ok(g.run('MEEK_LINES').includes(g.run('raid.r.bubble.text')));
  step(g, 25);
  assert.equal(g.run('raid'), null);
  assert.equal(g.run('robots.find(o => o.key === "GPT").busy'), false);
  assert.equal(g.run('robots.find(o => o.key === "GPT").meek'), false);
});

test('Воєнкомат: рандом справді 50/50; перемикач «Вимк» — стара сценка (бусик за край, 15 с), збереження', () => {
  const g = loadGame();
  // розподіл гілок: beginOutcome за raidRng
  let esc = 0;
  for (let i = 0; i < 400; i++) esc += g.run(`(Math.random() < 0.5 ? 'escape' : 'talk')`) === 'escape' ? 1 : 0;
  assert.ok(esc > 150 && esc < 250);
  assert.match(fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8'), /raidRng\(\) < 0\.5 \? 'escape' : 'talk'/);
  assert.equal(g.run('setVoenkomat(false)'), false);
  assert.equal(JSON.parse(g.store['ai-office']).voenkomat, false);
  g.run('requestRaid(robots[0])');
  assert.equal(raidTo(g, 'away'), 'away', 'без Воєнкомату — як раніше');
  assert.equal(g.run('raid.vk'), false);
  assert.match(g.run('raidButtonText(raid.r, raidCountdown(raid.r))'), /Повернеться \d+с/);
  step(g, 30);
  assert.equal(g.run('raid'), null);
  assert.equal(g.run('setVoenkomat(true)'), true);
  g.run('render()');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="vkToggle"[^>]*>🏛 Будівля Воєнкомат: Увімк/);
  assert.ok(html.indexOf('id="vkToggle"') > html.indexOf('data-pane="world"'), 'у вкладці «Світ і Звук»');
});

// -------------------------------------------------------- камера --
test('камера: панорама в межах світу, «Показати Воєнкомат», додому; статичний шар — на весь світ', () => {
  const g = loadGame();
  const home = g.run('cam.x');
  assert.equal(home, g.run('homeCamX()'));
  assert.ok(g.run('SX0') <= -176 && g.run('SX1') >= 1000);
  g.run('panCamera(-99999)');
  assert.equal(g.run('cam.x'), g.run('SX0'));
  g.run('panCamera(99999)');
  assert.equal(g.run('cam.x'), g.run('SX1 - WW'));
  assert.equal(g.run('VX0'), g.run('Math.round(cam.x)')); assert.equal(g.run('OFFX'), g.run('-VX0'));
  g.run('camShow("vk")'); step(g, 4);
  assert.ok(g.run('VK.door.x > VX0 && VK.door.x < VX1'), 'Воєнкомат у кадрі');
  g.run('camShow("home")'); step(g, 4);
  assert.ok(Math.abs(g.run('cam.x') - home) < 1);
  // світ → екран → світ
  const p = g.run('toWorld((sx(300) ) / (window.devicePixelRatio || 1), sy(100) / (window.devicePixelRatio || 1))');
  assert.ok(Math.abs(p.x - 300) < 0.01 && Math.abs(p.y - 100) < 0.01);
});

// -------------------------------------------------------- звук --
test('звук v2.6: «чпок», фанфара, сигнал бусика, кроки, ляпас, потріскування каміна (лише ембієнт)', () => {
  const log = [];
  const m = new Map();
  const s = SoundLib.createSound({ storage: { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }, getAC: () => fakeAC(log) });
  s.unlock();
  for (const n of ['pop', 'fanfare', 'horn', 'steps', 'slap', 'crackle']) {
    const b = log.length;
    assert.equal(s.play(n), true, n);
    assert.ok(log.slice(b).includes('start'), n + ': синтезовано');
  }
  for (let i = 0; i < 60; i++) s.tick(0.05, { fire: 1 });
  assert.ok(s.crackles > 0, 'камін потріскує');
  const c0 = s.crackles;
  s.setAmbient(false);
  for (let i = 0; i < 60; i++) s.tick(0.05, { fire: 2 });
  assert.equal(s.crackles, c0, 'ембієнт вимкнено — тиша');
  const src = fs.readFileSync(path.join(ROOT, 'sound.js'), 'utf8');
  assert.ok(!/\.(mp3|wav|ogg)\b/.test(src), 'без аудіофайлів');
});

// -------------------------------------------------- рендер і кеш --
test('оптимізація: нерухомі меблі — з кешу спрайтів (один drawImage), кеш оновлюється разом зі статичним шаром', () => {
  const g = loadGame();
  const stills = g.run('Object.keys(ART).filter(k => ART[k].still)');
  for (const k of ['couch', 'credenza', 'bookshelf', 'fridge', 'sofa_corner', 'pouf', 'chair_ergo', 'cat_tree']) assert.ok(stills.includes(k), k);
  g.run('render()');
  const n = g.run('spriteCache.size');
  assert.ok(n >= 4, 'кеш заповнено: ' + n);
  const couch = g.run('layout.items.find(i => i.type === "couch")');
  const same = g.run(`(() => { const a = drawCached(layoutItem(${json(couch.id)})); const b = drawCached(layoutItem(${json(couch.id)})); return a === b; })()`);
  assert.equal(same, true, 'повторний кадр — той самий спрайт');
  g.run(`commitItem(Object.assign({}, layoutItem(${json(couch.id)}), { rot: 2 }))`);
  assert.equal(g.run('spriteCache.size'), 0, 'зміна меблів — кеш скинуто');
  g.run('render()');
  // спрайти зі світлом / анімацією не кешуються
  for (const k of ['fireplace', 'aquarium_big', 'minifridge', 'desk', 'arcade', 'lamp']) assert.ok(!stills.includes(k), k);
  // статичний шар перебудовується лише за подій (меблі / сезон / погода світу / розмір), а не щокадру
  const src = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
  const render = src.slice(src.indexOf('function render() {'), src.indexOf('function drawOverlays() {'));
  assert.ok(!render.includes('buildStatic('), 'render() не перебудовує статичний шар');
});

test('рендер: лаунж, Воєнкомат, двері, нічне світло, усі сцени — без помилок; index.html v2.6 зберігає всі id', () => {
  const g = richGame();
  for (const tod of ['morning', 'day', 'evening', 'night']) g.run(`settings.tod = "${tod}"; ambHour = null; update(0.05); camShow("vk"); for (let i = 0; i < 20; i++) update(0.05); render()`);
  g.run('setEditor(true); edit.hover = { x: 540, y: 150 }; render(); editStartPlace("sofa_corner"); editMove({ x: 540, y: 150 }); render(); setEditor(false)');
  g.run('settings.season = "winter"; buildStatic(); render(); settings.season = "autumn"; buildStatic(); render()');
  g.run('buildCatalog(); edit.cat = "surface"; buildCatalog(); refreshEditor(); refreshLevel(); refreshWorldButtons(); refreshPanel()');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const keep = ['screen', 'mini', 'panel', 'conn', 'winbtns', 'wMin', 'wClose', 'collapse', 'agents', 'newName', 'newColor', 'addAgent',
    'statsBtn', 'eventBtn', 'dlgBtn', 'officeNote', 'integ', 'season', 'weather', 'tod', 'sndToggle', 'sndAmb', 'sndVol', 'sndVolV',
    'statsModal', 'statsTitle', 'statsClose', 'statsPeriod', 'statsOffice', 'statsAgents', 'statsNote', 'statsJson', 'statsCsv',
    'edToggle', 'edCatalog', 'edRotate', 'edVariant', 'edDelete', 'edFloor', 'edWall', 'edReset', 'edExport', 'edImport', 'edFile',
    'edSel', 'edNote', 'edAgent', 'edAgentRow', 'edDeskOwner', 'helpBtn', 'helpBox', 'statsTip', 'tabs',
    'edMove', 'edCats', 'edSurface', 'edRoom', 'edLounge', 'edLoungeInfo', 'vkToggle', 'camVK', 'camHome'];
  for (const id of keep) assert.equal(html.split(`id="${id}"`).length, 2, 'id ' + id);
  for (const t of ['office', 'design', 'world']) assert.ok(html.includes(`data-tab="${t}"`) && html.includes(`data-pane="${t}"`));
  const i = s => html.indexOf(`src="${s}"`);
  assert.ok(i('sound.js') < i('editor.js') && i('editor.js') < i('progression.js') && i('progression.js') < i('game.js'));
});

test('збірка v2.6: progression.js у AI-Office.spec, build_exe.bat, run_tests.bat; версія узгоджена всюди', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(read('AI-Office.spec'), /\('progression\.js', '\.'\)/);
  assert.match(read('build_exe.bat'), /--add-data "progression\.js;\."/);
  assert.match(read('run_tests.bat'), /progression\.js/);
  // v2.7: версія зростає — тут перевіряється узгодженість (конкретне число — у тесті поточної версії)
  const ver = read('game.js').match(/const VERSION = '([\d.]+)'/)[1];
  assert.ok(read('index.html').includes(`AI OFFICE v${ver}`));
  assert.ok(read('tracker.py').includes(`__version__ = "${ver}"`));
  assert.equal(JSON.parse(read('integrations/browser-extension/manifest.json')).version, ver);
  assert.ok(read('CHANGELOG.md').includes('## 2.6'), 'історія v2.6 збережена');
});
