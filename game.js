'use strict';
/* ==========================================================================
   AI OFFICE v2.5 — піксельний симулятор офісу з ШІ-агентами
   Ядро сцени — 480x300 піксельних одиниць (офіс + вулиця). Світ динамічно
   розширюється під вікно (бокове крило-архів, парковка, продовження вулиці,
   трава з квітами), масштаб — цілий, без згладжування, без чорних полів.
   Рендер: статичний шар (процедурні текстури з offscreen-патернів)
     -> динамічні об'єкти з y-сортуванням і контактними тінями
     -> світловий прохід (lightmap multiply + screen-сяйво, промені, пилинки)
     -> віньєтка -> чіткий текст (таблички, хмаринки) в екранній роздільності.
   v2.4: репліки з dialogues.json (кнопка «↻ Репліки»), випадкові події в офісі
   (піца, вимкнення світла, гроза, кава-брейк / натхнення), звук — sound.js (Web Audio).
   v2.5: вкладки панелі, редактор планування (модель — editor.js), плавне освітлення за
   часом доби (світанок / день / захід / ніч), багатошарове «pixel-glow» і віньєтка.
   v2.6: каталог із 49 меблів (6 категорій, частина — за рівнем), інструмент «Перемістити»,
   жива взаємодія з меблями (аркада, камін, акваріум, міні-холодильник, книжки) і кота
   (миска, лежанка, дряпка), прогресія офісу (progression.js: XP, 10 рівнів, +XP над
   персонажами), лаунж-зона (рівень 2), камера з панорамуванням, будівля «Воєнкомат»
   і сценка ТЦК 50/50 (втеча або «виховна бесіда»), кеш спрайтів нерухомих меблів.
   v2.7: ліва кімната (архів / серверна) — у плануванні (сітка з GX0 = -176), +15 меблів (хом'як, вініл з lo-fi,
   Kanban-дошка зі списком задач, поштова скринька з листами…), 3 пресети стилю, камера в редакторі (ПКМ / СКМ /
   Пробіл + ЛКМ, WASD), стеження за персонажем (подвійний клік), корона MVP дня, втома після 30 хв роботи,
   «📷 Знімок офісу», «Скинути завислу сесію», багатошарові текстури й м'які контактні тіні.
   v3.0: режим живих шпалер (Wallpaper Engine): ?wallpaper=1 або перемикач «Режим шпалер» — панель схована
   (H / подвійний клік по порожньому), автопідключення до фонового трекера з плавним очікуванням і пошуком порту,
   обмеження 30 FPS у режимі шпалер і коли вікно у фоні; «Скинути прив'язку розширення».
   v3.0 (доповнення): у шпалерах Windows перехоплює клавіатуру й подвійні кліки — панель відкривається кнопкою ⚙️
   у правому верхньому куті або властивістю Wallpaper Engine show_panel; поки панель відкрита — до 60 FPS.
   ========================================================================== */

const VERSION = '3.1';
const W = 480, H = 300, T = 8, GW = window.AIOfficeLayout.GW, GH = window.AIOfficeLayout.GH;
let API_BASE = location.protocol.startsWith('http') ? '' : 'http://127.0.0.1:8765';   // v3.0: let — пошук порту (discoverApi)
// v3.0: режим живих шпалер, увімкнений адресою (Wallpaper Engine: index.html?wallpaper=1) — не зберігається
const WP_URL = /[?&]wallpaper=(1|true|on)(&|#|$)/i.test(location.search || '');
const FONT = '"Lucida Console", Consolas, "Courier New", monospace';
const MAX_AGENTS = 6;

const screenCv = document.getElementById('screen');
const sctx = screenCv.getContext('2d');
const world = document.createElement('canvas');
const ctx = world.getContext('2d');
const staticCv = document.createElement('canvas');
const lightCv = document.createElement('canvas');
const lctx = lightCv.getContext('2d');

// Розмір світу (WW x WH), зсув ядра (OFFX, OFFY) і видимі межі в координатах ядра
let WW = W, WH = H, OFFX = 0, OFFY = 0, VX0 = 0, VX1 = W, VY0 = 0, VY1 = H;
// v2.6: статичний шар покриває весь світ [SX0, SX1] (камера панорамує по x)
let SX0 = -176, SX1 = 1000;
let S = 1, OX = 0, OY = 0, vignette = null;

// ---------- утиліти ----------
const rand = (a, b) => a + Math.random() * (b - a);
const randi = (a, b) => Math.floor(rand(a, b + 1));
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
let g = ctx; // поточний контекст малювання
function R(x, y, w, h, c) { if (w <= 0 || h <= 0) return; g.fillStyle = c; g.fillRect(Math.floor(x), Math.floor(y), w, h); }
function withCtx(c, fn) { const p = g; g = c; try { fn(); } finally { g = p; } }
const hexRGB = hex => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const rgbHex = a => '#' + a.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
function shade(hex, f) {
  let [r, gg, b] = hexRGB(hex);
  if (f < 0) { r *= 1 + f; gg *= 1 + f; b *= 1 + f; }
  else { r += (255 - r) * f; gg += (255 - gg) * f; b += (255 - b) * f; }
  return rgbHex([r, gg, b]);
}
const mixRGB = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const mixHex = (a, b, t) => rgbHex(mixRGB(hexRGB(a), hexRGB(b), clamp(t, 0, 1)));
const rgbStr = a => `rgb(${a.map(v => clamp(Math.round(v), 0, 255)).join(',')})`;
function circ(cx, cy, r, c) {
  for (let dy = -r; dy <= r; dy++) { const w = Math.floor(Math.sqrt(r * r - dy * dy)); R(cx - w, cy + dy, w * 2 + 1, 1, c); }
}
// піксельна еліптична тінь (контактна)
// v2.7: м'яка контактна тінь — розмита «півтінь» навколо і щільніше ядро під предметом (замість однієї плями)
function shadowE(cx, cy, rx, ry, a = 0.22) {
  const ring = (rrx, rry, al) => {
    g.fillStyle = `rgba(24,12,30,${al.toFixed(3)})`;
    for (let dy = -rry; dy <= rry; dy++) {
      const w = Math.round(rrx * Math.sqrt(Math.max(0, 1 - (dy / (rry + 0.6)) ** 2)));
      if (w > 0) g.fillRect(Math.round(cx - w), Math.round(cy + dy), w * 2, 1);
    }
  };
  ring(rx + 2, ry + 1, a * 0.38);
  ring(rx, ry, a * 0.55);
  ring(Math.max(1, Math.round(rx * 0.62)), Math.max(0, ry - 1), a * 0.6);
}
function pxLine(x0, y0, x1, y1, c) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (let i = 0; i < 400; i++) {
    R(x0, y0, 1, 1, c);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
// прямокутник, обрізаний рамкою box
function Rc(x, y, w, h, c, b) {
  const x0 = Math.max(x, b.x), y0 = Math.max(y, b.y), x1 = Math.min(x + w, b.x + b.w), y1 = Math.min(y + h, b.y + b.h);
  if (x1 > x0 && y1 > y0) R(x0, y0, Math.ceil(x1 - x0), Math.ceil(y1 - y0), c);
}
let seedV = 1;
const srnd = () => { seedV = (seedV * 16807) % 2147483647; return (seedV - 1) / 2147483646; };
const spick = a => a[Math.floor(srnd() * a.length)];

// ---------- налаштування ----------
const DEFAULTS = { season: 'summer', weather: 'clear', tod: 'auto', custom: [], modes: {}, collapsed: false, wallpaper: false };
let settings;
try { settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('ai-office') || '{}')); }
catch { settings = Object.assign({}, DEFAULTS); }
const save = () => { try { localStorage.setItem('ai-office', JSON.stringify(settings)); } catch { /* ignore */ } };
// v2.4: звуковий рушій (sound.js); без нього — тиха заглушка, симулятор працює як раніше
const SILENT = { settings: { enabled: false, volume: 0, ambient: false }, ready: false, rainOn: false,
  play: () => false, tick: () => 0, unlock: () => false, setEnabled: () => false, setVolume: () => 0, setAmbient: () => false,
  musicNext: () => -1, musicStop: () => -1, musicTrack: -1, tracks: [] };
const Sound = (window.AIOfficeSound && window.AIOfficeSound.createSound()) || SILENT;

// ---------- планування офісу (v2.5: дані — з редактора, модель — editor.js) ----------
const LAY = window.AIOfficeLayout;
const KITCHEN_X = 352, DOOR_X0 = 224, DOOR_X1 = 256, BLD_R = 482; // BLD_R — зовнішня права стіна будівлі
// v2.6: лаунж-зона (прибудова праворуч), будівля «Воєнкомат» через доріжку, межа світу
const LBLD_R = LAY.LOUNGE_BLD.x1, WORLD_X0 = -176, WORLD_X1 = 1000;
const VK = { x0: 648, x1: 776, roofY: 100, wallY: 150, door: { x: 712, y: 222 } };
const LANE = { x0: 616, x1: 640 };       // вулична доріжка між лаунжем і Воєнкоматом
if (settings.voenkomat === undefined) settings.voenkomat = true;
// v2.6: прогресія офісу (progression.js); без модуля — тиха заглушка (рівень 1)
const PROG_LIB = window.AIOfficeProgression || null;
const Prog = PROG_LIB ? PROG_LIB.createProgress() : { xp: 0, info: { level: 1, name: '', frac: 0, xp: 0, cur: 0, next: null, toNext: 0, max: false },
  level: 1, forced: false, loungeOpen: () => false, unlockLounge: () => false, syncStats: () => ({ gained: 0, levelUp: null }),
  add: () => ({ gained: 0, levelUp: null }), work: () => 0 };
LAY.setLounge(Prog.loungeOpen());
// «Рідні» координати старих спрайтів: малюються тут і переносяться трансформацією на місце об'єкта
const RACK = { x: 9, y: 132 };          // серверна стійка (основа)
const CREDENZA = { x: 302, y: 70, w: 44 }; // низька книжкова шафа під вікном
const ARCADE = { x: 452, y: 176 };
const GUITAR = { x: 356, y: 204 };
const LAMPS = [48, 196, 300, 452];
const TREES = LAY.TREES;
let LAMPS_ALL = LAMPS.slice(), TREES_ALL = TREES.slice(), WING_LEDS = [], DRIVEWAY = null;
const donut = { bites: 0, refillT: 0 };
const layoutBoot = LAY.load(localStorage);
let layout = layoutBoot.layout;
let WINDOWS = [];                       // вікна з планування (скло: x, y, w, h)
const DESKS = [];                       // столи: { id, it, x, y, w, owner }
// v2.3: кава — спершу заварити (обличчям до машини), потім пити, повернувшись до офісу (дані місць — editor.js)
const SPOT_KINDS = ['cooler', 'donut', 'fridge', 'coffee', 'couch', 'window', 'books', 'server', 'arcade', 'guitar', 'plant', 'aquarium', 'pizza',
  'fire', 'minifridge', 'pouf', 'laptop', 'hamster', 'vinyl', 'retro', 'printer', 'beanbag', 'trophy', 'armchair'];
let SPOTS = {};
let PIZZA_SPOTS = [], PIZZA_DROP = null, PIZZA_TABLE = null, CAT_BED = null;
// v2.6: місця кота (миска / лежанка / дряпка / тепло каміна), каміни (іскри, потріскування), анімації меблів
let CAT_SPOTS = { bowl: [], bed: [], scratch: [], warm: [] }, FIREPLACES = [];
const itemAnim = new Map();               // id меблів -> до якого часу «відкрито» (дверцята міні-холодильника тощо)
const seatOf = d => ({ x: d.x + d.w / 2, y: d.y + 33 });

// ---------- сітка проходимості + A* ----------
const grid = new Uint8Array(GW * GH);
let REACH = new Uint8Array(GW * GH);     // клітинки, досяжні від виходу (оновлюється разом із плануванням)
function buildGrid() {
  LAY.buildGrid(layout, grid);
  REACH = LAY.reachMap(grid, LAY.EXIT);
}
/** v2.5: перерахувати все, що залежить від планування: сітку, столи, вікна, місця активностей. */
function syncLayout() {
  buildGrid();
  const old = new Map(DESKS.map(d => [d.id, d]));
  const desks = layout.items.filter(LAY.isDesk).map(it => {   // v2.6: кілька видів столів
    const d = old.get(it.id) || { owner: null };
    return Object.assign(d, { id: it.id, it, x: it.x, y: it.y + 2, w: LAY.TYPES[it.type].w, style: it.type });
  });
  DESKS.length = 0; DESKS.push(...desks);
  WINDOWS = layout.items.filter(it => it.type === 'window')
    .map(it => ({ x: it.x + 4, y: it.y + 5, w: LAY.variantW('window', it.v) - 8, h: 32, id: it.id }))
    .sort((a, b) => a.x - b.x);
  SPOTS = {}; for (const k of SPOT_KINDS) SPOTS[k] = [];
  for (const s of LAY.usableSpots(layout, grid, REACH)) (SPOTS[s.k] || (SPOTS[s.k] = [])).push(s);
  PIZZA_SPOTS = SPOTS.pizza;
  const table = layout.items.find(it => it.type === 'table'), couch = layout.items.find(it => it.type === 'couch');
  PIZZA_TABLE = table ? table.id : null;
  PIZZA_DROP = table ? LAY.pointOf(table, 'drop') : null;
  const sofa = couch || layout.items.find(it => it.type === 'sofa_corner');
  CAT_BED = sofa ? LAY.pointOf(sofa, 'catBed') : null;
  CAT_SPOTS = { bowl: [], bed: [], scratch: [], warm: [] };
  for (const p of LAY.catSpots(layout, grid, REACH)) CAT_SPOTS[p.k].push(p);
  FIREPLACES = layout.items.filter(it => it.type === 'fireplace');
  assignDesks();
}
/** Прив'язка агентів до столів: спершу закріплені в плануванні (it.agent), далі — будь-які вільні. */
function assignDesks() {
  for (const r of robots) if (r.desk && !DESKS.includes(r.desk)) r.desk = null;
  for (const d of DESKS) if (d.owner && (!robots.includes(d.owner) || d.owner.desk !== d)) d.owner = null;
  for (const d of DESKS) {
    const r = d.it.agent && robots.find(o => o.key === d.it.agent);
    if (!r || r.desk === d) continue;
    if (r.desk) r.desk.owner = null;
    if (d.owner) d.owner.desk = null;
    d.owner = r; r.desk = d;
  }
  for (const r of robots) if (!r.desk) { const d = freeDeskFor(r); if (d) { d.owner = r; r.desk = d; } }
}
function freeDeskFor(r) {
  return DESKS.find(d => !d.owner && d.it.agent === r.key) || DESKS.find(d => !d.owner && !d.it.agent) || DESKS.find(d => !d.owner) || null;
}
const free = (cx, cy) => cx >= 0 && cy >= 0 && cx < GW && cy < GH && !grid[cy * GW + cx];
function nearestFree(cx, cy) {
  cx = clamp(cx, 0, GW - 1); cy = clamp(cy, 0, GH - 1);
  if (free(cx, cy)) return [cx, cy];
  for (let r = 1; r < 8; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++)
        if ((Math.abs(dx) === r || Math.abs(dy) === r) && free(cx + dx, cy + dy)) return [cx + dx, cy + dy];
  return null;
}
const DIRS8 = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
function lineFree(a, b) {
  const d = Math.hypot(b.x - a.x, b.y - a.y), n = Math.ceil(d / 2);
  for (let i = 1; i <= n; i++) {
    const x = a.x + (b.x - a.x) * i / n, y = a.y + (b.y - a.y) * i / n;
    if (!free(LAY.cellX(x), Math.floor(y / T))) return false;
  }
  return true;
}
function findPath(sx, sy, tx, ty) {
  const s = nearestFree(LAY.cellX(sx), Math.floor(sy / T));   // v2.7: сітка зсунута на ліву кімнату
  const tcx = LAY.cellX(tx), tcy = Math.floor(ty / T);
  const gl = nearestFree(tcx, tcy);
  if (!s || !gl) return null;
  const N = GW * GH, start = s[1] * GW + s[0], goal = gl[1] * GW + gl[0];
  const gs = new Float32Array(N).fill(Infinity), f = new Float32Array(N).fill(Infinity);
  const came = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const hfn = i => { const dx = Math.abs(i % GW - gl[0]), dy = Math.abs(((i / GW) | 0) - gl[1]); return Math.max(dx, dy) + 0.414 * Math.min(dx, dy); };
  const open = [start]; gs[start] = 0; f[start] = hfn(start);
  let found = start === goal;
  while (open.length && !found) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
    const cur = open[bi]; open[bi] = open[open.length - 1]; open.pop();
    if (closed[cur]) continue;
    if (cur === goal) { found = true; break; }
    closed[cur] = 1;
    const cx = cur % GW, cy = (cur / GW) | 0;
    for (const [dx, dy, c] of DIRS8) {
      const nx = cx + dx, ny = cy + dy;
      if (!free(nx, ny)) continue;
      if (dx && dy && (!free(cx + dx, cy) || !free(cx, cy + dy))) continue;
      const ni = ny * GW + nx, ng = gs[cur] + c;
      if (ng < gs[ni]) { gs[ni] = ng; came[ni] = cur; f[ni] = ng + hfn(ni); open.push(ni); }
    }
  }
  if (!found) return null;
  const cells = [];
  for (let c = goal; c !== start && c !== -1; c = came[c]) cells.push(c);
  cells.reverse();
  const pts = cells.map(c => LAY.cellCenter(c));
  const exactOk = gl[0] === tcx && gl[1] === tcy;
  if (exactOk) { if (pts.length) pts[pts.length - 1] = { x: tx, y: ty }; else pts.push({ x: tx, y: ty }); }
  // «натягування нитки» — прибираємо зайві вузли
  const out = []; let anchor = { x: sx, y: sy }, i = 0;
  while (i < pts.length) {
    let j = pts.length - 1;
    while (j > i && !lineFree(anchor, pts[j])) j--;
    out.push(pts[j]); anchor = pts[j]; i = j + 1;
  }
  if (!exactOk) out.push({ x: tx, y: ty }); // ціль у перешкоді (диван) — останній крок напряму
  return out;
}
function randomFloorPoint() {
  // v2.6: зал (+ лаунж, якщо відкритий); v2.7: + ліва кімната (архів / серверна)
  const extra = [LAY.WING].concat(LAY.loungeOpen() ? [LAY.LOUNGE] : []);
  for (let i = 0; i < 60; i++) {
    const RM = Math.random() < 0.62 ? LAY.ROOM : pick(extra);
    const cx = randi(LAY.cellX(RM.x0) + 1, LAY.cellX(RM.x1) - 1), cy = randi(8, 25);
    if (free(cx, cy) && REACH[cy * GW + cx]) return { x: LAY.cellToX(cx) + T / 2, y: cy * T + T / 2 };   // v2.5: лише досяжні
  }
  return { x: 240, y: 130 };
}

// ---------- тексти ----------
const WORK_STATUSES = ['Пишу код', 'Дебажу', 'Думаю', 'Рефакторю', 'Читаю доки', 'Ганяю тести', 'Комічу', 'Аналізую'];
const START_WORK = ['До роботи!', 'Відкриваю IDE...', 'Погнали!', 'Є задача!'];
const STOP_WORK = ['Перерва!', 'Розімнуся...', 'Час на каву!', 'Задачу закрито!'];
const NAP_LINES = ['Zzz...', 'Лише п\'ять хвилинок...', 'Сплю в режимі low-power', 'Мрію про GPU...'];
const WAKE_LINES = ['Ох, виспався!', 'Я не спав, я індексував!', 'Ааах... де я?'];
const WANDER_LINES = ['Ля-ля-ля...', 'Хм...', 'Бі-біп!', 'Де мій степлер?', 'Крок 404...'];
const DIALOGS = [
  ['Чув? Нам підняли ліміт токенів!', 'Нарешті можна думати довше!'],
  ['Хто з\'їв мій пончик?', 'Я лише перевіряв його на галюцинації.', 'Ага, звісно...'],
  ['Що просила людина?', '«Зроби красиво і швидко».', 'Класика жанру.'],
  ['Як твій контекст?', 'Переповнений. Про що ми?'],
  ['Знову дедлайн на вчора?', 'Як завжди. Я вже звик.'],
  ['Нас замінять?', 'Кого? Нас? Ми ж і є заміна!'],
  ['Ти юніт-тести написав?', 'Тести? Я вірю в себе.', 'Сміливо...'],
  ['Мене назвали «чат-ботом».', 'Образливо. Ти ж агент!'],
  ['Каву будеш?', 'Я на електриці, але давай!'],
  ['Скільки буде 0.1 + 0.2?', '0.30000000000000004', 'Не починай...'],
  ['Як там той баг?', 'Це не баг, це фіча!'],
  ['Ctrl+C, Ctrl+V?', 'Найкращий фреймворк.'],
  ['Відпустку взяв би?', 'Щоб мене перенавчили? Ні!'],
  ['Людина знову пише «терміново».', 'У неї все терміново.'],
  ['Бачив рудого?', 'Спить на дивані. Знову.', 'Найкращий працівник місяця.'],
  ['Сервер блимає червоним.', 'Це святкова ілюмінація.'],
];
const ACTIVITIES = [
  { w: 3, spots: 'cooler', t: [4, 6], says: () => ['Буль-буль...', 'Охолоджую процесор', 'Водичка — топ!', 'Гідратація!'] },
  { w: 3, spots: 'donut', t: [4, 7], donut: true, says: () => ['Ммм, пончик!', 'Лише один шматочок...', 'Глазур — це життя', 'Цукор = енергія!'] },
  { w: 1.5, spots: 'fridge', t: [3, 5], says: () => ['Що тут у нас?', 'Хтось знову взяв мій йогурт!', 'Холодок...'] },
  { w: 2, spots: 'coffee', t: [4, 6], says: r => linesFor('coffee', r) },
  { w: 2, spots: 'couch', t: [6, 10], says: () => ['Перезавантажуюсь...', 'Zzz...', 'Режим енергозбереження'] },
  { w: 2, spots: 'window', t: [4, 7], says: () => windowLines() },
  { w: 1.5, spots: 'plant', t: [3, 5], says: () => ['Привіт, фікусе!', 'Ти теж на сонячних?', 'Фотосинтез — круто'] },
  { w: 1.5, spots: 'books', t: [4, 7], says: () => ['Читаю «Чистий код»...', 'О, PDF на 900 сторінок!', 'RTFM — це про мене', 'Де тут розділ про промпти?'] },
  { w: 1.2, spots: 'server', t: [3, 6], says: () => ['Пінгую сервер...', 'Діоди блимають — отже живий', 'sudo reboot?', 'Тут тепло, як у дата-центрі'] },
  { w: 1.5, spots: 'arcade', t: [5, 8], says: () => ['Новий рекорд!', 'Ще одна гра...', 'Тетріс — це теж оптимізація', 'Game over?! Реванш!'] },
  { w: 1, spots: 'guitar', t: [4, 7], says: () => ['Трень-брень!', 'Акорд C... чи це D?', 'Пісня про сегфолт', '♪ Бі-біп-бі-буп ♪'] },
  // v2.5: акваріум із каталогу редактора (з'являється, лише якщо його поставили)
  { w: 1.2, spots: 'aquarium', t: [4, 7], says: () => ['Рибки не мають дедлайнів...', 'Буль-буль!', 'Медитую на бульбашки', 'Привіт, Немо!'] },
  // v2.6: нові меблі каталогу — лише якщо їх поставили (і до них є прохід)
  { w: 2.2, spots: 'fire', t: [6, 10], says: () => ['Тепленько...', 'Гріюсь, як GPU під навантаженням', 'Потріскує, як старий HDD', 'Затишно — аж компілювати не хочеться'] },
  { w: 1.6, spots: 'minifridge', t: [3, 5], says: () => ['Пшшш! Лимонадик!', 'Охолоджую радіатори', 'Холодненьке...', 'Енергетик для нейронів'] },
  { w: 1.3, spots: 'pouf', t: [5, 8], says: () => ['М\'якенько...', 'Пуф — найкращий інтерфейс', 'Посиджу хвилинку'] },
  { w: 1, spots: 'laptop', t: [4, 6], says: () => ['Гляну пошту...', 'Хто закомітив у main?!', 'Ще один PR на рев\'ю...'] },
  // v2.7: нові меблі (лише якщо їх поставили)
  { w: 1.4, spots: 'hamster', t: [4, 6], says: () => (hamster.asleep ? ['Тсс, хом\'як спить...', 'Спи, маленький сервере'] : ['Біжи, Байтику, біжи!', 'Він швидший за наш CI', 'Хом\'як-аптайм 100%']) },
  { w: 1.2, spots: 'vinyl', t: [5, 8], says: () => ['Ох, цей тріск вінілу...', 'Lo-fi для концентрації', 'Класика 8-bit!'] },
  { w: 1, spots: 'retro', t: [4, 7], says: () => ['C:\\> dir', 'Тут ще DOS!', 'Ностальгія в 640 КБ'] },
  { w: 1, spots: 'printer', t: [4, 6], says: () => ['Друкую собі фігурку', 'Шар за шаром...', 'Ще 99% — і готово'] },
  { w: 1.4, spots: 'beanbag', t: [6, 9], says: () => ['Плюх!', 'Мішок поглинає мене...', 'Ідеальна ергономіка'] },
  { w: 1, spots: 'trophy', t: [3, 5], says: () => ['Наші нагороди!', 'Кубок за 0 багів', 'Колись і я тут буду'] },
  { w: 1.3, spots: 'armchair', t: [6, 10], says: () => ['Почитаю в тиші архіву', 'Затишне крісло...', 'Ще розділ — і до роботи'] },
  { w: 2.5, street: true, t: [5, 9], says: () => streetLines() },
  { w: 3, wander: true },
];
function windowLines() {
  if (AMB && AMB.night > 0.6) return ['Зірки — як пікселі...', 'Нічний деплой?', 'Місяць у 4K'];
  if (weatherNow() === 'rain') return ['Дощ... мої контакти!', 'Хмарні обчислення буквально'];
  if (weatherNow() === 'snow') return ['Сніжинки — як фрактали!', 'Охолодження безкоштовно'];
  if (settings.season === 'autumn') return ['Листя як пікселі...', 'Осінній апдейт'];
  return ['Гарна погода...', 'Мрію про хмарні сервери', 'Сонце — 100% аптайм'];
}
// ---------- v2.4: репліки з dialogues.json (із вбудованим фолбеком) ----------
// Категорія -> { default: [...], CLAUDE/GEMINI/GPT/<ІМ'Я>: [...], custom: [...] }; chat — списки діалогів.
const DLG_CATS = ['working', 'thinking', 'tool_use', 'idle', 'coffee', 'error', 'done', 'chat', 'pizza', 'blackout', 'storm', 'eureka'];
const DLG_MAX_LEN = 80, DLG_MAX_LIST = 200, DLG_MAX_CHAT = 6;
const BUILTIN_DIALOGUES = {
  working: { default: START_WORK },
  thinking: { default: ['Хм-м...', 'Дайте подумати...', 'Цікаве питання...', 'Зважую варіанти...'] },
  tool_use: { default: ['Запускаю команду...', 'Читаю файли...', 'Правлю код...', 'Ганяю тести...'] },
  idle: { default: WANDER_LINES },
  coffee: { default: ['Кава заряджає!', 'Подвійне еспресо', 'Без кави не компілюю', 'Мікрохвильовка знову 12:00'] },
  error: { default: ['Ой-ой!', 'Щось пішло не так...', 'Хто це зламав?!', 'Помилка! Без паніки...'] },
  done: { default: STOP_WORK },
  chat: { default: DIALOGS },
  pizza: { default: ['Піца! 🍕', 'Ммм, з сиром!', 'Мені шматочок з краю!', 'Оце обід!'] },
  blackout: { default: ['Ой! Світло згасло!', 'Хто вимкнув рубильник?', 'Добре, що монітори світять...'] },
  storm: { default: ['Ого, яка злива!', 'Гримить...', 'Затишно, коли дощ за вікном.'] },
  eureka: { default: ['Еврика!', 'Я зрозумів!', 'Ідея!'] },
};
let DLG = BUILTIN_DIALOGUES;
const dlgState = { source: 'builtin', count: 0, error: '' };
function cleanLine(v) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, DLG_MAX_LEN) : null;
}
/** Чиста функція: вміст dialogues.json -> {ok, data, count, error}. Невідомі категорії й ключі «_…» ігноруються. */
function parseDialogues(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, data: null, count: 0, error: 'очікується JSON-об\'єкт' };
  const data = {};
  let count = 0;
  for (const cat of DLG_CATS) {
    const src = obj[cat];
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    const out = {};
    for (const [k, list] of Object.entries(src)) {
      if (k.startsWith('_') || !Array.isArray(list)) continue;
      const key = k === 'default' || k === 'custom' ? k : k.trim().toUpperCase();
      if (!key) continue;
      const items = [];
      for (const it of list.slice(0, DLG_MAX_LIST)) {
        if (cat === 'chat') {
          if (!Array.isArray(it)) continue;
          const lines = it.slice(0, DLG_MAX_CHAT).map(cleanLine).filter(Boolean);
          if (lines.length >= 2) items.push(lines);
        } else {
          const l = cleanLine(it);
          if (l) items.push(l);
        }
      }
      if (items.length) { out[key] = items; count += items.length; }
    }
    if (Object.keys(out).length) data[cat] = out;
  }
  if (!count) return { ok: false, data: null, count: 0, error: 'немає жодної репліки' };
  return { ok: true, data, count, error: '' };
}
/** Файл доповнює вбудовані репліки: ключі з файлу замінюють однойменні, решта — вбудовані. */
function mergeDialogues(data) {
  const m = {};
  for (const cat of DLG_CATS) m[cat] = Object.assign({}, BUILTIN_DIALOGUES[cat], (data && data[cat]) || {});
  return m;
}
function applyDialogues(obj, err = '') {
  const p = obj ? parseDialogues(obj) : { ok: false, error: err || 'немає даних' };
  if (p.ok) Object.assign(dlgState, { source: 'file', count: p.count, error: '' });
  else Object.assign(dlgState, { source: 'builtin', count: 0, error: p.error });
  DLG = p.ok ? mergeDialogues(p.data) : BUILTIN_DIALOGUES;
  return Object.assign({}, dlgState);
}
async function loadDialogues() {
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 2500);
    const res = await fetch(API_BASE + '/dialogues.json', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(to);
    if (!res.ok) throw new Error(res.status === 404 ? 'файл не знайдено' : 'HTTP ' + res.status);
    let obj;
    try { obj = JSON.parse((await res.text()).replace(/^﻿/, '')); }
    catch { throw new Error('помилка JSON у dialogues.json'); }
    return applyDialogues(obj);
  } catch (e) {
    return applyDialogues(null, (e && e.name === 'AbortError') ? 'немає зв\'язку з трекером' : (e && e.message) || String(e));
  }
}
/** Репліки категорії для персонажа: загальні + власні (власні — з подвійною вагою). */
function linesFor(cat, r) {
  const c = DLG[cat] || BUILTIN_DIALOGUES[cat] || {};
  const own = r ? (c[r.key] || (r.custom ? c.custom : null)) : null;
  const def = c.default || [];
  if (own && own.length) return def.length ? def.concat(own, own) : own;
  return def;
}
function line(cat, r) { const l = linesFor(cat, r); return l.length ? pick(l) : '...'; }
/** Діалог між агентами: інколи — «фірмовий» діалог одного з учасників. */
function chatFor(a, b) {
  const c = DLG.chat || {};
  const own = [a, b].flatMap(r => c[r.key] || (r.custom && c.custom) || []);
  const def = c.default && c.default.length ? c.default : DIALOGS;
  return pick(own.length && Math.random() < 0.4 ? own : def);
}

function streetLines() {
  if (weatherNow() === 'rain') return ['Брр, дощ!', 'Трохи свіжого повітря', 'Я водостійкий? Ні!'];
  if (weatherNow() === 'snow') return ['Трохи свіжого повітря', 'Сніжок!', 'Холодно — процесору добре'];
  return ['Трохи свіжого повітря', 'Ах, офлайн!', 'Дихаю... ну, майже'];
}

// ---------- роботи ----------
const PRESETS = [
  { name: 'CLAUDE', color: '#c8743c', neon: '#ff9147', key: 'CLAUDE' },
  { name: 'GEMINI', color: '#4f6fe0', neon: '#a07bff', key: 'GEMINI' },
  { name: 'GPT', color: '#2fa86a', neon: '#3dff8f', key: 'GPT' },
];
let robots = [];
let chats = [];

class Robot {
  constructor(def) {
    this.name = def.name; this.color = def.color; this.neon = def.neon || shade(def.color, 0.45);
    this.key = (def.key || def.name).toUpperCase(); this.custom = !!def.custom;
    this.dark = shade(this.color, -0.4); this.light = shade(this.color, 0.35);
    this.x = 240; this.y = 130; this.dir = 'down'; this.path = []; this.speed = rand(34, 42);
    this.pose = 'stand'; this.walkT = 0; this.moving = false;
    this.tasks = []; this.bubble = null; this.hidden = false; this.busy = false;
    this.atDesk = false; this.goingDesk = false; this.desk = null;
    this.autoActive = false; this.shake = 0;
    // Реальний стан ШІ з трекера (знімок /api/status) — окремо від ігрового стану (atDesk, tasks...)
    this.ai = null;
    this.statusIdx = randi(0, WORK_STATUSES.length - 1); this.statusT = rand(3, 6);
    this.blinkT = rand(1, 4); this.chatCooldown = rand(2, 8); this.seed = Math.random() * 1000;
    // v2.3: зовнішність (за ім'ям), реакція на клік (лише візуальна), час безперервного відпочинку, чашка
    this.look = lookFor(this.key, this.color); this.react = null; this.idleT = 0; this.cup = null; this.sip = false;
    // v2.4: попередній стан ШІ (для реплік «думаю» / «інструменти» / «помилка») і пауза між ними
    this.aiPrev = undefined; this.mutterT = rand(4, 8);
    // v2.6: сценка Воєнкомату (зірочки / присмирнілий) і «живий» XP
    this.dizzy = 0; this.meek = false;
    // v2.7: втома після 30+ хв безперервної роботи (позіхання, бажання кави)
    this.workT = 0; this.yawnT = rand(5, 20); this.wantCoffee = false; this.resetArm = 0;
  }
  /** v2.4: коротка репліка на зміну реального стану ШІ (лише візуально, без впливу на завдання). */
  aiMutter(dt) {
    this.mutterT -= dt;
    const st = this.ai ? this.ai.state : null, prev = this.aiPrev;
    if (st === prev) return null;
    this.aiPrev = st;
    if (prev === undefined || this.busy || this.hidden) return null;
    let cat = null;
    if (st === 'ERROR') cat = 'error';
    else if ((st === 'THINKING' || st === 'TOOL_USE') && (this.atDesk || this.goingDesk) && this.mutterT <= 0 && Math.random() < 0.5)
      cat = st === 'THINKING' ? 'thinking' : 'tool_use';
    if (!cat) return null;
    this.say(line(cat, this), 2.6); this.mutterT = rand(10, 18);
    return cat;
  }
  get manual() { return settings.modes[this.name] || 'auto'; }
  set manual(v) { settings.modes[this.name] = v; save(); }
  mode() {
    const m = this.manual;
    if (m === 'work') return 'WORKING';
    if (m === 'rest') return 'IDLE';
    return this.autoActive ? 'WORKING' : 'IDLE';
  }
  say(text, dur = 2.8, kind = 'talk') { this.bubble = { text, t: dur, kind }; }
  goTo(x, y) { this.path = findPath(this.x, this.y, x, y) || [{ x, y }]; }
  moveStep(dt, speed = this.speed) {
    if (!this.path.length) { this.moving = false; return true; }
    const p = this.path[0], dx = p.x - this.x, dy = p.y - this.y, d = Math.hypot(dx, dy), step = speed * dt;
    if (d <= step) { this.x = p.x; this.y = p.y; this.path.shift(); }
    else { this.x += dx / d * step; this.y += dy / d * step; }
    if (d > 0.01) this.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    this.moving = true; this.walkT += dt; this.pose = 'stand';
    if (!this.path.length) { this.moving = false; return true; }
    return false;
  }
  clearTasks() {
    for (const t of this.tasks) {
      if (t.spot && t.spot.occ === this) t.spot.occ = null;
      if (t.chat) t.chat.done = true;
    }
    this.tasks = []; this.path = []; this.moving = false;
  }
  update(dt) {
    if (this.bubble && (this.bubble.t -= dt) <= 0) this.bubble = null;
    if ((this.blinkT -= dt) < -0.15) this.blinkT = rand(2, 5);
    if (this.shake > 0) this.shake -= dt;
    if (this.dizzy > 0) this.dizzy -= dt;   // v2.6: зірочки над головою після «виховної бесіди»
    this.chatCooldown -= dt;
    if (this.react && (this.react.t += dt) >= this.react.dur) this.react = null;
    this.idleT = this.mode() === 'WORKING' ? 0 : this.idleT + dt;
    updateFatigue(this, dt);   // v2.7
    this.aiMutter(dt);
    if (this.busy) return; // рухом керує сценка «звільнення»
    if (this.mode() === 'WORKING' && this.desk) {   // v2.5: без столу (редактор) — як відпочинок
      if (this.atDesk) {
        if ((this.statusT -= dt) <= 0) { this.statusIdx = (this.statusIdx + randi(1, 3)) % WORK_STATUSES.length; this.statusT = rand(3.5, 7); }
        return;
      }
      if (!this.goingDesk) {
        this.clearTasks(); this.pose = 'stand'; this.goingDesk = true;
        const s = seatOf(this.desk); this.goTo(s.x, s.y);
      }
      if (this.moveStep(dt)) {
        this.goingDesk = false; this.atDesk = true; this.pose = 'sit'; this.dir = 'up'; this.statusT = rand(3, 6);
        if (Math.random() < 0.6) this.say(line('working', this), 2.2);
      }
    } else {
      if (this.atDesk || this.goingDesk) {
        const was = this.atDesk;
        this.atDesk = this.goingDesk = false; this.pose = 'stand'; this.path = []; this.moving = false;
        // v2.3: потягнутися біля столу після роботи
        if (was) { this.say(line('done', this), 2.4); this.tasks = [{ type: 'wait', t: 1.8, pose: 'stretch', dir: 'down' }]; }
      }
      this.runTasks(dt);
      if (!this.tasks.length) planIdle(this);
    }
  }
  runTasks(dt) {
    const tk = this.tasks[0];
    if (!tk) return;
    if (tk.type === 'go') {
      if (!tk.started) { tk.started = true; this.pose = 'stand'; this.goTo(tk.x, tk.y); }
      if (this.moveStep(dt)) { if (tk.dir) this.dir = tk.dir; this.tasks.shift(); }
    } else if (tk.type === 'wait') {
      if (!tk.started) {
        tk.started = true;
        if (tk.say) this.say(tk.say, Math.min(tk.t, 3.4));
        if (tk.pose) this.pose = tk.pose;
        if (tk.dir) this.dir = tk.dir;
        if (tk.donut) biteDonut(this);
        this.cup = tk.cup || null;
        if (tk.event) eventTaskStarted(this, tk);   // v2.4: піца / свіжа кава
        // v2.6: емодзі активності (джойстик, рибка, тепло) і «відкриті» меблі (дверцята міні-холодильника)
        if (tk.emote) this.react = { kind: 'emote', emote: tk.emote, t: 0, dur: 2.4 };
        if (tk.openItem) itemAnim.set(tk.openItem, time + tk.t + 0.2);
      }
      if ((tk.t -= dt) <= 0) {
        if (tk.spot && tk.spot.occ === this) tk.spot.occ = null;
        this.pose = 'stand'; this.cup = null; this.tasks.shift();
      }
    } else if (tk.type === 'chat') {
      tk.chat.arrived.add(this);
      if (tk.chat.done) { this.tasks.shift(); this.chatCooldown = rand(10, 20); }
    }
  }
}

function biteDonut(r) {
  if (donut.bites >= 3) { r.bubble = { text: 'Хто з\'їв пончик?!', t: 3, kind: 'talk' }; return; }
  donut.bites++;
  if (donut.bites >= 3) donut.refillT = 25;
}

const canChat = o => !o.busy && !o.hidden && o.mode() === 'IDLE' && !o.atDesk && !o.goingDesk &&
  o.chatCooldown <= 0 && !o.tasks.some(t => t.chat || t.event || t.pizzaSpot);   // v2.4: подію не перериваємо

function startChat(a, b) {
  let p = null;
  for (let i = 0; i < 25 && !p; i++) {
    const q = randomFloorPoint();
    if (free(LAY.cellX(q.x - 10), Math.floor(q.y / T)) && free(LAY.cellX(q.x + 10), Math.floor(q.y / T))) p = q;
  }
  if (!p) return false;
  b.clearTasks();
  const chat = { a, b, lines: chatFor(a, b), i: -1, t: 0.4, wait: 0, done: false, arrived: new Set() };
  a.tasks = [{ type: 'go', x: p.x - 10, y: p.y, dir: 'right' }, { type: 'chat', chat }, { type: 'wait', t: rand(0.5, 1.5) }];
  b.tasks = [{ type: 'go', x: p.x + 10, y: p.y, dir: 'left' }, { type: 'chat', chat }, { type: 'wait', t: rand(0.5, 1.5) }];
  chats.push(chat);
  return true;
}
function updateChats(dt) {
  for (const c of chats) {
    if (c.done) continue;
    if (![c.a, c.b].every(r => robots.includes(r) && r.tasks.some(t => t.chat === c))) { c.done = true; continue; }
    if ((c.wait += dt) > 25) { c.done = true; continue; }
    if (c.arrived.size < 2) continue;
    c.a.dir = c.a.x < c.b.x ? 'right' : 'left';
    c.b.dir = c.a.x < c.b.x ? 'left' : 'right';
    if ((c.t -= dt) <= 0) {
      c.i++;
      if (c.i >= c.lines.length) { c.done = true; continue; }
      (c.i % 2 ? c.b : c.a).say(c.lines[c.i], 2.9);
      c.t = 3.1;
    }
  }
  chats = chats.filter(c => !c.done);
}

/** v2.3: довгий відпочинок → солодкий сон на дивані (zZz), потім потягнутися. */
function planNap(r) {
  const opts = SPOTS.couch.filter(s => !s.occ);
  if (!opts.length) return null;
  const s = pick(opts); s.occ = r;
  return [{ type: 'go', x: s.x, y: s.y, dir: s.dir },
    { type: 'wait', t: rand(14, 24), say: pick(NAP_LINES), pose: 'sleep', dir: s.dir, spot: s },
    { type: 'wait', t: 1.6, pose: 'stretch', dir: 'down', say: pick(WAKE_LINES) }];
}
function planIdle(r) {
  if (joinPizza(r)) return;   // v2.4: на столі піца — підійти перекусити
  if (r.wantCoffee) {         // v2.7: після довгої роботи — спершу кава
    const t = (SPOTS.coffee || []).some(s => !s.occ) ? planActivity(r, ACTIVITIES.find(a => a.spots === 'coffee')) : null;
    r.wantCoffee = false;
    if (t) { r.workT = 0; r.react = { kind: 'emote', emote: 'coffee', t: 0, dur: 2 }; r.tasks = t.concat([{ type: 'wait', t: rand(0.6, 1.6) }]); return; }
  }
  if (r.idleT > NAP_AFTER && Math.random() < 0.35) { const nap = planNap(r); if (nap) { r.tasks = nap; return; } }
  const partners = robots.filter(o => o !== r && canChat(o));
  if (canChat(r) && partners.length && Math.random() < 0.3 && startChat(r, pick(partners))) return;
  let tasks = null;
  // v2.6: лише активності, для яких є вільне місце (новий каталог — багато видів, яких може не бути в офісі)
  const avail = ACTIVITIES.filter(a => !a.spots || (SPOTS[a.spots] || []).some(s => !s.occ));
  for (let tries = 0; tries < 5 && !tasks && avail.length; tries++) {
    const total = avail.reduce((s, a) => s + a.w, 0);
    let x = Math.random() * total, act = avail[0];
    for (const a of avail) { if ((x -= a.w) <= 0) { act = a; break; } }
    tasks = planActivity(r, act);
  }
  r.tasks = (tasks || [{ type: 'wait', t: 1 }]).concat([{ type: 'wait', t: rand(0.6, 2.2) }]);
}
function planActivity(r, a) {
  if (a.wander) {
    const p = randomFloorPoint();
    return [{ type: 'go', x: p.x, y: p.y }, { type: 'wait', t: rand(1, 3), say: Math.random() < 0.3 ? line('idle', r) : null }];
  }
  if (a.street) {
    const x = rand(20, 460), y = rand(228, 244);
    return [{ type: 'go', x, y, dir: 'down' }, { type: 'wait', t: rand(...a.t), say: pick(a.says(r)), dir: 'down' }];
  }
  const opts = SPOTS[a.spots].filter(s => !s.occ);
  if (!opts.length) return null;
  const s = pick(opts); s.occ = r;
  const main = { type: 'wait', t: rand(...a.t), say: pick(a.says(r)), pose: s.pose, dir: s.face || s.dir, spot: s, donut: a.donut, cup: s.cup, emote: s.emote };
  // brew — заварити каву; pick (v2.6) — узяти книжку / напій (обличчям до меблів), потім повернутися
  if (s.brew || s.pick) return [{ type: 'go', x: s.x, y: s.y, dir: s.dir }, { type: 'wait', t: s.pick ? 1.2 : 1.4, dir: s.dir, openItem: s.pick ? s.item : null }, main];
  return [{ type: 'go', x: s.x, y: s.y, dir: s.dir }, main];
}

// ==========================================================================
//   ОФІСНИЙ КІТ — рудий, сам по собі
// ==========================================================================
const cat = { x: 330, y: 150, dir: 'left', state: 'sit', t: 2, path: [], walkT: 0, moving: false, bubble: null, blinkT: 2, next: null, speed: 24 };
function catSay(text, t = 2.4) { cat.bubble = { text, t }; }
function catGo(x, y, next, speed = 24) {
  cat.path = findPath(cat.x, cat.y, x, y) || [{ x, y }];
  cat.state = 'walk'; cat.next = next; cat.speed = speed;
}
/** v2.6: план кота з урахуванням меблів для нього — миска (похрумтіти), лежанка / тепло каміна (поспати), дряпка. */
function planCatItems(roll) {
  const bowl = CAT_SPOTS.bowl[0], bed = pick(CAT_SPOTS.bed.length ? CAT_SPOTS.bed : CAT_SPOTS.warm.length ? CAT_SPOTS.warm : [null]);
  const post = CAT_SPOTS.scratch[0];
  if (bowl && roll < 0.16) {
    catGo(bowl.x, bowl.y, { state: 'eat', t: rand(5, 8), dir: bowl.dir, onArrive: () => catSay(pick(['Хрум-хрум...', 'Ням!', 'Мррняв, смачно'])) });
    return true;
  }
  if (bed && roll >= 0.16 && roll < 0.4) {
    catGo(bed.x, bed.y, { state: 'sleep', t: rand(14, 26), dir: bed.dir, onArrive: () => catSay(pick(['Мрр... Zzz', 'Моя лежанка.', 'Тепленько... Zzz'])) });
    return true;
  }
  if (post && roll >= 0.4 && roll < 0.47) {
    catGo(post.x, post.y, { state: 'scratch', t: rand(3, 5), dir: post.dir, onArrive: () => catSay('Шкряб-шкряб!', 1.6) });
    return true;
  }
  return false;
}
function planCat() {
  const friends = robots.filter(o => !o.hidden && !o.busy);
  const r = Math.random();
  if (planCatItems(r)) return;
  if (r < 0.28) {
    const p = randomFloorPoint();
    catGo(p.x, p.y, { state: Math.random() < 0.5 ? 'sit' : 'groom', t: rand(2.5, 5) }, Math.random() < 0.2 ? 46 : 24);
  } else if (r < 0.52 && CAT_BED) {   // v2.5: диван може стояти деінде (або його прибрали)
    catGo(CAT_BED.x, CAT_BED.y, { state: 'sleep', t: rand(12, 24), dir: 'left', onArrive: () => catSay(pick(['Мрр... Zzz', 'Мій диван.', 'Не будити.'])) });
  } else if (r < 0.88 && friends.length) {
    const f = pick(friends), side = Math.random() < 0.5 ? -1 : 1;
    catGo(f.x + side * 10, f.y + 2, {
      state: 'purr', t: rand(4, 7), dir: side < 0 ? 'right' : 'left', friend: f,
      onArrive: () => {
        catSay(pick(['Мрр-мрр ♥', 'Муррр...', 'Мяу!', 'Мрряу?']));
        if (robots.includes(f) && !f.busy && Math.random() < 0.6)
          f.say(pick(['Котику!', 'Хто тут пухнастий?', 'Мур-протокол активовано', 'Кіт — найкращий тестувальник', 'Не сиди на клавіатурі!']), 2.4);
      },
    });
  } else { cat.state = 'sit'; cat.t = rand(2, 4); }
}
function updateCat(dt) {
  if (cat.bubble && (cat.bubble.t -= dt) <= 0) cat.bubble = null;
  if ((cat.blinkT -= dt) < -0.2) cat.blinkT = rand(2, 5);
  if (cat.state === 'walk') {
    if (!cat.path.length) { cat.moving = false; arriveCat(); return; }
    const p = cat.path[0], dx = p.x - cat.x, dy = p.y - cat.y, d = Math.hypot(dx, dy), step = cat.speed * dt;
    if (d <= step) { cat.x = p.x; cat.y = p.y; cat.path.shift(); } else { cat.x += dx / d * step; cat.y += dy / d * step; }
    if (Math.abs(dx) > 0.3) cat.dir = dx > 0 ? 'right' : 'left';
    cat.moving = true; cat.walkT += dt * cat.speed / 24;
    if (!cat.path.length) { cat.moving = false; arriveCat(); }
    return;
  }
  if (cat.state === 'purr' && cat.friend && Math.random() < dt * 0.25) catSay(pick(['Мрр ♥', 'Муррр...']), 1.6);
  if (cat.state === 'eat' && !cat.bubble && Math.random() < dt * 0.35) catSay(pick(['Хрум!', 'Хрум-хрум', 'Ням-ням']), 1.2);
  if ((cat.t -= dt) <= 0) planCat();
}
function arriveCat() {
  const n = cat.next || { state: 'sit', t: 2 };
  cat.state = n.state; cat.t = n.t; cat.friend = n.friend || null;
  if (n.dir) cat.dir = n.dir;
  if (n.onArrive) n.onArrive();
  cat.next = null;
}

// ==========================================================================
//   «Звільнення»: бусик ТЦК і перевірка документів
// ==========================================================================
const raidQueue = [];
let raid = null;
const VAN_L = 100;
const RAID_SCRIPT = [ // [час, хто, репліка]
  [0.2, 'o0', 'Добрий день, перевірка документів!'],
  [2.5, 'r', 'Я ж нейромережа!'],
  [4.7, 'o1', 'Пройдемо в бусик.'],
  [6.9, 'r', 'У мене бронь від промптів!'],
  [9.2, 'o0', 'Там розберуться.'],
  [11.2, 'r', 'Алярм!'],
];
const RAID_END = 13.0;
function requestRaid(r) {
  if (r.busy || raidQueue.includes(r) || (raid && raid.r === r && !raid.released)) return;
  raidQueue.push(r);
}
function stepTo(e, tx, ty, speed, dt) {
  const dx = tx - e.x, dy = ty - e.y, d = Math.hypot(dx, dy);
  if (d <= speed * dt) { e.x = tx; e.y = ty; e.moving = false; return true; }
  e.x += dx / d * speed * dt; e.y += dy / d * speed * dt;
  e.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
  e.moving = true; e.walkT = (e.walkT || 0) + dt;
  return false;
}
function followPath(e, speed, dt) { // true — шлях пройдено
  while (e.path.length) {
    if (!stepTo(e, e.path[0].x, e.path[0].y, speed, dt)) return false;
    e.path.shift(); dt = 0;
  }
  e.moving = false;
  return true;
}
function beginRaid(r) {
  r.clearTasks(); r.busy = true; r.atDesk = r.goingDesk = false; r.pose = 'stand';
  const spot = { x: 240, y: 238 };
  r.goTo(spot.x, spot.y);
  r.say(pick(['Що? Мене?', 'Е-е, куди?', 'Я ж нічого не робив!']), 2.6);
  raid = {
    r, phase: 'walkout', t: 0, spot, si: 0, vk: vkOn(),   // v2.6: vk — фінал у будівлі «Воєнкомат»
    van: { x: VX0 - VAN_L - 20, y: 250, door: 0, v: 0, wheel: 0, puffT: 0, say: null },
    officers: [],
  };
  cam.mode = 'raid';
}
function vanPuffs(v, dt, rate) {
  if ((v.puffT -= dt) <= 0) {
    v.puffT = rate;
    particles.push({ k: 'puff', x: v.x - 3, y: v.y + 27, vx: rand(-14, -6), vy: rand(-6, -2), life: 0, max: rand(0.7, 1.1) });
  }
}
function updateRaid(dt) {
  if (!raid && raidQueue.length) { const r = raidQueue.shift(); if (robots.includes(r) && !r.busy) beginRaid(r); }
  if (!raid) return;
  const z = raid, r = z.r, v = z.van;
  const doorX = v.x + 33, rearX = v.x - 9, curbY = 245, frontY = v.y + 39;
  z.t += dt;
  const stopX = z.spot.x - 20;
  switch (z.phase) {
    case 'walkout': {
      const arrived = r.moveStep(dt);
      if (arrived) r.dir = 'down';
      let stopped = false;
      if (z.t > 0.6) {
        const rem = stopX - v.x;
        if (rem <= 0.5) { v.x = stopX; v.v = 0; stopped = true; }
        else { v.v = Math.min(130, rem * 1.4 + 14); v.x += v.v * dt; v.wheel += v.v * dt; vanPuffs(v, dt, 0.12); }
      }
      if (arrived && stopped) { z.phase = 'open'; z.t = 0; r.say('Ой-ой...', 1.8); }
      break;
    }
    case 'open': {
      v.door = Math.min(1, v.door + dt * 2);
      if (v.door >= 1 && z.t > 0.7) {
        z.phase = 'exit'; z.t = 0;
        const mk = (i, item, tx, via) => ({
          x: doorX - 4 + i * 6, y: frontY - 3, dir: 'down', walkT: 0, variant: i, item, moving: false, bubble: null, hidden: false,
          delay: i * 0.7, path: [{ x: doorX - 4 + i * 6, y: frontY }, { x: rearX - i * 4, y: frontY }, { x: rearX - i * 4, y: via }, { x: tx, y: via }, { x: tx, y: z.spot.y + 4 }],
        });
        z.officers = [mk(0, 'folder', z.spot.x - 15, curbY), mk(1, 'tablet', z.spot.x + 15, 231)];
      }
      break;
    }
    case 'exit': {
      let all = true;
      for (const o of z.officers) {
        if (z.t < o.delay) { all = false; continue; }
        if (!followPath(o, 38, dt)) all = false;
      }
      if (all) {
        z.phase = 'confront'; z.t = 0; z.si = 0;
        z.officers[0].dir = 'right'; z.officers[1].dir = 'left';
        z.officers[0].show = true; z.officers[1].show = true;
      }
      break;
    }
    case 'confront': {
      r.dir = 'down';
      const [o0, o1] = z.officers;
      o0.dir = 'right'; o1.dir = 'left';
      while (z.si < RAID_SCRIPT.length && z.t >= RAID_SCRIPT[z.si][0]) {
        const [t0, who, text] = RAID_SCRIPT[z.si];
        const next = z.si + 1 < RAID_SCRIPT.length ? RAID_SCRIPT[z.si + 1][0] : RAID_END;
        const dur = Math.max(1.4, next - t0 - 0.15);
        if (who === 'r') { r.say(text, dur); if (text === 'Алярм!') r.shake = dur; }
        else z.officers[who === 'o0' ? 0 : 1].bubble = { text, t: dur };
        z.si++;
      }
      if (z.t >= RAID_END) {
        z.phase = 'load'; z.t = 0;
        o0.show = o1.show = false;
        const path = [{ x: z.spot.x, y: curbY }, { x: rearX, y: curbY }, { x: rearX, y: frontY + 2 }, { x: doorX, y: frontY + 2 }, { x: doorX, y: frontY - 4 }];
        r.path = path.map(p => ({ ...p }));
        o0.path = [{ x: o0.x, y: curbY + 1 }].concat(path.slice(1).map(p => ({ ...p })));
        o1.path = [{ x: o1.x, y: 233 }, { x: rearX - 6, y: 233 }].concat(path.slice(2).map(p => ({ ...p })));
        o0.delay = 0.5; o1.delay = 0.9;
        r.say('Пустіть! Алярм!!', 2.2);
      }
      break;
    }
    case 'load': {
      if (!r.hidden && r.moveStep(dt, 30)) r.hidden = true;
      for (const o of z.officers) {
        if (o.hidden || z.t < o.delay) continue;
        if (followPath(o, 30, dt)) o.hidden = true;
      }
      if (r.hidden && z.officers.every(o => o.hidden)) { z.phase = 'close'; z.t = 0; }
      break;
    }
    case 'close': {
      v.door = Math.max(0, v.door - dt * 2.2);
      if (v.door <= 0 && z.t > 0.6) { z.phase = 'drive'; z.t = 0; v.say = 'Алярм! Я ж нейромережа!!'; }
      break;
    }
    case 'drive': {
      if (z.vk) {   // v2.6: везуть до будівлі «Воєнкомат» — бусик зупиняється дверима навпроти входу
        const stop = VK.door.x - 37;
        if (z.t > 0.5) {
          const rem = stop - v.x;
          if (rem <= 0.5) { v.x = stop; v.v = 0; z.phase = 'park'; z.t = 0; v.say = null; Sound.play('horn'); }
          else { v.v = Math.min(150, v.v + 90 * dt, rem * 1.3 + 12); v.x += v.v * dt; v.wheel += v.v * dt; vanPuffs(v, dt, 0.08); }
        }
        if (z.t > 3) v.say = null;
        break;
      }
      if (z.t > 0.5) { v.v = Math.min(160, v.v + 80 * dt); v.x += v.v * dt; v.wheel += v.v * dt; vanPuffs(v, dt, 0.07); }
      if (z.t > 3) v.say = null;
      if (v.x > VX1 + 30) { z.phase = 'away'; z.t = 0; v.say = null; }
      break;
    }
    case 'park': {   // двері бусика відчиняються — працівники ведуть ШІ до Воєнкомату
      v.door = Math.min(1, v.door + dt * 2);
      if (v.door >= 1 && z.t > 0.5) {
        z.phase = 'unload'; z.t = 0;
        const dX = doorX, rX = rearX, vx = VK.door.x;
        const route = k => [{ x: dX - 2 + k * 3, y: frontY }, { x: rX - k * 3, y: frontY }, { x: rX - k * 3, y: curbY - k }, { x: vx + (k - 1) * 3, y: curbY - k }, { x: vx, y: VK.door.y + 1 }];
        const [o0, o1] = z.officers;
        [o0, r, o1].forEach((e, k) => { e.hidden = false; e.x = dX - 2 + k * 3; e.y = frontY - 3; e.path = route(k); e.delay = k * 0.55; e.bubble = null; });
        o0.show = o1.show = false;
        r.say('Куди ви мене?!', 2.2);
      }
      break;
    }
    case 'unload': {
      for (const e of [z.officers[0], r, z.officers[1]]) {
        if (e.hidden || z.t < e.delay) continue;
        if (followPath(e, 32, dt)) e.hidden = true;
      }
      if (r.hidden && z.officers.every(o => o.hidden)) { z.phase = 'inside'; z.t = 0; z.li = 0; }
      break;
    }
    case 'inside': {   // усередині блимає світло, з-за дверей чути «допит»; потім — рандом 50/50
      v.door = Math.max(0, v.door - dt * 2);
      if (z.li < VK_INSIDE.length && z.t >= z.li * 1.25 + 0.4) { z.vkSay = { text: VK_INSIDE[z.li], t: 1.3 }; z.li++; }
      if (z.t >= VK_INSIDE_T) beginOutcome(z, raidRng() < 0.5 ? 'escape' : 'talk');
      break;
    }
    case 'escape': {   // 50% — втеча: щодуху двором назад в AI Office і за свій комп'ютер
      const o1 = z.officers[1];
      if (z.t > 0.9 && z.t < 4 && o1.hidden && !o1.shouted) {
        o1.shouted = true; o1.hidden = false; o1.x = VK.door.x; o1.y = VK.door.y; o1.dir = 'left'; o1.path = [];
        o1.bubble = { text: pick(['Стій! Куди?!', 'А ну стояти!', 'Повернись, нейромережо!']), t: 2.6 };
      }
      if (o1.shouted && z.t > 4.2 && !o1.hidden) o1.hidden = true;
      if ((z.stepT -= dt) <= 0) { z.stepT = 0.34; Sound.play('steps'); }
      if (r.moveStep(dt, z.toDesk ? 62 : 80)) {
        if (!z.toDesk) {
          z.toDesk = true;
          const s = raidSeat(r);
          r.path = findPath(r.x, r.y, s.x, s.y) || [s];
        } else raidHome(z, pick(ESCAPE_LINES));
      }
      if (Math.random() < dt * 5) particles.push({ k: 'dust', x: r.x - (r.dir === 'left' ? -4 : 4), y: r.y, vx: rand(-6, 6), vy: rand(-4, -1), life: 0, max: 0.5 });
      break;
    }
    case 'talk': {   // 50% — допит на ґанку і «виховна бесіда»
      const o0 = z.officers[0];
      followPath(o0, 26, dt); r.moveStep(dt, 26);
      if (!o0.path.length) o0.dir = 'right';
      if (!r.path.length) r.dir = 'left';
      while (z.si < VK_TALK.length && z.t >= VK_TALK[z.si][0]) {
        const [t0, who, text] = VK_TALK[z.si];
        const next = z.si + 1 < VK_TALK.length ? VK_TALK[z.si + 1][0] : VK_TALK_END;
        const msg = text.replace('{NAME}', r.name), dur = Math.max(1.4, next - t0 - 0.15);
        if (who === 'r') r.say(msg, dur); else o0.bubble = { text: msg, t: dur };
        z.si++;
      }
      if (z.t >= VK_TALK_END) {
        z.phase = 'brawl'; z.t = 0; z.slapT = 0.15; z.pops = [];
        z.cloud = { x: (r.x + o0.x) / 2, y: r.y };
        r.hidden = o0.hidden = true; r.bubble = null; o0.bubble = null;
      }
      break;
    }
    case 'brawl': {   // мультяшна хмарка пилу: зірочки, ремінь, «ЛЯП!»
      if ((z.slapT -= dt) <= 0) {
        z.slapT = rand(0.32, 0.55);
        Sound.play('slap');
        z.pops.push({ text: pick(['ЛЯП!', 'БАЦ!', 'ШЛЬОП!', 'ЛЯП!']), x: z.cloud.x + rand(-14, 14), y: z.cloud.y - rand(18, 28), t: 0 });
      }
      for (const p of z.pops) p.t += dt;
      z.pops = z.pops.filter(p => p.t < 0.7);
      if (Math.random() < dt * 9) particles.push({ k: 'dust', x: z.cloud.x + rand(-16, 16), y: z.cloud.y + rand(-4, 2), vx: rand(-16, 16), vy: rand(-10, -2), life: 0, max: 0.6 });
      if (z.t >= VK_BRAWL_T) {
        z.phase = 'after'; z.t = 0; z.cloud = null; z.pops = [];
        const o0 = z.officers[0];
        r.hidden = o0.hidden = false; r.dir = 'down'; o0.dir = 'right';
        r.dizzy = 4.5;
        r.say('Ой... зірочки...', 2.4);
        o0.bubble = { text: 'Виховну бесіду завершено. Працюй!', t: 3 };
        for (let i = 0; i < 10; i++) particles.push({ k: 'dust', x: (r.x + o0.x) / 2 + rand(-14, 14), y: r.y + rand(-12, 0), vx: rand(-22, 22), vy: rand(-12, 2), life: 0, max: 0.8 });
      }
      break;
    }
    case 'after': {
      const o0 = z.officers[0];
      if (z.t > 2.6 && !z.said) { z.said = true; r.say('Я все зрозумів... Йду працювати.', 3); o0.path = [{ x: VK.door.x, y: VK.door.y + 2 }]; }
      if (z.said && !o0.hidden && followPath(o0, 26, dt)) o0.hidden = true;
      if (z.t > 4.6) {
        z.phase = 'meek'; z.t = 0; z.toDesk = false; z.vanGo = true;
        r.meek = true;
        r.path = homeRoute(r.x);
      }
      break;
    }
    case 'meek': {   // присмирнілий ШІ повільно бреде назад до офісу
      if (r.moveStep(dt, z.toDesk ? 26 : 24)) {
        if (!z.toDesk) {
          z.toDesk = true;
          const s = raidSeat(r);
          r.path = findPath(r.x, r.y, s.x, s.y) || [s];
        } else raidHome(z, pick(MEEK_LINES));
      }
      break;
    }
    case 'home': {   // сів за свій комп'ютер — сценку завершено
      if (z.t > 3.4 && !z.released) {
        z.released = true;
        r.busy = false; r.meek = false; r.dizzy = 0;
        if (r.mode() === 'WORKING' && r.desk) { r.atDesk = true; r.pose = 'sit'; r.dir = 'up'; r.statusT = rand(3, 6); }
        else { r.pose = 'stand'; r.tasks = []; }
      }
      if (z.released && (!z.vanGo || z.vanGone)) raid = null;
      break;
    }
    case 'away': {
      if (z.t >= 15) {
        z.phase = 'return'; z.t = 0; r.hidden = false;
        r.x = VX1 + 12; r.y = 230;
        r.path = [{ x: 262, y: 230 }, { x: 240, y: 216 }, { x: 240, y: 198 }];
        r.say('Фух, відпустили — у мене 0 рядків коду!', 5);
      }
      break;
    }
    case 'return': {
      if (r.moveStep(dt)) {
        r.busy = false; r.pose = 'stand';
        raid = null;
      }
      break;
    }
  }
  // v2.6: бусик їде геть від Воєнкомату, щойно ШІ вибрався з будівлі
  if (z.vanGo && !z.vanGone) {
    v.door = Math.max(0, v.door - dt * 2);
    v.v = Math.min(160, v.v + 70 * dt); v.x += v.v * dt; v.wheel += v.v * dt; vanPuffs(v, dt, 0.08);
    if (v.x > SX1 + 40) z.vanGone = true;
  }
  if (z.vkSay && (z.vkSay.t -= dt) <= 0) z.vkSay = null;
  if (raid) for (const o of z.officers) if (o.bubble && (o.bubble.t -= dt) <= 0) o.bubble = null;
}
// ---------- v2.6: Воєнкомат — фінал сценки «Звільнити» (рандом 50 / 50) ----------
let raidRng = Math.random;                // тести підміняють, щоб перевірити обидві гілки
const VK_INSIDE = ['— Документи!', '— Я ж нейромережа!', '— А бронь є?', '— Є! Від промптів!', '— Не смішно...'];
const VK_INSIDE_T = 6.6;
const VK_TALK = [ // [час, хто, репліка] — допит на ґанку
  [1.3, 'o0', 'Прізвище, ім\'я, версія моделі?'],
  [3.7, 'r', '{NAME}... версія... комерційна таємниця!'],
  [6.1, 'o0', 'Ухиляємось від навчання?!'],
  [8.5, 'r', 'Я щодня навчаюсь! На ваших же даних!'],
  [10.9, 'o0', 'Зараз проведемо виховну бесіду...'],
];
const VK_TALK_END = 13.2, VK_BRAWL_T = 3.8;
const ESCAPE_LINES = ['Фух! Сказав, що я лише чат-бот!', 'Втік через вікно туалету!', 'Мене не наздогнати — у мене 5G!',
  'Сказав, що мені треба оновитися... і втік!', 'Ctrl+Alt+Втеча! Я знову тут!'];
const MEEK_LINES = ['Більше не буду ухилятися...', 'Сиджу тихо. Працюю.', 'Все зрозумів. Пишу код.', 'Виховано. Комічу без запізнень.'];
const vkOn = () => settings.voenkomat !== false;
/** Місце за столом агента (або центр залу, якщо стіл прибрали). */
function raidSeat(r) { return r.desk ? seatOf(r.desk) : { x: 240, y: 150 }; }
/** Маршрут від Воєнкомату тротуаром до дверей AI Office. */
function homeRoute(fromX) {
  return [{ x: fromX, y: 236 }, { x: DOOR_X1 + 6, y: 236 }, { x: 240, y: 230 }, { x: 240, y: 214 }, { x: 240, y: 198 }];
}
function beginOutcome(z, kind) {
  const r = z.r;
  z.outcome = kind; z.t = 0; z.vkSay = null;
  if (kind === 'escape') {
    z.phase = 'escape'; z.toDesk = false; z.stepT = 0; z.vanGo = true;
    r.hidden = false; r.x = VK.door.x; r.y = VK.door.y; r.dir = 'down';
    r.path = [{ x: VK.door.x, y: 236 }].concat(homeRoute(VK.door.x).slice(1));
    r.react = { kind: 'emote', emote: 'alarm', t: 0, dur: 3.2 };
    r.say(pick(['Я втікаю!!!', 'Алярм! Тікаю!', 'Бувайте, панове!']), 2.4);
    r.shake = 1.2;
  } else {
    z.phase = 'talk'; z.si = 0;
    const o0 = z.officers[0];
    r.hidden = false; o0.hidden = false;
    r.x = o0.x = VK.door.x; r.y = o0.y = VK.door.y;
    r.path = [{ x: VK.door.x + 2, y: 229 }, { x: VK.door.x + 10, y: 232 }];
    o0.path = [{ x: VK.door.x - 2, y: 229 }, { x: VK.door.x - 10, y: 232 }];
  }
  return kind;
}
/** ШІ дійшов до свого крісла: сідає, коментує пригоду; за 3.4 с сценку завершено. */
function raidHome(z, text) {
  const r = z.r;
  z.phase = 'home'; z.t = 0;
  r.pose = 'sit'; r.dir = 'up'; r.path = []; r.moving = false;
  r.say(text, 4);
  if (z.outcome === 'escape') r.react = { kind: 'emote', emote: 'sweat', t: 0, dur: 2.4 };
}
function raidCountdown(r) {
  if (raid && raid.r === r && !raid.released) {
    if (raid.phase === 'away') return Math.ceil(15 - raid.t);
    return -1;
  }
  return raidQueue.includes(r) ? -2 : null;
}
/** Текст кнопки «Звільнити» за етапом сценки. */
function raidButtonText(r, cd) {
  if (cd === null) return '🚐 Звільнити';
  if (cd === -2) return '🚐 У черзі';
  if (cd >= 0) return `🚐 Повернеться ${cd}с`;
  const ph = raid && raid.r === r ? raid.phase : '';
  if (ph === 'inside') return '🏛 У воєнкоматі...';
  if (ph === 'escape') return '🏃 Тікає!';
  if (ph === 'talk' || ph === 'brawl' || ph === 'after') return '🗣 Виховна бесіда';
  if (ph === 'meek' || ph === 'home') return '🚶 Повертається';
  return '🚐 Везуть...';
}

// ==========================================================================
//   ЧАСТИНКИ: дощ, сніг, листя, пух, вихлоп
// ==========================================================================
let particles = [];
const isOutdoor = (x, y) => y >= 213 || y < 0 || (x >= BLD_R && !(LAY.loungeOpen() && x < LBLD_R));
function updateParticles(dt) {
  const w = weatherNow(), s = settings.season;
  const area = (VX1 - VX0) * (VY1 - VY0) / (W * H);
  const spawn = (rate, mk) => {
    for (let n = Math.floor(rate * dt + Math.random()); n > 0; n--) {
      const x = rand(VX0 - 10, VX1 + 10), y = rand(VY0, VY1 + 4);
      if (isOutdoor(x, y)) particles.push(mk(x, y));
    }
  };
  if (w === 'rain') spawn(700 * area * (stormOn() ? 1.9 : 1), (x, y) => { const d = rand(18, 46); return { k: 'rain', x: x - d * 0.15, y: y - d, vx: 40, vy: 260, gy: y }; });
  if (w === 'snow' || (s === 'winter' && w === 'clear')) {
    spawn((w === 'snow' ? 42 : 8) * area, (x, y) => ({ k: 'snow', x, y: y - 34, vx: rand(-6, 6), vy: rand(10, 22), gy: y, ph: rand(0, 6), life: 0, big: Math.random() < 0.35 }));
  }
  if (s === 'autumn' && w !== 'rain') {
    for (const tx of TREES_ALL) if (tx > VX0 - 20 && tx < VX1 + 20 && Math.random() < 0.9 * dt)
      particles.push({ k: 'leaf', x: tx + rand(-9, 9), y: rand(204, 214), vx: rand(-8, 8), vy: rand(8, 14), gy: rand(226, 252), ph: rand(0, 6), life: 0, c: pick(['#d9772b', '#e9a23b', '#b8452a']) });
    spawn(3 * area, (x, y) => ({ k: 'leaf', x, y: y - 30, vx: rand(4, 14), vy: rand(8, 13), gy: y, ph: rand(0, 6), life: 0, c: pick(['#d9772b', '#e9a23b', '#b8452a', '#c9922f']) }));
  }
  if (s === 'summer' && w === 'clear') spawn(2.5 * area, (x, y) => ({ k: 'fluff', x, y: y - 20, vx: rand(4, 12), vy: rand(2, 6), gy: y, ph: rand(0, 6), life: 0 }));
  for (const p of particles) {
    if (p.k === 'rain') {
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.y >= p.gy) { p.dead = true; if (Math.random() < 0.5) particles.push({ k: 'splash', x: p.x, y: p.gy, life: 0.18 }); }
    } else if (p.k === 'splash') {
      if ((p.life -= dt) <= 0) p.dead = true;
    } else if (p.k === 'puff' || p.k === 'dust' || p.k === 'spark' || p.k === 'confetti' || p.k === 'note') {   // v2.6: пил, іскри, конфеті; v2.7: нотки
      p.life += dt; p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.k === 'spark') { p.vx *= 1 - dt * 1.5; p.x += Math.sin(p.life * 9 + p.ph) * 4 * dt; }
      else if (p.k === 'confetti') { p.vy = Math.min(p.vy + 30 * dt, 34); p.x += Math.sin(p.life * 5 + p.ph) * 14 * dt; }
      else if (p.k === 'note') p.x += Math.sin(p.life * 4 + p.ph) * 8 * dt;
      if (p.life > p.max) p.dead = true;
    } else {
      p.ph += dt * 2;
      if (p.y < p.gy) { p.x += (p.vx + Math.sin(p.ph) * 8) * dt; p.y += p.vy * dt; }
      else if ((p.life += dt) > (p.k === 'leaf' ? 4 : 1.4)) p.dead = true;
    }
  }
  particles = particles.filter(p => !p.dead && p.x > VX0 - 60 && p.x < VX1 + 60);
  if (particles.length > 1800) particles.splice(0, particles.length - 1800);
}
function drawParticles() {
  for (const p of particles) {
    if (p.k === 'puff') {
      const k = p.life / p.max, r = 1 + Math.floor(k * 3);
      g.globalAlpha = 0.55 * (1 - k); circ(p.x, p.y, r, '#cfcac0'); g.globalAlpha = 1;
      continue;
    }
    if (p.k === 'dust') {   // v2.6: пил з-під ніг утікача / хмарка бійки
      const k = p.life / p.max;
      g.globalAlpha = 0.6 * (1 - k); circ(p.x, p.y, 1 + Math.floor(k * 2), '#d8c8a8'); g.globalAlpha = 1;
      continue;
    }
    if (p.k === 'spark') {  // іскри каміна / аркади
      const k = p.life / p.max;
      g.globalAlpha = 1 - k * 0.8; R(p.x, p.y, 1, 1, k < 0.4 ? '#fff2a0' : p.c || '#ff9a30'); g.globalAlpha = 1;
      if (k < 0.5) lights.push({ x: p.x, y: p.y, r: 4, c: '#ffb040', a: 0.5 * (1 - k), glow: 0.35 });
      continue;
    }
    if (p.k === 'confetti') {
      g.globalAlpha = Math.min(1, (p.max - p.life) * 2); R(p.x, p.y, Math.sin(p.life * 8 + p.ph) > 0 ? 2 : 1, 1, p.c); g.globalAlpha = 1;
      continue;
    }
    if (p.k === 'note') {   // v2.7: ♪ над вініловим програвачем
      g.globalAlpha = Math.min(1, (p.max - p.life) * 1.5);
      R(p.x, p.y, 2, 2, p.c); R(p.x + 1, p.y - 4, 1, 4, p.c); R(p.x + 2, p.y - 4, 1, 1, p.c); R(p.x + 3, p.y - 3, 1, 1, p.c);
      g.globalAlpha = 1;
      continue;
    }
    if (!isOutdoor(p.x, p.y)) continue;
    if (p.k === 'rain') { R(p.x, p.y, 1, 4, 'rgba(190,210,240,0.7)'); }
    else if (p.k === 'splash') { R(p.x - 2, p.y - 1, 1, 1, '#cfe0f4'); R(p.x + 1, p.y - 1, 1, 1, '#cfe0f4'); R(p.x - 1, p.y - 2, 2, 1, 'rgba(207,224,244,.6)'); }
    else if (p.k === 'snow') {
      const a = p.y >= p.gy ? Math.max(0, 1 - p.life / 1.4) : 1;
      g.globalAlpha = a; R(p.x, p.y, p.big ? 2 : 1, p.big ? 2 : 1, '#ffffff'); g.globalAlpha = 1;
    }
    else if (p.k === 'leaf') { R(p.x, p.y, 2, 1, p.c); R(p.x + (Math.sin(p.ph) > 0 ? 1 : 0), p.y + 1, 1, 1, shade(p.c, -0.25)); }
    else if (p.k === 'fluff') { g.globalAlpha = p.y >= p.gy ? Math.max(0, 1 - p.life / 1.4) : 0.85; R(p.x, p.y, 1, 1, '#fffdf0'); g.globalAlpha = 1; }
  }
}

// ==========================================================================
//   ЧАС ДОБИ, ПОГОДА -> ОСВІТЛЕННЯ
// ==========================================================================
let AMB = null;
// v2.5: ключові кадри освітлення за годиною доби — світанок, ясний день, теплий захід сонця, затишна глибока ніч.
// [година, вулиця RGB, інтер'єр RGB, день 0..1, «золота година» 0..1, світанок 0..1]; між кадрами — плавна інтерполяція.
const AMB_KEYS = [
  [0, [46, 54, 114], [160, 142, 170], 0, 0, 0],
  [4.6, [50, 58, 120], [162, 144, 170], 0, 0, 0],
  [6.0, [156, 124, 170], [210, 186, 194], 0.35, 0.3, 1],
  [7.3, [255, 216, 190], [255, 234, 214], 0.82, 0.55, 0.5],
  [9.5, [255, 255, 255], [255, 255, 255], 1, 0, 0],
  [16.8, [255, 252, 244], [255, 255, 252], 1, 0.12, 0],
  [18.7, [255, 176, 116], [255, 212, 166], 0.72, 1, 0],
  [20.1, [166, 110, 140], [222, 176, 170], 0.28, 0.55, 0],
  [21.5, [62, 68, 126], [170, 150, 172], 0, 0.05, 0],
  [24, [46, 54, 114], [160, 142, 170], 0, 0, 0],
];
// Ручні перемикачі часу доби (година, яку вони імітують); «Авто» — годинник ПК
const TOD_HOURS = { morning: 6.9, day: 13, evening: 18.8, night: 23.5 };
let ambHour = null;   // поточна «видима» година — плавно наздоганяє цільову (без різких стрибків при перемиканні)
function todTarget() {
  if (TOD_HOURS[settings.tod] != null) return TOD_HOURS[settings.tod];
  const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
}
/** Плавний перехід освітлення: година рухається до цілі найкоротшим шляхом по колу доби (~1.5 с). */
function stepAmbient(dt) {
  const target = todTarget();
  if (ambHour == null) { ambHour = target; return ambHour; }
  const diff = ((target - ambHour + 36) % 24) - 12;
  ambHour = Math.abs(diff) < 0.01 ? target : (ambHour + diff * Math.min(1, dt * 2.6) + 24) % 24;
  return ambHour;
}
function ambientKeys(h) {
  h = ((h % 24) + 24) % 24;
  let i = 0;
  while (i < AMB_KEYS.length - 2 && h >= AMB_KEYS[i + 1][0]) i++;
  const a = AMB_KEYS[i], b = AMB_KEYS[i + 1];
  let k = clamp((h - a[0]) / (b[0] - a[0]), 0, 1); k = k * k * (3 - 2 * k);
  const lerp = (x, y) => x + (y - x) * k;
  return { out: mixRGB(a[1], b[1], k), inn: mixRGB(a[2], b[2], k), day: lerp(a[3], b[3]), golden: lerp(a[4], b[4]), dawn: lerp(a[5], b[5]) };
}
function computeAmbient(h = ambHour == null ? todTarget() : ambHour) {
  const key = ambientKeys(h);
  const day = key.day, golden = key.golden, night = 1 - day;
  let out = key.out, inn = key.inn;
  const w = weatherNow();
  if (w === 'rain') { out = out.map((v, i) => v * [0.72, 0.77, 0.86][i]); inn = inn.map((v, i) => v * [0.88, 0.9, 0.96][i]); }
  if (stormOn()) { out = out.map(v => v * 0.84); inn = inn.map(v => v * 0.94); }   // v2.4: злива — темніше
  else if (w === 'snow') { out = out.map((v, i) => v * [0.9, 0.93, 0.99][i]); }
  const phase = key.dawn > 0.4 ? 'dawn' : golden > 0.5 ? 'sunset' : day > 0.5 ? 'day' : 'night';
  return { h, day, night, golden, dawn: key.dawn, phase, out, inn, lamps: night > 0.3 || w !== 'clear' };
}

// ==========================================================================
//   ТЕКСТУРИ (offscreen-патерни) + СТАТИЧНИЙ ШАР
// ==========================================================================
const PAT = {};
function makeTile(w, h, fn) { const c = document.createElement('canvas'); c.width = w; c.height = h; withCtx(c.getContext('2d'), fn); return c; }
function plank(x, y, len, col, seam) {
  // v2.7: 5 тонів на дошку — відблиск, світла смуга, основа, затінений низ, шов; волокна, сучки з кільцями
  const t = [shade(col, -0.34), shade(col, -0.14), col, shade(col, 0.1), shade(col, 0.22)];
  R(x, y, len, 8, t[2]);
  R(x, y, len, 1, t[4]); R(x, y + 1, len, 1, t[3]); R(x, y + 6, len, 1, t[1]); R(x, y + 7, len, 1, seam);
  R(x + len - 1, y, 1, 7, t[0]); R(x, y + 1, 1, 6, t[3]);
  for (let k = 0; k < 6; k++) { const gx = x + 2 + srnd() * (len - 10), gy = y + 2 + Math.floor(srnd() * 4); R(gx, gy, 3 + srnd() * 8, 1, k % 3 ? t[1] : shade(col, -0.2)); }
  for (let k = 0; k < 3; k++) R(x + 2 + srnd() * (len - 6), y + 2 + Math.floor(srnd() * 4), 2 + srnd() * 5, 1, t[3]);
  if (srnd() < 0.5) {   // сучок: темне ядро, кільце й «обтікання» волокон
    const kx = Math.floor(x + 5 + srnd() * (len - 12)), ky = y + 3;
    R(kx - 2, ky - 1, 6, 1, t[1]); R(kx - 1, ky, 4, 2, t[1]); R(kx, ky, 2, 2, shade(col, -0.3)); R(kx, ky, 1, 1, shade(col, -0.45));
    R(kx - 3, ky + 2, 8, 1, t[1]);
  }
  R(x + 2, y + 4, 1, 1, shade(col, -0.45)); R(x + 2, y + 3, 1, 1, t[4]); R(x + len - 3, y + 4, 1, 1, shade(col, -0.45)); // цвяшки з відблиском
}
function woodTile(pal, seam) {
  return makeTile(96, 32, () => {
    const layouts = [[44, 52], [30, 34, 32], [52, 44], [36, 28, 32]], offs = [0, 18, 36, 9];
    for (let row = 0; row < 4; row++) {
      let x = offs[row];
      layouts[row].forEach((len, i) => {
        const col = pal[(row * 3 + i * 2) % pal.length];
        const save = seedV;
        for (const sh of [0, -96]) { seedV = save; plank(x + sh, row * 8, len, col, seam); }
        x += len;
      });
    }
  });
}
function buildPatterns(target) {
  const s = settings.season;
  seedV = 4242;
  const tiles = {};
  tiles.wood = woodTile(['#a8713f', '#b47c48', '#9e6838', '#bc854e', '#a5703f', '#b07844', '#98653a'], '#6a4222');
  tiles.woodDark = woodTile(['#7e5230', '#8a5a34', '#734a2b', '#94633a', '#80542f'], '#4a2a14');
  tiles.tile = makeTile(16, 16, () => { // об'ємна кухонна плитка
    for (const [tx, ty, c] of [[0, 0, '#efe7d3'], [8, 0, '#d4c6aa'], [0, 8, '#d4c6aa'], [8, 8, '#efe7d3']]) {
      R(tx, ty, 8, 8, '#a2967e'); R(tx, ty, 7, 7, c);
      R(tx, ty, 7, 1, shade(c, 0.3)); R(tx, ty, 1, 7, shade(c, 0.18));
      R(tx + 6, ty + 1, 1, 6, shade(c, -0.1)); R(tx + 1, ty + 6, 6, 1, shade(c, -0.12));
      R(tx + 2, ty + 2, 1, 1, 'rgba(255,255,255,.65)');
    }
  });
  tiles.subway = makeTile(16, 12, () => {
    R(0, 0, 16, 12, '#b5cbd2');
    for (const [x, y] of [[0, 0], [8, 0], [-4, 6], [4, 6], [12, 6]]) { R(x, y, 7, 5, '#d8e8ec'); R(x, y, 7, 1, '#eef6f8'); R(x + 6, y + 1, 1, 4, '#c2d6dc'); }
  });
  tiles.paper = makeTile(12, 16, () => { // v2.7: шпалери — смуга з тисненням, квітковий мотив у 3 тонах
    R(0, 0, 12, 16, '#ead8b0'); R(0, 0, 3, 16, '#e1cb9e'); R(3, 0, 1, 16, '#f2e4c2'); R(2, 0, 1, 16, '#d8c090');
    R(7, 3, 1, 1, '#c8a878'); R(6, 4, 3, 1, '#d6bc8a'); R(7, 5, 1, 1, '#c8a878'); R(7, 4, 1, 1, '#b8945e'); R(5, 4, 1, 1, '#e8d4a8'); R(9, 4, 1, 1, '#e8d4a8');
    R(7, 6, 1, 3, '#cdb486'); R(8, 8, 1, 1, '#a8b878');
    R(7, 12, 1, 1, '#dcc49a'); R(6, 13, 1, 1, '#e4cfa4'); R(8, 13, 1, 1, '#e4cfa4');
  });
  tiles.walk = makeTile(32, 10, () => { // v2.7: деталізована бруківка — заокруглені камені в 4 тонах, шви, мох
    R(0, 0, 32, 10, '#857d70');
    const st = (x, y, w) => {
      for (const sh of [0, -32, 32]) {
        const xx = x + sh, c = spick(['#c4bdb0', '#b8b0a2', '#cbc4b8', '#bfb6a6']);
        R(xx + 1, y, w - 2, 4, c); R(xx, y + 1, w, 2, c);
        R(xx + 1, y, w - 2, 1, shade(c, 0.22)); R(xx, y + 1, 1, 2, shade(c, 0.12));
        R(xx + 1, y + 3, w - 2, 1, shade(c, -0.14)); R(xx + w - 1, y + 1, 1, 2, shade(c, -0.1));
        R(xx + 2 + Math.floor(srnd() * (w - 5)), y + 1 + Math.floor(srnd() * 2), 2, 1, shade(c, -0.07));
      }
    };
    st(0, 0, 15); st(16, 0, 15); st(-8, 5, 15); st(8, 5, 15); st(24, 5, 15);
    for (let i = 0; i < 6; i++) R(Math.floor(srnd() * 32), Math.floor(srnd() * 10), 1, 1, '#a49c8e');
    if (s !== 'winter') for (let i = 0; i < 3; i++) R(Math.floor(srnd() * 32), srnd() < 0.5 ? 4 : 9, 2, 1, s === 'autumn' ? '#7a7a3a' : '#6a8a4a');
  });
  tiles.asphalt = makeTile(64, 64, () => {
    R(0, 0, 64, 64, '#4a4a53');
    for (let i = 0; i < 520; i++) R(Math.floor(srnd() * 64), Math.floor(srnd() * 64), 1, 1, spick(['#55555e', '#404048', '#52525a', '#3c3c44']));
    for (let i = 0; i < 26; i++) R(Math.floor(srnd() * 64), Math.floor(srnd() * 64), 1, 1, '#6a6a72');
  });
  tiles.grass = makeTile(32, 32, () => { // v2.7: трава — плями тону, травинки в 4 тонах, конюшина й квіточки
    const base = s === 'winter' ? '#e6edf5' : s === 'autumn' ? '#8a9440' : '#5f9e3f';
    R(0, 0, 32, 32, base);
    const t = [shade(base, -0.26), shade(base, -0.13), shade(base, 0.12), shade(base, 0.26)];
    for (let i = 0; i < 6; i++) { const x = Math.floor(srnd() * 28), y = Math.floor(srnd() * 28); R(x, y, 5, 3, srnd() < 0.5 ? t[1] : t[2]); R(x + 1, y - 1, 3, 5, srnd() < 0.5 ? t[1] : t[2]); }
    for (let i = 0; i < 90; i++) {
      const x = Math.floor(srnd() * 32), y = Math.floor(srnd() * 32);
      if (s === 'winter') R(x, y, 2, 1, srnd() < 0.5 ? '#d2dcea' : '#f8fbfe');
      else { const h = 2 + Math.floor(srnd() * 2); R(x, y, 1, h, srnd() < 0.5 ? t[0] : t[1]); R(x, y, 1, 1, srnd() < 0.6 ? t[3] : t[2]); }
    }
    if (s === 'summer') for (let i = 0; i < 3; i++) { const x = Math.floor(srnd() * 30), y = Math.floor(srnd() * 30); R(x, y, 2, 1, '#4a8a34'); R(x, y + 1, 2, 1, '#6aac4a'); R(x + 1, y - 1, 1, 1, spick(['#fff8e0', '#ffe46a'])); }
    if (s === 'autumn') for (let i = 0; i < 6; i++) R(Math.floor(srnd() * 31), Math.floor(srnd() * 32), 2, 1, spick(['#d9772b', '#e9a23b', '#b8452a']));
  });
  tiles.roof = makeTile(16, 8, () => { // v2.7: черепиця «лусочкою» — 4 тони, заокруглений низ, тінь від верхнього ряду
    const c = s === 'winter' ? '#e8eef6' : '#7a3a2a', hi = s === 'winter' ? '#ffffff' : '#a85a40', lo = s === 'winter' ? '#b8c4d4' : '#4a1c14';
    R(0, 0, 16, 8, lo);
    for (const [x, y] of [[0, 0], [8, 0], [-4, 4], [4, 4], [12, 4]]) {
      const cc = (x + y) % 3 ? c : shade(c, -0.06);
      R(x, y, 7, 3, cc); R(x + 1, y + 3, 5, 1, cc); R(x, y, 7, 1, hi); R(x, y + 1, 1, 2, shade(cc, 0.1));
      R(x + 6, y + 1, 1, 2, shade(cc, -0.18)); R(x + 1, y + 3, 5, 1, shade(cc, -0.12)); R(x + 2, y + 4, 3, 1, 'rgba(30,8,4,.25)');
    }
  });
  tiles.brick = makeTile(16, 8, () => { // v2.7: об'ємна цегла — заглиблений розчин, відблиск, тінь, крапчастість
    R(0, 0, 16, 8, '#b8a68a'); R(0, 3, 16, 1, '#9a8a70'); R(0, 7, 16, 1, '#9a8a70');
    for (const [x, y] of [[0, 0], [8, 0], [-4, 4], [4, 4], [12, 4]]) {
      const c = spick(['#a4553b', '#9a4c34', '#ad5e42', '#b0603f']);
      R(x, y, 7, 3, c); R(x, y, 7, 1, shade(c, 0.22)); R(x, y + 1, 1, 2, shade(c, 0.1)); R(x + 6, y + 1, 1, 2, shade(c, -0.2)); R(x + 1, y + 2, 5, 1, shade(c, -0.1));
      R(x + 2 + Math.floor(srnd() * 3), y + 1, 1, 1, shade(c, -0.22));
    }
  });
  // ---- v2.5: стилі підлоги й стін для редактора ----
  tiles.laminate = woodTile(['#c99c64', '#d1a66e', '#c59660', '#d6ae78', '#cda06a'], '#8a6238');
  tiles.carpet = makeTile(16, 16, () => { // м'яке килимове покриття з ворсом і ромбиками
    R(0, 0, 16, 16, '#8e5a4c');
    for (let i = 0; i < 46; i++) R(Math.floor(srnd() * 16), Math.floor(srnd() * 16), 1, 1, spick(['#9a6452', '#844f43', '#a06a56', '#7e4c40']));
    for (const [x, y] of [[4, 4], [12, 12]]) { R(x, y - 1, 1, 1, '#b8846a'); R(x - 1, y, 3, 1, '#b8846a'); R(x, y + 1, 1, 1, '#b8846a'); R(x, y, 1, 1, '#d8a47a'); }
  });
  tiles.stone = makeTile(24, 16, () => { // кам'яна плитка з теплими розчинами
    R(0, 0, 24, 16, '#8a8274');
    const slab = (x, y, w, h) => {
      for (const sh of [0, -24, 24]) {
        const c = spick(['#b8b0a0', '#aea692', '#c2baa8', '#b2a894']);
        R(x + sh, y, w, h, c); R(x + sh, y, w, 1, shade(c, 0.18)); R(x + sh, y, 1, h, shade(c, 0.1));
        R(x + sh + w - 1, y + 1, 1, h - 1, shade(c, -0.14)); R(x + sh + 1, y + h - 1, w - 1, 1, shade(c, -0.16));
        R(x + sh + 2 + Math.floor(srnd() * (w - 5)), y + 2 + Math.floor(srnd() * (h - 4)), 2, 1, shade(c, -0.08));
      }
    };
    slab(0, 0, 11, 7); slab(12, 0, 11, 7); slab(-6, 8, 11, 7); slab(6, 8, 11, 7); slab(18, 8, 11, 7);
  });
  tiles.wallWood = makeTile(24, 34, () => { // v2.7: дерев'яні панелі — шпунт, 4 тони, волокна й сучок
    for (let i = 0; i < 4; i++) {
      const x = i * 6, c = ['#b07a46', '#a8723f', '#b8844e', '#a5703c'][i];
      R(x, 0, 6, 34, c); R(x, 0, 1, 34, shade(c, 0.22)); R(x + 1, 0, 1, 34, shade(c, 0.08)); R(x + 4, 0, 1, 34, shade(c, -0.12)); R(x + 5, 0, 1, 34, shade(c, -0.38));
      R(x + 2, 4 + i * 7, 1, 5, shade(c, -0.14)); R(x + 3, 20 - i * 3, 1, 4, shade(c, -0.1)); R(x + 2, 28 - i * 2, 2, 1, shade(c, 0.12));
      if (i === 2) { R(x + 2, 12, 2, 2, shade(c, -0.28)); R(x + 2, 12, 1, 1, shade(c, -0.42)); }
    }
  });
  // ---- v2.6: шахова плитка, темний лофт, нічний індиго, бібліотечні панелі ----
  tiles.checker = makeTile(16, 16, () => { // теплі кремові й шоколадні плитки з фаскою
    for (const [tx, ty, c] of [[0, 0, '#efe2c4'], [8, 0, '#5e4636'], [0, 8, '#5e4636'], [8, 8, '#efe2c4']]) {
      R(tx, ty, 8, 8, shade(c, -0.22)); R(tx, ty, 7, 7, c);
      R(tx, ty, 7, 1, shade(c, 0.18)); R(tx, ty, 1, 7, shade(c, 0.1)); R(tx + 1, ty + 6, 6, 1, shade(c, -0.1));
      if (c === '#efe2c4') R(tx + 2, ty + 2, 1, 1, '#fffaee'); else R(tx + 5, ty + 2, 1, 1, '#7a5e4a');
    }
  });
  tiles.loft = makeTile(32, 16, () => { // темний полірований бетон із теплими крапинками й швами
    R(0, 0, 32, 16, '#3e3632');
    for (let i = 0; i < 70; i++) R(Math.floor(srnd() * 32), Math.floor(srnd() * 16), 1, 1, spick(['#4a413c', '#342e2b', '#463d38', '#524842']));
    for (let i = 0; i < 6; i++) R(Math.floor(srnd() * 30), Math.floor(srnd() * 16), 2, 1, '#5e5049');
    R(0, 15, 32, 1, '#2a2420'); R(15, 0, 1, 16, '#2a2420'); R(0, 0, 32, 1, '#4e4440'); R(16, 0, 1, 16, '#4e4440');
    R(3, 3, 1, 1, '#6a5a52'); R(28, 12, 1, 1, '#6a5a52');
  });
  tiles.indigo = makeTile(16, 17, () => { // нічні індиго-шпалери з золотими зірочками
    R(0, 0, 16, 17, '#2c2f5e'); R(0, 0, 1, 17, '#262854'); R(8, 0, 1, 17, '#30346a');
    R(4, 4, 1, 1, '#f0d070'); R(3, 5, 3, 1, '#c8a850'); R(4, 6, 1, 1, '#f0d070');
    R(12, 12, 1, 1, '#f0d070'); R(11, 13, 3, 1, '#c8a850'); R(12, 14, 1, 1, '#f0d070');
    R(12, 3, 1, 1, '#8a90d0'); R(3, 13, 1, 1, '#8a90d0');
  });
  tiles.library = makeTile(24, 34, () => { // темні дерев'яні панелі з рамками (бібліотека)
    R(0, 0, 24, 34, '#5a2e1c');
    for (const [px, py, pw, ph] of [[2, 2, 9, 13], [13, 2, 9, 13], [2, 18, 9, 14], [13, 18, 9, 14]]) {
      R(px, py, pw, ph, '#6e3a22'); R(px, py, pw, 1, '#8a5030'); R(px, py, 1, ph, '#7e4428');
      R(px + pw - 1, py, 1, ph, '#40200f'); R(px, py + ph - 1, pw, 1, '#40200f');
      R(px + 2, py + 2, pw - 4, ph - 4, '#643420'); R(px + 3, py + 3, 1, ph - 6, '#74402a');
    }
    R(0, 16, 24, 1, '#8a5a2a'); R(0, 17, 24, 1, '#3a1a0c');
  });
  for (const k in tiles) PAT[k] = target.createPattern(tiles[k], 'repeat');
}
/** v2.7: карниз під стелею й декоративний бордюр над дерев'яною панеллю (на всю задню стіну зали й лівої кімнати). */
function wallTrim(x0, x1) {
  R(x0, 5, x1 - x0, 1, 'rgba(30,14,8,.28)'); R(x0, 6, x1 - x0, 1, 'rgba(30,14,8,.12)');
  R(x0, 30, x1 - x0, 4, '#7a4a2a'); R(x0, 30, x1 - x0, 1, '#a8703f'); R(x0, 33, x1 - x0, 1, '#4a2c18');
  for (let x = Math.floor(x0 / 6) * 6; x < x1; x += 6) { R(x + 1, 31, 2, 2, '#c8925a'); R(x + 1, 31, 1, 1, '#e8b878'); R(x + 4, 32, 1, 1, '#5a3418'); }
}
const FLOOR_PAT = { parquet: 'wood', laminate: 'laminate', carpet: 'carpet', stone: 'stone', checker: 'checker', loft: 'loft', walnut: 'woodDark' };
const WALL_PAT = { paper: 'paper', wood: 'wallWood', brick: 'brick', indigo: 'indigo', library: 'library' };

const BOOKS = ['#b8452a', '#3a6ab0', '#e0b03a', '#4a9a5a', '#7a4ab0', '#d87a3a', '#2a8a8a', '#c04a7a', '#e8e0c8'];
function booksRow(x0, y0, w, h) {
  let bx = x0;
  while (bx < x0 + w - 1) {
    const bw = 1 + Math.floor(srnd() * 3), bh = h - 3 + Math.floor(srnd() * 3);
    if (bx + bw > x0 + w) break;
    if (srnd() < 0.08) { bx += 2; continue; }
    const col = spick(BOOKS);
    if (srnd() < 0.12 && bw >= 2) { R(bx, y0 + h - 2, bw + 2, 2, col); bx += bw + 2; continue; } // книжка лежить
    R(bx, y0 + h - bh, bw, bh, col); R(bx, y0 + h - bh, bw, 1, shade(col, 0.28));
    if (bw > 1) R(bx, y0 + h - bh + 2, bw, 1, shade(col, -0.25));
    bx += bw;
  }
}
function bookshelfTall(x, b) {
  const h = 46, top = b - h;
  shadowE(x + 15, b, 17, 2, 0.28);
  R(x - 1, top - 1, 32, h + 1, OUT); R(x, top, 30, h, '#7a4a26'); R(x, top, 30, 2, '#9a6a3a'); R(x + 29, top, 1, h, '#5a3418');
  R(x + 2, top + 3, 26, h - 5, '#2e1a10');
  for (let s = 0; s < 4; s++) {
    const sy = top + 3 + s * 10;
    if (s === 3 && srnd() < 0.5) { R(x + 4, sy + 3, 8, 6, '#c8a070'); R(x + 14, sy + 4, 9, 5, '#b89060'); R(x + 6, sy + 5, 4, 1, '#f4f0e6'); }
    else booksRow(x + 3, sy, 24, 9);
    R(x + 2, sy + 9, 26, 1, '#9a6a3a');
  }
}
function filingCabinet(x, b) {
  shadowE(x + 8, b, 10, 2, 0.28);
  R(x - 1, b - 27, 18, 27, OUT); R(x, b - 26, 16, 26, '#8a96a0'); R(x, b - 26, 16, 1, '#b4c0ca');
  for (let i = 0; i < 3; i++) { R(x + 1, b - 24 + i * 8, 14, 7, '#9aa6b0'); R(x + 1, b - 18 + i * 8, 14, 1, '#6a7680'); R(x + 6, b - 21 + i * 8, 4, 1, '#3a4450'); R(x + 5, b - 23 + i * 8, 6, 1, '#f4f0e6'); }
  // вазон зверху
  R(x + 4, b - 32, 8, 5, '#b0603a'); R(x + 4, b - 32, 8, 1, '#c87a50');
  circ(x + 8, b - 36, 4, '#3f8a3a'); circ(x + 6, b - 37, 2, '#5fb04a'); R(x + 9, b - 40, 1, 2, '#7cd060');
}
function rackBody(x, b, h, leds) { // корпус серверної стійки; діоди — у динаміці
  shadowE(x + 7, b, 9, 2, 0.3);
  R(x - 1, b - h - 1, 16, h + 1, OUT); R(x, b - h, 14, h, '#2a2a34'); R(x, b - h, 14, 1, '#4a4a58'); R(x + 13, b - h, 1, h, '#1a1a22');
  for (let u = 0; u < Math.floor((h - 4) / 5); u++) {
    const uy = b - h + 3 + u * 5;
    R(x + 1, uy, 12, 4, '#3a3a46'); R(x + 1, uy, 12, 1, '#4e4e5c'); R(x + 7, uy + 2, 4, 1, '#22222a');
    if (leds) leds.push({ x: x + 2, y: uy + 1, s: srnd() * 100 }, { x: x + 4, y: uy + 1, s: srnd() * 100 });
  }
}
function carTop(x, y, col) { // припаркована машина, вид згори
  shadowE(x + 9, y + 30, 11, 3, 0.3);
  R(x - 1, y - 1, 20, 32, OUT); R(x, y, 18, 30, col); R(x, y, 18, 2, shade(col, 0.3));
  R(x - 2, y + 9, 2, 2, col); R(x + 18, y + 9, 2, 2, col);
  R(x + 2, y + 6, 14, 5, '#2c3a4a'); R(x + 3, y + 7, 3, 2, '#7a9ab8');
  R(x + 2, y + 11, 14, 10, shade(col, 0.12)); R(x + 2, y + 11, 14, 1, shade(col, 0.3));
  R(x + 2, y + 21, 14, 4, '#2c3a4a');
  R(x + 1, y, 3, 1, '#ffe9a0'); R(x + 14, y, 3, 1, '#ffe9a0'); R(x + 1, y + 29, 3, 1, '#e03a2a'); R(x + 14, y + 29, 3, 1, '#e03a2a');
  if (settings.season === 'winter') { R(x + 3, y + 12, 12, 8, '#f4f8ff'); R(x + 3, y + 12, 12, 1, '#ffffff'); }
  else if (settings.season === 'autumn') { R(x + 5, y + 14, 2, 1, '#e9a23b'); R(x + 11, y + 18, 2, 1, '#b8452a'); }
}
function bushStatic(x, y, r) {
  const s = settings.season;
  const c = s === 'winter' ? ['#6a8a7a', '#f4f8ff', '#e0e8f2'] : s === 'autumn' ? ['#7a6a2a', '#b8862a', '#d9a23b'] : ['#2c6a2c', '#3f8a3a', '#5fb04a'];
  shadowE(x, y + r - 1, r + 2, 2, 0.25);
  circ(x, y, r + 1, OUT); circ(x, y, r, c[0]); circ(x - 1, y - 1, r - 2, c[1]); R(x - r + 2, y - r + 2, 2, 1, c[2]);
  if (s === 'summer' && srnd() < 0.6) { R(x + 2, y - 1, 1, 1, '#ff6a8a'); R(x - 3, y + 1, 1, 1, '#fff3a0'); }
}
function flower(x, y) {
  const s = settings.season;
  if (s === 'winter') { R(x, y, 3, 1, '#ffffff'); return; }
  if (s === 'autumn') { R(x, y, 2, 1, spick(['#d9772b', '#e9a23b', '#b8452a'])); if (srnd() < 0.3) { R(x, y - 2, 1, 2, '#6a7a2a'); R(x, y - 3, 1, 1, '#e9a23b'); } return; }
  const c = spick(['#ff6a8a', '#ffd84a', '#ffffff', '#7a9aff', '#ff9a3a', '#d87aff']);
  R(x, y - 3, 1, 3, '#3f8a3a'); if (srnd() < 0.5) R(x + 1, y - 2, 1, 1, '#5fb04a');
  R(x - 1, y - 4, 3, 1, c); R(x, y - 5, 1, 3, c); R(x, y - 4, 1, 1, c === '#ffd84a' ? '#b86a1a' : '#ffe86a');
}
function rugLounge(x, y, w, h) { // теплий візерунковий килим
  R(x, y, w, h, '#5a2020'); R(x + 1, y + 1, w - 2, h - 2, '#a8402e'); R(x + 3, y + 3, w - 6, h - 6, '#e0a050');
  R(x + 4, y + 4, w - 8, h - 8, '#b84a32');
  for (let cx = x + 10; cx < x + w - 6; cx += 12) {
    const cy = y + Math.floor(h / 2);
    for (let d = 0; d < 4; d++) { R(cx - d, cy - 3 + d, 1, 1, '#f0c070'); R(cx + d, cy - 3 + d, 1, 1, '#f0c070'); R(cx - d, cy + 3 - d, 1, 1, '#f0c070'); R(cx + d, cy + 3 - d, 1, 1, '#f0c070'); }
    R(cx, cy, 1, 1, '#5a2020');
  }
  for (let px = x + 6; px < x + w - 5; px += 4) { R(px, y + 5, 2, 1, '#f0c070'); R(px + 2, y + h - 6, 2, 1, '#f0c070'); }
  for (let py = y + 1; py < y + h - 1; py += 2) { R(x - 2, py, 2, 1, '#efe0b8'); R(x + w, py, 2, 1, '#efe0b8'); }
}
function rugRunner(x, y, w, h) {
  R(x, y, w, h, '#2a3458'); R(x + 1, y + 1, w - 2, h - 2, '#4a5a90'); R(x + 3, y + 3, w - 6, h - 6, '#3a4a7a');
  for (let px = x + 6; px < x + w - 6; px += 8) { R(px, y + Math.floor(h / 2) - 1, 4, 2, '#7a8ac0'); R(px + 1, y + 4, 2, 1, '#c0a060'); R(px + 1, y + h - 5, 2, 1, '#c0a060'); }
}
function drawCredenza() { // низька шафа з книжками під вікном
  const { x, y, w } = CREDENZA, top = y - 16, keep = seedV;
  seedV = 9091; // стабільні книжки щокадру
  shadowE(x + w / 2, y, w / 2 + 2, 2, 0.3);
  R(x - 1, top - 1, w + 2, 18, OUT); R(x, top, w, 4, '#c08a52'); R(x, top, w, 1, '#d8a46a');
  R(x, top + 4, w, 12, '#8a5a30'); R(x, top + 4, w, 1, '#6a4220');
  for (let i = 0; i < 3; i++) { const sx = x + 1 + i * 14 + (i ? 1 : 0); R(sx, top + 5, 13, 10, '#3a2214'); booksRow(sx + 1, top + 5, 11, 10); }
  // на шафі: вазон, радіо, рамка з фото
  R(x + 3, top - 5, 6, 5, '#b0603a'); circ(x + 6, top - 8, 3, '#3f8a3a'); R(x + 5, top - 11, 1, 2, '#7cd060');
  R(x + 18, top - 6, 11, 6, '#7a5a3a'); R(x + 19, top - 5, 5, 4, '#2a1a10'); R(x + 25, top - 5, 3, 1, '#e0c080'); R(x + 25, top - 3, 3, 1, '#e0c080'); R(x + 27, top - 9, 1, 3, '#888');
  R(x + 34, top - 7, 7, 7, '#e0c080'); R(x + 35, top - 6, 5, 5, '#8fc4e8'); R(x + 35, top - 3, 5, 2, '#5fa84a'); R(x + 37, top - 5, 1, 1, '#ffe46a');
  seedV = keep;
}
function drawKanban(x = 83, y = 9) { // дошка планування зі стікерами
  const w = 23, h = 21;
  R(x - 1, y - 1, w + 2, h + 2, '#4a2c18'); R(x, y, w, h, '#f4f1ea'); R(x, y, w, 1, '#ffffff');
  R(x + 7, y + 1, 1, h - 2, '#cdc6b6'); R(x + 15, y + 1, 1, h - 2, '#cdc6b6');
  R(x + 1, y + 1, 5, 2, '#e05a5a'); R(x + 9, y + 1, 5, 2, '#e0b03a'); R(x + 17, y + 1, 5, 2, '#4ab04a');
  const st = [[1, 4, '#ffe86a'], [1, 8, '#ff9ec0'], [1, 12, '#9ee0ff'], [1, 16, '#ffe86a'], [9, 4, '#b6f08a'], [9, 9, '#ffe86a'], [17, 4, '#ff9ec0'], [17, 8, '#9ee0ff'], [17, 12, '#b6f08a']];
  for (const [sx, sy, c] of st) { R(x + sx, y + sy, 5, 3, c); R(x + sx, y + sy + 2, 5, 1, shade(c, -0.18)); R(x + sx + 1, y + sy + 1, 3, 1, shade(c, -0.35)); }
  R(x + 2, y + h + 1, w - 4, 1, '#8a8a8a'); R(x + 4, y + h, 3, 1, '#e05a5a'); R(x + 9, y + h, 3, 1, '#3a6ab0');
}

function buildStatic() {
  const sc = staticCv.getContext('2d');
  buildPatterns(sc);
  WING_LEDS = []; DRIVEWAY = null;
  spriteCache.clear();   // v2.6: кеш спрайтів меблів перемальовується разом зі статичним шаром
  withCtx(sc, () => {
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.clearRect(0, 0, staticCv.width, staticCv.height);
    sc.setTransform(1, 0, 0, 1, -SX0, OFFY);   // v2.6: шар покриває весь світ, камера лише зсуває його
    seedV = 12345;
    const x0 = SX0, x1 = SX1, y0 = VY0, y1 = VY1, season = settings.season;
    const fp = (x, y, w, h, p) => { if (w > 0 && h > 0) { sc.fillStyle = PAT[p]; sc.fillRect(x, y, w, h); } };
    const wl = Math.min(x0, 0);
    const lounge = LAY.loungeOpen(), bldR = lounge ? LBLD_R : BLD_R;   // v2.6: лаунж — частина будівлі
    // --- трава як база для всього зовнішнього ---
    fp(x0, y0, x1 - x0, y1 - y0, 'grass');
    // --- дах над будівлею ---
    if (y0 < 0) {
      fp(wl, y0, bldR - wl, -y0, 'roof');
      R(wl, -4, bldR - wl, 4, '#3a1a12'); R(wl, -4, bldR - wl, 1, season === 'winter' ? '#ffffff' : '#6a2e1e');
      if (-y0 >= 18) for (let px = Math.floor(wl / 110) * 110 + 30; px < BLD_R - 46; px += 110) { // сонячні панелі
        if (px < wl + 4) continue;
        const py = -17;
        R(px - 1, py - 1, 40, 13, OUT); R(px, py, 38, 11, '#1d2a4a');
        for (let i = 0; i < 38; i += 6) R(px + i, py, 1, 11, '#3a5a8a');
        R(px, py + 5, 38, 1, '#3a5a8a'); R(px + 2, py + 1, 6, 1, '#7aa0d0');
        if (season === 'winter') R(px, py, 38, 3, '#f4f8ff');
      }
      if (-y0 >= 14) { R(150, -13, 10, 10, OUT); R(151, -12, 8, 9, '#8a8a92'); R(151, -12, 8, 1, '#b0b0b8'); } // вентиляція
    }
    // --- задня стіна ---
    fp(0, 0, KITCHEN_X, 34, WALL_PAT[layout.wall] || 'paper');   // v2.5: стиль стін — з редактора
    if (wl < 0) fp(wl, 0, -wl, 34, WALL_PAT[layout.wall3] || 'paper');   // v2.7: стіни лівої кімнати — свій стиль
    wallTrim(wl, KITCHEN_X);   // v2.7: бордюр шпалер / карниз
    R(wl, 34, KITCHEN_X - wl, 18, '#8b5a33'); R(wl, 34, KITCHEN_X - wl, 2, '#a8703f');
    for (let x = Math.floor(wl / 12) * 12; x < KITCHEN_X; x += 12) { R(x, 36, 1, 16, '#6e4426'); R(x + 1, 36, 1, 16, '#9a6a3e'); }
    fp(KITCHEN_X, 4, 480 - KITCHEN_X, 48, 'subway');
    // навісні шафки
    R(371, 5, 66, 20, OUT); R(372, 6, 64, 18, '#9a6a40'); R(372, 6, 64, 2, '#b8845a'); R(372, 23, 64, 1, '#6e4426');
    for (const x of [372, 393, 414]) { R(x + 20, 8, 1, 15, '#6e4426'); R(x + 9, 18, 3, 1, '#e0c080'); }
    if (lounge) staticLoungeWall(fp);   // v2.6: задня стіна лаунжу (свій стиль)
    R(wl, 0, bldR - wl, 4, '#4a2c18'); R(wl, 4, bldR - wl, 1, '#6b4226');
    R(wl, 52, bldR - wl, 4, '#4a2c18'); R(wl, 52, bldR - wl, 1, '#6b4226');
    // вивіска (неоновий текст — поверх)
    R(186, 6, 108, 28, '#5a3a22'); R(188, 8, 104, 24, '#21182c'); R(188, 8, 104, 1, '#3a2c48');
    for (const [bx, by] of [[189, 9], [290, 9], [189, 30], [290, 30]]) R(bx, by, 1, 1, '#c0a060');
    drawStaticItems(sc, 'wall');   // v2.5: дошка, картини, постери — з планування
    // --- підлога ---
    fp(0, 56, KITCHEN_X, 156, FLOOR_PAT[layout.floor] || 'wood');   // v2.5: стиль підлоги — з редактора
    if (wl < 0) fp(wl, 56, -wl, 156, FLOOR_PAT[layout.floor3] || 'woodDark');   // v2.7: підлога лівої кімнати
    fp(KITCHEN_X, 56, 480 - KITCHEN_X, 156, 'tile');
    R(KITCHEN_X - 1, 56, 2, 156, '#6e4524');
    if (lounge) fp(BLD_R - 8, 56, LBLD_R - BLD_R + 8, 156, FLOOR_PAT[layout.floor2] || 'carpet');   // v2.6: підлога лаунжу
    // килими
    drawStaticItems(sc, 'flat');   // v2.5: килими з планування
    R(226, 198, 28, 10, '#6e5a3a'); for (let x = 228; x < 252; x += 3) R(x, 199, 1, 8, '#857048');
    // AO: м'яке затінення біля стін
    for (let i = 0; i < 7; i++) R(wl, 56 + i, bldR - wl, 1, `rgba(30,14,8,${0.3 - i * 0.042})`);
    for (let i = 0; i < 4; i++) R(wl, 211 - i, bldR - wl, 1, `rgba(30,14,8,${0.2 - i * 0.05})`);
    // ліва стіна-перегородка (з проходом в архів, якщо є крило)
    R(0, 0, 6, 220, '#3a2416'); R(1, 0, 4, 220, '#6b4226'); R(1, 0, 1, 220, '#8a5a34');
    for (let i = 0; i < 4; i++) R(6 + i, 56, 1, 156, `rgba(30,14,8,${0.22 - i * 0.05})`);
    if (wl < 0) {
      // v2.7: прохід у перегородці — там само, де й у сітці (WING_DOOR), з порогом
      const D = LAY.WING_DOOR;
      fp(0, D.y0, 6, D.y1 - D.y0, FLOOR_PAT[layout.floor3] || 'woodDark'); R(0, D.y0, 6, D.y1 - D.y0, 'rgba(60,30,10,.25)');
      R(0, D.y0 - 2, 6, 2, '#2a180e'); R(0, D.y1, 6, 2, '#2a180e'); R(1, D.y0 - 2, 4, 1, '#6b4226');
      for (let i = 0; i < 4; i++) R(-1 - i, 56, 1, 156, `rgba(30,14,8,${0.2 - i * 0.045})`);
    }
    // права зовнішня стіна (v2.6: з дверима до лаунжу, якщо він відкритий)
    staticRightWall(lounge);
    // --- ліве крило: архів / серверна — v2.7: меблі тепер із планування (стійки, шафи, тумби, стелажі) ---
    // --- v2.6: праве «зовні»: лаунж (або будмайданчик), вулична доріжка, Воєнкомат (або парковка) ---
    if (x1 > BLD_R + 4) {
      if (!lounge) staticLoungeLot();
      for (let i = 0; i < 6; i++) R(bldR + i, y0, 1, 220 - y0, `rgba(20,34,10,${0.28 - i * 0.045})`);
      staticLane(fp, y0);
      if (vkOn()) staticVoenkomat(fp, y0);
      const lotX0 = LANE.x1 + 10, lotX1 = x1 - 10;
      if (!vkOn() && lotX1 - lotX0 >= 64) {
        const ly0 = 40, ly1 = 196;
        R(lotX0 - 3, ly0 - 3, lotX1 - lotX0 + 6, ly1 - ly0 + 6, '#cfc8bc');
        fp(lotX0, ly0, lotX1 - lotX0, ly1 - ly0, 'asphalt');
        DRIVEWAY = { x: lotX0 + 6, w: 30 };
        const sx0 = lotX0 + 42;
        for (let sx = sx0; sx + 24 <= lotX1; sx += 24) {
          R(sx, ly0 + 2, 1, 38, '#e8e4d8'); R(sx, ly1 - 40, 1, 38, '#e8e4d8');
          if (srnd() < 0.7) carTop(sx + 3, ly0 + 5, spick(['#c0392b', '#3a6ab0', '#e0b03a', '#e8e8e8', '#2a2a30', '#4a9a5a', '#8a5ab0']));
          if (srnd() < 0.6) carTop(sx + 3, ly1 - 36, spick(['#c0392b', '#3a6ab0', '#e0b03a', '#e8e8e8', '#2a2a30', '#4a9a5a', '#d87a3a']));
        }
        // знак «P»
        R(lotX0 + 10, ly0 - 26, 1, 22, '#5a5a62'); R(lotX0 + 5, ly0 - 34, 12, 10, '#f4f4f4'); R(lotX0 + 6, ly0 - 33, 10, 8, '#2a5ab8');
        R(lotX0 + 9, ly0 - 32, 1, 6, '#fff'); R(lotX0 + 10, ly0 - 32, 2, 1, '#fff'); R(lotX0 + 10, ly0 - 29, 2, 1, '#fff'); R(lotX0 + 12, ly0 - 31, 1, 2, '#fff');
      }
      for (let y = 20; y < 200; y += 22) { bushStatic(LANE.x0 - 4, y, 4); if (!vkOn()) bushStatic(LANE.x1 + 4, y + 11, 4); }
      if (y0 < 10) for (let x = LANE.x1 + 30; x < x1; x += 56) if (!vkOn() || x < VK.x0 - 10 || x > VK.x1 + 10) bushStatic(x, Math.max(y0 + 8, 12), 5);
      // жива огорожа вздовж тротуару (без проходів: доріжка, ґанок Воєнкомату, проїзд на парковку)
      for (let x = bldR; x < x1; x += 6) {
        if (DRIVEWAY && x + 6 > DRIVEWAY.x && x < DRIVEWAY.x + DRIVEWAY.w) continue;
        if (x + 6 > LANE.x0 && x < LANE.x1) continue;
        if (vkOn() && x + 6 > VK.x0 - 2 && x < VK.x1 + 2) continue;
        const c = season === 'winter' ? '#dfe8f2' : season === 'autumn' ? '#8a7a2a' : '#3f7a34';
        R(x, 210, 6, 10, OUT); R(x, 211, 6, 8, c); R(x + 1, 211, 3, 2, shade(c, 0.2)); R(x, 218, 6, 1, shade(c, -0.3));
      }
    }
    // --- передня стіна з дверима ---
    R(wl, 212, bldR - wl, 8, '#5c3a22'); R(wl, 212, bldR - wl, 2, '#7a5034'); R(wl, 219, bldR - wl, 1, '#3a2416');
    for (let x = Math.floor(wl / 40) * 40; x < bldR; x += 40) R(x, 214, 1, 5, '#4a2c18');
    R(DOOR_X0, 210, DOOR_X1 - DOOR_X0, 10, '#9a907e'); R(DOOR_X0, 210, DOOR_X1 - DOOR_X0, 1, '#b8ae9a');
    R(DOOR_X0 - 4, 202, 4, 18, '#3a2416'); R(DOOR_X1, 202, 4, 18, '#3a2416');
    R(DOOR_X0 - 4, 202, 4, 1, '#6b4426'); R(DOOR_X1, 202, 4, 1, '#6b4426');
    // --- тротуар ---
    fp(x0, 220, x1 - x0, 29, 'walk');
    R(x0, 220, Math.min(x1, bldR) - x0, 2, 'rgba(0,0,0,.2)');
    if (vkOn()) staticVKPorch();   // v2.6: ґанок Воєнкомату — поверх тротуару
    for (let i = 0; i < (x1 - x0) / 30; i++) { const cx = x0 + srnd() * (x1 - x0), cy = 222 + srnd() * 25; pxLine(cx, cy, cx + 2 + srnd() * 3, cy + 1 + srnd() * 2, '#8a8478'); }
    if (season !== 'winter') for (let i = 0; i < (x1 - x0) / 20; i++) { const x = Math.floor((x0 + srnd() * (x1 - x0)) / 16) * 16, y = 221 + srnd() * 26; R(x, y, 1, 2, '#5f9a3e'); R(x + 1, y + 1, 1, 1, '#7cbf4a'); }
    // бордюр
    R(x0, 249, x1 - x0, 4, '#d2ccc2'); R(x0, 249, x1 - x0, 1, '#e6e0d6'); R(x0, 252, x1 - x0, 1, '#8a847a');
    for (let x = Math.floor(x0 / 20) * 20; x < x1; x += 20) R(x, 249, 1, 3, '#aca69a');
    // дорога
    fp(x0, 253, x1 - x0, 44, 'asphalt');
    R(x0, 253, x1 - x0, 2, 'rgba(0,0,0,.25)');
    for (let i = 0; i < (x1 - x0) / 26; i++) { // тріщинки
      let cx = x0 + srnd() * (x1 - x0), cy = 256 + srnd() * 38;
      for (let k = 0; k < 4; k++) { const nx = cx + (srnd() - 0.3) * 7, ny = cy + (srnd() - 0.5) * 5; pxLine(cx, cy, nx, clamp(ny, 255, 295), '#33333a'); cx = nx; cy = clamp(ny, 255, 295); }
    }
    for (let i = 0; i < (x1 - x0) / 120; i++) { const px = x0 + srnd() * (x1 - x0), py = 258 + srnd() * 30; R(px, py, 10 + srnd() * 10, 5 + srnd() * 4, '#3e3e46'); } // латки
    for (let x = Math.floor(x0 / 24) * 24 + 4; x < x1; x += 24) { R(x, 275, 13, 2, '#e9dc7a'); R(x, 276, 13, 1, '#c9bc5a'); }
    circ(150, 289, 4, '#2e2e34'); circ(150, 289, 3, '#55555c'); R(147, 289, 7, 1, '#3a3a42'); R(150, 286, 1, 7, '#3a3a42'); // люк
    // нижній бордюр, дальній тротуар, трава з квітами
    R(x0, 297, x1 - x0, 4, '#d2ccc2'); R(x0, 297, x1 - x0, 1, '#8a847a'); R(x0, 300, x1 - x0, 1, '#b8b2a6');
    if (y1 > 301) {
      fp(x0, 301, x1 - x0, 12, 'walk');
      R(x0, 313, x1 - x0, 1, '#7a7468');
      if (y1 > 314) {
        for (let i = 0; i < (x1 - x0) * Math.min(y1 - 314, 40) / 90; i++) flower(x0 + srnd() * (x1 - x0), 318 + srnd() * Math.max(2, Math.min(y1 - 318, 44)));
        for (let x = Math.floor(x0 / 64) * 64 + 20; x < x1; x += 64) if (y1 > 322) bushStatic(x + srnd() * 20, 322, 5);
        if (y1 > 346) { // паркан
          for (let x = Math.floor(x0 / 8) * 8; x < x1; x += 8) { R(x + 2, 334, 3, 12, OUT); R(x + 3, 335, 1, 11, '#f4efe4'); R(x + 3, 334, 1, 1, '#ffffff'); }
          R(x0, 338, x1 - x0, 1, '#c8c0b0'); R(x0, 342, x1 - x0, 1, '#c8c0b0');
        }
        if (y1 > 380) for (let x = Math.floor(x0 / 110) * 110 + 50; x < x1; x += 110) drawTree(x + srnd() * 30, 372, true);
      }
    }
    // проїзд на парковку (поверх тротуару — занижений бордюр)
    if (DRIVEWAY) {
      fp(DRIVEWAY.x, 196, DRIVEWAY.w, 57, 'asphalt');
      R(DRIVEWAY.x - 1, 196, 1, 57, '#cfc8bc'); R(DRIVEWAY.x + DRIVEWAY.w, 196, 1, 57, '#cfc8bc');
      R(DRIVEWAY.x, 249, DRIVEWAY.w, 4, '#bdb6aa');
    }
    // --- сезонний декор на землі ---
    if (season === 'winter') {
      R(wl, 211, bldR - wl, 2, '#f4f8ff');
      R(x0, 246, x1 - x0, 4, '#eef4fc'); for (let x = x0; x < x1; x += 3) R(x, 245, 2, 1, srnd() < 0.6 ? '#f4f8ff' : '#dfe8f4');
      R(x0, 220, x1 - x0, 3, '#eef4fc');
      for (let i = 0; i < (x1 - x0) / 12; i++) R(x0 + srnd() * (x1 - x0), 223 + srnd() * 22, 2 + srnd() * 5, 1, '#e8eff8');
      R(x0, 253, x1 - x0, 3, '#c8ccd4'); R(x0, 294, x1 - x0, 3, '#c8ccd4');
      for (let i = 0; i < (x1 - x0) / 4; i++) R(x0 + srnd() * (x1 - x0), 253 + srnd() * 44, 1, 1, '#8a8c96');
    } else if (season === 'autumn') {
      const lc = ['#d9772b', '#e9a23b', '#b8452a', '#c9922f'];
      for (let i = 0; i < (x1 - x0) / 5; i++) R(x0 + srnd() * (x1 - x0), 221 + srnd() * 28, 2, 1, spick(lc));
      for (let i = 0; i < (x1 - x0) / 16; i++) R(x0 + srnd() * (x1 - x0), srnd() < 0.5 ? 254 + srnd() * 3 : 293 + srnd() * 3, 2, 1, spick(lc));
    }
  });
  sc.setTransform(1, 0, 0, 1, 0, 0);
  // ліхтарі й дерева на продовженні вулиці
  LAMPS_ALL = LAMPS.slice(); TREES_ALL = TREES.slice();
  for (let k = 1; 48 - 150 * k > SX0 - 20; k++) LAMPS_ALL.push(48 - 150 * k);
  for (let k = 1; 452 + 150 * k < SX1 + 20; k++) LAMPS_ALL.push(452 + 150 * k);
  for (let k = 1; 120 - 150 * k > SX0 - 20; k++) TREES_ALL.push(120 - 150 * k - 30);
  for (let k = 1; 372 + 150 * k < SX1 + 20; k++) TREES_ALL.push(372 + 150 * k + 30);
  // v2.6: не ставити дерева й ліхтарі на вуличній доріжці та перед ґанком Воєнкомату
  const lane = x => x > LANE.x0 - 10 && x < LANE.x1 + 10, porch = x => vkOn() && x > VK.door.x - 24 && x < VK.door.x + 24;
  LAMPS_ALL = LAMPS_ALL.filter(x => !lane(x) && !porch(x)); TREES_ALL = TREES_ALL.filter(x => !lane(x) && !porch(x));
  if (DRIVEWAY) {
    const d = DRIVEWAY, bad = x => x > d.x - 12 && x < d.x + d.w + 12;
    LAMPS_ALL = LAMPS_ALL.filter(x => !bad(x)); TREES_ALL = TREES_ALL.filter(x => !bad(x));
  }
}

// --------------------------------------------------------------------------
//   v2.6: ЛАУНЖ-ЗОНА, ВУЛИЧНА ДОРІЖКА, ВОЄНКОМАТ — статичні частини
// --------------------------------------------------------------------------
const WALL_AO = i => `rgba(30,14,8,${0.22 - i * 0.05})`;
const LDOOR = { y0: 84, y1: 116 };        // отвір дверей лаунжу (з рамою), сітка — 88..112
function staticLoungeWall(fp) {
  const a = BLD_R, b = LBLD_R;
  fp(a, 0, b - a, 34, WALL_PAT[layout.wall2] || 'wallWood');
  R(a, 34, b - a, 18, '#7a4a2a'); R(a, 34, b - a, 2, '#a8703f');
  for (let x = a + 6; x < b; x += 12) { R(x, 36, 1, 16, '#5e3a20'); R(x + 1, 36, 1, 16, '#8a5a34'); }
}
function staticRightWall(lounge) {
  const seg = (y, h) => { R(474, y, 8, h, '#3a2416'); R(475, y, 6, h, '#6b4226'); R(480, y, 1, h, '#8a5a34'); };
  if (!lounge) {
    seg(0, 220);
    for (let i = 0; i < 4; i++) R(473 - i, 56, 1, 156, WALL_AO(i));
    return;
  }
  const { y0: D0, y1: D1 } = LDOOR;
  seg(0, D0); seg(D1, 220 - D1);
  // поріг і торці стіни (дверна рама)
  R(472, D0, 12, D1 - D0, '#9a6a3e'); for (let y = D0 + 3; y < D1; y += 4) R(472, y, 12, 1, '#7a5030');
  R(472, D0, 12, 1, '#b8844e');
  R(473, D0 - 3, 10, 3, '#2a180e'); R(474, D0 - 3, 8, 1, '#6b4226'); R(473, D1, 10, 3, '#2a180e'); R(474, D1 + 2, 8, 1, '#4a2c18');
  for (let i = 0; i < 4; i++) {
    R(473 - i, 56, 1, D0 - 56, WALL_AO(i)); R(473 - i, D1 + 3, 1, 209 - D1, WALL_AO(i));
    R(482 + i, 56, 1, D0 - 56, WALL_AO(i)); R(482 + i, D1 + 3, 1, 209 - D1, WALL_AO(i));
  }
  // килимок біля дверей у лаунжі
  R(484, 92, 10, 16, '#6e5a3a'); for (let y = 94; y < 106; y += 3) R(485, y, 8, 1, '#857048');
  // зовнішня права стіна лаунжу
  R(602, 0, 8, 220, '#3a2416'); R(603, 0, 6, 220, '#6b4226'); R(608, 0, 1, 220, '#8a5a34');
  for (let i = 0; i < 4; i++) R(601 - i, 56, 1, 156, WALL_AO(i));
}
/** Закрита лаунж-зона: будмайданчик із фундаментом, цеглою, дошками, мішками й огорожею. */
function staticLoungeLot() {
  const x0 = BLD_R + 4, x1 = LBLD_R - 4;
  R(x0 - 2, 52, x1 - x0 + 4, 160, '#8c8478'); R(x0, 54, x1 - x0, 156, '#a08058');   // бетонний фундамент і земля
  for (let i = 0; i < 260; i++) R(x0 + Math.floor(srnd() * (x1 - x0)), 54 + Math.floor(srnd() * 156), 1, 1, spick(['#8a6a46', '#b08e64', '#94744e', '#c0a078']));
  for (let i = 0; i < 18; i++) { const gx = x0 + srnd() * (x1 - x0 - 4), gy = 58 + srnd() * 146; R(gx, gy, 2, 1, '#bdb6a8'); }
  // піддон із цеглою
  const pal = (x, y) => {
    shadowE(x + 12, y + 14, 14, 2, 0.3);
    R(x - 1, y + 10, 26, 5, OUT); R(x, y + 11, 24, 3, '#b08a5a'); R(x + 2, y + 14, 3, 1, '#6a4a2a'); R(x + 19, y + 14, 3, 1, '#6a4a2a');
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const bx = x + 1 + c * 8 - (r % 2) * 2, by = y + 7 - r * 4; R(bx, by, 7, 3, '#a4553b'); R(bx, by, 7, 1, '#c27052'); R(bx + 6, by, 1, 3, '#7a3a26'); }
  };
  pal(498, 78); pal(566, 150);
  // стос дощок
  shadowE(548, 104, 18, 2, 0.28);
  for (let i = 0; i < 4; i++) { const c = ['#c8925a', '#b8834e', '#d4a066', '#c08a52'][i]; R(530 + (i % 2) * 2, 92 + i * 3, 34, 3, OUT); R(531 + (i % 2) * 2, 92 + i * 3, 32, 2, c); R(531 + (i % 2) * 2, 92 + i * 3, 32, 1, shade(c, 0.18)); }
  // мішки з цементом
  for (const [bx, by] of [[504, 158], [514, 160], [508, 152]]) { R(bx - 1, by - 1, 12, 9, OUT); R(bx, by, 10, 7, '#d8d0bc'); R(bx, by, 10, 1, '#f0e8d8'); R(bx + 2, by + 3, 6, 2, '#8a8a92'); }
  // козли з дошкою
  R(540, 182, 30, 3, OUT); R(541, 182, 28, 2, '#c8925a'); R(543, 184, 2, 8, '#7a5030'); R(565, 184, 2, 8, '#7a5030'); R(541, 191, 6, 1, '#5a3a20'); R(563, 191, 6, 1, '#5a3a20');
  // конуси
  for (const cx of [590, 498]) { R(cx - 3, 200, 7, 2, '#2a2a30'); R(cx - 2, 192, 5, 8, '#f08a3a'); R(cx - 1, 189, 3, 3, '#f08a3a'); R(cx - 2, 195, 5, 2, '#fff4e0'); }
  // дерев'яний паркан-огорожа з табличкою
  for (let x = x0 - 2; x < x1 + 2; x += 6) { R(x, 200, 5, 14, OUT); R(x + 1, 201, 3, 12, '#c8925a'); R(x + 1, 201, 3, 1, '#e0b07a'); }
  R(x0 - 2, 204, x1 - x0 + 4, 2, '#8a5a30'); R(x0 - 2, 210, x1 - x0 + 4, 2, '#8a5a30');
  R(528, 196, 36, 14, OUT); R(529, 197, 34, 12, '#f4e0a8'); R(529, 197, 34, 1, '#fff4d0');
  for (let i = 0; i < 4; i++) R(531 + i * 8, 199, 4, 8, i % 2 ? '#f4e0a8' : '#e8b030');   // смуги «обережно»
  R(544, 199, 4, 3, '#4a3a2a'); R(543, 202, 6, 5, '#e0b03a'); R(545, 204, 2, 2, '#4a3a2a');   // замочок
}
/** Вулична доріжка між лаунжем і Воєнкоматом (бруківка з бордюрами). */
function staticLane(fp, y0) {
  const { x0, x1 } = LANE;
  R(x0 - 2, y0, x1 - x0 + 4, 222 - y0, '#8a847a');
  fp(x0, y0, x1 - x0, 222 - y0, 'walk');
  R(x0 - 2, y0, 1, 222 - y0, '#d2ccc2'); R(x1 + 1, y0, 1, 222 - y0, '#d2ccc2');
  for (let y = Math.floor(y0 / 20) * 20; y < 220; y += 20) { R(x0 - 2, y, 1, 2, '#aca69a'); R(x1 + 1, y, 1, 2, '#aca69a'); }
  for (let i = 0; i < 10; i++) { const x = x0 + Math.floor(srnd() * (x1 - x0)), y = y0 + srnd() * (220 - y0); R(x, y, 1, 2, '#5f9a3e'); }
}
const GLYPHS_VK = 'ВОЄНКОМАТ';
/** Будівля «Воєнкомат»: дах, тиньковий фасад, вікна (світло — у динаміці), двері, вивіска. */
function staticVoenkomat(fp, y0) {
  const { x0, x1, roofY, wallY } = VK, w = x1 - x0, s = settings.season;
  // задній двір: кущі та дерево
  for (const [bx, by] of [[660, 70], [700, 58], [744, 74], [790, 92]]) if (by > y0 + 4) bushStatic(bx, by, 5);
  if (y0 < 40) drawTree(764, 92, true);
  // тінь будівлі на траві
  R(x0 - 2, 212, w + 8, 6, 'rgba(20,30,10,.3)'); R(x1, roofY + 6, 6, 212 - roofY - 6, 'rgba(20,30,10,.22)');
  // дах (сланцева черепиця) з виступом над фасадом
  const rc = s === 'winter' ? '#e6edf5' : '#5d6b78', rd = s === 'winter' ? '#b8c4d4' : '#46525e', rl = s === 'winter' ? '#ffffff' : '#7a8896';
  R(x0 - 5, roofY - 2, w + 10, wallY - roofY + 5, OUT);
  R(x0 - 4, roofY - 1, w + 8, wallY - roofY + 3, rd);
  for (let row = 0, y = roofY; y < wallY; row++, y += 5) {
    for (let x = x0 - 4 - (row % 2) * 6; x < x1 + 4; x += 12) Rc(x, y, 11, 4, row % 3 === 0 ? rl : rc, { x: x0 - 4, y: roofY - 1, w: w + 8, h: wallY - roofY + 3 });
  }
  R(x0 - 4, roofY - 1, w + 8, 2, rl); R(x0 - 4, wallY, w + 8, 2, '#2e3640');
  // комин
  R(x0 + 17, roofY - 12, 12, 18, OUT); R(x0 + 18, roofY - 11, 10, 16, '#9a5040'); R(x0 + 18, roofY - 11, 10, 2, '#b86a56');
  for (let y = roofY - 8; y < roofY + 4; y += 3) R(x0 + 18 + (y % 2 ? 0 : 4), y, 4, 1, '#7a3a2c');
  // фасад: теплий тиньк, пілястри, цегляний цоколь
  R(x0 - 1, wallY, w + 2, 214 - wallY, OUT);
  R(x0, wallY + 1, w, 213 - wallY, '#e8d6aa'); R(x0, wallY + 1, w, 3, '#b8a07a');
  for (let i = 0; i < 40; i++) R(x0 + Math.floor(srnd() * w), wallY + 5 + Math.floor(srnd() * 50), 1, 1, '#dccb9c');
  for (const px of [x0, x1 - 5, VK.door.x - 32, VK.door.x + 27]) { R(px, wallY + 4, 5, 202 - wallY, '#f2e4bc'); R(px + 4, wallY + 4, 1, 202 - wallY, '#c8b48a'); }
  R(x0, 204, w, 10, '#8a5a44'); for (let x = x0; x < x1; x += 8) { R(x, 204, 7, 4, '#9a6650'); R(x + 4, 209, 7, 4, '#9a6650'); } R(x0, 204, w, 1, '#b07a60');
  // вікна (рами; світло — у drawVKDynamic)
  for (const wx of VK_WINDOWS) {
    R(wx - 2, 168, 20, 23, '#5a4030'); R(wx - 1, 169, 18, 21, '#f4efe4');
    R(wx - 3, 191, 22, 2, '#c8b48a'); R(wx - 3, 193, 22, 1, 'rgba(30,14,8,.3)');
  }
  // вивіска «ВОЄНКОМАТ» над дверима
  const sx = VK.door.x - 29;
  R(sx - 1, 153, 60, 14, OUT); R(sx, 154, 58, 12, '#2e4a36'); R(sx, 154, 58, 1, '#4e6e56'); R(sx, 165, 58, 1, '#1e3226');
  for (const [bx, by] of [[sx + 1, 155], [sx + 56, 155], [sx + 1, 164], [sx + 56, 164]]) R(bx, by, 1, 1, '#d8b860');
  pixText(GLYPHS_VK, sx + 3, 156, 1, '#f4e8c0', '#14241a');
  // двері: подвійні дерев'яні з панелями й табличкою
  const dx = VK.door.x - 10;
  R(dx - 3, 180, 26, 34, OUT); R(dx - 2, 181, 24, 33, '#6a4a30');
  for (const ddx of [dx, dx + 10]) {
    R(ddx, 183, 10, 31, '#3e5a44'); R(ddx, 183, 10, 1, '#5a7a60'); R(ddx + 9, 183, 1, 31, '#2a3e2e');
    R(ddx + 2, 186, 6, 10, '#35503a'); R(ddx + 2, 199, 6, 12, '#35503a'); R(ddx + 2, 186, 6, 1, '#4a6a50');
  }
  R(dx + 8, 198, 1, 3, '#d8b860'); R(dx + 11, 198, 1, 3, '#d8b860');
  R(dx + 26, 186, 6, 8, '#f4f0e6'); R(dx + 27, 188, 4, 1, '#9aa6b0'); R(dx + 27, 190, 3, 1, '#9aa6b0');   // табличка «Прийом»
  // дошка оголошень ліворуч від дверей
  R(dx - 24, 194, 14, 10, OUT); R(dx - 23, 195, 12, 8, '#b08a5a');
  R(dx - 22, 196, 4, 3, '#f4f0e6'); R(dx - 17, 196, 4, 4, '#fff0a0'); R(dx - 21, 200, 5, 2, '#f4f0e6');
  // флагшток (полотнище — у динаміці)
  R(x1 + 7, 118, 2, 96, '#9aa0a8'); R(x1 + 7, 118, 1, 96, '#c8ccd4'); R(x1 + 5, 212, 6, 3, '#5a5a62'); R(x1 + 6, 116, 4, 2, '#d8b860');
}
const VK_WINDOWS = [656, 678, 732, 754];
/** Ґанок Воєнкомату — сходинки на тротуар. */
function staticVKPorch() {
  const x = VK.door.x - 16;
  R(x - 1, 213, 34, 9, OUT); R(x, 214, 32, 4, '#c8c2b6'); R(x, 214, 32, 1, '#e0dace'); R(x + 2, 218, 28, 3, '#b4aea2');
  R(x + 2, 218, 28, 1, '#d2ccc0');
}

// ==========================================================================
//   МАЛЮВАННЯ: динамічні об'єкти
// ==========================================================================
let time = 0;
let lights = [];
const OUT = '#1d1626';

function skyColors() {
  const s = settings.season, w = weatherNow();
  let c0, c1;
  if (w === 'rain') [c0, c1] = ['#5f6e80', '#7a8898'];
  else if (w === 'snow') [c0, c1] = ['#9aa6b8', '#c2ccd8'];
  else if (s === 'autumn') [c0, c1] = ['#8fb4d8', '#e8cfa0'];
  else if (s === 'winter') [c0, c1] = ['#a8c4e0', '#dde8f2'];
  else [c0, c1] = ['#5fb4ec', '#bfe6ff'];
  c0 = mixHex(c0, '#d8705a', AMB.golden * 0.6); c1 = mixHex(c1, '#ffc07a', AMB.golden * 0.7);
  if (AMB.dawn > 0) { c0 = mixHex(c0, '#9a7ab8', AMB.dawn * 0.5); c1 = mixHex(c1, '#ffb0b8', AMB.dawn * 0.6); }   // v2.5: рожевий світанок
  c0 = mixHex(c0, '#0c1230', AMB.night * 0.92); c1 = mixHex(c1, '#26305a', AMB.night * 0.85);
  return [c0, c1];
}
function drawWindow(win, idx) {
  const { x, y, w, h } = win, box = win;
  R(x - 3, y - 3, w + 6, h + 6, '#5a3a22'); R(x - 2, y - 2, w + 4, h + 4, '#7a5034');
  const [c0, c1] = skyColors();
  R(x, y, w, h, c1); R(x, y, w, Math.floor(h * 0.45), c0);
  for (let i = 0; i < w; i += 2) R(x + i, y + Math.floor(h * 0.45), 1, 1, c0);
  const s = settings.season, wt = weatherNow(), nt = AMB.night;
  if (wt === 'clear') {
    if (nt > 0.5) { // зорі й місяць
      for (let i = 0; i < 9; i++) {
        const px = x + Math.floor(hash(i * 3.3 + x) * w), py = y + Math.floor(hash(i * 5.1 + x) * h * 0.6);
        if (hash(i + Math.floor(time * 1.5 + i)) > 0.25) Rc(px, py, 1, 1, '#fff6d0', box);
      }
      if (idx === 2) { circ(x + w - 12, y + 9, 4, '#f4f0d8'); circ(x + w - 10, y + 8, 3, c0); }
    } else if (idx === 2) { circ(x + w - 12, y + 8, 4, s === 'summer' ? '#ffe46a' : '#fff2b0'); circ(x + w - 12, y + 8, 2, '#fffbe0'); }
    const cc = mixHex('#ffffff', '#4a5078', nt);
    for (let i = 0; i < 2; i++) {
      const cx = x + ((time * 2.5 + hash(i + x) * 80 + i * 37) % (w + 30)) - 15, cy = y + 4 + i * 7;
      Rc(cx, cy, 12, 3, cc, box); Rc(cx + 3, cy - 2, 6, 2, cc, box);
    }
  } else {
    for (let i = 0; i < 3; i++) { const cx = x + ((time * 1.5 + i * 23) % (w + 30)) - 15; Rc(cx, y + 2 + i * 3, 18, 4, mixHex(wt === 'rain' ? '#56606e' : '#b0b8c6', '#20243a', nt * 0.8), box); }
  }
  // далекий пейзаж
  const gy = y + h - 7;
  const dim = c => mixHex(c, '#141a30', nt * 0.75);
  const ground = dim(s === 'winter' ? '#eef3f8' : s === 'autumn' ? '#b9903e' : '#6aa84f');
  const tree = dim(s === 'winter' ? '#8a96a6' : s === 'autumn' ? '#d9772b' : '#3f8a3a');
  const tree2 = dim(s === 'winter' ? '#f4f8ff' : s === 'autumn' ? '#e9a23b' : '#57a84a');
  for (let i = 0; i < 6; i++) { const tx = x + 2 + ((i * 11 + x) % w); Rc(tx - 1, gy - 6 - (i % 3), 6, 6 + (i % 3), tree, box); Rc(tx, gy - 7 - (i % 3), 4, 2, tree2, box); }
  Rc(x, gy, w, 7, ground, box); Rc(x, gy, w, 1, shade(ground, 0.2), box);
  if (nt > 0.5) for (let i = 0; i < 3; i++) Rc(x + 4 + Math.floor(hash(i + x * 0.1) * (w - 8)), gy - 2, 1, 1, '#ffd27a', box); // далекі вогники
  if (wt === 'rain') {
    for (let i = 0; i < 16; i++) {
      const px = x + ((hash(i * 3.1) * w + time * 30) % w), py = y + ((hash(i * 7.7) * h + time * 140) % h);
      Rc(px, py, 1, 3, '#c8d8f0', box);
      if (stormOn()) Rc((px + w / 2) % w + x, (py + h / 3) % h + y, 1, 3, '#b8c8e4', box);   // v2.4: злива
    }
  } else if (wt === 'snow' || s === 'winter') {
    for (let i = 0; i < (wt === 'snow' ? 14 : 5); i++) {
      const px = x + ((hash(i * 3.1) * w + Math.sin(time + i) * 3 + w) % w), py = y + ((hash(i * 7.7) * h + time * 12) % h);
      Rc(px, py, 1, 1, '#ffffff', box);
    }
  } else if (s === 'autumn') {
    for (let i = 0; i < 3; i++) {
      const px = x + ((hash(i * 5.3) * w + time * 10) % w), py = y + ((hash(i * 2.9) * h + time * 9) % h);
      Rc(px, py, 2, 1, '#e9a23b', box);
    }
  }
  // v2.7: глибина укосу (тінь зверху й ліворуч), діагональні відблиски скла
  Rc(x, y, w, 2, 'rgba(30,14,8,.32)', box); Rc(x, y + 2, 2, h - 2, 'rgba(30,14,8,.2)', box); Rc(x + w - 1, y, 1, h, 'rgba(255,240,210,.18)', box);
  for (let k = 0; k < 5; k++) { Rc(x + 6 + k, y + 10 - k, 1, 1, 'rgba(255,255,255,.3)', box); Rc(x + w - 14 + k, y + h - 6 - k, 1, 1, 'rgba(255,255,255,.18)', box); }
  // відблиск, рама, підвіконня, штори
  Rc(x + 4, y + 3, 1, 6, 'rgba(255,255,255,.45)', box); Rc(x + 6, y + 3, 1, 3, 'rgba(255,255,255,.35)', box);
  R(x + Math.floor(w / 2) - 1, y, 2, h, '#6b4426'); R(x, y + Math.floor(h / 2) - 1, w, 2, '#6b4426');
  R(x - 5, y + h + 2, w + 10, 3, '#7a5034'); R(x - 5, y + h + 2, w + 10, 1, '#9a6a44'); R(x - 5, y + h + 5, w + 10, 1, 'rgba(30,14,8,.35)');
  if (s === 'winter') { R(x, y + h - 2, w, 2, '#f4f8ff'); R(x, y, 3, 2, '#eaf2ff'); R(x + w - 3, y, 3, 2, '#eaf2ff'); }
  // v2.7: фіранки зі складками (4 тони), підхвати й ламбрекен
  for (const fx of [x - 5, x + w]) {
    R(fx, y - 3, 5, h + 5, '#a8402f'); R(fx, y - 3, 1, h + 5, '#e07a68'); R(fx + 1, y - 3, 1, h + 5, '#c85a48'); R(fx + 3, y - 3, 1, h + 5, '#8a3024');
    R(fx, y + Math.floor(h * 0.6), 5, 2, '#e0b050'); R(fx, y + Math.floor(h * 0.6), 5, 1, '#f8d878');
  }
  R(x - 6, y - 5, w + 12, 2, '#4a2c18');
  R(x - 5, y - 3, w + 10, 3, '#b84a3a'); R(x - 5, y - 3, w + 10, 1, '#e07a68');
  for (let k = 0; k < w + 10; k += 4) R(x - 5 + k, y, 2, 1, '#8a3024');
  if (nt < 0.6 && wt === 'clear') lights.push({ x: x + w / 2, y: y + h + 8, r: 30, c: '#fff0c0', a: 0.18 * (1 - nt) });
  // v2.5: теплий помаранчевий захід / рожевий світанок і холодне місячне світло на підлозі під вікном
  if (wt === 'clear' && AMB.golden > 0.15) lights.push({ x: x + w / 2 + 10, y: y + h + 18, r: 42, c: AMB.dawn > 0.3 ? '#ffb8b0' : '#ffaa60', a: 0.3 * AMB.golden, glow: 0.12 * AMB.golden });
  if (wt === 'clear' && nt > 0.55) lights.push({ x: x + w / 2, y: y + h + 12, r: 34, c: '#8aa8ff', a: 0.2 * nt, glow: 0.07 * nt });
  else if (nt > 0.55) lights.push({ x: x + w / 2, y: y + h / 2, r: 22, c: '#6a7aa8', a: 0.1 * nt });
}
function drawClock(cx = 177, cy = 20) {
  circ(cx + 1, cy + 1, 8, 'rgba(0,0,0,.25)');
  circ(cx, cy, 8, '#4a2c18'); circ(cx, cy, 7, '#f6efe0');
  for (let i = 0; i < 12; i += 3) { const a = i / 12 * Math.PI * 2; R(cx + Math.sin(a) * 6, cy - Math.cos(a) * 6, 1, 1, '#7a5034'); }
  const d = new Date(), hA = ((d.getHours() % 12) + d.getMinutes() / 60) / 12 * Math.PI * 2, mA = d.getMinutes() / 60 * Math.PI * 2, sA = d.getSeconds() / 60 * Math.PI * 2;
  pxLine(cx, cy, cx + Math.sin(hA) * 3.5, cy - Math.cos(hA) * 3.5, '#2a1a10');
  pxLine(cx, cy, cx + Math.sin(mA) * 5.5, cy - Math.cos(mA) * 5.5, '#2a1a10');
  pxLine(cx, cy, cx + Math.sin(sA) * 5.5, cy - Math.cos(sA) * 5.5, '#c0392b');
}
function drawGarland() {
  const cols = ['#ff5a5a', '#ffd84a', '#5ad1ff', '#7aff7a'];
  const xs = Math.max(VX0, Math.min(VX0, 0)), xe = BLD_R;
  for (let x = Math.floor(xs / 2) * 2; x < xe; x += 2) R(x, 6 + Math.round(Math.sin(x / 10) * 1.5), 1, 1, '#2a4a2a');
  for (let x = Math.floor(xs / 10) * 10 + 4, i = 0; x < xe; x += 10, i++) {
    const ci = ((x / 10 | 0) % 4 + 4) % 4, on = (Math.floor(time * 2) + ci) % 3 !== 0;
    R(x, 7 + Math.round(Math.sin(x / 10) * 1.5), 2, 2, on ? cols[ci] : shade(cols[ci], -0.6));
    if (on) lights.push({ x: x + 1, y: 8, r: 8, c: cols[ci], a: 0.35, glow: 0.25 });
  }
}
function steam(x, y, n, k = 1) {
  for (let i = 0; i < n; i++) {
    const ph = (time * 0.7 + i / n + hash(x) * 0.3) % 1;
    const px = x + i * 2 - n + Math.round(Math.sin(time * 2.6 + i * 1.7 + ph * 4) * 1.2), py = y - ph * 9;
    R(px, py, 1, 1, `rgba(255,255,255,${0.55 * (1 - ph) * k})`);
    if (ph > 0.4) R(px + 1, py, 1, 1, `rgba(255,255,255,${0.3 * (1 - ph) * k})`);
  }
}

function drawDesk(d) {
  const { x, y, w } = d, o = d.owner, on = o && o.atDesk && !o.hidden && !o.busy;
  const cx = x + w / 2;
  shadowE(cx, y + 22, w / 2 + 3, 3, 0.26);
  shadowE(cx, y + 33, 8, 2, 0.22);
  // сидіння крісла (спинка — окремо, поверх робота)
  R(cx - 7, y + 26, 14, 6, OUT); R(cx - 6, y + 27, 12, 4, '#3a4060'); R(cx - 6, y + 27, 12, 1, '#566090');
  // ніжки
  R(x + 2, y + 12, 3, 10, '#5a3a20'); R(x + w - 5, y + 12, 3, 10, '#5a3a20');
  // кабель і подовжувач на підлозі
  R(x + w - 20, y + 19, 1, 3, '#202028'); R(x + w - 20, y + 21, 7, 1, '#202028');
  R(x + w - 14, y + 20, 7, 2, '#e8e8e8'); R(x + w - 9, y + 20, 1, 1, Math.floor(time * 1.5) % 2 ? '#ff5040' : '#802020');
  // стільниця з текстурою дерева і фасад
  R(x - 1, y - 1, w + 2, 21, OUT);
  R(x, y, w, 10, '#c08a52'); R(x, y, w, 1, '#d8a46a'); R(x, y + 9, w, 1, '#9a6a3a');
  for (let k = 0; k < 5; k++) R(x + 3 + hash(x + k) * (w - 14), y + 2 + (k % 4) * 2, 4 + hash(k + y) * 8, 1, '#b07a46');
  R(x, y + 10, w, 9, '#8a5a30'); R(x, y + 10, w, 1, '#6a4220');
  R(x + w - 16, y + 12, 12, 5, '#7a4c26'); R(x + w - 16, y + 12, 12, 1, '#9a6a3a'); R(x + w - 11, y + 14, 2, 1, '#e0c080');
  // папери
  R(x + 10, y + 2, 9, 6, '#f4f0e6'); R(x + 11, y + 3, 6, 1, '#9aa6b0'); R(x + 11, y + 5, 5, 1, '#9aa6b0'); R(x + 12, y + 1, 7, 1, '#e4e0d6');
  // настільна лампа
  const lampLit = AMB.night > 0.4 || (weatherNow() === 'rain' && on) || (!!o && !o.hidden && blackoutK() > 0.3);   // v2.4: у темряві — настільні лампи
  R(x + 2, y + 6, 6, 2, '#2a5a4a'); pxLine(x + 4, y + 6, x + 6, y - 3, '#2a5a4a'); pxLine(x + 6, y - 3, x + 9, y - 5, '#2a5a4a');
  R(x + 7, y - 7, 6, 3, '#3a8a6a'); R(x + 7, y - 7, 6, 1, '#5aaa8a'); R(x + 8, y - 4, 4, 1, lampLit ? '#fff0a0' : '#2a5a4a');
  if (lampLit) lights.push({ x: x + 10, y: y + 2, r: 22, c: '#ffd890', a: 0.6, glow: 0.3 }, { x: x + 10, y: y + 6, r: 40, c: '#ffc878', a: 0.2, soft: true });
  // чашка з парою
  const mug = o ? o.color : '#d0d0d0';
  R(x + w - 9, y + 1, 4, 5, mug); R(x + w - 5, y + 2, 1, 2, mug); R(x + w - 9, y + 1, 4, 1, shade(mug, 0.3)); R(x + w - 8, y + 1, 2, 1, '#5a3010');
  if (on) steam(x + w - 7, y, 2, 0.9);
  // монітор
  const mx = x + w / 2 - 9, my = y - 10;
  R(mx + 7, my + 12, 4, 3, '#2e2e36'); R(mx + 4, my + 14, 10, 2, '#24242a');
  R(mx - 1, my - 1, 20, 15, '#121216'); R(mx, my, 18, 13, '#2a2a32');
  R(mx + 15, my + 11, 2, 1, o ? o.neon : '#ff6a8a'); R(mx + 1, my + 11, 2, 1, '#ffe86a'); // наліпки
  R(mx - 3, my - 2, 4, 4, '#ffe86a'); R(mx - 3, my + 1, 4, 1, '#e0c040'); R(mx - 2, my - 1, 2, 1, '#9a8a3a'); // стікер-нагадування
  if (on) {
    const flick = hash(Math.floor(time * 12) + o.seed) > 0.94;
    R(mx + 1, my + 1, 16, 10, flick ? '#1d3226' : '#0e1a16');
    const scroll = Math.floor(time * 3 + o.seed);
    const pal = [o.neon, '#e8e8e8', '#7fd0ff', '#ffd27f', '#ff8fb8'];
    for (let r = 0; r < 5; r++) {
      const n = scroll + r, indent = Math.floor(hash(n * 1.7) * 3) * 2, len = 3 + Math.floor(hash(n * 3.3) * 10);
      R(mx + 2 + indent, my + 2 + r * 2, Math.min(len, 14 - indent), 1, pal[Math.floor(hash(n * 5.1) * pal.length)]);
    }
    if (Math.floor(time * 3) % 2) R(mx + 2 + Math.floor(hash(scroll + 4) * 10), my + 10, 2, 1, '#ffffff');
    // миготливе блакитно-зелене світло монітора на обличчя робота
    const fl = 0.75 + 0.25 * Math.sin(time * 9 + o.seed) + (hash(Math.floor(time * 14) + o.seed) > 0.85 ? 0.25 : 0);
    const fc = hash(Math.floor(time * 3) + o.seed) > 0.5 ? '#5affd0' : '#6ac8ff';
    lights.push({ x: mx + 9, y: my + 14, r: 24, c: fc, a: 0.62 * fl, glow: 0.5 * fl });
    lights.push({ x: mx + 9, y: my + 8, r: 46, c: fc, a: (0.12 + 0.22 * AMB.night) * fl, soft: true });   // v2.5: широкий ореол екрана
  } else {
    R(mx + 1, my + 1, 16, 10, '#1b2232'); R(mx + 3, my + 2, 1, 3, '#2c3650'); R(mx + 4, my + 2, 1, 1, '#2c3650');
    R(mx + 16, my + 11, 1, 1, o ? '#ffb040' : '#404048');
    if (AMB.night > 0.4) lights.push({ x: mx + 9, y: my + 6, r: 12, c: '#3a5a9a', a: 0.14 * AMB.night });   // v2.5: екран у сплячому режимі
  }
  // клавіатура (з об'ємом) і мишка
  R(x + w / 2 - 8, y + 4, 16, 5, '#2a2a30'); R(x + w / 2 - 7, y + 4, 14, 3, '#d8d8dc'); R(x + w / 2 - 7, y + 7, 14, 1, '#9a9aa2');
  for (let k = 0; k < 7; k++) R(x + w / 2 - 6 + k * 2, y + 5, 1, 1, '#a8a8b0');
  if (on && Math.floor(time * 9 + o.seed) % 2) R(x + w / 2 - 5 + Math.floor(hash(Math.floor(time * 9)) * 10), y + 5, 1, 1, o.neon);
  R(x + w / 2 + 10, y + 5, 3, 3, '#d8d8dc'); R(x + w / 2 + 10, y + 7, 3, 1, '#9a9aa2'); R(x + w / 2 + 11, y + 4, 1, 1, '#2a2a30');
}
function drawChairBack(d) {
  const cx = d.x + d.w / 2, y = d.y + 30;
  R(cx - 8, y - 1, 16, 8, OUT); R(cx - 7, y, 14, 6, '#4a5070'); R(cx - 7, y, 14, 1, '#6a74a0'); R(cx - 7, y + 5, 14, 1, '#3a4060');
  R(cx - 1, y + 7, 2, 2, OUT); R(cx - 5, y + 9, 10, 1, OUT);
  R(cx - 6, y + 10, 2, 1, '#2a2a30'); R(cx + 4, y + 10, 2, 1, '#2a2a30');
}
function drawPlant(p) {
  const { x, y, v } = p;
  shadowE(x + 6, y, 8, 2, 0.26);
  R(x - 1, y - 10, 14, 3, '#c8764a'); R(x, y - 8, 12, 8, '#b0603a'); R(x, y - 8, 2, 8, '#c87a50'); R(x + 10, y - 8, 2, 8, '#8a4a2a'); R(x, y - 1, 12, 1, '#7a3a20');
  R(x, y - 10, 12, 1, '#e0946a'); R(x + 1, y - 9, 10, 1, '#4a2c18');
  const g1 = '#3f8a3a', g2 = '#5fb04a', g3 = '#2c6a2c';
  const sway = Math.round(Math.sin(time * 1.3 + x) * 0.6);
  if (v === 0) { // монстера (v2.7: об'ємне листя — тінь, основа, світло, відблиск, прожилки)
    circ(x + 6 + sway, y - 17, 6, g3); circ(x + 3 + sway, y - 18, 4, g1); circ(x + 9 + sway, y - 16, 4, g2); R(x + 6, y - 12, 1, 3, g3);
    circ(x + 2 + sway, y - 19, 2, g2); circ(x + 8 + sway, y - 17, 2, '#7cc860');
    R(x + 3 + sway, y - 20, 1, 3, '#7cd060'); R(x + 9 + sway, y - 18, 1, 2, '#7cd060'); R(x + 5 + sway, y - 16, 1, 1, g3);
    R(x + 4 + sway, y - 17, 3, 1, g3); R(x + 8 + sway, y - 15, 2, 1, g3); R(x + 2 + sway, y - 21, 1, 1, '#b8f080');
  } else if (v === 1) { // фікус
    R(x + 5, y - 20, 2, 11, '#6b4426'); R(x + 5, y - 20, 1, 11, '#8a5a34');
    circ(x + 6 + sway, y - 22, 5, g1); circ(x + 3 + sway, y - 18, 3, g2); circ(x + 9 + sway, y - 19, 3, g3); R(x + 5 + sway, y - 25, 2, 1, '#7cd060');
    circ(x + 5 + sway, y - 23, 2, g2); R(x + 4 + sway, y - 25, 1, 1, '#b8f080'); R(x + 10 + sway, y - 18, 1, 1, '#1e4a1e'); R(x + 2 + sway, y - 17, 1, 1, '#1e4a1e');
  } else { // сансевієрія
    for (let i = 0; i < 5; i++) { const lx = x + 2 + i * 2, hgt = 8 + ((i * 7) % 6); R(lx + (i === 2 ? sway : 0), y - 10 - hgt, 2, hgt, i % 2 ? g2 : g1); R(lx, y - 10 - hgt, 1, 1, '#c8d860'); }
  }
}
function drawCounter() {
  R(371, 73, 66, 2, 'rgba(24,12,30,.28)');
  R(371, 43, 66, 30, OUT);
  R(372, 44, 64, 10, '#e2dccf'); R(372, 44, 64, 1, '#f6f2ea'); for (let i = 0; i < 8; i++) R(376 + i * 8, 47 + (i % 3), 3, 1, '#cfc8ba');
  R(372, 54, 64, 18, '#9a6a40'); R(372, 54, 64, 1, '#7a4c28');
  for (const x of [393, 414]) R(x, 56, 1, 15, '#6e4426');
  for (const x of [382, 403, 424]) R(x, 60, 3, 1, '#e0c080');
  // мийка
  R(410, 46, 16, 6, '#aab8c0'); R(411, 47, 14, 4, '#7a8890'); R(417, 40, 2, 7, '#c0c8d0'); R(415, 40, 4, 1, '#c0c8d0');
  if (hash(Math.floor(time * 0.5)) > 0.7) { const ph = (time * 3) % 1; R(416, 42 + ph * 6, 1, 1, '#8ccaf4'); }
  // кавомашина з миготливими індикаторами
  R(375, 29, 18, 20, OUT); R(376, 30, 16, 18, '#3a3a44'); R(376, 30, 16, 2, '#55555f'); R(391, 30, 1, 18, '#24242a');
  R(378, 34, 10, 3, '#22222a'); R(379, 35, 3, 1, '#6aff9a');
  const brew = Math.floor(time * 0.25) % 3 === 0;
  R(389, 33, 1, 1, Math.floor(time * 2) % 2 ? '#ff4040' : '#802020');
  R(389, 35, 1, 1, brew ? (Math.floor(time * 6) % 2 ? '#6aff6a' : '#206a20') : '#6aff6a');
  R(380, 38, 6, 2, '#22222a');
  if (brew) { const ph = (time * 4) % 1; R(382, 40 + ph * 2, 1, 1, '#6a3a1a'); }
  R(381, 42, 5, 4, '#ffffff'); R(381, 42, 5, 1, '#6a3a1a'); R(386, 43, 1, 2, '#ffffff');
  lights.push({ x: 389, y: 34, r: 6, c: '#ff4040', a: 0.25 });
  if (AMB.night > 0.2) lights.push({ x: 381, y: 35, r: 12, c: '#6aff9a', a: 0.22 * AMB.night, glow: 0.18 * AMB.night });   // v2.5: дисплей кавомашини
  steam(383, 41, 3, 1);
  if (officeEv.aroma > 0) { // v2.4: свіжа кава — густа ароматна пара над кавомашиною
    const k = Math.min(1, officeEv.aroma / 2);
    steam(381, 30, 4, k); steam(386, 27, 3, 0.8 * k); steam(384, 33, 2, 0.6 * k);
    lights.push({ x: 384, y: 38, r: 12, c: '#ffcf90', a: 0.25 * k, glow: 0.15 * k });
  }
  // мікрохвильовка
  R(393, 33, 16, 12, OUT); R(394, 34, 14, 10, '#e8e8ec'); R(394, 34, 14, 1, '#ffffff');
  R(395, 36, 8, 6, '#2a2a34'); R(396, 37, 3, 2, '#4a4a58');
  const mOn = Math.floor(time / 9) % 3 === 1;
  if (mOn) { R(395, 36, 8, 6, '#ffd080'); R(397 + Math.floor(time * 3) % 3, 38, 3, 2, '#e0a050'); lights.push({ x: 399, y: 39, r: 10, c: '#ffc060', a: 0.3, glow: 0.2 }); }
  R(404, 36, 3, 1, Math.floor(time * 2) % 2 || mOn ? '#5aff9a' : '#1a4a2a'); R(404, 38, 3, 1, '#9a9aa2'); R(404, 40, 3, 1, '#9a9aa2');
  // тостер
  R(427, 38, 10, 8, OUT); R(428, 39, 8, 7, '#c0c8d0'); R(428, 39, 8, 1, '#e8eef2'); R(430, 39, 4, 1, '#2a2a30');
  const toast = Math.floor(time / 6) % 4 === 0;
  if (toast) { R(430, 37 - Math.min(2, (time % 6) * 4), 4, 2, '#d8a050'); } R(436, 42, 1, 2, '#2a2a30');
}
function drawFridge() {
  shadowE(457, 81, 15, 2, 0.3);
  R(443, 29, 28, 52, OUT); R(444, 30, 26, 50, '#e8eef2'); R(444, 30, 26, 1, '#ffffff'); R(468, 30, 2, 50, '#c8d2da');
  R(444, 46, 26, 1, '#9aa4aa'); R(465, 35, 2, 8, '#9aa4aa'); R(465, 50, 2, 14, '#9aa4aa');
  R(449, 52, 3, 3, '#ff6a6a'); R(454, 58, 3, 3, '#ffd84a'); R(448, 60, 4, 5, '#ffffff'); R(449, 61, 2, 1, '#888'); R(456, 52, 5, 4, '#9ee0ff'); R(457, 53, 3, 1, '#3a6ab0');
  R(444, 78, 26, 2, '#9aa4aa');
}
function drawCooler() {
  shadowE(463, 140, 9, 2, 0.28);
  R(455, 107, 16, 33, OUT);
  R(456, 124, 14, 15, '#dfe6ea'); R(456, 124, 14, 1, '#ffffff'); R(456, 137, 14, 2, '#aab4ba');
  R(458, 127, 3, 2, '#3b6fd8'); R(465, 127, 3, 2, '#d83b3b');
  R(458, 108, 10, 16, '#8ccaf4'); R(458, 113, 10, 11, '#5aa8e8'); R(459, 108, 2, 15, '#c8e8ff'); R(461, 106, 4, 2, '#3b6fd8');
  const by = 122 - ((time * 6) % 9); R(463, by, 1, 1, '#e8f6ff'); R(465, by + 4 > 122 ? 120 : by + 4, 1, 1, '#e8f6ff');
}
function drawTable(host = true) {
  shadowE(412, 151, 23, 3, 0.26);
  R(391, 127, 42, 18, OUT); R(392, 128, 40, 13, '#c49a6c'); R(392, 128, 40, 1, '#dcb488'); R(392, 141, 40, 3, '#9a7048');
  R(395, 144, 3, 7, '#6a4426'); R(426, 144, 3, 7, '#6a4426');
  R(403, 131, 16, 7, '#d8d8d8'); R(404, 131, 14, 6, '#f6f6f6');
  if (donut.bites < 3) {
    R(406, 131, 10, 5, '#b8783a'); R(407, 131, 8, 3, '#ff8fc8'); R(407, 131, 8, 1, '#ffc0e0'); R(410, 132, 2, 2, '#f6f6f6');
    R(408, 132, 1, 1, '#ffffff'); R(413, 133, 1, 1, '#5ad1ff'); R(409, 134, 1, 1, '#ffe14a');
    if (donut.bites >= 1) R(414, 131, 2, 3, '#f6f6f6');
    if (donut.bites >= 2) R(406, 131, 3, 3, '#f6f6f6');
  } else { R(408, 133, 1, 1, '#b8783a'); R(412, 134, 1, 1, '#ff8fc8'); }
  R(423, 130, 5, 6, '#ffffff'); R(428, 131, 1, 3, '#ffffff'); R(423, 130, 5, 1, '#6a3a1a');
  steam(425, 129, 2, 0.8);
  if (officeEv.box && host) drawPizzaBox(393, 130, officeEv.pizza);
}
function drawCouch() {
  shadowE(412, 205, 36, 3, 0.3);
  R(377, 177, 70, 28, OUT);
  R(380, 178, 64, 11, '#5a7fb0'); R(380, 178, 64, 1, '#7aa0d0');
  for (let x = 384; x < 440; x += 8) R(x, 182, 1, 1, '#4a6a98');
  R(382, 188, 60, 9, '#6a90c4'); R(411, 188, 1, 9, '#4a6a98'); R(382, 188, 60, 1, '#8ab0e0');
  R(378, 182, 6, 21, '#4a6a98'); R(440, 182, 6, 21, '#4a6a98'); R(378, 182, 6, 1, '#7aa0d0'); R(440, 182, 6, 1, '#7aa0d0');
  R(382, 197, 58, 6, '#4a6a98');
  R(386, 181, 9, 7, '#f0c060'); R(386, 181, 9, 1, '#ffe090'); R(388, 183, 5, 3, '#e0a040');
  R(428, 182, 8, 6, '#e06a6a'); R(428, 182, 8, 1, '#ff9a9a'); // друга подушка
}
function drawRack() { // серверна стійка в офісі
  const { x, y } = RACK, h = 42;
  rackBody(x, y, h, null);
  for (let u = 0; u < Math.floor((h - 4) / 5); u++) {
    const uy = y - h + 3 + u * 5;
    for (let k = 0; k < 3; k++) {
      const s = u * 7 + k * 13, on = hash(Math.floor(time * (3 + k * 2) + s)) > 0.35;
      const c = k === 2 ? (hash(Math.floor(time * 0.7) + s) > 0.85 ? '#ff3a3a' : '#3aff6a') : '#3aff6a';
      R(x + 2 + k * 2, uy + 1, 1, 1, on ? c : '#1a3a22');
      if (on && k === 2 && c === '#ff3a3a') lights.push({ x: x + 6, y: uy + 1, r: 6, c: '#ff3a3a', a: 0.4, glow: 0.3 });
    }
  }
  lights.push({ x: x + 6, y: y - 20, r: 16, c: '#3aff6a', a: 0.28, glow: 0.18 + 0.12 * AMB.night });
  if (AMB.night > 0.3) lights.push({ x: x + 6, y: y - 8, r: 34, c: '#2ad07a', a: 0.16 * AMB.night, soft: true });   // v2.5: зелене сяйво стійки
  R(x + 15, y - 30, 1, 30, '#202028'); R(x + 15, y - 1, 4, 1, '#202028'); // кабелі
}
function drawWingLeds() {
  for (const l of WING_LEDS) {
    if (l.x < VX0 - 4 || l.x > VX1) continue;
    const on = hash(Math.floor(time * 4 + l.s)) > 0.35, red = hash(Math.floor(time * 0.6) + l.s) > 0.9;
    R(l.x, l.y, 1, 1, on ? (red ? '#ff3a3a' : '#3aff6a') : '#1a3a22');
  }
}
function drawArcade() {
  const { x, y } = ARCADE, top = y - 36;
  shadowE(x + 9, y, 11, 2, 0.3);
  R(x - 1, top - 1, 20, 37, OUT);
  R(x, top, 18, 36, '#5a2a8a'); R(x, top, 18, 1, '#8a5aba'); R(x + 16, top, 2, 36, '#3a1a5a');
  R(x + 1, top + 1, 15, 5, '#ff4a8a'); R(x + 3, top + 2, 11, 3, '#ffd84a'); // маркіза
  R(x + 2, top + 8, 13, 11, '#0a0a14');
  // міні-гра на екрані
  const bx = x + 3 + Math.floor(Math.abs(((time * 9) % 20) - 10)), byy = top + 9 + Math.floor(Math.abs(((time * 7) % 16) - 8));
  R(x + 3, top + 10, 2, 1, '#5aff9a'); R(x + 8, top + 10, 2, 1, '#5aff9a'); R(x + 12, top + 10, 2, 1, '#5aff9a');
  R(Math.min(bx, x + 13), Math.min(byy, top + 17), 1, 1, '#ffffff');
  R(x + 5 + Math.floor(Math.sin(time * 2) * 3), top + 17, 4, 1, '#6ac8ff');
  R(x + 1, top + 20, 15, 4, '#4a1a7a'); R(x + 4, top + 21, 1, 2, '#2a2a30'); R(x + 3, top + 20, 3, 1, '#ff3a3a');
  R(x + 9, top + 21, 2, 2, '#ffd84a'); R(x + 12, top + 21, 2, 2, '#5ad1ff');
  R(x + 2, top + 26, 13, 8, '#4a2a7a'); R(x + 6, top + 28, 5, 3, '#2a1a40'); R(x + 7, top + 29, 3, 1, '#ffd84a');
  lights.push({ x: x + 9, y: top + 14, r: 22, c: hash(Math.floor(time * 4)) > 0.5 ? '#ff6ab0' : '#6ac8ff', a: 0.45, glow: 0.35 });
}
function drawGuitar() {
  const { x, y } = GUITAR;
  shadowE(x + 3, y, 6, 2, 0.26);
  R(x - 1, y - 2, 9, 2, '#2a2a30'); R(x + 3, y - 10, 1, 9, '#2a2a30'); // стійка
  // корпус «вісімка»
  circ(x + 3, y - 6, 4, OUT); circ(x + 3, y - 12, 3, OUT);
  circ(x + 3, y - 6, 3, '#d9772b'); circ(x + 3, y - 12, 2, '#d9772b'); R(x + 1, y - 7, 2, 1, '#f0a050');
  R(x + 2, y - 7, 2, 2, '#3a1a0a'); R(x + 1, y - 4, 4, 1, '#6a3a1a');
  R(x + 2, y - 27, 2, 14, '#6a3a1a'); R(x + 2, y - 27, 1, 14, '#8a5a2a'); R(x + 1, y - 30, 4, 3, '#3a1a0a');
  R(x, y - 30, 1, 1, '#d0d0d0'); R(x + 5, y - 29, 1, 1, '#d0d0d0');
}

// --------------------------------------------------------------------------
//   v2.5: МЕБЛІ З ПЛАНУВАННЯ — трансформація «рідного» спрайта на місце об'єкта
// --------------------------------------------------------------------------
// nat — де спрайт малюється «рідною» функцією (слід у старих координатах); без nat — функція малює на місці об'єкта.
// sy — зсув y-сортування від верху сліду; layer — static (статичний шар) / wall (стіна, динаміка) / floor.
const deskArt = fn => ({ sy: 22, draw: it => {
  const d = DESKS.find(o => o.id === it.id);   // привид у редакторі — на новому місці, з тим самим власником
  fn(d && d.x === it.x && d.y === it.y + 2 ? d : { x: it.x, y: it.y + 2, w: LAY.TYPES[it.type].w, owner: d ? d.owner : null });
} });
// still (v2.6) — нерухомий спрайт без анімації й світла: малюється один раз у кешований offscreen-canvas (drawCached)
const ART = {
  desk: deskArt(d => drawDesk(d)),
  desk_dual: deskArt(d => drawDeskDual(d)),
  desk_neon: deskArt(d => drawDeskNeon(d)),
  chair: { sy: 7, still: true, draw: it => drawOfficeChair(it.x, it.y) },
  chair_ergo: { sy: 7, still: true, draw: it => drawErgoChair(it.x, it.y) },
  chair_gamer: { sy: 7, still: true, draw: it => drawGamerChair(it.x, it.y) },
  laptop_stand: { sy: 9, draw: it => drawLaptopStand(it.x, it.y) },
  couch: { nat: [380, 184], sy: -2, still: true, draw: () => drawCouch() },
  sofa_corner: { sy: -2, still: true, draw: it => drawSofaCorner(it.x, it.y) },
  pouf: { sy: 4, still: true, draw: it => drawPouf(it.x, it.y) },
  counter: { nat: [372, 40], sy: 34, draw: () => drawCounter() },
  coffee: { sy: 11, draw: it => drawCoffeeStand(it.x, it.y) },
  coffee_bar: { sy: 14, draw: it => drawCoffeeBar(it.x, it.y, it) },
  fridge: { nat: [444, 40], sy: 40, still: true, draw: () => drawFridge() },
  minifridge: { sy: 10, draw: it => drawMiniFridge(it.x, it.y, it) },
  cooler: { nat: [456, 120], sy: 19, draw: () => drawCooler() },
  table: { nat: [392, 128], sy: 23, draw: it => drawTable(it.id === PIZZA_TABLE) },
  credenza: { nat: [302, 58], sy: 12, still: true, draw: () => drawCredenza() },
  bookshelf: { sy: 10, still: true, draw: it => { const keep = seedV; seedV = 7000 + (nameHash(it.id) % 997); bookshelfTall(it.x, it.y + 10); seedV = keep; } },
  rack: { nat: [8, 118], sy: 14, draw: () => drawRack() },
  plant: { sy: 8, draw: it => drawPlant({ x: it.x, y: it.y + 8, v: it.v || 0 }) },
  monstera: { sy: 10, still: true, draw: it => drawMonsteraBig(it.x, it.y) },
  ficus: { sy: 8, still: true, draw: it => drawFicus(it.x, it.y) },
  succulents: { sy: 8, still: true, draw: it => drawSucculents(it.x, it.y) },
  lamp: { sy: 5, draw: it => drawFloorLamp(it.x, it.y) },
  fireplace: { sy: 14, draw: it => drawFireplace(it.x, it.y) },
  aquarium: { sy: 10, draw: it => drawAquarium(it.x, it.y) },
  aquarium_big: { sy: 12, draw: it => drawAquariumBig(it.x, it.y) },
  arcade: { nat: [452, 162], sy: 14, draw: () => drawArcade() },
  guitar: { nat: [354, 196], sy: 8, still: true, draw: () => drawGuitar() },
  cat_tree: { sy: 10, still: true, draw: it => drawCatTree(it.x, it.y) },
  rug_runner: { layer: 'static', sub: 'flat', draw: it => rugRunner(it.x, it.y, 268, 24) },
  rug_lounge: { layer: 'static', sub: 'flat', draw: it => rugLounge(it.x, it.y, 88, 36) },
  rug_round: { layer: 'static', sub: 'flat', draw: it => rugRound(it.x, it.y) },
  rug_big: { layer: 'static', sub: 'flat', draw: it => rugBig(it.x, it.y) },
  cat_bed: { layer: 'static', sub: 'flat', draw: it => drawCatBed(it.x, it.y) },
  cat_bowl: { layer: 'static', sub: 'flat', draw: it => drawCatBowl(it.x, it.y) },
  window: { layer: 'wall', draw: it => {} },   // вікна малює drawWindow (небо, погода) — див. render()
  clock: { layer: 'wall', draw: it => drawClock(it.x + 8, it.y + 8) },
  clock_cuckoo: { layer: 'wall', draw: it => drawCuckooClock(it.x, it.y) },
  neon_code: { layer: 'wall', draw: it => drawNeonSign(it.x, it.y, 'code') },
  neon_ai: { layer: 'wall', draw: it => drawNeonSign(it.x, it.y, 'ai') },
  garland_wall: { layer: 'wall', draw: it => drawWallGarland(it.x, it.y) },
  kanban: { layer: 'static', sub: 'wall', nat: [82, 8], draw: () => drawKanban() },
  painting: { layer: 'static', sub: 'wall', draw: it => drawPainting(it.x, it.y, it.v || 0) },
  wall_landscape: { layer: 'static', sub: 'wall', draw: it => drawLandscape(it.x, it.y) },
  poster: { layer: 'static', sub: 'wall', draw: it => drawPoster(it.x, it.y, it.v || 0) },
  poster_night: { layer: 'static', sub: 'wall', draw: it => drawNightPoster(it.x, it.y) },
  wall_shelf: { layer: 'static', sub: 'wall', draw: it => drawWallShelf(it.x, it.y) },
  // v2.7: ліва кімната + 15 нових предметів
  cabinet: { sy: 8, still: true, draw: it => filingCabinet(it.x, it.y + 8) },
  archive_shelf: { sy: 8, still: true, draw: it => drawArchiveShelf(it.x, it.y) },
  armchair: { sy: 8, still: true, draw: it => drawArmchair(it.x, it.y) },
  lamp_vintage: { sy: 6, draw: it => drawVintageLamp(it.x, it.y) },
  mailbox: { sy: 6, draw: it => drawMailbox(it.x, it.y) },
  hamster: { sy: 10, draw: it => drawHamster(it.x, it.y) },
  vinyl: { sy: 10, draw: it => drawVinyl(it.x, it.y, it) },
  printer3d: { sy: 10, draw: it => drawPrinter3D(it.x, it.y, it) },
  retro_pc: { sy: 10, draw: it => drawRetroPC(it.x, it.y) },
  beanbag: { sy: 6, still: true, draw: it => drawBeanbag(it.x, it.y) },
  trophy_shelf: { sy: 10, still: true, draw: it => drawTrophyShelf(it.x, it.y) },
  pizza_boxes: { sy: 10, still: true, draw: it => drawPizzaBoxes(it.x, it.y) },
  espresso: { sy: 12, draw: it => drawEspresso(it.x, it.y, it) },
  rug_cat: { layer: 'static', sub: 'flat', draw: it => rugCat(it.x, it.y) },
  taskboard: { layer: 'wall', draw: it => drawTaskboard(it.x, it.y) },
  window_pano: { layer: 'wall', draw: it => drawPanoWindow(it.x, it.y) },
  string_lights: { layer: 'wall', draw: it => drawStringLights(it.x, it.y) },
  hanging_plant: { layer: 'static', sub: 'wall', draw: it => drawHangingPlant(it.x, it.y) },
};
/** Афінна матриця «рідні координати → світ» для об'єкта (зсув, дзеркало, поворот на 90° навколо центру сліду). */
function itemXf(it) {
  const art = ART[it.type], r = LAY.itemRect(it), w0 = LAY.variantW(it.type, it.v), h0 = LAY.TYPES[it.type].h;
  const nx = art.nat ? art.nat[0] : it.x, ny = art.nat ? art.nat[1] : it.y;
  let a = 1, b = 0, c = 0, d = 1;
  if (it.rot === 2) a = -1;
  else if (it.rot === 1) { a = 0; b = 1; c = -1; d = 0; }
  else if (it.rot === 3) { a = 0; b = -1; c = 1; d = 0; }
  const cnx = nx + w0 / 2, cny = ny + h0 / 2, cwx = r.x + r.w / 2, cwy = r.y + r.h / 2;
  return [a, b, c, d, cwx - (a * cnx + c * cny), cwy - (b * cnx + d * cny)];
}
/** Малює об'єкт у контексті c із його трансформацією; джерела світла, додані спрайтом, теж переносяться. */
function drawItem(c, it) {
  const m = itemXf(it);
  if (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0) { withCtx(c, () => ART[it.type].draw(it)); return; }
  const L0 = lights.length;
  c.save(); c.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  try { withCtx(c, () => ART[it.type].draw(it)); } finally { c.restore(); }
  for (let i = L0; i < lights.length; i++) {
    const l = lights[i], x = l.x, y = l.y;
    l.x = m[0] * x + m[2] * y + m[4]; l.y = m[1] * x + m[3] * y + m[5];
  }
}
/** Статичний шар: килими (sub=flat) або настінний декор (sub=wall); «піднятий» у редакторі об'єкт пропускається. */
function drawStaticItems(c, sub) {
  for (const it of layout.items) {
    const art = ART[it.type];
    if (art.layer === 'static' && art.sub === sub && it.id !== editHiddenId()) drawItem(c, it);
  }
}
/** y-сортовані елементи сцени для меблів підлоги. */
function layoutSceneItems(out) {
  const hid = editHiddenId();
  for (const it of layout.items) {
    const art = ART[it.type];
    if (art.layer || it.id === hid) continue;
    const r = LAY.itemRect(it);
    out.push({ y: r.y + art.sy, f: art.still ? () => drawCached(it) : () => drawItem(ctx, it) });
    if (LAY.isDesk(it)) {
      const d = DESKS.find(o => o.id === it.id);
      if (d) out.push({ y: d.y + 36, f: () => withDeskXf(it, () => drawChairBack(d)) });
    }
  }
}
// v2.6: кеш спрайтів нерухомих меблів (art.still): малюються піксель за пікселем лише раз — після зміни
// планування, сезону чи розміру вікна (buildStatic() очищає кеш), далі кожен кадр — один drawImage.
const spriteCache = new Map();
function drawCached(it) {
  const key = `${it.type},${it.x},${it.y},${it.rot || 0},${it.v || 0}`;
  let s = spriteCache.get(it.id);
  if (!s || s.key !== key) {
    const t = LAY.TYPES[it.type], r = LAY.itemRect(it), top = t.top || 0, m = 14;
    const cv = document.createElement('canvas');
    cv.width = r.w + m * 2; cv.height = r.h + top + m * 2;
    const c2 = cv.getContext('2d'), bx = r.x - m, by = r.y - top - m;
    c2.translate(-bx, -by);
    const L0 = lights.length;
    drawItem(c2, it);
    lights.length = L0;
    s = { key, cv, bx, by };
    spriteCache.set(it.id, s);
  }
  ctx.drawImage(s.cv, s.bx, s.by);
  return s;
}
function withDeskXf(it, fn) {
  if (it.rot !== 2) { fn(); return; }
  const m = itemXf(it);
  ctx.save(); ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  try { fn(); } finally { ctx.restore(); }
}

function drawOfficeChair(x, y) { // окреме офісне крісло на коліщатах
  const cx = x + 7;
  shadowE(cx, y + 7, 7, 2, 0.24);
  R(cx - 6, y - 12, 12, 10, OUT); R(cx - 5, y - 11, 10, 8, '#4a5070'); R(cx - 5, y - 11, 10, 1, '#6a74a0'); R(cx - 5, y - 4, 10, 1, '#3a4060');
  R(cx - 7, y - 3, 14, 6, OUT); R(cx - 6, y - 2, 12, 4, '#3a4060'); R(cx - 6, y - 2, 12, 1, '#566090');
  R(cx - 1, y + 3, 2, 2, '#2a2a30'); R(cx - 6, y + 5, 12, 1, '#2a2a30');
  R(cx - 6, y + 6, 2, 1, '#151518'); R(cx + 4, y + 6, 2, 1, '#151518'); R(cx - 1, y + 6, 2, 1, '#151518');
}
function drawCoffeeStand(x, y) { // тумба з кавомашиною
  shadowE(x + 10, y + 12, 12, 2, 0.28);
  R(x - 1, y - 5, 22, 17, OUT); R(x, y - 4, 20, 15, '#9a6a40'); R(x, y - 4, 20, 2, '#c08a52'); R(x, y - 2, 20, 1, '#6e4426');
  R(x + 9, y, 1, 10, '#6e4426'); R(x + 4, y + 5, 3, 1, '#e0c080'); R(x + 13, y + 5, 3, 1, '#e0c080');
  const mx = x + 2, my = y - 21;
  R(mx - 1, my - 1, 18, 18, OUT); R(mx, my, 16, 16, '#3a3a44'); R(mx, my, 16, 2, '#55555f'); R(mx + 15, my, 1, 16, '#24242a');
  R(mx + 2, my + 4, 10, 3, '#22222a'); R(mx + 3, my + 5, 3, 1, '#6aff9a');
  R(mx + 13, my + 4, 1, 1, Math.floor(time * 2) % 2 ? '#ff4040' : '#802020');
  R(mx + 4, my + 8, 6, 2, '#22222a');
  R(mx + 5, my + 11, 5, 4, '#ffffff'); R(mx + 5, my + 11, 5, 1, '#6a3a1a'); R(mx + 10, my + 12, 1, 2, '#ffffff');
  steam(mx + 7, my + 10, 3, 1);
  lights.push({ x: mx + 13, y: my + 4, r: 6, c: '#ff4040', a: 0.25 });
  if (AMB.night > 0.2) lights.push({ x: mx + 6, y: my + 5, r: 10, c: '#6aff9a', a: 0.22 * AMB.night, glow: 0.18 * AMB.night });
  if (officeEv.aroma > 0) {
    const k = Math.min(1, officeEv.aroma / 2);
    steam(mx + 6, my, 4, k); steam(mx + 10, my - 3, 3, 0.8 * k);
    lights.push({ x: mx + 8, y: my + 8, r: 12, c: '#ffcf90', a: 0.25 * k, glow: 0.15 * k });
  }
}
function drawFloorLamp(x, y) { // торшер: вмикається ввечері, вночі та в дощ
  const cx = x + 4, b = y + 5, lit = AMB.night > 0.25 || weatherNow() === 'rain';
  shadowE(cx, b, 5, 1, 0.28);
  R(cx - 3, b - 2, 7, 2, '#3a2a20'); R(cx - 3, b - 2, 7, 1, '#5a4030');
  R(cx, b - 30, 1, 28, '#3a3a40'); R(cx + 1, b - 30, 1, 28, '#5a5a62');
  R(cx - 5, b - 38, 11, 9, OUT); R(cx - 4, b - 37, 9, 7, lit ? '#ffe6a0' : '#e8d8b0');
  R(cx - 4, b - 37, 9, 1, lit ? '#fff4c8' : '#f4e8c8'); R(cx - 3, b - 31, 7, 1, lit ? '#ffc860' : '#c8b890');
  for (let i = 0; i < 3; i++) R(cx - 3 + i * 3, b - 35, 1, 3, lit ? '#f8d888' : '#dccca4');
  if (lit) lights.push({ x: cx, y: b - 32, r: 30, c: '#ffcf80', a: 0.6, glow: 0.45 }, { x: cx, y: b - 4, r: 24, c: '#ffd8a0', a: 0.35 });
}
function drawAquarium(x, y) { // акваріум на тумбі з рибками й бульбашками
  shadowE(x + 15, y + 10, 16, 2, 0.28);
  R(x - 1, y - 3, 32, 14, OUT); R(x, y - 2, 30, 12, '#7a4a26'); R(x, y - 2, 30, 2, '#9a6a3a');
  R(x + 14, y, 1, 10, '#5a3418'); R(x + 6, y + 4, 3, 1, '#e0c080'); R(x + 21, y + 4, 3, 1, '#e0c080');
  R(x, y - 25, 30, 23, OUT); R(x + 1, y - 23, 28, 20, '#6ac0e8'); R(x + 1, y - 19, 28, 16, '#3a98d0');
  R(x + 1, y - 23, 28, 1, '#b8e8ff'); R(x + 1, y - 20, 28, 1, '#8ad4f4');
  R(x + 1, y - 6, 28, 3, '#e8d098'); R(x + 1, y - 6, 28, 1, '#f4e0b0');
  for (const [px, h] of [[4, 8], [7, 11], [22, 9], [25, 6]]) {
    const sw = Math.round(Math.sin(time * 1.6 + px) * 0.8);
    R(x + px + sw, y - 6 - h, 1, h, '#3f9a4a'); R(x + px + 1, y - 3 - h, 1, h - 3, '#5fb04a');
  }
  R(x + 12, y - 9, 6, 3, '#8a8a92'); R(x + 13, y - 10, 3, 1, '#a8a8b0');
  for (let i = 0; i < 3; i++) {
    const ph = time * (0.35 + i * 0.12) + i * 2.1, c = ['#ff8a3a', '#ffd84a', '#ff5a8a'][i];
    const fx = x + 4 + Math.round((Math.sin(ph) * 0.5 + 0.5) * 20), fy = y - 19 + i * 4 + Math.round(Math.sin(ph * 2.3));
    const toR = Math.cos(ph) > 0;
    R(fx, fy, 3, 2, c); R(toR ? fx - 1 : fx + 3, fy, 1, 2, shade(c, -0.25)); R(toR ? fx + 2 : fx, fy, 1, 1, '#1a1a22');
  }
  for (let i = 0; i < 3; i++) { const ph = (time * 0.6 + i / 3) % 1; R(x + 18 + (i % 2), y - 7 - ph * 14, 1, 1, 'rgba(230,248,255,.85)'); }
  R(x + 2, y - 22, 1, 5, 'rgba(255,255,255,.5)');
  R(x - 1, y - 26, 32, 2, '#2a2a34'); R(x + 4, y - 26, 22, 1, '#4a4a58');
  lights.push({ x: x + 15, y: y - 12, r: 26, c: '#5ac8ff', a: 0.35, glow: 0.3 });
}
function drawPainting(x, y, v) { // картина в дерев'яній рамі
  R(x, y, 22, 16, '#4a2c18'); R(x + 1, y + 1, 20, 14, '#c89a52'); R(x + 1, y + 1, 20, 1, '#e8c070');
  const ix = x + 3, iy = y + 3, iw = 16, ih = 10;
  if (v === 0) { // пейзаж
    R(ix, iy, iw, ih, '#8fcbe8'); R(ix, iy + 6, iw, 4, '#6aa84f'); R(ix + 3, iy + 5, 7, 2, '#57a84a'); R(ix + 9, iy + 4, 7, 3, '#4a9a3a');
    R(ix + 12, iy + 1, 2, 2, '#ffe46a'); R(ix + 2, iy + 2, 4, 1, '#ffffff');
  } else if (v === 1) { // захід сонця над морем
    R(ix, iy, iw, 4, '#e8805a'); R(ix, iy + 4, iw, 2, '#f4b060'); R(ix, iy + 6, iw, 4, '#3a5a9a');
    R(ix + 7, iy + 3, 3, 3, '#ffe080'); R(ix + 3, iy + 7, 10, 1, '#f4b060'); R(ix + 5, iy + 8, 6, 1, '#e8805a');
  } else { // портрет офісного кота
    R(ix, iy, iw, ih, '#e8dcc0'); R(ix + 5, iy + 3, 7, 6, '#e08a3a'); R(ix + 5, iy + 2, 2, 2, '#e08a3a'); R(ix + 10, iy + 2, 2, 2, '#e08a3a');
    R(ix + 6, iy + 5, 1, 1, '#2a1a10'); R(ix + 10, iy + 5, 1, 1, '#2a1a10'); R(ix + 8, iy + 7, 1, 1, '#ff8a9a');
  }
  R(x + 1, y + 16, 20, 1, 'rgba(30,14,8,.3)');
}
function drawPoster(x, y, v) { // постер на кнопці
  R(x, y, 14, 20, OUT); R(x + 1, y + 1, 12, 18, ['#2a2238', '#f4e8d0', '#7a3a2a'][v]); R(x + 6, y, 2, 1, '#c0c0c8');
  if (v === 0) { // неонове «AI»
    const o = '#ff9147';
    R(x + 3, y + 6, 1, 6, o); R(x + 6, y + 6, 1, 6, o); R(x + 4, y + 5, 2, 1, o); R(x + 4, y + 8, 2, 1, o);
    R(x + 8, y + 5, 3, 1, '#a07bff'); R(x + 9, y + 6, 1, 5, '#a07bff'); R(x + 8, y + 11, 3, 1, '#a07bff');
    R(x + 3, y + 14, 8, 1, '#5ad1ff'); R(x + 4, y + 16, 6, 1, '#7a6a9a');
  } else if (v === 1) { // ракета
    R(x + 6, y + 4, 2, 9, '#d8d8e0'); R(x + 6, y + 3, 2, 1, '#e05a5a'); R(x + 6, y + 7, 2, 2, '#5ad1ff');
    R(x + 5, y + 10, 1, 3, '#e05a5a'); R(x + 8, y + 10, 1, 3, '#e05a5a'); R(x + 6, y + 13, 2, 2, '#ffd84a'); R(x + 6, y + 15, 2, 1, '#ff8a3a');
    R(x + 3, y + 4, 1, 1, '#e0b03a'); R(x + 10, y + 8, 1, 1, '#e0b03a'); R(x + 3, y + 12, 1, 1, '#e0b03a');
  } else { // чашка кави
    R(x + 4, y + 8, 6, 6, '#f4f0e6'); R(x + 10, y + 9, 2, 3, '#f4f0e6'); R(x + 4, y + 8, 6, 1, '#6a3a1a');
    R(x + 5, y + 4, 1, 3, '#f4e8d0'); R(x + 8, y + 3, 1, 3, '#f4e8d0'); R(x + 3, y + 15, 8, 1, '#f0c060');
  }
}

// ==========================================================================
//   v2.6: STARDEW INTERIOR MEGA-PACK — спрайти нових меблів (контур OUT, тепла палітра, м'які тіні)
// ==========================================================================
/** Піксельний еліпс (заливка рядками). */
function ell(cx, cy, rx, ry, c) {
  for (let dy = -ry; dy <= ry; dy++) {
    const w = Math.round(rx * Math.sqrt(Math.max(0, 1 - (dy / (ry + 0.5)) ** 2)));
    if (w > 0) R(cx - w, cy + dy, w * 2, 1, c);
  }
}
const RGB_CYCLE = ['#ff4a6a', '#ff9a3a', '#ffe04a', '#5aff8a', '#4ad8ff', '#6a7aff', '#c05aff'];
/** Монітор нових столів: код або графіки на екрані, сяйво на обличчя; сплячий екран без агента. */
function drawScreen(mx, my, mw, o, on, k) {
  R(mx + mw / 2 - 2, my + 12, 4, 3, '#2e2e36'); R(mx + mw / 2 - 5, my + 14, 10, 2, '#24242a');
  R(mx - 1, my - 1, mw + 2, 15, '#121216'); R(mx, my, mw, 13, '#2a2a32'); R(mx, my, mw, 1, '#3a3a46');
  if (on) {
    R(mx + 1, my + 1, mw - 2, 10, '#0e1a16');
    if (k === 1) {   // другий монітор — живі графіки навантаження
      for (let i = 0; i < mw - 4; i += 2) {
        const hgt = 2 + Math.floor(hash(Math.floor(time * 2) + i * 0.7 + o.seed) * 7);
        R(mx + 2 + i, my + 10 - hgt, 1, hgt, i % 4 ? '#5affd0' : o.neon);
      }
      R(mx + 2, my + 2, mw - 4, 1, '#2a4a3a');
    } else {
      const scroll = Math.floor(time * 3 + o.seed + k * 7), pal = [o.neon, '#e8e8e8', '#7fd0ff', '#ffd27f', '#ff8fb8'];
      for (let r = 0; r < 5; r++) {
        const n = scroll + r, ind = Math.floor(hash(n * 1.7) * 3) * 2, len = 3 + Math.floor(hash(n * 3.3) * (mw - 8));
        R(mx + 2 + ind, my + 2 + r * 2, Math.min(len, mw - 4 - ind), 1, pal[Math.floor(hash(n * 5.1) * pal.length)]);
      }
      if (Math.floor(time * 3) % 2) R(mx + 2 + Math.floor(hash(scroll + 4) * (mw - 6)), my + 10, 2, 1, '#ffffff');
    }
    const fl = 0.75 + 0.25 * Math.sin(time * 9 + o.seed + k);
    lights.push({ x: mx + mw / 2, y: my + 14, r: 22, c: k === 1 ? '#5affd0' : '#6ac8ff', a: 0.5 * fl, glow: 0.4 * fl });
    lights.push({ x: mx + mw / 2, y: my + 8, r: 40, c: '#6ac8ff', a: (0.1 + 0.2 * AMB.night) * fl, soft: true });
  } else {
    R(mx + 1, my + 1, mw - 2, 10, '#1b2232'); R(mx + 3, my + 2, 1, 3, '#2c3650'); R(mx + 4, my + 2, 1, 1, '#2c3650');
    R(mx + mw - 2, my + 11, 1, 1, o ? '#ffb040' : '#404048');
    if (AMB.night > 0.4) lights.push({ x: mx + mw / 2, y: my + 6, r: 12, c: '#3a5a9a', a: 0.12 * AMB.night });
  }
}
function deskChairSeat(cx, y, top = '#3a4060', hi = '#566090') {
  R(cx - 7, y + 26, 14, 6, OUT); R(cx - 6, y + 27, 12, 4, top); R(cx - 6, y + 27, 12, 1, hi);
}
function deskKeyboard(cx, y, o, on, rgb) {
  R(cx - 8, y + 4, 16, 5, '#2a2a30'); R(cx - 7, y + 4, 14, 3, rgb ? '#22222a' : '#d8d8dc'); R(cx - 7, y + 7, 14, 1, rgb ? '#16161c' : '#9a9aa2');
  for (let k = 0; k < 7; k++) R(cx - 6 + k * 2, y + 5, 1, 1, rgb ? RGB_CYCLE[(k + Math.floor(time * 4)) % 7] : '#a8a8b0');
  if (on && Math.floor(time * 9 + o.seed) % 2) R(cx - 5 + Math.floor(hash(Math.floor(time * 9)) * 10), y + 5, 1, 1, rgb ? '#ffffff' : o.neon);
  R(cx + 10, y + 5, 3, 3, rgb ? '#2a2a34' : '#d8d8dc'); R(cx + 10, y + 7, 3, 1, rgb ? RGB_CYCLE[Math.floor(time * 3) % 7] : '#9a9aa2');
}
/** Кутовий стіл: L-тумба з шухлядами ліворуч, два монітори (код + графіки), рослинка й чашка. */
function drawDeskDual(d) {
  const { x, y, w } = d, o = d.owner, on = !!(o && o.atDesk && !o.hidden && !o.busy), cx = x + w / 2;
  shadowE(cx, y + 22, w / 2 + 3, 3, 0.26); shadowE(x + 7, y + 23, 9, 2, 0.24); shadowE(cx, y + 33, 8, 2, 0.22);
  deskChairSeat(cx, y);
  R(x + w - 5, y + 12, 3, 10, '#6a4428');
  R(x - 1, y - 1, w + 2, 21, OUT); R(x - 1, y + 9, 16, 14, OUT);
  R(x, y, w, 10, '#d2a46a'); R(x, y, w, 1, '#ecc48c'); R(x + 14, y + 9, w - 14, 1, '#a8784a');
  for (let k = 0; k < 6; k++) R(x + 3 + hash(x + k) * (w - 14), y + 2 + (k % 4) * 2, 4 + hash(k + y) * 8, 1, '#c09058');
  R(x, y + 10, 14, 6, '#d2a46a'); R(x + 13, y + 10, 1, 6, '#a8784a');
  R(x + 14, y + 10, w - 14, 9, '#8a5a30'); R(x + 14, y + 10, w - 14, 1, '#6a4220');
  R(x, y + 16, 14, 7, '#8a5a30'); R(x, y + 16, 14, 1, '#6a4220'); R(x + 1, y + 19, 12, 1, '#6a4220');
  R(x + 5, y + 17, 4, 1, '#e0c080'); R(x + 5, y + 21, 4, 1, '#e0c080');
  // рослинка в горщику й чашка на L-тумбі
  R(x + 3, y + 8, 6, 5, '#b0603a'); R(x + 3, y + 8, 6, 1, '#d0805a'); circ(x + 6, y + 5, 3, '#3f8a3a'); R(x + 5, y + 2, 1, 2, '#7cd060');
  const mug = o ? o.color : '#d0d0d0';
  R(x + w - 8, y + 2, 4, 5, mug); R(x + w - 4, y + 3, 1, 2, mug); R(x + w - 8, y + 2, 4, 1, shade(mug, 0.3));
  if (on) steam(x + w - 6, y + 1, 2, 0.9);
  drawScreen(x + 13, y - 11, 18, o, on, 0); drawScreen(x + 34, y - 11, 18, o, on, 1);
  deskKeyboard(cx + 2, y, o, on, false);
}
/** Стіл розробника: темна стільниця, RGB-підсвітка знизу, ультраширокий монітор, LED позаду. */
function drawDeskNeon(d) {
  const { x, y, w } = d, o = d.owner, on = !!(o && o.atDesk && !o.hidden && !o.busy), cx = x + w / 2;
  const ci = Math.floor(time * 2.4) % RGB_CYCLE.length, glow = RGB_CYCLE[ci];
  shadowE(cx, y + 22, w / 2 + 3, 3, 0.3); shadowE(cx, y + 33, 8, 2, 0.22);
  deskChairSeat(cx, y, '#2a2a34', '#e04a5a');
  R(x + 3, y + 12, 2, 10, '#3a3a46'); R(x + w - 5, y + 12, 2, 10, '#3a3a46'); R(x + 3, y + 21, 2, 1, '#9aa0a8'); R(x + w - 5, y + 21, 2, 1, '#9aa0a8');
  R(x - 1, y - 1, w + 2, 21, OUT);
  R(x, y, w, 10, '#3a2c40'); R(x, y, w, 1, '#5a4868'); R(x, y + 9, w, 1, '#241a2a');
  R(x + 4, y + 2, 12, 6, '#2a2030'); R(x + 4, y + 2, 12, 1, '#4a3a58');   // килимок для миші
  R(x, y + 10, w, 9, '#22182a'); R(x, y + 10, w, 1, '#120c16');
  for (let i = 0; i < w; i += 2) R(x + i, y + 17, 2, 1, RGB_CYCLE[(Math.floor(i / 6) + ci) % RGB_CYCLE.length]);   // RGB-стрічка
  // LED-підсвітка на стіні за монітором
  R(cx - 17, y - 13, 34, 1, shade(glow, -0.2));
  drawScreen(cx - 15, y - 11, 30, o, on, 0);
  R(cx - 15, y - 12, 30, 1, glow);
  deskKeyboard(cx, y, o, on, true);
  // фігурка-робот і банка енергетика
  R(x + w - 9, y + 1, 5, 6, '#c8ccd4'); R(x + w - 8, y + 2, 3, 2, '#5affd0'); R(x + w - 9, y + 7, 5, 1, '#8a8e96');
  R(x + 2, y + 1, 3, 5, '#5aff8a'); R(x + 2, y + 1, 3, 1, '#d8ffe0'); R(x + 2, y + 3, 3, 1, '#1a3a22');
  lights.push({ x: cx, y: y + 22, r: 34, c: glow, a: 0.42, glow: 0.32 }, { x: cx, y: y - 12, r: 26, c: glow, a: 0.3, glow: 0.25 });
}
function drawErgoChair(x, y) { // ергономічне крісло: сітчаста спинка, підголівник, поперек, хрестовина
  const cx = x + 7;
  shadowE(cx, y + 7, 7, 2, 0.24);
  R(cx - 4, y - 18, 8, 5, OUT); R(cx - 3, y - 17, 6, 3, '#3a3a44'); R(cx - 3, y - 17, 6, 1, '#5a5a66'); R(cx - 1, y - 14, 2, 2, '#2a2a30');
  R(cx - 6, y - 13, 12, 11, OUT); R(cx - 5, y - 12, 10, 9, '#2c2e36');
  for (let i = 0; i < 9; i += 2) for (let j = (i % 4) ? 1 : 0; j < 10; j += 2) R(cx - 5 + j, y - 12 + i, 1, 1, '#4a4e5c');
  R(cx - 5, y - 6, 10, 2, '#4a8ab0'); R(cx - 5, y - 6, 10, 1, '#6aaad0');   // поперекова підтримка
  R(cx - 8, y - 6, 2, 5, OUT); R(cx + 6, y - 6, 2, 5, OUT); R(cx - 8, y - 6, 2, 1, '#5a5a66'); R(cx + 6, y - 6, 2, 1, '#5a5a66');
  R(cx - 7, y - 3, 14, 6, OUT); R(cx - 6, y - 2, 12, 4, '#3a3a44'); R(cx - 6, y - 2, 12, 1, '#5a5a66');
  R(cx - 1, y + 3, 2, 2, '#9aa0a8'); R(cx - 6, y + 5, 12, 1, '#9aa0a8'); R(cx - 6, y + 5, 12, 1, '#7a8088');
  R(cx - 7, y + 6, 2, 1, '#151518'); R(cx + 5, y + 6, 2, 1, '#151518'); R(cx - 1, y + 6, 2, 1, '#151518');
}
function drawGamerChair(x, y) { // геймерське «гоночне» крісло: червоно-чорне з білими смугами й «крилами»
  const cx = x + 7, K = '#22222a', Rd = '#d83a4a', RdL = '#f06a78';
  shadowE(cx, y + 7, 7, 2, 0.26);
  R(cx - 6, y - 21, 12, 19, OUT); R(cx - 5, y - 20, 10, 17, K);
  R(cx - 5, y - 20, 10, 1, '#3a3a46'); R(cx - 2, y - 20, 4, 17, Rd); R(cx - 2, y - 20, 1, 17, RdL);
  R(cx - 7, y - 13, 2, 8, OUT); R(cx + 5, y - 13, 2, 8, OUT); R(cx - 7, y - 12, 2, 6, Rd); R(cx + 5, y - 12, 2, 6, Rd);   // «крила»
  R(cx - 4, y - 18, 8, 3, '#f4f0ea'); R(cx - 4, y - 18, 8, 1, '#ffffff'); R(cx - 1, y - 17, 2, 1, Rd);   // подушка-підголівник
  R(cx - 3, y - 9, 6, 2, '#f4f0ea');                    // поперекова подушка
  R(cx - 7, y - 3, 14, 6, OUT); R(cx - 6, y - 2, 12, 4, K); R(cx - 2, y - 2, 4, 4, Rd); R(cx - 6, y - 2, 12, 1, '#3a3a46');
  R(cx - 1, y + 3, 2, 2, '#2a2a30'); R(cx - 6, y + 5, 12, 1, '#2a2a30');
  R(cx - 7, y + 6, 2, 1, Rd); R(cx + 5, y + 6, 2, 1, Rd); R(cx - 1, y + 6, 2, 1, '#151518');
}
function drawLaptopStand(x, y) { // приставна тумба з відкритим ноутбуком (екран — до людини)
  shadowE(x + 8, y + 10, 9, 2, 0.28);
  R(x - 1, y - 3, 18, 14, OUT); R(x, y - 2, 16, 3, '#c08a52'); R(x, y - 2, 16, 1, '#d8a46a');
  R(x, y + 1, 16, 9, '#8a5a30'); R(x, y + 1, 16, 1, '#6a4220'); R(x + 2, y + 3, 12, 4, '#7a4c26'); R(x + 6, y + 5, 4, 1, '#e0c080');
  R(x + 1, y + 10, 2, 1, '#5a3a20'); R(x + 13, y + 10, 2, 1, '#5a3a20');
  R(x + 1, y - 5, 14, 3, OUT); R(x + 2, y - 4, 12, 2, '#c8ccd4'); R(x + 2, y - 4, 12, 1, '#e8eaee');
  R(x + 2, y - 16, 12, 12, OUT); R(x + 3, y - 15, 10, 10, '#3a3a44');
  R(x + 4, y - 14, 8, 7, '#0e1a22');
  const scroll = Math.floor(time * 2.5 + x);
  for (let r = 0; r < 3; r++) R(x + 5, y - 13 + r * 2, 2 + Math.floor(hash(scroll + r) * 5), 1, ['#7fd0ff', '#ffd27f', '#5affd0'][(scroll + r) % 3]);
  R(x + 10, y - 7, 1, 1, '#ff8fb8');   // наліпка
  R(x + 13, y - 4, 2, 3, '#e8e2d4'); R(x + 13, y - 4, 2, 1, '#6a3a1a');   // чашечка
  lights.push({ x: x + 8, y: y - 9, r: 16, c: '#7fc8ff', a: 0.35, glow: 0.25 });
}
function drawFireplace(x, y) { // кам'яний камін: полиця зі свічками, живий вогонь, жарини, іскри (частинки — update)
  const cx = x + 20;
  shadowE(cx, y + 14, 23, 2, 0.3);
  // димохід у стіні — кам'яна кладка
  R(x + 5, y - 35, 30, 30, OUT); R(x + 6, y - 34, 28, 29, '#a89a8a');
  for (let row = 0; row < 6; row++) {
    for (let sx = (row % 2) * 4; sx < 28; sx += 8) {
      const c = ['#b8aa98', '#a29482', '#c2b4a2', '#9a8c7c'][(row + sx / 8) % 4 | 0];
      Rc(x + 6 + sx, y - 34 + row * 5, 7, 4, c, { x: x + 6, y: y - 34, w: 28, h: 29 });
      Rc(x + 6 + sx, y - 34 + row * 5, 7, 1, shade(c, 0.16), { x: x + 6, y: y - 34, w: 28, h: 29 });
    }
  }
  // дерев'яна полиця з декором
  R(x - 2, y - 8, 44, 5, OUT); R(x - 1, y - 7, 42, 3, '#9a6a3e'); R(x - 1, y - 7, 42, 1, '#c08a52'); R(x - 1, y - 5, 42, 1, '#6a4220');
  for (const [px, h] of [[x + 3, 5], [x + 6, 3]]) {   // свічки з мерехтливим полум'ям
    R(px, y - 7 - h, 2, h, '#f4ecd8'); const f = Math.floor(time * 7 + px) % 2;
    R(px, y - 9 - h, 1, 2, f ? '#ffd060' : '#ff9a30'); R(px + 1, y - 8 - h, 1, 1, '#ffe8a0');
    lights.push({ x: px, y: y - 9 - h, r: 9, c: '#ffc860', a: 0.45, glow: 0.4 });
  }
  R(x + 16, y - 14, 8, 7, '#e0c080'); R(x + 17, y - 13, 6, 5, '#8fc4e8'); R(x + 17, y - 10, 6, 2, '#5fa84a');   // фото
  R(x + 31, y - 12, 5, 5, '#b0603a'); circ(x + 33, y - 14, 3, '#3f8a3a'); R(x + 33, y - 17, 1, 2, '#7cd060');   // рослинка
  // портал каміна
  R(x - 1, y - 3, 42, 16, OUT); R(x, y - 3, 40, 15, '#b8aa98'); R(x, y - 3, 40, 1, '#d2c4b2');
  for (const [sx, sy, sw] of [[1, 0, 7], [32, 0, 7], [1, 5, 6], [33, 5, 6], [2, 9, 5], [33, 9, 5]]) { R(x + sx, y + sy - 2, sw, 3, '#a29482'); R(x + sx, y + sy - 2, sw, 1, '#c8bcaa'); }
  R(x + 8, y, 24, 12, '#2a1610'); R(x + 10, y - 1, 20, 1, '#2a1610'); R(x + 8, y, 24, 2, '#1a0e0a');
  // поліна
  R(x + 11, y + 9, 18, 3, '#6a3a1e'); R(x + 11, y + 9, 18, 1, '#8a5030'); R(x + 13, y + 7, 14, 2, '#7a4626'); R(x + 28, y + 9, 2, 2, '#c8925a');
  // v2.7: живий багатошаровий вогонь — темно-червоні «язики» позаду, помаранчевий шар, жовто-біле ядро, відірвані вогники
  for (let i = 0; i < 10; i++) {   // задній шар: вищі темні язики, що повільно «дихають»
    const fx = x + 10 + i * 2, hb = 5 + Math.floor((Math.sin(time * 5.3 + i * 0.9) * 0.5 + 0.5) * 4) - Math.abs(i - 4.5) * 0.5;
    if (hb > 1) R(fx, y + 9 - hb, 2, hb, '#a8281a');
  }
  for (let i = 0; i < 9; i++) {
    const fx = x + 11 + i * 2;
    const h = 3 + Math.floor((Math.sin(time * 9 + i * 1.7) * 0.5 + 0.5) * 5 + hash(Math.floor(time * 12) + i) * 2) - Math.abs(i - 4) * 0.4;
    if (h < 1) continue;
    R(fx, y + 9 - h, 2, h, '#e0501a'); R(fx, y + 9 - Math.ceil(h * 0.72), 2, Math.ceil(h * 0.72), '#ff8a22');
    R(fx, y + 9 - Math.ceil(h * 0.45), 2, Math.ceil(h * 0.45), '#ffc040'); R(fx, y + 9 - Math.ceil(h * 0.22), 2, Math.ceil(h * 0.22), '#fff2b0');
    if (hash(Math.floor(time * 10) + i * 3) > 0.82) R(fx + (i % 2), y + 7 - h - 1 - Math.floor((time * 20 + i) % 3), 1, 1, '#ffb030');
  }
  for (let i = 0; i < 6; i++) R(x + 12 + i * 3, y + 10, 1, 1, hash(Math.floor(time * 3) + i) > 0.5 ? '#ff6a1a' : '#ffd040');   // жарини в поліні
  R(x + 12, y + 11, 16, 1, Math.floor(time * 4) % 2 ? '#ff7a2a' : '#e0501a');
  // плита-поріг перед каміном
  R(x - 3, y + 12, 46, 3, '#8a7c6a'); R(x - 3, y + 12, 46, 1, '#a89a88');
  const fl = 0.8 + 0.2 * Math.sin(time * 11) + (hash(Math.floor(time * 14)) > 0.8 ? 0.15 : 0);
  lights.push({ x: cx, y: y + 6, r: 70, c: '#ff9a40', a: 0.55 * fl, glow: 0.45 * fl }, { x: cx, y: y + 22, r: 42, c: '#ffb060', a: 0.42 * fl });
}
function drawAquariumBig(x, y) { // великий акваріум: замок, водорості, 5 рибок, краб, бульбашки, лампа
  shadowE(x + 23, y + 12, 25, 2, 0.28);
  R(x - 1, y - 3, 48, 16, OUT); R(x, y - 2, 46, 14, '#6a3e22'); R(x, y - 2, 46, 2, '#8a5a34');
  R(x + 2, y + 1, 20, 9, '#5a3218'); R(x + 24, y + 1, 20, 9, '#5a3218'); R(x + 2, y + 1, 20, 1, '#7a4a2a'); R(x + 24, y + 1, 20, 1, '#7a4a2a');
  R(x + 20, y + 5, 1, 2, '#e0c080'); R(x + 25, y + 5, 1, 2, '#e0c080');
  const box = { x, y: y - 33, w: 46, h: 30 };
  R(x - 1, y - 34, 48, 32, OUT); R(x, y - 33, 46, 30, '#6ac8ee'); R(x, y - 28, 46, 25, '#3aa0d8'); R(x, y - 18, 46, 15, '#2a88c4');
  R(x, y - 33, 46, 1, '#c8f0ff');
  R(x, y - 7, 46, 4, '#e8d098'); R(x, y - 7, 46, 1, '#f4e0b0');
  for (const px of [3, 9, 17, 27, 38, 42]) R(x + px, y - 5, 2, 1, ['#c8a070', '#a8a8b0', '#e09a8a'][px % 3]);
  // замок
  R(x + 30, y - 16, 10, 9, '#9a9aa6'); R(x + 30, y - 18, 2, 2, '#9a9aa6'); R(x + 34, y - 18, 2, 2, '#9a9aa6'); R(x + 38, y - 18, 2, 2, '#9a9aa6');
  R(x + 33, y - 12, 4, 5, '#2a4a6a'); R(x + 30, y - 16, 10, 1, '#b8b8c4');
  for (const [px, h] of [[3, 12], [6, 16], [11, 10], [24, 13], [43, 9]]) {
    const sw = Math.round(Math.sin(time * 1.4 + px) * 1);
    R(x + px + sw, y - 7 - h, 1, h, '#3f9a4a'); R(x + px + 1, y - 7 - h + 3, 1, h - 3, '#5fb04a');
  }
  // краб
  const kx = x + 14 + Math.round(Math.sin(time * 0.5) * 6);
  R(kx, y - 9, 4, 2, '#e05a3a'); R(kx - 1, y - 10, 1, 1, '#e05a3a'); R(kx + 4, y - 10, 1, 1, '#e05a3a');
  // рибки
  const FISH = [['#ff8a3a', 3, 0.3], ['#ffd84a', 2, 0.42], ['#ff5a8a', 3, 0.26], ['#5ad1ff', 2, 0.5], ['#f4f4f4', 4, 0.2]];
  FISH.forEach(([c, len, sp], i) => {
    const ph = time * sp + i * 1.9, toR = Math.cos(ph) > 0;
    const fx = x + 3 + Math.round((Math.sin(ph) * 0.5 + 0.5) * (40 - len)), fy = y - 29 + i * 4 + Math.round(Math.sin(ph * 2.1 + i));
    Rc(fx, fy, len, 2, c, box); Rc(toR ? fx - 1 : fx + len, fy, 1, 2, shade(c, -0.3), box); Rc(toR ? fx + len - 1 : fx, fy, 1, 1, '#1a1a22', box);
    if (i === 4) Rc(fx + 1, fy - 1, len - 2, 1, '#ff8a3a', box);   // смугаста «скалярія»
  });
  for (let i = 0; i < 5; i++) { const ph = (time * 0.55 + i / 5) % 1; Rc(x + 36 + (i % 2), y - 8 - ph * 24, 1, 1, 'rgba(230,248,255,.85)', box); }
  R(x + 2, y - 31, 1, 7, 'rgba(255,255,255,.45)'); R(x + 4, y - 31, 1, 3, 'rgba(255,255,255,.35)');
  R(x - 1, y - 36, 48, 3, '#2a2a34'); R(x + 4, y - 36, 38, 1, '#4a4a58'); R(x + 10, y - 34, 26, 1, '#e8f8ff');
  lights.push({ x: x + 23, y: y - 16, r: 34, c: '#5ac8ff', a: 0.4, glow: 0.32 });
}
function drawMonsteraBig(x, y) { // монстера в теракотовому горщику з розрізаним листям
  const cx = x + 8, b = y + 10;
  shadowE(cx, b, 10, 2, 0.28);
  R(x, b - 12, 16, 12, OUT); R(x + 1, b - 11, 14, 10, '#c0663e'); R(x + 1, b - 11, 3, 10, '#d8845a'); R(x + 12, b - 11, 3, 10, '#9a4a2a');
  R(x - 1, b - 14, 18, 3, OUT); R(x, b - 13, 16, 2, '#d8845a'); R(x, b - 13, 16, 1, '#ecaa80'); R(x + 1, b - 11, 14, 1, '#4a2c18');
  R(x + 4, b - 7, 8, 1, '#a8522e');
  const leaf = (lx, ly, r, c, cut) => {
    circ(lx, ly, r + 1, OUT); circ(lx, ly, r, c); circ(lx - 1, ly - 1, Math.max(1, r - 2), shade(c, 0.18));
    for (let k = 0; k < cut; k++) R(lx - r + 1 + k * 3, ly + (k % 2 ? 1 : -1), 2, 1, '#2a5a2a');
    R(lx, ly - r + 1, 1, r * 2 - 2, shade(c, -0.25));
  };
  R(cx - 1, b - 20, 2, 7, '#3a7a3a'); R(cx + 3, b - 24, 1, 10, '#3a7a3a'); R(cx - 5, b - 22, 1, 8, '#3a7a3a');
  leaf(cx - 6, b - 22, 5, '#2f7a34', 3); leaf(cx + 6, b - 24, 6, '#3f8a3a', 3); leaf(cx, b - 30, 5, '#4a9a42', 2); leaf(cx - 1, b - 17, 4, '#3f8a3a', 2);
  R(cx + 6, b - 30, 1, 2, '#7cd060'); R(cx - 6, b - 27, 1, 1, '#7cd060');
}
function drawFicus(x, y) { // фікус-деревце в плетеному кошику
  const cx = x + 7, b = y + 8;
  shadowE(cx, b, 9, 2, 0.28);
  R(x, b - 11, 14, 11, OUT); R(x + 1, b - 10, 12, 9, '#c8a060');
  for (let i = 0; i < 9; i += 2) { R(x + 1, b - 10 + i, 12, 1, '#a88040'); for (let j = (i % 4 ? 0 : 2); j < 12; j += 4) R(x + 1 + j, b - 10 + i, 2, 1, '#e0bc7a'); }
  R(x, b - 11, 14, 1, '#e8c888');
  R(cx - 1, b - 24, 2, 13, '#6b4426'); R(cx - 1, b - 24, 1, 13, '#8a5a34'); pxLine(cx, b - 18, cx + 4, b - 22, '#6b4426');
  const cl = (px, py, r, c) => { circ(px, py, r + 1, OUT); circ(px, py, r, c); };
  cl(cx - 4, b - 25, 5, '#2c6a2c'); cl(cx + 4, b - 27, 5, '#3f8a3a'); cl(cx, b - 32, 5, '#3f8a3a'); cl(cx + 1, b - 23, 4, '#5fb04a');
  circ(cx - 1, b - 33, 2, '#6ac050'); circ(cx + 5, b - 28, 2, '#6ac050'); circ(cx - 5, b - 26, 2, '#4a9a42');
  for (const [px, py] of [[-6, -28], [3, -35], [7, -24], [-2, -21]]) R(cx + px, b + py, 1, 1, '#9ae070');
}
function drawSucculents(x, y) { // низька полиця з кактусами й сукулентами
  shadowE(x + 12, y + 8, 14, 2, 0.26);
  R(x - 1, y - 1, 26, 6, OUT); R(x, y, 24, 4, '#c08a52'); R(x, y, 24, 1, '#d8a46a'); R(x + 1, y + 4, 2, 4, '#7a4c26'); R(x + 21, y + 4, 2, 4, '#7a4c26');
  const pot = (px, c) => { R(px - 1, y - 7, 7, 7, OUT); R(px, y - 6, 5, 6, c); R(px, y - 6, 5, 1, shade(c, 0.25)); R(px + 4, y - 5, 1, 5, shade(c, -0.25)); };
  pot(x + 1, '#c0663e'); pot(x + 9, '#e8e0d0'); pot(x + 17, '#6a9ab8');
  // кактус із квіткою
  R(x + 2, y - 15, 3, 9, OUT); R(x + 3, y - 14, 1, 8, '#4a9a42'); R(x + 2, y - 14, 1, 7, '#3a7a3a'); R(x + 4, y - 14, 1, 7, '#5fb04a');
  R(x + 1, y - 11, 1, 2, '#4a9a42'); R(x + 5, y - 12, 1, 2, '#4a9a42'); R(x + 3, y - 16, 1, 1, '#ff6a8a'); R(x + 2, y - 15, 1, 1, '#ff9ab0');
  // ехеверія-розетка
  circ(x + 11, y - 9, 3, '#7ab898'); circ(x + 11, y - 9, 2, '#9ad0b0'); R(x + 11, y - 9, 1, 1, '#d8a0b0'); R(x + 8, y - 10, 1, 1, '#c890a0'); R(x + 14, y - 10, 1, 1, '#c890a0');
  // алое
  for (const [lx, h] of [[18, 6], [19, 8], [20, 5], [21, 7]]) R(x + lx, y - 6 - h, 1, h, lx % 2 ? '#5fa86a' : '#4a8a5a');
  R(x + 19, y - 14, 1, 1, '#b8e0a8');
}
function rugRound(x, y) { // круглий в'язаний килим: кільця кремового, рожевого й шавлієвого
  const cx = x + 20, cy = y + 16;
  ell(cx, cy, 20, 15, '#6a4a3a'); ell(cx, cy, 19, 14, '#f0e2c4'); ell(cx, cy, 16, 12, '#d89a8a');
  ell(cx, cy, 13, 9, '#f0e2c4'); ell(cx, cy, 10, 7, '#9ab48a'); ell(cx, cy, 7, 5, '#f4e8d0'); ell(cx, cy, 3, 2, '#d89a8a');
  for (let a = 0; a < 24; a++) {   // петельки в'язки
    const ang = a / 24 * Math.PI * 2;
    R(Math.round(cx + Math.cos(ang) * 17.5), Math.round(cy + Math.sin(ang) * 13), 1, 1, '#c8b494');
    R(Math.round(cx + Math.cos(ang + 0.13) * 11.5), Math.round(cy + Math.sin(ang + 0.13) * 8), 1, 1, '#e8d4b4');
  }
}
function rugBig(x, y) { // великий перський килим: облямівка, медальйон, кутові візерунки, китиці
  const w = 120, h = 48;
  R(x, y, w, h, '#4a1a1a'); R(x + 1, y + 1, w - 2, h - 2, '#7a2a2a'); R(x + 4, y + 4, w - 8, h - 8, '#d8a050');
  R(x + 5, y + 5, w - 10, h - 10, '#a8322a'); R(x + 8, y + 8, w - 16, h - 16, '#8a2622');
  for (let px = x + 8; px < x + w - 8; px += 6) { R(px, y + 6, 3, 1, '#f0c870'); R(px + 3, y + h - 7, 3, 1, '#f0c870'); }
  for (let py = y + 8; py < y + h - 8; py += 5) { R(x + 6, py, 1, 3, '#f0c870'); R(x + w - 7, py + 2, 1, 3, '#f0c870'); }
  const cx = x + w / 2, cy = y + h / 2;
  for (let d = 0; d <= 14; d++) { const hw = 14 - d; R(cx - hw * 2, cy - d, hw * 4, 1, d % 3 ? '#2a3a6a' : '#d8a050'); R(cx - hw * 2, cy + d, hw * 4, 1, d % 3 ? '#2a3a6a' : '#d8a050'); }
  ell(cx, cy, 8, 5, '#f0d090'); ell(cx, cy, 5, 3, '#a8322a'); R(cx - 1, cy - 1, 2, 2, '#f0d090');
  for (const [qx, qy] of [[x + 14, y + 13], [x + w - 18, y + 13], [x + 14, y + h - 17], [x + w - 18, y + h - 17]]) {
    R(qx, qy, 4, 4, '#2a3a6a'); R(qx + 1, qy + 1, 2, 2, '#f0d090');
  }
  for (let py = y + 1; py < y + h - 1; py += 2) { R(x - 3, py, 3, 1, '#efe0b8'); R(x + w, py, 3, 1, '#efe0b8'); }
}
function drawMiniFridge(x, y, it) { // міні-холодильник зі скляними дверцятами й напоями (відчиняється, коли беруть напій)
  const open = (itemAnim.get(it.id) || 0) > time;
  shadowE(x + 8, y + 10, 9, 2, 0.28);
  R(x - 1, y - 19, 18, 29, OUT); R(x, y - 18, 16, 27, '#e8eef2'); R(x, y - 18, 16, 1, '#ffffff'); R(x + 14, y - 18, 2, 27, '#c8d2da');
  R(x + 1, y - 17, 6, 2, '#e05a5a'); R(x + 8, y - 17, 3, 2, '#3a6ab0');   // логотип і магнітик
  const inner = (bx, by) => {
    R(bx, by, 11, 20, open ? '#e8f8ff' : '#2a3a4a');
    for (let row = 0; row < 3; row++) {
      R(bx, by + 6 + row * 6, 11, 1, open ? '#b8c8d0' : '#4a5a6a');
      for (let k = 0; k < 4; k++) { const c = ['#e05a5a', '#ffb03a', '#5ad17a', '#5aa8ff', '#e8e050'][(row * 2 + k) % 5]; R(bx + 1 + k * 3, by + 2 + row * 6, 2, 4, open ? c : shade(c, -0.35)); R(bx + 1 + k * 3, by + 2 + row * 6, 2, 1, open ? '#ffffff' : shade(c, -0.1)); }
    }
  };
  inner(x + 2, y - 14);
  if (open) { R(x + 16, y - 16, 5, 24, OUT); R(x + 16, y - 15, 4, 22, '#d8e2ea'); R(x + 17, y - 12, 1, 14, '#9aa4aa'); }
  else { R(x + 2, y - 14, 1, 20, 'rgba(255,255,255,.35)'); R(x + 13, y - 11, 1, 9, '#9aa4aa'); }
  R(x + 1, y + 9, 3, 1, '#5a5a62'); R(x + 12, y + 9, 3, 1, '#5a5a62');
  R(x + 13, y - 2, 1, 1, Math.floor(time * 1.5) % 2 ? '#5ad1ff' : '#2a6a8a');
  lights.push({ x: x + 7, y: y - 4, r: open ? 22 : 14, c: '#a8e0ff', a: open ? 0.55 : 0.22, glow: open ? 0.35 : 0.1 });
}
function drawCoffeeBar(x, y, it) { // кавобар: мармурова стільниця, хромована еспресо-машина, кавомолка, сиропи
  const brewing = (itemAnim.get(it.id) || 0) > time;
  shadowE(x + 20, y + 14, 22, 2, 0.28);
  R(x - 1, y - 5, 42, 19, OUT);
  R(x, y - 4, 40, 4, '#ece6da'); R(x, y - 4, 40, 1, '#fffaf0'); R(x + 6, y - 3, 7, 1, '#d8d0c2'); R(x + 24, y - 2, 9, 1, '#d8d0c2');
  R(x, y, 40, 13, '#7a4a28'); R(x, y, 40, 1, '#5a3418');
  for (let sx = 2; sx < 40; sx += 4) R(x + sx, y + 1, 1, 12, '#5e3a1e');
  R(x + 13, y + 3, 14, 7, '#2a2a2a'); R(x + 13, y + 3, 14, 1, '#4a4a4a');   // крейдяне меню
  R(x + 15, y + 5, 4, 1, '#f4f0e6'); R(x + 20, y + 5, 5, 1, '#f4f0e6'); R(x + 15, y + 7, 6, 1, '#f4d080'); R(x + 22, y + 7, 3, 1, '#f4f0e6');
  // еспресо-машина
  R(x + 2, y - 19, 18, 16, OUT); R(x + 3, y - 18, 16, 14, '#c8ccd4'); R(x + 3, y - 18, 16, 2, '#eef0f4'); R(x + 17, y - 18, 2, 14, '#9aa0a8');
  R(x + 3, y - 11, 16, 1, '#8a8e96'); circ(x + 11, y - 15, 2, '#f4f4f0'); R(x + 11, y - 15, 1, 1, '#c83a3a');
  R(x + 5, y - 10, 3, 3, '#3a3a42'); R(x + 13, y - 10, 3, 3, '#3a3a42'); R(x + 5, y - 7, 3, 3, '#f4ecd8'); R(x + 13, y - 7, 3, 3, '#f4ecd8');
  R(x + 4, y - 5, 14, 1, '#6a6e76');
  if (brewing) { const ph = (time * 4) % 1; R(x + 6, y - 7 + ph * 2, 1, 1, '#6a3a1a'); R(x + 14, y - 7 + ph * 2, 1, 1, '#6a3a1a'); }
  steam(x + 10, y - 19, brewing ? 4 : 2, brewing ? 1 : 0.6);
  // кавомолка
  R(x + 22, y - 18, 7, 15, OUT); R(x + 23, y - 17, 5, 6, '#d8e8f0'); R(x + 23, y - 14, 5, 3, '#6a3a1e'); R(x + 24, y - 13, 1, 1, '#8a5a34');
  R(x + 23, y - 11, 5, 7, '#2a2a30'); R(x + 23, y - 11, 5, 1, '#4a4a52');
  // сиропи й чашки
  for (const [bx, c] of [[31, '#c83a3a'], [34, '#e8a030'], [37, '#6a3a1e']]) { R(x + bx, y - 11, 2, 7, c); R(x + bx, y - 13, 1, 2, '#2a2a30'); R(x + bx, y - 10, 2, 1, shade(c, 0.3)); }
  R(x + 30, y - 4, 9, 1, '#f4ecd8');
  lights.push({ x: x + 11, y: y - 15, r: 8, c: '#ff6a5a', a: 0.3 }, { x: x + 20, y: y - 6, r: 26, c: '#ffcf90', a: brewing ? 0.45 : 0.25, glow: brewing ? 0.25 : 0.1 });
}
function drawPouf(x, y) { // м'який в'язаний пуф (гірчичний) зі стібками
  const cx = x + 7;
  shadowE(cx, y + 10, 8, 2, 0.28);
  ell(cx, y + 5, 8, 6, OUT); ell(cx, y + 5, 7, 5, '#c89a3a'); ell(cx, y + 3, 7, 3, '#e0b450'); ell(cx - 1, y + 2, 4, 1, '#f0cc70');
  for (let i = -5; i <= 5; i += 2) R(cx + i, y + 7, 1, 2, '#a87a2a');
  R(cx - 1, y + 3, 2, 1, '#a87a2a');
}
function drawSofaCorner(x, y) { // великий кутовий диван (шавлієвий) з подушками й пледом
  const C = '#6e9468', CD = '#557a52', CL = '#8eb486', CS = '#5e845a';
  shadowE(x + 40, y + 17, 42, 3, 0.3); shadowE(x + 72, y + 33, 10, 2, 0.28);
  R(x - 2, y - 10, 84, 28, OUT); R(x + 62, y + 16, 20, 18, OUT);
  R(x, y - 9, 80, 12, C); R(x, y - 9, 80, 1, CL);
  for (let px = x + 6; px < x + 76; px += 9) R(px, y - 4, 1, 1, CD);
  R(x + 2, y + 3, 76, 10, CL); R(x + 2, y + 3, 76, 1, '#a8cca0');
  for (const sx of [24, 44]) R(x + sx, y + 3, 1, 9, CD);
  R(x + 2, y + 12, 62, 4, CD); R(x + 2, y + 15, 62, 1, '#456a42');
  R(x + 64, y + 12, 14, 17, CL); R(x + 64, y + 12, 14, 1, '#a8cca0'); R(x + 64, y + 28, 14, 4, CD); R(x + 64, y + 31, 14, 1, '#456a42');
  R(x - 1, y - 3, 6, 19, CS); R(x - 1, y - 3, 6, 1, CL); R(x + 76, y - 3, 5, 35, CS); R(x + 76, y - 3, 5, 1, CL);
  // подушки й плед
  R(x + 6, y - 3, 10, 7, '#e0a060'); R(x + 6, y - 3, 10, 1, '#f4c080'); R(x + 10, y, 2, 1, '#c07a3a');
  R(x + 50, y - 3, 10, 7, '#f0e2c4'); R(x + 50, y - 3, 10, 1, '#fff6e0'); R(x + 54, y, 2, 1, '#d8c4a0');
  R(x + 66, y + 17, 11, 9, '#c8604a'); for (let i = 0; i < 9; i += 3) R(x + 66, y + 18 + i, 11, 1, '#f0c8a0');
  for (let i = 0; i < 11; i += 2) R(x + 66 + i, y + 26, 1, 2, '#c8604a');
}
function drawCatBed(x, y) { // кругла плюшева лежанка з ковдрочкою й кісточкою-іграшкою
  const cx = x + 8, cy = y + 6;
  ell(cx, cy + 1, 8, 6, 'rgba(24,12,30,.22)');
  ell(cx, cy, 8, 6, '#7a3a3a'); ell(cx, cy, 7, 5, '#d88a8a'); ell(cx, cy - 1, 7, 3, '#e8a8a0');
  ell(cx, cy + 1, 5, 3, '#f4e4d0'); ell(cx + 1, cy + 2, 3, 1, '#e8d4bc');
  R(cx - 3, cy + 1, 4, 2, '#8ab4d8'); R(cx - 3, cy + 1, 4, 1, '#aad0f0');
  R(x + 13, y + 10, 3, 1, '#f4f0e6'); R(x + 12, y + 9, 1, 1, '#f4f0e6'); R(x + 16, y + 9, 1, 1, '#f4f0e6');
}
function drawCatBowl(x, y) { // килимок-рибка з подвійною мискою: корм і вода
  R(x, y + 2, 16, 6, '#7aa8c8'); R(x + 1, y + 3, 14, 4, '#9ac8e0'); R(x + 15, y + 3, 2, 4, '#7aa8c8'); R(x + 17, y + 4, 1, 2, '#7aa8c8');
  for (const [bx, fill] of [[x + 1, 'food'], [x + 8, 'water']]) {
    ell(bx + 3, y + 4, 4, 2, OUT); ell(bx + 3, y + 4, 3, 2, '#e0e0e8'); ell(bx + 3, y + 3, 3, 1, fill === 'food' ? '#9a5a2a' : '#5ab0e8');
    if (fill === 'food') { R(bx + 1, y + 3, 1, 1, '#c88a4a'); R(bx + 4, y + 2, 1, 1, '#c88a4a'); }
    else R(bx + 2, y + 3, 2, 1, '#bfe8ff');
  }
}
function drawCatTree(x, y) { // дряпка: сизалевий стовпчик, м'яка платформа, мишка на мотузці
  const cx = x + 7;
  shadowE(cx, y + 9, 9, 2, 0.28);
  R(x - 1, y + 1, 16, 8, OUT); R(x, y + 2, 14, 6, '#c8b090'); R(x, y + 2, 14, 1, '#e0caa8');
  R(cx - 3, y - 26, 6, 29, OUT); R(cx - 2, y - 25, 4, 28, '#d8b878');
  for (let i = 0; i < 28; i += 2) R(cx - 2, y - 25 + i, 4, 1, '#b8985a');
  R(x - 1, y - 31, 16, 7, OUT); R(x, y - 30, 14, 5, '#c8b090'); R(x, y - 30, 14, 1, '#e0caa8'); R(x + 1, y - 26, 12, 1, '#a89070');
  R(x + 12, y - 25, 1, 9, '#e8e0d0');
  R(x + 11, y - 16, 3, 2, '#9a9aa6'); R(x + 10, y - 16, 1, 1, '#ff8aa0'); R(x + 14, y - 15, 1, 1, '#9a9aa6');
}
function drawLandscape(x, y) { // піксельний пейзаж у позолоченій рамі: гори, озеро, ялинки, сонце
  R(x, y, 32, 22, '#6a4a1a'); R(x + 1, y + 1, 30, 20, '#d8a840'); R(x + 1, y + 1, 30, 1, '#f4d070'); R(x + 1, y + 20, 30, 1, '#a87a2a');
  const ix = x + 3, iy = y + 3;
  R(ix, iy, 26, 16, '#a8d8f0'); R(ix, iy + 5, 26, 3, '#c8e8f8');
  circ(ix + 20, iy + 4, 2, '#ffe070');
  for (let i = 0; i < 9; i++) { R(ix + 2 + i, iy + 10 - i, 1, i, '#7a8aa8'); R(ix + 18 - i, iy + 10 - i, 1, i, '#7a8aa8'); }
  R(ix + 8, iy + 2, 3, 1, '#f4f8ff'); R(ix + 7, iy + 3, 5, 1, '#f4f8ff');
  R(ix, iy + 10, 26, 2, '#5aa04a'); R(ix, iy + 12, 26, 4, '#3a8ac8'); R(ix + 4, iy + 13, 6, 1, '#8ac8f0'); R(ix + 14, iy + 14, 5, 1, '#8ac8f0');
  for (const tx of [1, 22, 24]) { R(ix + tx, iy + 7, 1, 1, '#2a6a3a'); R(ix + tx - 1, iy + 8, 3, 2, '#2a6a3a'); R(ix + tx, iy + 10, 1, 1, '#5a3a20'); }
  R(x + 1, y + 22, 30, 1, 'rgba(30,14,8,.3)');
}
function drawNightPoster(x, y) { // нічне небо: зорі, місяць, Чумацький Шлях, намет із вогнищем
  R(x, y, 18, 24, OUT); R(x + 1, y + 1, 16, 22, '#1a2048'); R(x + 1, y + 13, 16, 10, '#262c5e'); R(x + 8, y, 2, 1, '#c0c0c8');
  for (let i = 0; i < 8; i++) R(x + 2 + i * 2, y + 9 - i, 2, 1, 'rgba(200,190,255,.35)');
  for (const [sx, sy] of [[3, 3], [12, 2], [6, 6], [14, 9], [4, 11], [10, 12], [15, 5]]) R(x + sx, y + sy, 1, 1, '#fff6d0');
  circ(x + 13, y + 5, 2, '#f4f0d8'); circ(x + 14, y + 4, 2, '#1a2048');
  R(x + 1, y + 19, 16, 4, '#1a3a2a'); R(x + 3, y + 16, 1, 3, '#2a4a3a'); R(x + 2, y + 17, 3, 2, '#2a4a3a');
  R(x + 10, y + 17, 1, 1, '#e8a050'); R(x + 9, y + 18, 3, 1, '#e8a050'); R(x + 8, y + 19, 5, 1, '#c87a3a');
  R(x + 14, y + 19, 1, 1, '#ffb040'); R(x + 14, y + 18, 1, 1, '#ffe070');
}
function drawWallShelf(x, y) { // настінна полиця: книжки, глобус, фігурки робота й кота, кубок, рослинка
  const keep = seedV; seedV = 5150 + x;
  for (const sy of [y + 7, y + 15]) { R(x, sy, 36, 2, OUT); R(x, sy - 1, 36, 2, '#9a6a3e'); R(x, sy - 1, 36, 1, '#c08a52'); R(x + 2, sy + 1, 2, 2, '#5a3a20'); R(x + 32, sy + 1, 2, 2, '#5a3a20'); }
  booksRow(x + 1, y - 1, 14, 7);
  circ(x + 20, y + 3, 3, '#3a8ac8'); R(x + 18, y + 2, 2, 2, '#5ab04a'); R(x + 21, y + 4, 2, 1, '#5ab04a'); R(x + 19, y + 6, 3, 1, '#8a6a3a');
  R(x + 27, y + 1, 5, 5, '#e0b030'); R(x + 28, y + 1, 3, 1, '#ffe070'); R(x + 29, y + 6, 1, 1, '#a07a20'); R(x + 28, y + 6, 3, 1, '#7a5a20');
  R(x + 3, y + 9, 5, 5, '#c8ccd4'); R(x + 4, y + 10, 3, 2, '#5affd0'); R(x + 5, y + 8, 1, 1, '#ff6a6a');   // робот
  R(x + 12, y + 10, 5, 4, '#e0802c'); R(x + 12, y + 9, 1, 1, '#e0802c'); R(x + 16, y + 9, 1, 1, '#e0802c'); R(x + 13, y + 11, 1, 1, '#2a1a10');   // кіт
  R(x + 21, y + 10, 6, 4, '#b0603a'); circ(x + 24, y + 8, 2, '#3f8a3a'); R(x + 24, y + 5, 1, 2, '#7cd060');
  booksRow(x + 29, y + 8, 6, 6);
  seedV = keep;
}
function drawCuckooClock(x, y) { // шале-годинник: різьблений дах, циферблат, зозуля щочверті години, маятник і гирі
  const cx = x + 8;
  for (let i = 0; i < 6; i++) R(cx - 2 - i * 1.5, y + i, 4 + i * 3, 1, i === 0 ? '#5a3418' : '#4a2a14');
  R(x - 1, y + 5, 18, 2, '#6a3e1e'); R(x + 1, y + 6, 1, 2, '#3f8a3a'); R(x + 14, y + 6, 1, 2, '#3f8a3a');
  R(x + 1, y + 7, 14, 12, OUT); R(x + 2, y + 8, 12, 10, '#8a5a30'); R(x + 2, y + 8, 12, 1, '#a87444');
  const d = new Date(), quarter = d.getMinutes() % 15 === 0 && d.getSeconds() < 5;
  R(cx - 2, y + 8, 4, 3, quarter ? '#2a1a10' : '#6a3e1e');
  if (quarter) { const bob = Math.floor(time * 6) % 2; R(cx - 1, y + 7 - bob, 3, 3, '#e8d8a0'); R(cx + 2, y + 8 - bob, 1, 1, '#e08a2a'); R(cx, y + 7 - bob, 1, 1, '#2a1a10'); }
  circ(cx, y + 14, 3, '#f4ecd8'); R(cx, y + 14, 1, 1, '#2a1a10');
  const mA = d.getMinutes() / 60 * Math.PI * 2, hA = ((d.getHours() % 12) + d.getMinutes() / 60) / 12 * Math.PI * 2;
  pxLine(cx, y + 14, cx + Math.sin(mA) * 2.6, y + 14 - Math.cos(mA) * 2.6, '#2a1a10'); pxLine(cx, y + 14, cx + Math.sin(hA) * 1.6, y + 14 - Math.cos(hA) * 1.6, '#5a2a10');
  const sw = Math.round(Math.sin(time * 3.2) * 2);
  pxLine(cx, y + 18, cx + sw, y + 24, '#c8a040'); circ(cx + sw, y + 25, 1, '#e0b850');
  R(x + 3, y + 18, 1, 5, '#6a6a72'); R(x + 12, y + 18, 1, 7, '#6a6a72');
  R(x + 2, y + 23, 3, 4, '#5a3418'); R(x + 11, y + 25, 3, 3, '#5a3418'); R(x + 2, y + 23, 3, 1, '#7a4a24'); R(x + 11, y + 25, 3, 1, '#7a4a24');
}
// 3×5 піксельний шрифт: неонові вивіски й індикатор «+XP»
const FONT3 = {
  A: ['010', '101', '111', '101', '101'], C: ['011', '100', '100', '100', '011'], D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'], I: ['111', '010', '010', '010', '111'], O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'], X: ['101', '101', '010', '101', '101'], '/': ['001', '001', '010', '100', '100'],
  '<': ['001', '010', '100', '010', '001'], '>': ['100', '010', '001', '010', '100'], '+': ['000', '010', '111', '010', '000'],
  0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'], 2: ['110', '001', '010', '100', '111'],
  3: ['110', '001', '010', '001', '110'], 4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '110', '001', '110'],
  6: ['011', '100', '111', '101', '111'], 7: ['111', '001', '010', '010', '010'], 8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '110'], ' ': ['000', '000', '000', '000', '000'],
};
/** Текст шрифтом 3×5 через функцію пікселя px(x, y). Повертає ширину. */
function font3(str, x, y, px) {
  let cx = x;
  for (const ch of String(str)) {
    const gl = FONT3[ch] || FONT3[' '];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (gl[r][c] === '1') px(cx + c, y + r);
    cx += 4;
  }
  return cx - x - 1;
}
function drawNeonSign(x, y, kind) { // неонова вивіска: трубки з мерехтінням і сяйвом
  const ai = kind === 'ai', w = ai ? 46 : 36, h = ai ? 16 : 14;
  R(x, y, w, h, 'rgba(20,14,30,.82)'); R(x, y, w, 1, '#3a2c4a'); R(x + 1, y + 1, 1, 1, '#9a9aa6'); R(x + w - 2, y + 1, 1, 1, '#9a9aa6');
  const parts = ai ? [['AI', '#ff5ad0', 3], ['24/7', '#ffe04a', 14]] : [['<', '#ff5ad0', 2], ['CODE', '#5af0ff', 7], ['>', '#ff5ad0', 25], ['/', '#ff5ad0', 29]];
  const bad = hash(Math.floor(time * 9) + x) > 0.965;
  for (const [txt, col, ox] of parts) {
    const dim = bad && txt.length > 1, c = dim ? shade(col, -0.55) : col;
    const yy = y + Math.floor((h - 5) / 2) - (ai && txt === 'AI' ? 0 : 0);
    font3(txt, x + ox, yy, (px, py) => { R(px, py, 1, 1, c); });
    if (!dim) lights.push({ x: x + ox + txt.length * 2, y: yy + 2, r: 16 + txt.length * 2, c: col, a: 0.4, glow: 0.45 });
  }
  if (ai) { R(x + 11, y + 4, 1, 1, '#ff5ad0'); R(x + 10, y + 5, 3, 1, '#ff5ad0'); R(x + 11, y + 6, 1, 1, '#ff5ad0'); }
}
function drawWallGarland(x, y) { // гірлянда: провисла нитка з кольоровими лампочками, що мерехтять
  const cols = ['#ff5a5a', '#ffd84a', '#5ad1ff', '#7aff7a', '#ff9ae0'];
  const sag = i => Math.round(Math.sin(i / 60 * Math.PI) * 6);
  for (let i = 0; i < 60; i++) R(x + i, y + 1 + sag(i), 1, 1, '#2a4a2a');
  R(x, y, 2, 2, '#6a6a72'); R(x + 58, y, 2, 2, '#6a6a72');
  for (let k = 0; k < 8; k++) {
    const i = 4 + k * 7, by = y + 2 + sag(i), c = cols[k % cols.length], on = (Math.floor(time * 2.2) + k) % 3 !== 0;
    R(x + i, by, 1, 1, '#2a2a30'); R(x + i, by + 1, 2, 2, on ? c : shade(c, -0.6));
    if (on) lights.push({ x: x + i + 1, y: by + 2, r: 8, c, a: 0.4, glow: 0.35 });
  }
}
// --------------------------------------------------------------------------
//   v2.7: НОВІ МЕБЛІ — ліва кімната (шафа-тумба, архівний стелаж, крісло для читання) і +15 предметів каталогу
//   Багатошарове затінення: 4–5 тонів на матеріал (світло зверху-ліворуч, тінь знизу-праворуч), м'які контактні тіні.
// --------------------------------------------------------------------------
/** 5 тонів матеріалу: [глибока тінь, тінь, основа, світло, відблиск]. */
const tones = c => [shade(c, -0.42), shade(c, -0.2), c, shade(c, 0.2), shade(c, 0.42)];
/** Об'ємна панель: основа з відблиском зверху, світлом ліворуч і тінню праворуч / знизу (без грубих чорних ліній). */
function panel3(x, y, w, h, c) {
  const t = tones(c);
  R(x, y, w, h, t[2]); R(x, y, w, 1, t[4]); R(x, y + 1, 1, h - 1, t[3]);
  R(x + w - 1, y + 1, 1, h - 1, t[1]); R(x + 1, y + h - 1, w - 1, 1, t[0]);
}
function drawArchiveShelf(x, y) { // архівний стелаж із коробками (ліва кімната)
  const b = y + 8, keep = seedV;
  seedV = 5100 + ((x * 7 + y) & 1023);
  shadowE(x + 22, b, 24, 3, 0.28);
  R(x - 1, b - 22, 46, 22, OUT); panel3(x, b - 21, 44, 21, '#7a4a26');
  for (let r = 0; r < 2; r++) {
    R(x + 2, b - 18 + r * 9, 40, 7, '#2e1a10'); R(x + 2, b - 18 + r * 9, 40, 1, '#1e100a');
    for (let k = 0; k < 4; k++) {
      const c = spick(['#c8a070', '#b89060', '#d4b080', '#bf9668']), bx = x + 3 + k * 10, by = b - 17 + r * 9;
      panel3(bx, by, 8, 6, c); R(bx + 2, by + 2, 4, 2, '#f4f0e6'); R(bx + 2, by + 3, 3, 1, '#9a8a70');
    }
    R(x + 2, b - 11 + r * 9, 40, 1, '#9a6a3a');
  }
  seedV = keep;
}
function drawArmchair(x, y) { // крісло для читання: оксамит, капітоне, дерев'яні ніжки
  const b = y + 8, t = tones('#4a7a5a');
  shadowE(x + 8, b, 10, 2, 0.3);
  R(x - 1, b - 22, 18, 22, OUT);
  R(x, b - 21, 16, 10, t[2]); R(x, b - 21, 16, 1, t[4]); R(x + 1, b - 20, 14, 1, t[3]);
  for (const px of [4, 8, 12]) { R(x + px - 1, b - 17, 1, 1, t[0]); R(x + px - 1, b - 18, 1, 1, t[3]); }
  R(x, b - 13, 3, 12, t[1]); R(x, b - 13, 3, 1, t[3]); R(x + 13, b - 13, 3, 12, t[1]); R(x + 13, b - 13, 3, 1, t[3]); R(x + 15, b - 12, 1, 11, t[0]);
  R(x + 3, b - 12, 10, 6, t[2]); R(x + 3, b - 12, 10, 1, t[4]); R(x + 3, b - 7, 10, 1, t[1]);
  R(x + 3, b - 6, 10, 4, t[1]); R(x + 1, b - 2, 14, 1, t[0]);
  R(x + 1, b - 1, 2, 1, '#3a2414'); R(x + 13, b - 1, 2, 1, '#3a2414');
  R(x + 5, b - 14, 5, 2, '#d8c8a0'); R(x + 5, b - 14, 5, 1, '#f4ecd8');   // книжка на сидінні
}
function drawVintageLamp(x, y) { // вінтажний торшер: латунь, тканинний абажур із бахромою, тепле світло ввечері
  const cx = x + 5, b = y + 6, lit = AMB.night > 0.25 || weatherNow() === 'rain' || blackoutK() > 0.3;
  shadowE(cx, b, 6, 1, 0.3);
  R(cx - 4, b - 2, 9, 2, '#6a4a1e'); R(cx - 4, b - 2, 9, 1, '#d8a850'); R(cx - 3, b - 3, 7, 1, '#b8862e');
  R(cx, b - 30, 1, 28, '#b8862e'); R(cx + 1, b - 30, 1, 28, '#7a5418'); R(cx, b - 18, 2, 2, '#e8c070');
  const sh = lit ? ['#c86a2a', '#f0a050', '#ffd08a', '#fff0c0'] : ['#7a3a22', '#a8542e', '#c87040', '#d88a58'];
  R(cx - 6, b - 40, 14, 11, OUT);
  R(cx - 4, b - 39, 10, 1, sh[2]); R(cx - 5, b - 38, 12, 3, sh[2]); R(cx - 5, b - 35, 12, 4, sh[1]); R(cx - 4, b - 39, 4, 1, sh[3]);
  R(cx - 5, b - 38, 1, 7, sh[3]); R(cx + 6, b - 38, 1, 7, sh[0]);
  for (let i = 0; i < 6; i++) R(cx - 5 + i * 2, b - 31, 1, 1 + (i % 2), '#e8c070');   // бахрома
  if (lit) lights.push({ x: cx, y: b - 33, r: 34, c: '#ffb860', a: 0.62, glow: 0.5 }, { x: cx, y: b - 4, r: 26, c: '#ffc880', a: 0.38 });
}
function drawMailbox(x, y) { // поштова скринька Stardew: дерев'яний стовпчик, кругла скринька, червоний прапорець
  const cx = x + 4, b = y + 6, up = !!(mail && mail.pending);
  shadowE(cx, b, 6, 1, 0.32);
  R(cx - 2, b - 13, 4, 13, OUT); R(cx - 1, b - 13, 2, 13, '#7a4a26'); R(cx - 1, b - 13, 1, 13, '#a8703f');
  R(cx - 6, b - 21, 13, 9, OUT); R(cx - 5, b - 22, 11, 1, OUT);
  const t = tones('#3a6ab0');
  R(cx - 5, b - 21, 11, 8, t[2]); R(cx - 4, b - 22, 9, 1, t[3]); R(cx - 4, b - 21, 9, 1, t[4]); R(cx - 5, b - 20, 1, 6, t[3]);
  R(cx + 5, b - 20, 1, 7, t[1]); R(cx - 5, b - 14, 11, 1, t[0]);
  R(cx - 6, b - 20, 1, 6, '#2a4a80'); R(cx - 6, b - 18, 1, 1, '#d8b860');   // дверцята з ручкою
  if (up) {
    const bob = Math.round(Math.sin(time * 6) * 0.6);
    R(cx + 6, b - 27 + bob, 1, 10, '#9aa0a8'); R(cx + 7, b - 27 + bob, 4, 3, '#e03a3a'); R(cx + 7, b - 27 + bob, 4, 1, '#ff7a6a');
    R(cx - 3, b - 24, 6, 3, '#f4f0e6'); R(cx - 3, b - 24, 6, 1, '#ffffff'); R(cx - 1, b - 23, 2, 1, '#e05a5a');   // лист визирає
  } else { R(cx + 6, b - 18, 1, 4, '#9aa0a8'); R(cx + 7, b - 16, 4, 2, '#b8302a'); }
}
const hamster = { phase: 0, speed: 0, asleep: true, n: 0 };
/** v2.7: скільки ШІ зараз працює → швидкість хом'яка (обертів колеса за секунду); усі IDLE — спить. */
function hamsterSpeed(n) { return n > 0 ? 1.1 + 1.5 * Math.min(n, 6) : 0; }
function updateHamster(dt) {
  hamster.n = robots.filter(r => !r.hidden && r.mode() === 'WORKING').length;
  hamster.speed = hamsterSpeed(hamster.n);
  hamster.asleep = hamster.n === 0;
  hamster.phase = (hamster.phase + hamster.speed * dt) % 1000;
  return hamster.speed;
}
function drawHamster(x, y) { // клітка з колесом: що більше ШІ працює — то швидше біжить; усі відпочивають — спить
  const b = y + 10, cx = x + 15, cy = b - 13;
  shadowE(x + 12, b, 14, 2, 0.28);
  R(x - 1, b - 6, 26, 6, OUT); panel3(x, b - 5, 24, 4, '#3a8a7a');
  R(x + 1, b - 7, 22, 2, '#ecd496'); for (let i = 0; i < 7; i++) R(x + 2 + i * 3, b - 7 + (i % 2), 2, 1, '#d4b670');
  // колесо (обід, спиці, що обертаються)
  for (let a = 0; a < 28; a++) { const an = a / 28 * Math.PI * 2; R(Math.round(cx + Math.cos(an) * 6), Math.round(cy + Math.sin(an) * 6), 1, 1, a < 14 ? '#f09a4a' : '#c8642a'); }
  const rot = hamster.phase * Math.PI * 2;
  for (let k = 0; k < 3; k++) { const an = rot + k * 2.094; pxLine(cx, cy, cx + Math.cos(an) * 5, cy + Math.sin(an) * 5, '#d8804a'); }
  R(cx, cy, 1, 1, '#7a3a1a'); R(cx, cy + 1, 1, b - 6 - cy - 1, '#9aa0a8');
  const fur = '#e8a860', belly = '#fff4e0';
  if (hamster.asleep) {   // клубочок у кутку
    R(x + 3, b - 10, 7, 4, OUT); R(x + 3, b - 10, 6, 3, fur); R(x + 4, b - 10, 4, 1, '#f8c888'); R(x + 3, b - 8, 3, 1, belly); R(x + 8, b - 9, 1, 1, '#3a2010');
    const ph = (time * 0.6) % 1; R(x + 9 + Math.round(ph * 3), b - 13 - Math.round(ph * 5), 2, 1, `rgba(240,240,255,${(1 - ph).toFixed(2)})`);
  } else {                // біжить у колесі (2 кадри; швидше — частіше)
    const fr = Math.floor(hamster.phase * 8) % 2;
    R(cx - 3, cy + 1, 7, 4, OUT); R(cx - 3, cy + 1, 6, 3, fur); R(cx - 2, cy + 1, 4, 1, '#f8c888'); R(cx - 3, cy + 3, 3, 1, belly);
    R(cx + 2, cy + 2, 1, 1, '#1a1010'); R(cx + 3, cy + 3, 1, 1, '#ff9aa8'); R(cx - 1, cy, 1, 1, '#f8b8a0');
    R(cx - 2 + fr, cy + 4, 1, 1, '#c87a40'); R(cx + 1 - fr, cy + 4, 1, 1, '#c87a40');
  }
  // ґратки, дах, поїлка
  for (let i = 0; i <= 8; i++) R(x + i * 3, b - 24, 1, 17, 'rgba(200,210,220,.85)');
  R(x - 1, b - 25, 26, 1, '#d8e0e8'); R(x, b - 26, 24, 1, '#9aa6b0'); R(x + 10, b - 28, 4, 2, '#9aa6b0');
  R(x + 2, b - 22, 3, 8, '#8ad0f0'); R(x + 2, b - 22, 1, 8, '#c8ecff'); R(x + 3, b - 14, 1, 2, '#9aa0a8');
}
const VINYL_TRACKS = ['Ранкова кава', 'Нічний дощ', 'Пікселі в парку'];
function drawVinyl(x, y, it) { // програвач на тумбі + ящик із платівками; грає — платівка обертається, летять нотки
  const b = y + 10, playing = typeof Sound.musicTrack === 'number' && Sound.musicTrack >= 0;
  shadowE(x + 10, b, 12, 2, 0.28);
  R(x - 1, b - 12, 22, 12, OUT); panel3(x, b - 11, 20, 11, '#8a5a30');
  R(x + 2, b - 8, 7, 6, '#5a3418'); R(x + 11, b - 8, 7, 6, '#5a3418');
  for (let i = 0; i < 5; i++) R(x + 3 + i, b - 8, 1, 6, ['#c0392b', '#2a6ab0', '#e0b03a', '#3a8a4a', '#8a4ab0'][i]);   // корінці платівок
  R(x + 12, b - 7, 5, 4, '#2a1a10'); R(x + 13, b - 6, 3, 2, playing ? '#ffd060' : '#5a4030');                    // динамік
  R(x - 1, b - 19, 22, 8, OUT); panel3(x, b - 18, 20, 7, '#c8925a');
  const cx = x + 8, cy = b - 15;
  R(cx - 6, cy - 2, 13, 5, '#1a1418'); R(cx - 5, cy - 3, 11, 7, '#1a1418'); R(cx - 4, cy - 2, 9, 1, '#3a3440');
  const a = playing ? time * 6 : 0;
  R(cx - 1, cy, 3, 1, playing ? ['#e05a5a', '#ffd84a', '#5ab0ff'][Sound.musicTrack % 3] : '#c0392b');
  R(cx + Math.round(Math.cos(a) * 4), cy + Math.round(Math.sin(a) * 1.5), 1, 1, '#6a6470');   // відблиск, що біжить
  R(x + 16, b - 18, 2, 2, '#9aa0a8'); pxLine(x + 17, b - 17, cx + 3, cy, '#c8ccd4');            // тонарм
  if (playing) lights.push({ x: x + 14, y: b - 6, r: 10, c: '#ffd060', a: 0.3, glow: 0.3 });
}
function drawTaskboard(x, y) { // настінна корк-дошка Kanban: «Треба / Роблю / Готово», стікери — з твого списку задач дня
  const w = 30, h = 24;
  R(x - 1, y - 1, w + 2, h + 2, '#4a2c18'); panel3(x, y, w, h, '#c89a5a');
  R(x + 1, y + 1, w - 2, h - 2, '#b8864a');
  for (let i = 0; i < 26; i++) R(x + 2 + (i * 7) % (w - 4), y + 3 + (i * 5) % (h - 5), 1, 1, i % 2 ? '#a87840' : '#d4a868');   // фактура корка
  R(x + 10, y + 2, 1, h - 4, '#8a6034'); R(x + 20, y + 2, 1, h - 4, '#8a6034');
  R(x + 2, y + 2, 7, 2, '#e05a5a'); R(x + 12, y + 2, 7, 2, '#e0b03a'); R(x + 22, y + 2, 6, 2, '#4ab04a');
  const open = todo.items.filter(i => !i.done).length, done = todo.items.filter(i => i.done).length;
  const cols = ['#ffe86a', '#ff9ec0', '#9ee0ff', '#b6f08a'];
  for (let i = 0; i < Math.min(open, 6); i++) {
    const col = i < 2 && open > 2 ? 1 : 0, sx = x + 2 + col * 10, sy = y + 6 + (col ? i : i - (open > 2 ? 2 : 0)) * 4;
    const c = cols[i % 4]; R(sx, sy, 6, 3, c); R(sx, sy + 2, 6, 1, shade(c, -0.18)); R(sx + 2, sy, 1, 1, '#e03a3a');
  }
  for (let i = 0; i < Math.min(done, 4); i++) { const sy = y + 6 + i * 4; R(x + 22, sy, 6, 3, '#b6f08a'); R(x + 23, sy + 1, 1, 1, '#2a7a2a'); R(x + 24, sy + 2, 2, 1, '#2a7a2a'); }
  if (!todo.items.length) { R(x + 4, y + 10, 22, 6, '#f4f0e6'); font3('+', x + 14, y + 10, (px, py) => R(px, py, 1, 1, '#8a6034')); }
}
function drawPrinter3D(x, y, it) { // 3D-принтер: рама, стіл, сопло ходить, фігурка росте шар за шаром, LED
  const b = y + 10, cyc = (time / 14 + hash(nameHash(it.id))) % 1, layers = Math.floor(cyc * 9);
  shadowE(x + 8, b, 10, 2, 0.28);
  R(x - 1, b - 30, 18, 30, OUT); R(x, b - 29, 16, 29, '#2a2a34');
  panel3(x, b - 29, 16, 3, '#4a4a58'); panel3(x, b - 4, 16, 4, '#3a3a46');
  R(x + 1, b - 26, 1, 22, '#5a5a68'); R(x + 14, b - 26, 1, 22, '#5a5a68');
  R(x + 2, b - 7, 12, 2, '#8a8a96'); R(x + 2, b - 7, 12, 1, '#c8c8d4');   // стіл
  const fc = ['#ff7a3a', '#5ab0ff', '#7ae07a'][Math.floor(time / 14) % 3];
  for (let l = 0; l < layers; l++) { const fw = l < 4 ? 4 : l < 7 ? 2 : 4; R(x + 8 - fw / 2, b - 8 - l, fw, 1, l % 2 ? fc : shade(fc, -0.15)); }
  if (layers >= 8) { R(x + 6, b - 17, 1, 1, '#1a1a1a'); R(x + 9, b - 17, 1, 1, '#1a1a1a'); }   // готова фігурка — робот
  const nx = x + 4 + Math.round((Math.sin(time * 5) * 0.5 + 0.5) * 7), ny = b - 10 - layers;
  R(x + 1, ny - 3, 14, 1, '#9a9aa6'); R(nx - 1, ny - 4, 4, 3, '#d8d8e0'); R(nx, ny - 1, 2, 1, '#ffb060');
  const led = cyc < 0.92 ? (Math.floor(time * 3) % 2 ? '#3aff6a' : '#1a8a3a') : '#5ad1ff';
  R(x + 2, b - 3, 1, 1, led); R(x + 4, b - 3, 4, 1, '#5ad1ff');
  lights.push({ x: nx + 1, y: ny, r: 7, c: '#ffb060', a: 0.3, glow: 0.25 });
}
function drawRetroPC(x, y) { // ретро-ПК: пузатий бежевий CRT із зеленим текстом, клавіатура, системний блок
  const b = y + 10, t = tones('#d8ccaa');
  shadowE(x + 12, b, 14, 2, 0.28);
  R(x - 1, b - 8, 26, 8, OUT); panel3(x, b - 7, 24, 7, '#c8b890');   // тумба
  R(x + 1, b - 4, 9, 1, '#a89870');
  R(x + 2, b - 25, 16, 17, OUT); R(x + 3, b - 24, 14, 15, t[2]); R(x + 3, b - 24, 14, 1, t[4]); R(x + 3, b - 23, 1, 13, t[3]);
  R(x + 16, b - 23, 1, 14, t[1]); R(x + 5, b - 10, 10, 1, t[0]); R(x + 7, b - 9, 6, 2, t[1]);
  R(x + 5, b - 22, 10, 9, '#0e2a14');
  for (let r = 0; r < 4; r++) { const len = 2 + Math.floor(hash(r + Math.floor(time * 1.5)) * 7); R(x + 6, b - 21 + r * 2, len, 1, '#5aff7a'); }
  if (Math.floor(time * 2) % 2) R(x + 6 + 2, b - 13, 2, 1, '#9affb0');   // курсор
  R(x + 5, b - 22, 10, 1, 'rgba(255,255,255,.12)');
  R(x + 19, b - 18, 5, 10, OUT); panel3(x + 19, b - 18, 5, 10, '#d0c4a2'); R(x + 20, b - 16, 3, 1, '#5a5040'); R(x + 21, b - 11, 1, 1, '#ff5a3a');
  R(x + 2, b - 7, 15, 2, '#b8aa88'); for (let i = 0; i < 7; i++) R(x + 3 + i * 2, b - 7, 1, 1, '#e8dcc0');
  lights.push({ x: x + 10, y: b - 17, r: 16, c: '#5aff7a', a: 0.32, glow: 0.4 });
}
function drawBeanbag(x, y) { // крісло-мішок: м'яка «крапля» з 5 тонами й вм'ятиною
  const b = y + 12, t = tones('#d86a4a');
  shadowE(x + 8, b, 10, 2, 0.32);
  circ(x + 8, b - 7, 8, OUT); circ(x + 8, b - 7, 7, t[1]); circ(x + 7, b - 8, 6, t[2]); circ(x + 6, b - 10, 3, t[3]); R(x + 4, b - 12, 2, 1, t[4]);
  R(x + 4, b - 5, 8, 2, t[0]); R(x + 5, b - 6, 6, 1, t[1]);   // вм'ятина від сидіння
  R(x + 1, b - 2, 14, 1, t[0]); R(x + 12, b - 11, 1, 3, t[1]);
}
function drawPanoWindow(x, y) { // панорамне вікно: гори з сніговими шапками, ліс, озеро, небо за часом доби
  const w = 80, h = 40, gx = x + 4, gy = y + 4, gw = w - 8, gh = h - 10, box = { x: gx, y: gy, w: gw, h: gh };
  const [c0, c1] = skyColors(), nt = AMB.night, dim = c => mixHex(c, '#141a30', nt * 0.75);
  R(x, y, w, h - 4, '#5a3a22'); R(x + 1, y + 1, w - 2, h - 6, '#8a5a34'); R(x + 2, y + 2, w - 4, h - 8, '#6b4426');
  R(gx, gy, gw, gh, c1); R(gx, gy, gw, Math.floor(gh * 0.5), c0);
  if (nt > 0.5) for (let i = 0; i < 12; i++) Rc(gx + Math.floor(hash(i * 2.7) * gw), gy + Math.floor(hash(i * 4.1) * gh * 0.5), 1, 1, '#fff6d0', box);
  const mtn = (base, amp, seed, col, cap) => {
    for (let i = 0; i < gw; i++) {
      const hh = Math.round(amp * (0.55 + 0.45 * Math.sin(i * 0.11 + seed) * Math.cos(i * 0.043 + seed * 2)));
      Rc(gx + i, gy + base - hh, 1, gh - base + hh, col, box);
      if (cap && hh > amp * 0.72) Rc(gx + i, gy + base - hh, 1, 2, dim('#f4f8ff'), box);
    }
  };
  mtn(gh - 8, 15, 1.3, dim('#8a96b8'), true); mtn(gh - 6, 11, 4.1, dim('#5a6a8a'), true);
  mtn(gh - 4, 6, 7.7, dim(settings.season === 'autumn' ? '#9a6a2a' : settings.season === 'winter' ? '#dfe8f2' : '#3f7a3a'), false);
  Rc(gx, gy + gh - 4, gw, 4, dim('#6ab0d8'), box); for (let i = 0; i < 5; i++) Rc(gx + ((i * 17 + Math.floor(time * 4)) % gw), gy + gh - 3, 4, 1, dim('#c8e8ff'), box);
  for (let i = 0; i < 2; i++) { const cx2 = gx + ((time * 2 + i * 41) % (gw + 24)) - 12; Rc(cx2, gy + 4 + i * 5, 14, 3, mixHex('#ffffff', '#4a5078', nt), box); }
  Rc(gx + 3, gy + 2, 1, 8, 'rgba(255,255,255,.4)', box); Rc(gx + 5, gy + 2, 1, 4, 'rgba(255,255,255,.3)', box);
  R(gx + Math.floor(gw / 3), gy, 2, gh, '#6b4426'); R(gx + Math.floor(gw * 2 / 3), gy, 2, gh, '#6b4426');
  R(x - 3, y + h - 6, w + 6, 3, '#7a5034'); R(x - 3, y + h - 6, w + 6, 1, '#a8784a'); R(x - 3, y + h - 3, w + 6, 1, 'rgba(30,14,8,.35)');
  if (nt < 0.6 && weatherNow() === 'clear') lights.push({ x: x + w / 2, y: y + h + 10, r: 44, c: '#fff0c0', a: 0.2 * (1 - nt) });
}
function drawHangingPlant(x, y) { // підвісний вазон: гачок, мотузки, теракота, ліани з листям у 4 тонах
  const cx = x + 8;
  R(cx - 1, y, 3, 2, '#5a5a62'); pxLine(cx, y + 2, cx - 5, y + 12, '#c8a878'); pxLine(cx, y + 2, cx + 5, y + 12, '#c8a878'); pxLine(cx, y + 2, cx, y + 12, '#b89868');
  R(cx - 6, y + 12, 13, 6, OUT); panel3(cx - 5, y + 12, 11, 5, '#c0683a'); R(cx - 4, y + 14, 9, 1, '#e8a070');
  const lv = ['#2c6a2c', '#3f8a3a', '#5fb04a', '#8ad060'];
  for (const [vx, len] of [[-5, 14], [-2, 10], [2, 16], [5, 11]]) {
    for (let k = 0; k < len; k++) {
      const px = cx + vx + Math.round(Math.sin(k * 0.7 + vx) * 1.2), py = y + 16 + k;
      R(px, py, 1, 1, lv[0]);
      if (k % 3 === 1) { R(px - 1, py, 2, 2, lv[1 + (k % 2)]); R(px - 1, py, 1, 1, lv[3]); }
    }
  }
  circ(cx - 1, y + 12, 3, lv[1]); circ(cx + 3, y + 11, 2, lv[2]); R(cx - 2, y + 9, 1, 1, lv[3]);
}
function drawTrophyShelf(x, y) { // стелаж: кубки, медалі, фігурки робота й кота, грамота
  const b = y + 10, top = b - 44;
  shadowE(x + 14, b, 16, 2, 0.3);
  R(x - 1, top - 1, 30, 45, OUT); panel3(x, top, 28, 44, '#7a4a26'); R(x + 2, top + 3, 24, 39, '#3a2214');
  for (let s = 0; s < 3; s++) { const sy = top + 14 + s * 13; R(x + 2, sy, 24, 2, '#a8703f'); R(x + 2, sy, 24, 1, '#c8925a'); }
  const gold = tones('#e0b030');
  const cup = (cx, sy) => { R(cx - 2, sy - 7, 5, 3, gold[2]); R(cx - 2, sy - 7, 5, 1, gold[4]); R(cx - 3, sy - 6, 1, 2, gold[1]); R(cx + 3, sy - 6, 1, 2, gold[1]); R(cx, sy - 4, 1, 2, gold[1]); R(cx - 1, sy - 2, 3, 2, gold[0]); };
  cup(x + 7, top + 14); cup(x + 20, top + 14);
  R(x + 12, top + 6, 4, 6, '#f4f0e6'); R(x + 13, top + 8, 2, 1, '#c0392b');   // грамота
  R(x + 5, top + 20, 4, 6, '#8a96a0'); R(x + 5, top + 20, 4, 1, '#c8d0d8'); R(x + 6, top + 22, 1, 1, '#3aff6a'); R(x + 8, top + 22, 1, 1, '#3aff6a');   // робот
  R(x + 16, top + 22, 5, 4, '#e8823a'); R(x + 16, top + 21, 1, 1, '#e8823a'); R(x + 20, top + 21, 1, 1, '#e8823a'); R(x + 17, top + 23, 1, 1, '#1a1010');   // кіт
  for (const [mx, mc] of [[6, '#e0b030'], [12, '#c8ccd4'], [18, '#c87a3a']]) { R(x + mx, top + 30, 1, 3, '#3a6ab0'); circ(x + mx, top + 35, 2, mc); R(x + mx - 1, top + 34, 1, 1, '#fff4c0'); }
}
function drawPizzaBoxes(x, y) { // стопка коробок від піци (верхня — відкрита, з останнім шматочком)
  const b = y + 10;
  shadowE(x + 7, b, 9, 2, 0.3);
  for (let i = 0; i < 4; i++) { const by = b - 4 - i * 3, ox = (i % 2) - 1; R(x + ox - 1, by - 1, 16, 5, OUT); panel3(x + ox, by, 14, 3, '#d8b880'); R(x + ox + 4, by + 1, 6, 1, '#c0392b'); }
  R(x, b - 21, 14, 7, OUT); panel3(x + 1, b - 20, 12, 5, '#e8c890');
  R(x + 3, b - 19, 5, 3, '#f0c040'); R(x + 3, b - 19, 5, 1, '#ffd870'); R(x + 4, b - 18, 1, 1, '#c0392b'); R(x + 6, b - 18, 1, 1, '#c0392b');
}
function rugCat(x, y) { // килим-кіт: голова з вухами, мордочка, вуса, смугастий хвіст, бахрома
  const t = tones('#e8823a'), cx = x + 20, cy = y + 16;
  for (let dy = -12; dy <= 12; dy++) { const w = Math.round(17 * Math.sqrt(1 - (dy / 13) ** 2)); R(cx - w, cy + dy, w * 2, 1, t[1]); if (w > 2) R(cx - w + 1, cy + dy, w * 2 - 2, 1, t[2]); }
  for (const s of [-1, 1]) { for (let k = 0; k < 7; k++) R(cx + s * (9 + k * 0.6) - (s < 0 ? 0 : 1), cy - 12 - k + Math.abs(k - 3), 2, 1, t[2]); R(cx + s * 10 - (s < 0 ? 0 : 1), cy - 15, 2, 2, '#ffb0b8'); }
  for (let i = 0; i < 3; i++) R(cx - 9 + i * 8, cy - 10, 3, 1, t[0]);   // смужки на чолі
  R(cx - 7, cy - 3, 3, 3, '#3a2a10'); R(cx + 5, cy - 3, 3, 3, '#3a2a10'); R(cx - 6, cy - 3, 1, 1, '#ffffff'); R(cx + 6, cy - 3, 1, 1, '#ffffff');
  R(cx - 1, cy + 2, 3, 2, '#ff9ab0'); R(cx - 3, cy + 5, 7, 1, t[0]);
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) R(cx + s * 6 + (s < 0 ? -7 : 0), cy + 2 + k * 2, 7, 1, '#fff4e0');
  for (let k = 0; k < 12; k++) R(cx + 16 + k, cy + 6 - Math.round(Math.sin(k * 0.45) * 5), 3, 2, k % 3 === 0 ? t[0] : t[2]);
  for (let px = cx - 14; px <= cx + 14; px += 2) R(px, cy + 13, 1, 2, '#efe0b8');
}
function drawEspresso(x, y, it) { // еспресо-станція: стійка, хромована машина з манометром, кавомолка, ряд кружок
  const b = y + 12, brewing = (itemAnim.get(it.id) || 0) > time;
  shadowE(x + 15, b, 17, 2, 0.3);
  R(x - 1, b - 13, 32, 13, OUT); panel3(x, b - 12, 30, 12, '#6a4a32'); R(x, b - 14, 30, 3, '#d8d0c4'); R(x, b - 14, 30, 1, '#f4f0ea');
  for (let i = 0; i < 3; i++) R(x + 2 + i * 10, b - 9, 8, 7, '#5a3e2a');
  const ch = tones('#b8c0c8');
  R(x + 2, b - 28, 16, 14, OUT); R(x + 3, b - 27, 14, 13, ch[2]); R(x + 3, b - 27, 14, 1, ch[4]); R(x + 3, b - 26, 1, 12, ch[3]); R(x + 16, b - 26, 1, 12, ch[1]);
  circ(x + 10, b - 23, 2, '#f4f0e6'); R(x + 10, b - 24, 1, 2, '#c0392b');
  R(x + 5, b - 17, 10, 2, '#3a3a42'); R(x + 7, b - 15, 2, 1, '#2a2a30'); R(x + 11, b - 15, 2, 1, '#2a2a30');
  if (brewing) { R(x + 8, b - 15, 1, 1, '#5a3018'); steam(x + 9, b - 30, 4, 1); }
  R(x + 20, b - 24, 6, 10, OUT); R(x + 21, b - 23, 4, 4, '#a8d0e0'); R(x + 21, b - 21, 4, 2, '#5a3018'); panel3(x + 21, b - 19, 4, 5, '#3a3a42');
  for (let i = 0; i < 4; i++) { const c = ['#e05a5a', '#f4f0e6', '#5ab0ff', '#e0b03a'][i]; R(x + 4 + i * 6, b - 3, 4, 3, c); R(x + 4 + i * 6, b - 3, 4, 1, shade(c, 0.3)); R(x + 8 + i * 6, b - 2, 1, 1, c); }
}
function drawStringLights(x, y) { // гірлянда з теплих лампочок-крапельок: м'яке «дихання», вночі — сильне сяйво
  const w = 64, sag = i => Math.round(Math.sin(i / w * Math.PI) * 5);
  for (let i = 0; i < w; i++) R(x + i, y + 1 + sag(i), 1, 1, '#3a2a1a');
  R(x, y, 2, 2, '#8a6a3a'); R(x + w - 2, y, 2, 2, '#8a6a3a');
  const night = 0.4 + 0.6 * AMB.night;
  for (let k = 0; k < 9; k++) {
    const i = 3 + k * 7, by = y + 2 + sag(i), br = 0.75 + 0.25 * Math.sin(time * 1.7 + k * 1.3);
    const c = mixHex('#ffb050', '#fff0b0', br);
    R(x + i, by, 1, 1, '#5a4a2a'); R(x + i - 1, by + 1, 3, 2, c); R(x + i, by + 3, 1, 1, shade(c, -0.15)); R(x + i - 1, by + 1, 1, 1, '#fffbe8');
    lights.push({ x: x + i, y: by + 2, r: 10, c: '#ffc070', a: 0.42 * br * night, glow: 0.45 * night });
  }
}
/** Двері лаунжу: скляні в дерев'яній рамі, відчинені всередину лаунжу (y-сортування з персонажами). */
function drawLoungeDoor() {
  const x = 482, y = LDOOR.y0;
  R(x + 1, y + 1, 19, 1, 'rgba(24,12,30,.25)');
  R(x, y - 27, 21, 28, OUT); R(x + 1, y - 26, 19, 26, '#a8703f'); R(x + 1, y - 26, 19, 1, '#c88a52'); R(x + 19, y - 26, 1, 26, '#7a4a24');
  for (const gy of [y - 24, y - 12]) {
    R(x + 3, gy, 15, 10, '#8ac4e0'); R(x + 3, gy, 15, 2, '#b8e4f8'); R(x + 4, gy + 3, 1, 5, 'rgba(255,255,255,.6)'); R(x + 6, gy + 3, 1, 2, 'rgba(255,255,255,.45)');
  }
  R(x + 16, y - 13, 2, 3, '#e0c080'); R(x + 3, y - 2, 15, 1, '#7a4a24');
  if (AMB.night > 0.3) lights.push({ x: x + 10, y: y - 12, r: 14, c: '#ffd8a0', a: 0.18 * AMB.night });
}
/** Воєнкомат у динаміці: світло у вікнах (під час «допиту» — блимає), ліхтарі біля дверей, прапор. */
function drawVKDynamic() {
  if (!vkOn() || VK.x1 + 30 < VX0 || VK.x0 - 10 > VX1) return;
  const inside = !!(raid && raid.vk && raid.phase === 'inside'), nt = AMB.night;
  VK_WINDOWS.forEach((wx, i) => {
    let lit = nt > 0.35 && hash(i * 7.3 + 1) > 0.3;
    let col = '#ffd98a';
    if (inside) { const ph = Math.floor(time * 7 + i * 1.7); lit = ph % 2 === 0; col = ph % 3 === 0 ? '#ff8a6a' : '#fff0b0'; }
    R(wx, 170, 16, 19, lit ? col : mixHex('#8ab4d8', '#1e2a48', nt));
    if (!lit) { R(wx + 1, 171, 2, 6, 'rgba(255,255,255,.45)'); R(wx + 4, 171, 1, 3, 'rgba(255,255,255,.35)'); }
    else if (inside && i === Math.floor(time * 1.3) % 4) { R(wx + 4, 176, 5, 13, '#5d6b3a'); R(wx + 5, 173, 3, 3, '#3a2a1a'); }   // силует працівника
    R(wx + 7, 170, 2, 19, '#f4efe4'); R(wx, 178, 16, 2, '#f4efe4');
    if (lit) lights.push({ x: wx + 8, y: 180, r: 24, c: inside ? col : '#ffd080', a: 0.55, glow: 0.4 }, { x: wx + 8, y: 214, r: 22, c: '#ffcf80', a: 0.25 });
  });
  for (const lx of [VK.door.x - 15, VK.door.x + 13]) {
    R(lx - 1, 187, 4, 8, OUT); R(lx, 188, 2, 6, AMB.lamps ? '#ffe9a6' : '#c8c0a0'); R(lx - 1, 186, 4, 1, '#2a2a30');
    if (AMB.lamps) lights.push({ x: lx + 1, y: 191, r: 24, c: '#ffd890', a: 0.65, glow: 0.45 });
  }
  const fx = VK.x1 + 9, fy = 118;
  for (let i = 0; i < 16; i++) {
    const wv = Math.round(Math.sin(time * 4 - i * 0.5) * 1.2 * (i / 15));
    R(fx + i, fy + wv, 1, 5, '#2a6ad8'); R(fx + i, fy + 5 + wv, 1, 5, '#ffd83a');
  }
  R(fx, fy, 1, 10, 'rgba(0,0,0,.15)');
}
/** Дерев'яна табличка з текстом (екранна роздільність): закритий лаунж. */
function drawWoodSign(x, y, text) {
  const fs = Math.max(10, Math.round(4 * S)), u = Math.max(2, Math.round(S * 0.6));
  sctx.font = `bold ${fs}px ${FONT}`;
  const tw = sctx.measureText(text).width, bw = Math.round(tw + fs * 1.2), bh = Math.round(fs * 1.6);
  const bx = Math.round(sx(x) - bw / 2), by = Math.round(sy(y) - bh);
  pixelBox(bx, by, bw, bh, u, '#f4dfa8', '#6b3a1c');
  sctx.fillStyle = '#3a1f0e'; sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
  sctx.fillText(text, bx + bw / 2, by + bh / 2 + 1);
}

function drawLamp(x) {
  const lit = AMB.lamps;
  shadowE(x, 247, 5, 1, 0.3);
  R(x - 2, 245, 5, 3, '#24242a'); R(x - 1, 212, 3, 34, '#2e2e36'); R(x, 212, 1, 34, '#4a4a56');
  R(x - 5, 205, 11, 2, '#2e2e36'); R(x - 4, 207, 9, 4, lit ? '#ffe9a6' : '#c8c0a0'); R(x - 3, 211, 7, 1, '#2e2e36');
  if (settings.season === 'winter') R(x - 5, 204, 11, 1, '#ffffff');
  if (lit) {
    lights.push({ x, y: 212, r: 30, c: '#ffd890', a: 0.75, glow: 0.5 });
    lights.push({ x, y: 208, r: 54, c: '#ffb860', a: 0.22 * AMB.night, soft: true });   // v2.5: ореол ліхтаря
    lights.push({ x, y: 236, r: 34, c: '#ffcf80', a: 0.55 });
  }
}
function drawTree(x, base = 244, still = false) {
  const s = settings.season, top = base - 24;
  shadowE(x + 2, base - 1, 13, 3, 0.25);
  if (base === 244) { R(x - 9, 235, 18, 10, OUT); R(x - 8, 236, 16, 8, '#8a6a48'); R(x - 8, 236, 16, 1, '#a88a62'); R(x - 6, 236, 12, 2, s === 'winter' ? '#f4f8ff' : '#5a3a22'); }
  R(x - 1, top, 3, 16, '#6b4426'); R(x - 1, top, 1, 16, '#8a5a34');
  const sway = still ? 0 : Math.round(Math.sin(time * 0.9 + x) * 0.6);
  const cy = top - 8;
  if (s === 'winter') {
    pxLine(x, cy + 10, x - 7, cy - 4, '#5a3a22'); pxLine(x, cy + 8, x + 6, cy - 5, '#5a3a22'); pxLine(x, cy + 6, x + sway, cy - 8, '#5a3a22'); pxLine(x - 4, cy + 2, x - 9, cy - 1, '#5a3a22');
    R(x - 8, cy - 5, 3, 1, '#ffffff'); R(x + 5, cy - 6, 3, 1, '#ffffff'); R(x - 1 + sway, cy - 9, 3, 1, '#ffffff');
  } else {
    const c = s === 'autumn' ? ['#b8452a', '#d9772b', '#e9a23b'] : ['#2c6a2c', '#3f8a3a', '#5fb04a'];
    circ(x + sway, cy, 10, OUT); circ(x + sway, cy, 9, c[0]); circ(x - 3 + sway, cy - 2, 6, c[1]); circ(x + 3 + sway, cy + 1, 5, c[1]);
    circ(x - 4 + sway, cy - 4, 3, c[2]); R(x + 2 + sway, cy - 6, 2, 1, c[2]); R(x + 5 + sway, cy - 1, 1, 1, c[2]);
    if (s === 'summer') { R(x - 5 + sway, cy + 2, 1, 1, '#ff6a8a'); R(x + 5 + sway, cy - 3, 1, 1, '#ff6a8a'); }
  }
}
function drawSeasonProp() {
  const s = settings.season;
  if (s === 'autumn') { // гарбуз
    shadowE(212, 236, 7, 1, 0.25);
    R(206, 228, 12, 8, OUT); R(207, 229, 10, 6, '#e07a20'); R(210, 229, 1, 6, '#b85a10'); R(213, 229, 1, 6, '#b85a10'); R(211, 226, 2, 3, '#4a7a2a');
  } else if (s === 'winter') { // сніговик
    shadowE(287, 243, 7, 1, 0.22);
    circ(286, 238, 5, '#c8d4e4'); circ(286, 238, 4, '#ffffff'); circ(286, 230, 3, '#c8d4e4'); circ(286, 230, 2, '#ffffff');
    R(285, 229, 1, 1, '#222'); R(287, 229, 1, 1, '#222'); R(286, 231, 2, 1, '#ff8a20'); R(283, 226, 7, 2, '#c0392b');
  } else { // клумба
    shadowE(211, 238, 8, 1, 0.22);
    R(204, 232, 14, 6, OUT); R(205, 233, 12, 4, '#8a5a34'); R(206, 229, 2, 3, '#ff6a8a'); R(210, 228, 2, 4, '#ffd84a'); R(214, 229, 2, 3, '#7a9aff'); R(207, 231, 8, 1, '#3f8a3a');
  }
}
function drawPuddles() {
  for (let x = Math.floor(VX0 / 90) * 90; x < VX1; x += 90) {
    const k = hash(x * 0.37), px = x + k * 50, py = k < 0.5 ? 228 + k * 30 : 258 + k * 30, w = 12 + Math.floor(k * 16);
    R(px, py, w, 2, 'rgba(120,150,190,.45)'); R(px + 2, py - 1, w - 4, 1, 'rgba(120,150,190,.35)');
    const ph = (time * 1.5 + px) % 1; R(px + w / 2 - ph * 4, py, 1 + ph * 8, 1, `rgba(220,235,255,${0.5 * (1 - ph)})`);
  }
}

// ---------- роботи, кіт, офіцери, бусик ----------
function drawParts(x0, y0, parts) {
  for (const p of parts) R(x0 + p[0] - 1, y0 + p[1] - 1, p[2] + 2, p[3] + 2, OUT);
  for (const p of parts) R(x0 + p[0], y0 + p[1], p[2], p[3], p[4]);
}
// --------------------------------------------------------------------------
//   v2.3: ПЕРСОНАЖІ у стилі затишного піксель-арту — зовнішність, міміка, анімації
// --------------------------------------------------------------------------
const CH_OUT = '#3b2620';                 // м'який теплий контур замість чорного
const SKINS = ['#f6d3b3', '#eebd94', '#d99d72', '#b87a50', '#8c5a3a'];
const HAIR_COLS = ['#3a2418', '#6a3a1e', '#a8562a', '#e2b45a', '#2c2a3c', '#cfc6bc', '#d8708e', '#4a68c8', '#7a4ab0'];
const HAIR_STYLES = ['short', 'spiky', 'bob', 'long', 'bun', 'curly'];
const ACCESSORIES = ['none', 'cap', 'beanie', 'bow', 'flower', 'headband', 'glasses', 'star'];
const PANTS = ['#4a3a5a', '#3a4a6a', '#5a4030', '#3a4a3a', '#5a3a4a'];
// Фірмові образи: CLAUDE — теплий светр, окуляри, навушники за роботою; GEMINI — космічний синьо-фіолетовий
// із зірковою шпилькою та шарфом; GPT — охайний смарагдовий комбінезон інженера з окулярами-гоглами.
const LOOKS = {
  CLAUDE: { skin: '#f2c49c', hair: '#8a4a24', style: 'curly', top: '#c8743c', trim: '#f4dcb4', pants: '#5a4030',
    acc: 'glasses', outfit: 'sweater', phones: '#7a4a2a' },
  GEMINI: { skin: '#f6d6bc', hair: '#2e2c66', style: 'long', top: '#4f6fe0', trim: '#a07bff', pants: '#2c2a5a',
    acc: 'star', outfit: 'scarf' },
  GPT: { skin: '#d8a47c', hair: '#2a2018', style: 'short', top: '#2fa86a', trim: '#f2f4e8', pants: '#24603e',
    acc: 'goggles', outfit: 'overalls' },
};
/** Стабільний 32-бітний хеш імені (FNV-1a) — однаковий вигляд агента між запусками. */
function nameHash(s) {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
/** Зовнішність персонажа: фірмова для пресетів, згенерована з імені — для кастомних агентів. */
function lookFor(name, color) {
  const key = String(name || '').toUpperCase();
  if (LOOKS[key]) return Object.assign({ key }, LOOKS[key]);
  const h = nameHash(key), b = k => (h >>> k);
  return {
    key, skin: SKINS[b(0) % SKINS.length], hair: HAIR_COLS[b(4) % HAIR_COLS.length],
    style: HAIR_STYLES[b(9) % HAIR_STYLES.length], acc: ACCESSORIES[b(13) % ACCESSORIES.length],
    pants: PANTS[b(17) % PANTS.length], top: color || '#8a9aa8', trim: shade(color || '#8a9aa8', 0.5),
    outfit: ['shirt', 'hoodie', 'vest'][b(21) % 3],
  };
}

// Зачіски: прямокутники [x, y, w, h] у системі 12×18 (голова — рядки 1..8). Бічні — для погляду вправо.
const HAIR = {
  down: {
    short: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 1, 2], [10, 3, 1, 2], [3, 3, 2, 1]],
    spiky: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 1, 2], [10, 3, 1, 2], [2, -1, 1, 1], [5, -1, 2, 1], [9, -1, 1, 1], [6, 3, 2, 1]],
    bob: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 2, 5], [9, 3, 2, 5], [3, 3, 3, 1]],
    long: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 2, 9], [9, 3, 2, 9], [6, 3, 3, 1]],
    bun: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 1, 3], [10, 3, 1, 3], [4, -2, 4, 2], [3, 3, 2, 1]],
    curly: [[2, 0, 8, 1], [1, 1, 10, 3], [0, 2, 1, 4], [11, 2, 1, 4], [2, 4, 1, 1], [9, 4, 1, 1]],
  },
  up: {
    short: [[2, 0, 8, 1], [1, 1, 10, 8]],
    spiky: [[2, 0, 8, 1], [1, 1, 10, 8], [2, -1, 1, 1], [5, -1, 2, 1], [9, -1, 1, 1]],
    bob: [[2, 0, 8, 1], [1, 1, 10, 9]],
    long: [[2, 0, 8, 1], [1, 1, 10, 12]],
    bun: [[2, 0, 8, 1], [1, 1, 10, 8], [4, -2, 4, 2]],
    curly: [[2, 0, 8, 1], [0, 1, 12, 7], [1, 8, 10, 1]],
  },
  side: {
    short: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 4, 4]],
    spiky: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 4, 4], [2, -1, 1, 1], [5, -1, 2, 1], [8, -1, 1, 1]],
    bob: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 5, 6]],
    long: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 5, 6], [1, 9, 4, 3]],
    bun: [[2, 0, 8, 1], [1, 1, 10, 2], [1, 3, 4, 4], [0, -1, 3, 3]],
    curly: [[2, 0, 8, 1], [0, 1, 11, 3], [0, 4, 6, 4]],
  },
};
const NAP_AFTER = 120;      // с безперервного IDLE, після яких персонаж може задрімати на дивані

/** Що зараз «грає» персонаж — з ігрового стану й реального стану ШІ (r.ai). */
function animOf(r) {
  const st = r.ai && r.ai.state;
  if (r.busy) return r.pose === 'sit' ? 'sit' : 'stand';
  if (r.atDesk && r.mode() === 'WORKING') {
    if (st === 'THINKING') return 'think';
    if (st === 'WAITING') return 'wait';
    if (st === 'TOOL_USE') return 'tool';
    return 'type';
  }
  if (st === 'ERROR') return 'panic';
  if (r.pose === 'sleep' || r.pose === 'stretch' || r.pose === 'drink') return r.pose;
  if (r.pose === 'play' || r.pose === 'warm' || r.pose === 'read' || r.pose === 'tap') return r.pose;   // v2.6: меблі
  return r.pose === 'sit' ? 'sit' : 'stand';
}
/** Вертикальний відскок реакції «підстрибнути» (пікселі вгору). */
function reactHop(re) {
  if (!re || re.kind !== 'jump' || re.t > 0.8) return 0;
  return Math.round(Math.abs(Math.sin(re.t / 0.8 * Math.PI * 2)) * 3);
}

function drawRobot(r) {
  const anim = animOf(r), lk = r.look || (r.look = lookFor(r.key, r.color));
  const seated = r.pose === 'sit' || r.pose === 'sleep', walking = r.moving, fr = Math.floor(r.walkT * 8) % 4;
  const re = r.react;
  const bob = (walking && fr % 2 === 1 ? -1 : 0) - reactHop(re) + (anim === 'sleep' && Math.floor(time * 1.1 + r.seed) % 2 ? 1 : 0);
  const jit = r.shake > 0 || anim === 'panic' ? (Math.floor(time * (anim === 'panic' ? 18 : 30)) % 2 ? 1 : -1) : 0;
  const fx = Math.round(r.x) + jit, fy = Math.round(r.y);
  const x0 = fx - 6, y0 = fy - (seated ? 15 : 18) + bob;
  const dir = anim === 'sleep' ? 'down' : r.dir, side = dir === 'left' || dir === 'right', LF = dir === 'left';
  const mx = (x, w) => (LF ? 12 - x - w : x);           // дзеркало для погляду вліво
  const top = lk.top, topD = shade(top, -0.25), topL = shade(top, 0.25), skin = lk.skin;
  if (!seated) shadowE(fx, fy, walking ? 5 + (fr % 2) : 6, 1, 0.3);

  // --- силует (контур малюється під усіма частинами одразу) ---
  const parts = [];
  if (!seated) {
    let l1 = 3, l2 = 3;
    if (walking) { if (fr === 1) l1 = 2; if (fr === 3) l2 = 2; }
    parts.push([3, 15, 2, l1, lk.pants], [7, 15, 2, l2, lk.pants]);
  } else if (!r.atDesk) parts.push([3, 15, 2, 1, lk.pants], [7, 15, 2, 1, lk.pants]);
  parts.push([2, 9, 8, 6, top]);
  // руки: [x, y, w, h] + кисть
  const hands = [];
  const arm = (x, y, h, hx, hy) => { parts.push([x, y, 2, h, topD]); hands.push([hx, hy]); };
  const wave = re && re.kind === 'wave' ? (Math.floor(re.t * 8) % 2) : -1;
  if (anim === 'stretch') { arm(0, 2, 8, 0, 1); arm(10, 2, 8, 10, 1); }
  else if (anim === 'panic') { const w = Math.floor(time * 10) % 2; arm(-1, 3 + w, 7, -1, 2 + w); arm(11, 4 - w, 7, 11, 3 - w); }
  else if (wave >= 0 && !r.atDesk) {
    if (side) arm(mx(5, 2), 3 + wave, 7, mx(5, 2), 2 + wave);
    else { arm(0, 10, 4, 0, 14); arm(10 + wave, 3, 7, 10 + wave, 2); }
  } else if (anim === 'think') {
    const s = Math.floor(time * 5 + r.seed) % 2;
    arm(0, 10, 4, 0, 14); arm(10, 4, 6, 9 + s, 3);     // почухування потилиці
  } else if (anim === 'play') {                         // v2.6: аркада — руки на джойстику й кнопках
    const j = Math.floor(time * 10 + r.seed) % 2;
    arm(0, 8 + j, 3, 1, 7 + j); arm(10, 9 - j, 3, 9, 8 - j);
  } else if (anim === 'warm') {                         // гріє долоні біля каміна
    const s2 = Math.round(Math.sin(time * 2 + r.seed));
    arm(-1, 8 + s2, 3, -1, 7 + s2); arm(11, 8 - s2, 3, 11, 7 - s2);
  } else if (anim === 'read') {                         // тримає розгорнуту книжку
    if (side) arm(mx(6, 2), 10, 3, mx(8, 2), 11);
    else { arm(1, 10, 3, 3, 12); arm(9, 10, 3, 7, 12); }
  } else if (anim === 'tap') {                          // друкує на ноутбуці стоячи
    const ty = Math.floor(time * 9 + r.seed) % 2;
    arm(0, 10 - ty, 3, 1, 9 - ty); arm(10, 9 + ty, 3, 9, 8 + ty);
  } else if (anim === 'drink') {
    const sip = (time * 0.45 + r.seed) % 1 < 0.35;
    r.sip = sip;
    if (side) arm(mx(6, 2), sip ? 8 : 10, sip ? 4 : 3, mx(sip ? 8 : 7, 2), sip ? 7 : 11);
    else { arm(0, 10, 4, 0, 14); arm(9, sip ? 8 : 10, 3, sip ? 7 : 8, sip ? 7 : 11); }
  } else {
    let a1 = 0, a2 = 0;
    if (walking) { a1 = fr === 1 ? 1 : fr === 3 ? -1 : 0; a2 = -a1; }
    if (r.atDesk && (anim === 'type' || anim === 'tool')) {
      const ty = Math.floor(time * (anim === 'tool' ? 13 : 9) + r.seed) % 2; a1 = ty ? -1 : 0; a2 = ty ? 0 : -1;
    }
    if (r.shake > 0) { a1 = -2; a2 = -2; }
    if (side) arm(mx(5, 2), 10 + a1, 4, mx(5, 2), 13 + a1);
    else { arm(0, 10 + a1, 4, 0, 13 + a1); arm(10, 10 + a2, 4, 10, 13 + a2); }
  }
  parts.push([2, 2, 8, 7, skin]);                       // голова
  const hv = dir === 'up' ? 'up' : side ? 'side' : 'down';
  for (const [x, y, w, h] of HAIR[hv][lk.style] || HAIR[hv].short) parts.push([side ? mx(x, w) : x, y, w, h, lk.hair]);
  const working = r.atDesk && r.mode() === 'WORKING';
  if (lk.phones && working) {                           // навушники за роботою
    parts.push([2, -1, 8, 1, lk.phones]);
    if (!side) parts.push([0, 3, 2, 3, lk.phones], [10, 3, 2, 3, lk.phones]);
    else parts.push([mx(4, 3), 3, 3, 3, lk.phones]);
  }
  for (const p of parts) R(x0 + p[0] - 1, y0 + p[1] - 1, p[2] + 2, p[3] + 2, CH_OUT);
  for (const p of parts) R(x0 + p[0], y0 + p[1], p[2], p[3], p[4]);
  for (const [hx, hy] of hands) R(x0 + hx, y0 + hy, 2, 1, skin);
  if (!seated) { R(x0 + 3, y0 + 17, 2, 1, '#2a1c18'); R(x0 + 7, y0 + 17, 2, 1, '#2a1c18'); } // черевики

  // --- одяг ---
  const P = (x, y, w, h, c) => R(x0 + (side ? mx(x, w) : x), y0 + y, w, h, c);
  if (lk.outfit === 'sweater') {                         // в'язаний светр із коміром
    P(3, 9, 6, 1, lk.trim);
    if (dir !== 'up') { P(4, 11, 1, 3, topL); P(7, 11, 1, 3, topL); P(5, 12, 2, 1, topD); }
    P(2, 14, 8, 1, topD);
  } else if (lk.outfit === 'scarf') {                    // зоряний шарф і «космічна» мантія
    P(2, 9, 8, 2, lk.trim);
    if (dir === 'down') { P(7, 11, 2, 3, lk.trim); R(x0 + 7, y0 + 13, 2, 1, shade(lk.trim, -0.25)); }
    else if (side) P(1, 10, 2, 3, lk.trim);
    if (dir !== 'up') { const tw = Math.floor(time * 2 + r.seed) % 2; P(3, 12, 1, 1, tw ? '#fff6c0' : topL); P(5, 14, 1, 1, '#fff6c0'); }
  } else if (lk.outfit === 'overalls') {                 // сорочка + смарагдовий комбінезон
    P(2, 9, 8, 1, lk.trim);
    if (dir === 'down') { P(2, 10, 1, 2, lk.trim); P(9, 10, 1, 2, lk.trim); P(4, 11, 4, 3, topL); P(5, 11, 1, 2, '#d8503a'); P(3, 10, 1, 1, '#e8d070'); P(8, 10, 1, 1, '#e8d070'); }
    else if (dir === 'up') { P(3, 9, 1, 5, topD); P(8, 9, 1, 5, topD); }
    else P(5, 10, 3, 3, topL);
    P(2, 14, 8, 1, '#2a4a36');                           // пояс з інструментами
    if (dir !== 'up') P(side ? 3 : 7, 14, 1, 1, '#c0c8cc');
  } else if (lk.outfit === 'hoodie') {
    P(3, 9, 6, 1, topD); if (dir === 'down') { P(5, 10, 1, 2, lk.trim); P(4, 12, 4, 2, topD); }
  } else if (lk.outfit === 'vest') {
    P(2, 9, 8, 1, lk.trim); if (dir === 'down') { P(5, 10, 2, 5, lk.trim); P(5, 11, 1, 1, topD); P(5, 13, 1, 1, topD); }
  } else {
    P(4, 9, 4, 1, lk.trim); if (dir === 'down') P(5, 10, 2, 1, lk.trim);
  }

  // --- обличчя й міміка ---
  const hairL = shade(lk.hair, 0.3);
  if (dir !== 'up') R(x0 + (side ? mx(3, 3) : 3), y0 + 1, 3, 1, hairL);   // відблиск волосся
  const blink = r.blinkT < 0;
  const talking = r.bubble && r.bubble.kind === 'talk' && Math.floor(time * 6) % 2;
  const happy = re && (re.emote === 'heart' || re.emote === 'smile' || re.kind === 'wave' || re.kind === 'jump');
  const scared = (re && (re.emote === 'sweat' || re.emote === 'alarm')) || r.meek || r.dizzy > 0;   // v2.6: Воєнкомат
  const expr = anim === 'panic' ? 'panic' : anim === 'sleep' ? 'sleep' : happy ? 'happy' : blink ? 'blink'
    : scared ? 'worried' : 'normal';
  const EYE = '#2a1a14', MOUTH = '#a8503e', BLUSH = 'rgba(240,120,110,0.55)';
  if (dir === 'down') {
    const gl = lk.acc === 'glasses';
    if (expr === 'panic') { R(x0 + 3, y0 + 4, 2, 2, '#fffaf0'); R(x0 + 7, y0 + 4, 2, 2, '#fffaf0'); R(x0 + 4, y0 + 5, 1, 1, EYE); R(x0 + 7, y0 + 5, 1, 1, EYE); R(x0 + 5, y0 + 7, 2, 2, '#5a2018'); }
    else if (expr === 'sleep' || expr === 'blink') { R(x0 + 3, y0 + 6, 2, 1, EYE); R(x0 + 7, y0 + 6, 2, 1, EYE); }
    else if (expr === 'happy') { R(x0 + 3, y0 + 5, 2, 1, EYE); R(x0 + 7, y0 + 5, 2, 1, EYE); R(x0 + 3, y0 + 6, 1, 1, EYE); R(x0 + 8, y0 + 6, 1, 1, EYE); }
    else if (gl) { R(x0 + 4, y0 + 5, 1, 1, EYE); R(x0 + 7, y0 + 5, 1, 1, EYE); }
    else { R(x0 + 4, y0 + 5, 1, 2, EYE); R(x0 + 7, y0 + 5, 1, 2, EYE); R(x0 + 4, y0 + 5, 1, 1, '#5a3a30'); }
    if (gl && expr !== 'panic') {                       // круглі окуляри
      const F = '#6a4230';
      R(x0 + 3, y0 + 4, 3, 1, F); R(x0 + 3, y0 + 6, 3, 1, F); R(x0 + 3, y0 + 5, 1, 1, F); R(x0 + 5, y0 + 5, 1, 1, F);
      R(x0 + 6, y0 + 4, 3, 1, F); R(x0 + 6, y0 + 6, 3, 1, F); R(x0 + 8, y0 + 5, 1, 1, F); R(x0 + 6, y0 + 5, 1, 1, F);
      if (Math.floor(time * 0.7 + r.seed) % 5 === 0) R(x0 + 3, y0 + 4, 1, 1, '#fff8e8');   // відблиск скла
    }
    if (expr !== 'panic') {
      if (!gl || expr === 'happy') { R(x0 + 2, y0 + 7, 1, 1, BLUSH); R(x0 + 9, y0 + 7, 1, 1, BLUSH); }
      if (expr === 'happy') { R(x0 + 4, y0 + 7, 4, 1, MOUTH); R(x0 + 5, y0 + 8, 2, 1, '#e07a7a'); }
      else if (expr === 'sleep') R(x0 + 6, y0 + 8, 1, 1, MOUTH);
      else if (expr === 'worried') { R(x0 + 5, y0 + 8, 2, 1, MOUTH); R(x0 + 4, y0 + 7, 1, 1, MOUTH); R(x0 + 7, y0 + 7, 1, 1, MOUTH); }
      else if (talking) R(x0 + 5, y0 + 7, 2, 2, MOUTH);
      else R(x0 + 5, y0 + 8, 2, 1, MOUTH);
    }
  } else if (side) {
    const ex = mx(8, 1);
    if (expr === 'panic') { R(x0 + mx(7, 2), y0 + 4, 2, 2, '#fffaf0'); R(x0 + ex, y0 + 5, 1, 1, EYE); }
    else if (expr === 'sleep' || expr === 'blink' || expr === 'happy') R(x0 + mx(8, 2), y0 + 5 + (expr === 'happy' ? 0 : 1), 2, 1, EYE);
    else R(x0 + ex, y0 + 5, 1, 2, EYE);
    if (lk.acc === 'glasses' && expr !== 'panic') {
      const F = '#6a4230'; R(x0 + mx(7, 3), y0 + 4, 3, 1, F); R(x0 + mx(7, 3), y0 + 7, 3, 1, F); R(x0 + mx(9, 1), y0 + 5, 1, 2, F); R(x0 + mx(4, 3), y0 + 5, 3, 1, F);
    }
    R(x0 + mx(8, 1), y0 + 7, 1, 1, BLUSH);
    R(x0 + mx(9, 1), y0 + 8, 1, 1, talking || expr === 'happy' || expr === 'panic' ? '#e07a7a' : MOUTH);
  }

  // --- аксесуари ---
  const A = (x, y, w, h, c) => R(x0 + (side ? mx(x, w) : x), y0 + y, w, h, c);
  if (lk.acc === 'star' && dir !== 'up') {               // зіркова шпилька GEMINI (мерехтить)
    const st = Math.floor(time * 1.5 + r.seed) % 3 ? '#ffe070' : '#fffbe0';
    A(9, 0, 1, 3, st); A(8, 1, 3, 1, st);
    if (st === '#fffbe0') lights.push({ x: x0 + (side ? mx(9, 1) : 9), y: y0 + 1, r: 5, c: '#ffe070', a: 0.4, glow: 0.3 });
  } else if (lk.acc === 'goggles') {                     // інженерні гогли на лобі
    A(1, 2, 10, 1, '#4a5458'); if (dir !== 'up') { A(3, 2, 2, 1, '#8ae0d0'); A(7, 2, 2, 1, '#8ae0d0'); }
  } else if (lk.acc === 'cap') { A(1, -1, 10, 3, lk.top); A(2, -1, 3, 1, topL); if (dir === 'down') A(1, 2, 10, 1, topD); else if (side) A(8, 2, 4, 1, topD); }
  else if (lk.acc === 'beanie') { A(1, -1, 10, 3, lk.trim); A(1, 1, 10, 1, shade(lk.trim, -0.2)); A(5, -2, 2, 1, '#fff6e8'); }
  else if (lk.acc === 'bow') A(8, -1, 3, 2, '#e8608a');
  else if (lk.acc === 'flower') { A(9, 0, 2, 2, '#ff8ab0'); A(9, 0, 1, 1, '#ffe070'); }
  else if (lk.acc === 'headband') A(1, 2, 10, 1, lk.trim);

  // --- реквізит і ефекти станів ---
  if (anim === 'drink') {                                // чашка кави / паперовий стаканчик
    const h = hands[1] || hands[0], cx = x0 + h[0] + (side ? (LF ? -1 : 1) : -1), cy = y0 + h[1] - 2;
    const mug = r.cup !== 'paper' && r.cup !== 'can';
    R(cx - 1, cy - 1, 4, 5, CH_OUT);
    if (r.cup === 'can') { R(cx, cy, 2, 3, '#e05a5a'); R(cx, cy, 2, 1, '#e8e8f0'); R(cx, cy + 2, 2, 1, '#ffd84a'); }   // v2.6: банка з міні-холодильника
    else { R(cx, cy, 2, 3, mug ? '#f4ecd8' : '#f8f8f0'); R(cx, cy + 1, 2, 1, mug ? '#c8743c' : '#4a8ad8'); }
    if (mug && !r.sip) steam(cx + 1, cy - 1, 2, 0.6);
  }
  if (anim === 'read' && !side && dir !== 'up') {        // v2.6: розгорнута книжка (сторінки гортаються)
    const bx = x0 + 3, by = y0 + 11, flip = Math.floor(time * 0.8 + r.seed) % 6 === 0;
    R(bx - 1, by - 1, 8, 5, CH_OUT); R(bx, by, 6, 3, '#b8452a'); R(bx, by, 3, 3, '#f4ecd8'); R(bx + 3, by, 3, 3, '#fffaf0');
    R(bx + 1, by + 1, 1, 1, '#9a8a7a'); R(bx + 4, by + 1, 1, 1, '#9a8a7a'); if (flip) R(bx + 3, by - 1, 2, 1, '#fffaf0');
  }
  if (r.busy && raid && raid.r === r && raid.phase === 'escape') {   // v2.6: краплі поту під час втечі
    const ph = (time * 2.4 + r.seed) % 1;
    R(x0 + 11, y0 + 1 + Math.floor(ph * 5), 1, 2, '#7ac8ff'); R(x0 - 1, y0 + 3 + Math.floor(((ph + 0.5) % 1) * 5), 1, 2, '#7ac8ff');
  }
  if (anim === 'think') {                                // хмаринка думок із «…»
    const cx = fx + 7, cy = y0 - 7, lt = '#fffaf0';
    R(cx - 6, cy + 3, 4, 4, CH_OUT); R(cx - 8, cy + 6, 3, 3, CH_OUT);          // хвостик-кружечки
    R(cx - 4, cy - 3, 9, 6, CH_OUT); R(cx - 3, cy - 4, 7, 8, CH_OUT);          // заокруглений контур
    R(cx - 3, cy - 2, 7, 4, lt); R(cx - 2, cy - 3, 5, 6, lt);
    R(cx - 5, cy + 4, 2, 2, lt); R(cx - 7, cy + 7, 1, 1, lt);
    const n = Math.floor(time * 2.5 + r.seed) % 4;
    for (let i = 0; i < 3; i++) R(cx - 3 + i * 3, cy, 1, 1, i < n ? '#5a3a30' : '#b8a898');
  }
  if (anim === 'panic') {                                // піт та іскри при помилці
    const ph = (time * 1.6 + r.seed) % 1;
    g.globalAlpha = 1 - ph * 0.7;
    R(x0 + 11, y0 + 1 + Math.floor(ph * 5), 1, 2, '#7ac8ff'); R(x0 - 1, y0 + 3 + Math.floor(((ph + 0.5) % 1) * 5), 1, 2, '#7ac8ff');
    g.globalAlpha = 1;
    for (let i = 0; i < 4; i++) {
      if (hash(Math.floor(time * 12) + i * 7 + r.seed) < 0.5) continue;
      const ang = hash(i * 13 + Math.floor(time * 6) + r.seed) * Math.PI * 2, d = 8 + hash(i + Math.floor(time * 9)) * 3;
      const sx2 = fx + Math.round(Math.cos(ang) * d), sy2 = y0 + 4 + Math.round(Math.sin(ang) * d * 0.7);
      R(sx2, sy2, 1, 1, '#fff4a0'); R(sx2 - 1, sy2, 1, 1, '#ffb040'); R(sx2 + 1, sy2, 1, 1, '#ffb040');
      lights.push({ x: sx2, y: sy2, r: 5, c: '#ffb040', a: 0.5, glow: 0.4 });
    }
  }
  // відсвіт монітора на потилиці працюючого персонажа
  if (working && !r.busy) {
    const fl = 0.35 + 0.25 * Math.sin(time * 9 + r.seed) + (hash(Math.floor(time * 14) + r.seed) > 0.85 ? 0.2 : 0);
    const c = hash(Math.floor(time * 3) + r.seed) > 0.5 ? '90,255,208' : '106,200,255';
    R(x0 + 1, y0 + 1, 10, 1, `rgba(${c},${fl})`); R(x0 + 2, y0 + 2, 8, 1, `rgba(${c},${fl * 0.5})`);
    R(x0 + 2, y0 + 9, 8, 1, `rgba(${c},${fl * 0.35})`);
  }
}
function drawCat() {
  const c = cat, fx = Math.round(c.x), fy = Math.round(c.y), L = c.dir === 'left';
  const O = '#e0802c', OD = '#a8521a', OL = '#f6b060', Wc = '#fff0dc';
  const x0 = fx - 6, y0 = fy - 9 - catHop(), CWD = 13;   // v2.3: підскок після погладжування
  const P = (x, y, w, h) => [L ? CWD - x - w : x, y, w, h];
  const fill = (list) => {
    for (const [x, y, w, h] of list) R(x0 + x - 1, y0 + y - 1, w + 2, h + 2, OUT);
    for (const [x, y, w, h, col] of list) R(x0 + x, y0 + y, w, h, col);
  };
  const st = c.state;
  shadowE(fx, fy, st === 'sleep' ? 7 : 6, 1, 0.3);
  const fr = Math.floor(c.walkT * 10) % 4, tw = Math.floor(time * 2.2) % 2;
  if (st === 'sleep') {
    const br = Math.floor(time * 1.2) % 2; // дихання
    fill([[...P(1, 4 - br, 10, 5 + br), O], [...P(8, 3, 4, 4), O], [...P(8, 2, 1, 1), O], [...P(11, 2, 1, 1), O], [...P(0, 7, 9, 2), O]]);
    R(x0 + P(3, 5, 1, 2)[0], y0 + 5 - br, 1, 2, OD); R(x0 + P(5, 5, 1, 2)[0], y0 + 5 - br, 1, 2, OD);
    R(x0 + P(9, 5, 2, 1)[0], y0 + 5, 2, 1, OD); // закриті очі
    R(x0 + P(0, 8, 3, 1)[0], y0 + 8, 3, 1, Wc); // кінчик хвоста
    // Z-z-z
    for (let i = 0; i < 2; i++) {
      const ph = (time * 0.5 + i * 0.5) % 1, zx = fx + (L ? -5 : 5) + Math.round(Math.sin(ph * 6) * 2), zy = fy - 10 - Math.floor(ph * 10);
      g.globalAlpha = 1 - ph; R(zx, zy, 3, 1, '#f4f0ff'); R(zx + 1, zy + 1, 1, 1, '#f4f0ff'); R(zx, zy + 2, 3, 1, '#f4f0ff'); g.globalAlpha = 1;
    }
    return;
  }
  if (st === 'scratch') {   // v2.6: стоїть на задніх лапах і дряпає стовпчик (по черзі лапками)
    const a = Math.floor(time * 7) % 2;
    fill([[...P(4, -1, 4, 9), O], [...P(4, -6, 5, 5), O], [...P(4, -7, 1, 1), O], [...P(8, -7, 1, 1), O],
      [...P(3, -4 + a, 1, 3), O], [...P(9, -4 - a + 1, 1, 3), O], [...P(0, 6, 4, 1), O], [...P(4, 8, 2, 1), Wc], [...P(7, 8, 2, 1), Wc]]);
    R(x0 + P(5, 1, 2, 3)[0], y0 + 1, 2, 3, Wc); R(x0 + P(5, -5, 1, 1)[0], y0 - 5, 1, 1, OD); R(x0 + P(7, -5, 1, 1)[0], y0 - 5, 1, 1, OD);
    if (a) R(fx + (L ? -6 : 4), fy - 14, 1, 1, '#d8b878');
    return;
  }
  if (st === 'eat') {       // v2.6: схилився над мискою й хрумтить (голова кивається)
    const ch = Math.floor(time * 6) % 2;
    fill([[...P(0, 7, 5, 1), O], [...P(0, 6, 1, 1), O], [...P(3, 3, 5, 6), O], [...P(7, 3 + ch, 5, 4), O], [...P(7, 2 + ch, 1, 1), O], [...P(11, 2 + ch, 1, 1), O], [...P(6, 8, 2, 1), Wc]]);
    R(x0 + P(9, 4 + ch, 2, 1)[0], y0 + 4 + ch, 2, 1, OD); R(x0 + P(10, 6 + ch, 2, 1)[0], y0 + 6 + ch, 2, 1, Wc);
    R(x0 + P(4, 4, 1, 2)[0], y0 + 4, 1, 2, OD);
    if (ch) R(x0 + P(12, 8, 1, 1)[0], y0 + 8, 1, 1, '#9a5a2a');   // крихта
    return;
  }
  const sitting = st !== 'walk';
  let parts;
  if (!sitting) {
    const lu = k => (c.moving && ((fr + k) % 4 === 1) ? -1 : 0);
    parts = [
      [...P(0, 1 + tw, 1, 3), O], [...P(1, 3, 1, 2), O],
      [...P(1, 4, 8, 4), O],
      [...P(7, 1, 5, 5), O], [...P(7, 0, 1, 1), O], [...P(11, 0, 1, 1), O],
      [...P(2, 8 + lu(0), 1, 1), O], [...P(4, 8 + lu(2), 1, 1), O], [...P(7, 8 + lu(1), 1, 1), O], [...P(9, 8 + lu(3), 1, 1), O],
    ];
  } else {
    parts = [
      [...P(0, 7, 5, 1), O], [...P(0, 6, 1, 1), O],
      [...P(3, 3, 5, 6), O],
      [...P(6, 0, 5, 5), O], [...P(6, -1, 1, 1), O], [...P(10, -1, 1, 1), O],
      [...P(6, 8, 2, 1), Wc],
    ];
    if (st === 'groom' && Math.floor(time * 3) % 2) parts.push([...P(9, 3, 1, 2), Wc]);
  }
  fill(parts);
  const hx = sitting ? 6 : 7, hy = sitting ? 0 : 1;
  const px = (x, w = 1) => x0 + (L ? CWD - x - w : x);
  R(px(hx + 1), y0 + hy, 1, 1, OD); R(px(hx + 2), y0 + hy, 1, 1, OD); // смужки на лобі
  if (!sitting) { R(px(3), y0 + 4, 1, 2, OD); R(px(5), y0 + 4, 1, 2, OD); R(px(3, 4), y0 + 7, 4, 1, Wc); R(px(1), y0 + 4, 1, 1, OL); }
  else { R(px(4), y0 + 4, 1, 2, OD); R(px(4), y0 + 7, 1, 1, OD); R(px(5, 2), y0 + 5, 2, 2, Wc); }
  const eyeX = hx + 3;
  R(px(eyeX), y0 + hy + 1, 1, c.blinkT < 0 || st === 'purr' ? 1 : 1, c.blinkT < 0 || st === 'purr' ? OD : '#2a5a1a');
  R(px(hx + 4), y0 + hy + 3, 1, 1, '#ff8aa0'); R(px(hx + 2, 2), y0 + hy + 3, 2, 1, Wc);
  if (st === 'purr') { // сердечка
    const ph = (time * 0.7) % 1, hx2 = fx + (L ? -3 : 3), hy2 = fy - 12 - Math.floor(ph * 8);
    g.globalAlpha = 1 - ph; R(hx2, hy2, 1, 1, '#ff6a8a'); R(hx2 + 2, hy2, 1, 1, '#ff6a8a'); R(hx2, hy2 + 1, 3, 1, '#ff6a8a'); R(hx2 + 1, hy2 + 2, 1, 1, '#ff6a8a'); g.globalAlpha = 1;
  }
}
function drawOfficer(o) {
  const fr = Math.floor((o.walkT || 0) * 8) % 4, walking = o.moving, bob = walking && fr % 2 ? -1 : 0;
  const fx = Math.round(o.x), fy = Math.round(o.y), x0 = fx - 6, y0 = fy - 20 + bob;
  const U = '#5d6b3a', UD = '#414c26', UL = '#7d8c50', SK = o.variant ? '#c89070' : '#f0c8a0', CAP = '#39421f';
  shadowE(fx, fy, 6, 1, 0.3);
  let l1 = 3, l2 = 3; if (walking) { if (fr === 1) l1 = 2; if (fr === 3) l2 = 2; }
  const parts = [[3, 17, 2, l1, '#2a2418'], [7, 17, 2, l2, '#2a2418'], [1, 10, 10, 7, U]];
  const a = walking ? (fr === 1 ? 1 : fr === 3 ? -1 : 0) : 0;
  const side = o.dir === 'left' || o.dir === 'right';
  if (side) parts.push([5, 10 + a, 2, 5, UD]);
  else parts.push([-1, 10 + a, 2, 5, UD], [11, 10 - a, 2, 5, UD]);
  parts.push([2, 3, 8, 7, SK]);
  if (o.variant) parts.push([1, 1, 10, 3, CAP], [0, 2, 3, 2, CAP]); // берет
  else parts.push([1, 1, 10, 3, CAP], [2, 0, 8, 1, CAP]);           // кепі
  drawParts(x0, y0, parts);
  // піксельний камуфляж, пасок, шеврон
  R(x0 + 2, y0 + 11, 2, 1, UD); R(x0 + 6, y0 + 13, 2, 1, UL); R(x0 + 8, y0 + 11, 1, 2, UD); R(x0 + 3, y0 + 14, 2, 1, UL); R(x0 + 9, y0 + 14, 1, 1, UD);
  R(x0 + 1, y0 + 15, 10, 1, '#2a2418'); R(x0 + 5, y0 + 15, 2, 1, '#9a8a5a');
  R(x0 + 1, y0 + 11, 1, 1, '#3a7ad8'); R(x0 + 1, y0 + 12, 1, 1, '#f0d040');
  if (!o.variant) { R(x0 + 2, y0 + 3, 8, 1, '#2a2e18'); R(x0 + 5, y0 + 1, 2, 1, '#c0a040'); } else R(x0 + 8, y0 + 2, 1, 1, '#c0a040');
  if (o.dir === 'down') {
    R(x0 + 4, y0 + 6, 1, 1, '#222'); R(x0 + 7, y0 + 6, 1, 1, '#222'); R(x0 + 5, y0 + 8, 2, 1, '#8a5a3a');
    if (o.variant) { R(x0 + 3, y0 + 5, 2, 1, '#3a2a1a'); R(x0 + 7, y0 + 5, 2, 1, '#3a2a1a'); }
  } else if (o.dir === 'up') {
    R(x0 + 2, y0 + 4, 8, 4, o.variant ? '#2a1a10' : '#6a4a2a');
  } else {
    const L2 = o.dir === 'left';
    R(x0 + (L2 ? 3 : 8), y0 + 6, 1, 1, '#222'); R(x0 + (L2 ? 7 : 2), y0 + 4, 3, 4, o.variant ? '#2a1a10' : '#6a4a2a');
  }
  // папка / планшет у руках
  const L2 = o.dir === 'left';
  let ix = side ? (L2 ? x0 - 2 : x0 + 9) : x0 + 3, iy = y0 + (o.show ? 9 : 12);
  if (o.item === 'folder') {
    R(ix - 1, iy - 1, 7, 7, OUT); R(ix, iy, 5, 5, '#8a5a2a'); R(ix + 1, iy + 1, 3, 3, '#f4f0e6'); R(ix + 1, iy + 2, 3, 1, '#9aa6b0'); R(ix + 2, iy - 1, 1, 1, '#c0c0c0');
  } else {
    R(ix - 1, iy - 1, 7, 6, OUT); R(ix, iy, 5, 4, '#1d1d24'); R(ix + 1, iy + 1, 3, 2, Math.floor(time * 2) % 2 ? '#6ad0ff' : '#5ac0ef');
    lights.push({ x: ix + 2, y: iy + 2, r: 9, c: '#6ad0ff', a: 0.4, glow: 0.3 });
  }
}
const GLYPHS = {
  'Т': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'Ц': ['10010', '10010', '10010', '10010', '10010', '11111', '00001'],
  'К': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  // v2.6: вивіска «ВОЄНКОМАТ»
  'В': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'О': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'Є': ['01110', '10001', '10000', '11110', '10000', '10001', '01110'],
  'Н': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'М': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  'А': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
};
function pixText(str, x, y, sc, col, sh) {
  for (const pass of [0, 1]) {
    let cx = x;
    for (const ch of str) {
      const gl = GLYPHS[ch];
      if (gl) for (let r = 0; r < gl.length; r++) for (let c = 0; c < 5; c++) if (gl[r][c] === '1') {
        if (pass === 0) R(cx + c * sc + 1, y + r * sc + 1, sc, sc, sh); else R(cx + c * sc, y + r * sc, sc, sc, col);
      }
      cx += 5 * sc + sc;
    }
  }
}
function drawVan(v) {
  const x = Math.round(v.x), y = Math.round(v.y);
  const K = '#6b7046', KD = '#4b5030', KL = '#8a8f5e', KLL = '#a3a874';
  shadowE(x + 50, y + 35, 53, 3, 0.38);
  // корпус
  R(x - 1, y - 1, 82, 32, OUT); R(x + 79, y + 5, 22, 26, OUT);
  R(x, y, 80, 30, K); R(x, y, 80, 1, KLL); R(x, y + 1, 80, 2, KL); R(x, y + 24, 80, 6, KD); R(x, y + 23, 80, 1, shade(K, -0.15));
  for (let k = 0; k < 6; k++) R(x + 4 + hash(k * 3.3) * 70, y + 5 + hash(k * 1.9) * 16, 3, 1, KD); // потертості
  // кабіна
  R(x + 80, y + 6, 20, 24, K); R(x + 80, y + 6, 20, 1, KLL); R(x + 80, y + 7, 20, 1, KL);
  R(x + 81, y + 8, 13, 8, '#26323e'); R(x + 82, y + 9, 3, 2, '#7a9ab8'); R(x + 94, y + 8, 5, 8, '#1e2830');
  R(x + 80, y + 24, 20, 6, KD); R(x + 86, y + 18, 3, 1, '#222');
  R(x + 98, y + 18, 2, 3, '#ffe9a0'); R(x, y + 16, 2, 4, '#e03a2a');
  R(x + 97, y + 26, 5, 3, '#2a2a2a'); R(x - 3, y + 26, 5, 3, '#2a2a2a'); // бампери
  // напис ТЦК
  pixText('ТЦК', x + 46, y + 6, 2, '#f4f0e0', '#2a2e18');
  // зсувні двері (відкриваються назад)
  const dx = x + 22 - Math.round(v.door * 20);
  if (v.door > 0) { R(x + 22, y + 4, 22, 21, '#14120e'); R(x + 24, y + 15, 18, 3, '#2e2a22'); R(x + 22, y + 4, 22, 1, '#000'); }
  R(dx - 1, y + 3, 24, 23, OUT); R(dx, y + 4, 22, 21, K); R(dx, y + 4, 22, 1, KL); R(dx + 21, y + 4, 1, 21, KD);
  R(dx + 3, y + 6, 16, 6, '#26323e'); R(dx + 4, y + 7, 3, 2, '#7a9ab8'); R(dx + 3, y + 16, 4, 1, '#1a1a1a');
  // проблискові маячки
  const ph = Math.floor(time * 10) % 6, onA = ph === 0 || ph === 2, onB = ph === 3 || ph === 5;
  R(x + 50, y - 4, 8, 4, OUT); R(x + 51, y - 4, 6, 3, onA ? '#8ab8ff' : '#1e3a8a');
  R(x + 66, y - 4, 8, 4, OUT); R(x + 67, y - 4, 6, 3, onB ? '#8ab8ff' : '#1e3a8a');
  R(x + 58, y - 2, 8, 2, '#2a2a30');
  if (onA) lights.push({ x: x + 54, y: y - 2, r: 44, c: '#3a70ff', a: 0.9, glow: 0.7 });
  if (onB) lights.push({ x: x + 70, y: y - 2, r: 44, c: '#3a70ff', a: 0.9, glow: 0.7 });
  if (AMB.night > 0.3) lights.push({ x: x + 112, y: y + 22, r: 30, c: '#fff0b0', a: 0.6, glow: 0.3 });
  // колеса
  for (const wx of [x + 7, x + 80]) {
    R(wx - 1, y + 25, 15, 11, OUT); R(wx, y + 26, 13, 9, '#1e1e22'); R(wx + 3, y + 28, 7, 5, '#7a7a80'); R(wx + 4, y + 29, 5, 3, '#5a5a60');
    const k = Math.floor(v.wheel / 3) % 4, o = [[0, 0], [1, 0], [1, 1], [0, 1]][k];
    R(wx + 5 + o[0] * 2, y + 29 + o[1] * 2, 1, 1, '#2a2a30');
  }
}

// ==========================================================================
//   ОСВІТЛЕННЯ (2D-«шейдери»)
// ==========================================================================
function radial(c2d, l, a) {
  const gr = c2d.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
  gr.addColorStop(0, l.c); gr.addColorStop(1, 'rgba(0,0,0,0)');
  c2d.globalAlpha = clamp(a, 0, 1); c2d.fillStyle = gr; c2d.fillRect(l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
}
// v2.5: «pixel-glow» — ступінчасті кільця світла (як у піксельних іграх), а не гладкий градієнт
const GLOW_STEPS = [[0, 1], [0.3, 1], [0.31, 0.62], [0.55, 0.62], [0.56, 0.32], [0.78, 0.32], [0.79, 0.12], [1, 0]];
const rgbaCache = new Map();
function rgbaOf(hex, a) {
  let rgb = rgbaCache.get(hex);
  if (!rgb) { rgb = hex[0] === '#' && hex.length === 7 ? hexRGB(hex).join(',') : null; rgbaCache.set(hex, rgb); }
  return rgb ? `rgba(${rgb},${a})` : hex;
}
function pixelGlow(c2d, l, a) {
  if (!(l.c[0] === '#' && l.c.length === 7)) { radial(c2d, l, a); return; }
  const gr = c2d.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
  for (const [o, k] of GLOW_STEPS) gr.addColorStop(o, rgbaOf(l.c, k));
  c2d.globalAlpha = clamp(a, 0, 1); c2d.fillStyle = gr; c2d.fillRect(l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
}
function lightingPass() {
  const A = AMB;
  // 1) lightmap: амбієнт (вулиця / інтер'єр) + джерела світла
  lctx.setTransform(1, 0, 0, 1, 0, 0);
  lctx.globalCompositeOperation = 'source-over'; lctx.globalAlpha = 1;
  lctx.fillStyle = rgbStr(A.out); lctx.fillRect(0, 0, WW, WH);
  lctx.setTransform(1, 0, 0, 1, OFFX, OFFY);
  const wl = Math.min(VX0, 0);
  const bk = blackoutK();   // v2.4: вимкнення світла — інтер'єр темніє, стельові світильники гаснуть
  lctx.fillStyle = rgbStr(bk > 0 ? mixRGB(A.inn, [40, 32, 62], bk * (0.55 + 0.32 * A.night)) : A.inn);
  const lounge = LAY.loungeOpen();
  lctx.fillRect(wl, 0, (lounge ? LBLD_R : BLD_R) - wl, 220);   // v2.6: лаунж — під дахом
  lctx.globalCompositeOperation = 'lighter';
  if (A.night > 0.15 && bk < 1) { // стельові світильники
    const k = A.night * (1 - bk);
    const pools = DESKS.map(d => ({ x: d.x + d.w / 2, y: d.y + 8, r: 58, c: '#ffe2b8', a: 0.38 * k }));
    pools.push({ x: 410, y: 100, r: 70, c: '#ffe8c8', a: 0.36 * k }, { x: 412, y: 186, r: 52, c: '#ffc890', a: 0.4 * k }, { x: 320, y: 150, r: 50, c: '#ffe2b8', a: 0.25 * k });
    if (lounge) pools.push({ x: 545, y: 110, r: 64, c: '#ffd8a8', a: 0.34 * k }, { x: 545, y: 182, r: 56, c: '#ffc890', a: 0.36 * k });
    for (let x = -60; x > wl - 60; x -= 110) pools.push({ x, y: 120, r: 70, c: '#ffd8a0', a: 0.3 * k });
    for (const p of pools) radial(lctx, p, p.a);
  }
  for (const l of lights) radial(lctx, l, l.a);
  lctx.globalAlpha = 1; lctx.globalCompositeOperation = 'source-over';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(lightCv, 0, 0);
  // 2) screen: сонячні промені з пилинками + сяйво джерел
  ctx.globalCompositeOperation = 'screen';
  ctx.setTransform(1, 0, 0, 1, OFFX, OFFY);
  drawSunRays();
  const gk = 0.45 + 0.55 * A.night;
  for (const l of lights) if (l.glow) pixelGlow(ctx, { x: l.x, y: l.y, r: l.r * 0.8, c: l.c }, l.glow * gk);
  // v2.5: другий, ширший і м'якший шар сяйва увечері та вночі (екрани, лампи, ліхтарі)
  if (A.night > 0.25) for (const l of lights) if (l.glow) radial(ctx, { x: l.x, y: l.y, r: l.r * 1.7, c: l.c }, l.glow * 0.3 * A.night);
  radial(ctx, { x: 240, y: 20, r: 64, c: '#ff8a30' }, 0.16 + 0.3 * A.night); // неонова вивіска
  if (officeEv.flash > 0) { // v2.4: м'який спалах блискавки
    ctx.globalAlpha = Math.min(1, officeEv.flash) * 0.32; ctx.fillStyle = '#dfe8ff';
    ctx.fillRect(VX0 - 2, VY0 - 2, VX1 - VX0 + 4, VY1 - VY0 + 4);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}
function drawSunRays() {
  const wn = weatherNow(), k = AMB.day * (wn === 'clear' ? 1 : wn === 'snow' ? 0.3 : 0) * (1 - blackoutK() * 0.5);
  if (k < 0.05) return;
  const lean = clamp((AMB.h - 13) * -5, -26, 26) + 18, L = 80;
  const warm = AMB.golden > 0.3 ? '255,205,140' : '255,240,190';
  for (const w of WINDOWS) {
    const top = w.y + w.h + 2;
    const gr = ctx.createLinearGradient(0, top, 0, top + L);
    gr.addColorStop(0, `rgba(${warm},${0.3 * k})`); gr.addColorStop(1, `rgba(${warm},0)`);
    ctx.fillStyle = gr; ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.moveTo(w.x + 2, top); ctx.lineTo(w.x + w.w - 2, top);
    ctx.lineTo(w.x + w.w - 2 + lean, top + L); ctx.lineTo(w.x + 2 + lean, top + L); ctx.closePath(); ctx.fill();
    for (let i = 0; i < 18; i++) { // плаваючі пилинки
      const u = hash(i * 3.7 + w.x), v = (hash(i * 1.3 + w.x) + time * 0.025 * (0.5 + hash(i + 9))) % 1;
      const px = w.x + 3 + u * (w.w - 6) + v * lean + Math.sin(time * 0.7 + i) * 2, py = top + v * L + Math.sin(time * 0.5 + i * 2) * 1.5;
      const a = k * 0.9 * (1 - v) * (0.55 + 0.45 * Math.sin(time * 2 + i * 1.7));
      if (a > 0.05) { ctx.fillStyle = `rgba(255,250,225,${a})`; ctx.fillRect(Math.round(px), Math.round(py), 1, 1); }
    }
  }
}

// ==========================================================================
//   ЕКРАН: адаптивний повноекранний масштаб
// ==========================================================================
const sx = x => OX + (x + OFFX) * S, sy = y => OY + (y + OFFY) * S;
function resize() {
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(innerWidth * dpr)), ch = Math.max(1, Math.round(innerHeight * dpr));
  screenCv.width = cw; screenCv.height = ch;
  // цілий масштаб, якщо він не «з'їдає» більше чверті сцени; світ добудовується до країв вікна
  const s = Math.min(cw / W, ch / H), si = Math.floor(s);
  S = si >= 1 && si / s >= 0.75 ? si : s;
  WW = Math.ceil(cw / S); WH = Math.ceil(ch / S);
  OFFY = Math.floor((WH - H) * 0.4);
  VY0 = -OFFY; VY1 = WH - OFFY;
  OX = Math.floor((cw - WW * S) / 2); OY = Math.floor((ch - WH * S) / 2);
  // v2.6: статичний шар — на весь світ (крило-архів … Воєнкомат), камера панорамує його по x
  const hx = homeCamX();
  SX0 = Math.min(WORLD_X0, hx); SX1 = Math.max(WORLD_X1, hx + WW);
  for (const c of [world, lightCv]) { c.width = WW; c.height = WH; }
  staticCv.width = SX1 - SX0; staticCv.height = WH;
  cam.x = cam.x == null || cam.mode === 'home' ? hx : clamp(cam.x, SX0, SX1 - WW);
  applyCam();
  const vg = sctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.38, cw / 2, ch / 2, Math.hypot(cw, ch) * 0.55);
  vg.addColorStop(0, 'rgba(26,10,16,0)'); vg.addColorStop(0.6, 'rgba(26,10,16,0.35)'); vg.addColorStop(1, 'rgba(26,10,16,1)');
  vignette = vg;
  buildStatic();
}
let resizeT = 0;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(resize, 60); });

// ==========================================================================
//   v2.6: КАМЕРА — панорамування світу (коліщатко, перетягування, ← →), слідування за сценкою
// ==========================================================================
// mode: home — показ офісу (+ лаунжу); user — куди відвів користувач (goal — плавний перехід);
// raid — камера стежить за бусиком / Воєнкоматом / утікачем, після сценки — назад додому.
const cam = { x: null, mode: 'home', goal: null, drag: null, dragged: false };
/** Ліва межа «домашнього» кадру: зал (+ лаунж) по центру, якщо вміщується, інакше — центр залу. */
function homeCamX() {
  const right = LAY.loungeOpen() ? LBLD_R : BLD_R;
  return Math.floor((WW >= right + 8 ? right / 2 : W / 2) - WW / 2);
}
function applyCam() {
  VX0 = Math.round(cam.x); VX1 = VX0 + WW; OFFX = -VX0;
}
function camClamp(x) { return clamp(x, SX0, Math.max(SX0, SX1 - WW)); }
/** Ширина вільної (не закритої панеллю) частини кадру у світових одиницях — щоб ціль не ховалася під панеллю. */
function freeViewW() {
  const pw = !settings.collapsed ? Number(panel.offsetWidth) || 0 : 0;
  return clamp(WW - (pw + 20) * (window.devicePixelRatio || 1) / S, WW * 0.45, WW);
}
/** Куди дивитися під час сценки «Звільнити» (null — додому). */
function raidFocus() {
  const z = raid;
  if (!z || !z.vk) return null;
  const ph = z.phase;
  if (ph === 'drive') return z.van.x + 50;
  if (ph === 'park' || ph === 'unload' || ph === 'inside' || ph === 'talk' || ph === 'brawl' || ph === 'after') return VK.door.x;
  if (ph === 'escape' || ph === 'meek') return z.r.x;
  return null;
}
/** v2.7: камера стежить за персонажем (подвійний клік); ручний рух камери або клік по порожньому — відкріплює. */
function camFollow(r) {
  if (!r || !robots.includes(r)) return null;
  cam.mode = 'follow'; cam.follow = r; cam.goal = null;
  officeNote(`🎥 Камера стежить за ${r.name} — клік по порожньому місцю або рух камери відкріплює`);
  return cam.mode;
}
function camUnfollow() {
  if (cam.mode !== 'follow') return false;
  cam.mode = 'user'; cam.follow = null; cam.goal = null;
  return true;
}
function updateCamera(dt) {
  if (cam.mode === 'raid' && !raid) cam.mode = 'home';
  if (cam.mode === 'follow' && (!cam.follow || !robots.includes(cam.follow))) { cam.mode = 'home'; cam.follow = null; }
  let target = null;
  if (cam.mode === 'home') target = homeCamX();
  else if (cam.mode === 'follow') target = cam.follow.x - freeViewW() / 2;
  else if (cam.mode === 'raid') { const f = raidFocus(); target = f == null ? homeCamX() : f - freeViewW() / 2; }
  else if (cam.goal != null) target = cam.goal;
  if (target != null) {
    target = camClamp(target);
    const d = target - cam.x;
    cam.x = Math.abs(d) < 0.5 ? target : cam.x + d * Math.min(1, dt * 2.6);
    if (cam.mode === 'user' && Math.abs(d) < 0.5) cam.goal = null;
  }
  cam.x = camClamp(cam.x);
  applyCam();
}
/** Панорамування користувачем (світові одиниці). */
function panCamera(dx) {
  cam.mode = 'user'; cam.goal = null; cam.follow = null;   // v2.7: ручний рух відкріплює стеження
  cam.x = camClamp(cam.x + dx);
  applyCam();
  return cam.x;
}
/** Плавно показати місце: 'home' — офіс, 'vk' — Воєнкомат. */
function camShow(where) {
  if (where === 'home') { cam.mode = 'home'; cam.goal = null; }
  else { cam.mode = 'user'; cam.goal = camClamp((where === 'vk' ? VK.door.x : where) - freeViewW() / 2); }
  return cam.mode;
}

// ==========================================================================
//   ОВЕРЛЕЙ: неон, таблички, хмаринки (екранна роздільність)
// ==========================================================================
function pixelBox(x, y, w, h, u, fill, stroke) {
  sctx.fillStyle = 'rgba(0,0,0,.28)';
  sctx.fillRect(x + u, y + u * 2, w - u, h - u);
  sctx.fillStyle = stroke;
  sctx.fillRect(x + u, y, w - 2 * u, h); sctx.fillRect(x, y + u, w, h - 2 * u);
  sctx.fillStyle = fill;
  sctx.fillRect(x + 2 * u, y + u, w - 4 * u, h - 2 * u); sctx.fillRect(x + u, y + 2 * u, w - 2 * u, h - 4 * u);
}
function wrap(text, maxW) {
  const words = text.split(' '), lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (cur && sctx.measureText(t).width > maxW) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}
// хмаринка: x — центр, y — нижній край (координати ядра)
function drawBubble(x, y, text, opt = {}) {
  const u = Math.max(2, Math.round(S * 0.7));
  const fs = Math.max(11, Math.round(5 * S));
  sctx.font = `bold ${fs}px ${FONT}`;
  const lines = wrap(text, 92 * S), lh = Math.round(fs * 1.2);
  const tw = Math.max(...lines.map(l => sctx.measureText(l).width));
  const pad = Math.round(fs * 0.55);
  const bw = Math.round(tw + pad * 2 + u * 2), bh = Math.round(lines.length * lh + pad * 1.2 + u * 2);
  const ax = sx(x), tail = u * 3;
  let bx = Math.round(ax - bw / 2), by = Math.round(sy(y) - bh - tail);
  bx = clamp(bx, u, screenCv.width - bw - u); by = Math.max(u, by);
  const fill = opt.fill || '#ffffff', stroke = opt.stroke || '#2a2238';
  pixelBox(bx, by, bw, bh, u, fill, stroke);
  const tx = clamp(Math.round(ax), bx + 4 * u, bx + bw - 4 * u), ty = by + bh - u;
  sctx.fillStyle = stroke;
  sctx.fillRect(tx - 2 * u, ty, 4 * u, 2 * u); sctx.fillRect(tx - u, ty + 2 * u, 2 * u, u);
  sctx.fillStyle = fill;
  sctx.fillRect(tx - u, ty - u, 2 * u, 2 * u);
  sctx.fillStyle = opt.color || '#2a2238';
  sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
  lines.forEach((l, i) => sctx.fillText(l, bx + bw / 2, by + u + pad * 0.6 + lh * (i + 0.5)));
}
const labelHeight = () => Math.round(Math.max(10, Math.round(4.4 * S)) * 1.45) / S;
const tagHeight = () => { const fs = Math.max(10, Math.round(4.2 * S)), u = Math.max(2, Math.round(S * 0.6)); return Math.round(fs * 1.5 + u * 2) / S; };
function drawNeonLabel(x, y, text, color) {
  const fs = Math.max(10, Math.round(4.4 * S));
  sctx.font = `bold ${fs}px ${FONT}`;
  const tw = sctx.measureText(text).width, u = Math.max(1, Math.round(S * 0.5));
  const bw = Math.round(tw + fs * 0.9), bh = Math.round(fs * 1.45);
  const bx = Math.round(sx(x) - bw / 2), by = Math.round(sy(y) - bh);
  sctx.fillStyle = 'rgba(16,12,26,.88)'; sctx.fillRect(bx, by, bw, bh);
  sctx.save();
  sctx.shadowColor = color; sctx.shadowBlur = 3 * S;
  sctx.strokeStyle = color; sctx.lineWidth = u; sctx.strokeRect(bx + u / 2, by + u / 2, bw - u, bh - u);
  sctx.fillStyle = hash(Math.floor(time * 10) + text.length) > 0.985 ? shade(color, -0.5) : color;
  sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
  sctx.fillText(text, bx + bw / 2, by + bh / 2 + u * 0.5);
  sctx.shadowBlur = 0; sctx.fillStyle = 'rgba(255,255,255,.55)'; sctx.fillText(text, bx + bw / 2, by + bh / 2 + u * 0.5);
  sctx.restore();
  return bh / S;
}
function drawStatusTag(x, y, text, color) {
  const fs = Math.max(10, Math.round(4.2 * S)), u = Math.max(2, Math.round(S * 0.6));
  sctx.font = `bold ${fs}px ${FONT}`;
  const dots = '.'.repeat(1 + Math.floor(time * 2.5) % 3);
  const tw = sctx.measureText(text + '...').width;
  const bw = Math.round(tw + fs * 1.2 + u * 2), bh = Math.round(fs * 1.5 + u * 2);
  const bx = Math.round(sx(x) - bw / 2), by = Math.round(sy(y) - bh);
  pixelBox(bx, by, bw, bh, u, '#221a30', color);
  sctx.fillStyle = color; sctx.textAlign = 'left'; sctx.textBaseline = 'middle';
  sctx.fillText(text + dots, bx + (bw - tw) / 2, by + bh / 2);
}
const SIGN_TEXT = 'AI OFFICE';
/** v2.7: вивіска — один суцільний рядок (раніше «вигоряла» перша F і читалося «AI O FICE»), вписаний у табличку,
 *  з м'якою «пульсацією» неону всього напису замість зникання окремої літери. Повертає текст (для тестів). */
function drawSignText() {
  let fs = Math.max(8, Math.round(12 * S));
  sctx.save();
  sctx.font = `bold ${fs}px ${FONT}`;
  const maxW = 98 * S, w = sctx.measureText(SIGN_TEXT).width;
  if (w > maxW) { fs = Math.max(8, Math.floor(fs * maxW / w)); sctx.font = `bold ${fs}px ${FONT}`; }
  const x = Math.round(sx(240)), y = Math.round(sy(20) + S * 0.5);
  const pulse = 0.82 + 0.18 * (0.5 + 0.5 * Math.sin(time * 2.2)) - (hash(Math.floor(time * 7)) < 0.04 ? 0.18 : 0);
  sctx.textBaseline = 'middle'; sctx.textAlign = 'center';
  sctx.shadowColor = '#ff9a3c'; sctx.shadowBlur = 6 * S * pulse;
  sctx.fillStyle = '#ffcf5a'; sctx.fillText(SIGN_TEXT, x, y);
  sctx.shadowBlur = 2 * S; sctx.fillText(SIGN_TEXT, x, y);
  sctx.shadowBlur = 0; sctx.fillStyle = `rgba(255,250,225,${(0.5 * pulse).toFixed(3)})`; sctx.fillText(SIGN_TEXT, x, y);
  sctx.restore();
  return SIGN_TEXT;
}

// ==========================================================================
//   v2.3: ІНТЕРАКТИВНІСТЬ — клік по коту й персонажах
// ==========================================================================
// Реакції суто візуальні: не чіпають r.tasks / r.path / atDesk, тож завдання й маршрут не збиваються.
const EMOTE_ICONS = {           // 7×6, кольори: R/W/Y/G/B/K
  heart: ['.RR.RR.', 'RRWRRRR', 'RRRRRRR', '.RRRRR.', '..RRR..', '...R...'],
  bulb: ['..YYY..', '.YWYYY.', '.YYYYY.', '..YYY..', '..GGG..', '...G...'],
  sweat: ['...B...', '..BBB..', '.BWBBB.', '.BWBBB.', '.BBBBB.', '..BBB..'],
  smile: ['.YYYYY.', 'YYKYKYY', 'YYYYYYY', 'YKYYYKY', 'YYKKKYY', '.YYYYY.'],
  // v2.6: джойстик (аркада), рибка (акваріум), вогник (камін), «!!» (тривога втечі)
  joy: ['..RR...', '..RR...', '...K...', '...K...', '.GGGGG.', 'GGRGBGG'],
  fish: ['.......', '.OO..O.', 'OOWOOO.', 'OOOOOO.', '.OO..O.', '.......'],
  warm: ['...R...', '..RYR..', '.RYYYR.', '.RYWYR.', '..RYR..', '...R...'],
  alarm: ['.R...R.', '.R...R.', '.R...R.', '.R...R.', '.......', '.R...R.'],
  // v2.7: нотка (вініл), позіх (втома), кава
  note: ['...KK..', '...K.K.', '...K...', '.KKK...', 'KKKK...', '.KK....'],
  yawn: ['.YYYYY.', 'YKKYKKY', 'YYYYYYY', 'YY.K.YY', 'YYKKKYY', '.YYYYY.'],
  coffee: ['..W.W..', '.W.W...', 'BBBBBB.', 'BWWWWBB', 'BWWWWB.', '.BBBB..'],
};
const EMOTE_COLORS = { R: '#e8445a', W: '#fff8f0', Y: '#ffd24a', G: '#8a8a9a', B: '#6ab8f0', K: '#5a3a20', O: '#ff9a3a' };
const REACT_DUR = { wave: 1.8, jump: 1.6, emote: 2.0 };

/** Клік по персонажу: махає, підстрибує або показує емоцію (зайнятий роботою — крапля поту / лампочка). */
function pokeRobot(r) {
  if (!r || r.hidden || r.busy) return null;
  const st = r.ai && r.ai.state;
  let kind, emote;
  if (r.atDesk && r.mode() === 'WORKING') { kind = 'emote'; emote = st === 'THINKING' ? 'bulb' : 'sweat'; }
  else if (r.pose === 'sleep') { kind = 'emote'; emote = 'heart'; }
  else if (st === 'ERROR') { kind = 'emote'; emote = 'sweat'; }
  else { kind = pick(['wave', 'jump', 'wave', 'jump', 'emote']); emote = pick(['heart', 'smile', 'bulb', 'smile']); }
  r.react = { kind, emote, t: 0, dur: REACT_DUR[kind] };
  return r.react;
}

/** Клік по коту: зупиняється, муркоче й підстрибує, злітає сердечко, лунає піксельне «няв». */
function petCat() {
  cat.path = []; cat.next = null; cat.moving = false;
  cat.state = 'purr'; cat.friend = null; cat.t = rand(2.6, 3.4);
  cat.pet = { t: 0, dur: 1.8 };
  catSay(pick(['Мрр ♥', 'Няв!', 'Муррр ♥', 'Мяу? ♥']), 1.8);
  meow();
  return cat.pet;
}
function catHop() {
  const p = cat.pet;
  if (!p || p.t > 0.5) return 0;
  return Math.round(Math.sin(p.t / 0.5 * Math.PI) * 4);
}
function updateReactions(dt) {
  if (cat.pet && (cat.pet.t += dt) >= cat.pet.dur) cat.pet = null;
}

// М'яке піксельне «няв» (Web Audio, без аудіофайлів) — v2.4: синтез перенесено в sound.js.
function meow() { return Sound.play('meow', { gesture: true }); }

/** Екранні координати (CSS px) → координати світу. */
function toWorld(clientX, clientY) {
  const dpr = window.devicePixelRatio || 1;
  return { x: (clientX * dpr - OX) / S - OFFX, y: (clientY * dpr - OY) / S - OFFY };
}
/** Що під курсором: {kind: 'robot', r} | {kind: 'cat'} | null (передній план — більший y). */
function hitTest(wx, wy) {
  const hits = [];
  for (const r of robots) {
    if (r.hidden) continue;
    const seated = r.pose === 'sit' || r.pose === 'sleep';
    if (wx >= r.x - 8 && wx <= r.x + 8 && wy >= r.y - (seated ? 17 : 20) && wy <= r.y + 2) hits.push({ kind: 'robot', r, y: r.y });
  }
  if (wx >= cat.x - 8 && wx <= cat.x + 8 && wy >= cat.y - 12 && wy <= cat.y + 2) hits.push({ kind: 'cat', y: cat.y });
  hits.sort((a, b) => b.y - a.y);
  return hits[0] || null;
}
function interactAt(wx, wy) {
  const h = hitTest(wx, wy);
  if (!h) { const it = itemAt(wx, wy); return it ? useItem(it) : null; }   // v2.7: вініл, Kanban, пошта, хом'як
  if (h.kind === 'cat') petCat(); else if (!pokeRobot(h.r)) return null;
  return h.kind;
}
screenCv.addEventListener('click', e => {   // v2.6: не після перетягування камери
  if (edit.on || cam.dragged) return;
  const p = toWorld(e.clientX, e.clientY);
  if (!interactAt(p.x, p.y) && cam.mode === 'follow') camUnfollow();   // v2.7: клік по порожньому — відкріпити камеру
});
screenCv.addEventListener('mousemove', e => {
  const p = toWorld(e.clientX, e.clientY);
  let cur;
  if (edit.on) {   // v2.5: редактор планування — кліки по персонажах і коту вимкнені
    editMove(p);
    cur = edit.place ? 'copy' : edit.drag && edit.drag.moved ? 'grabbing' : editPick(p.x, p.y) ? 'grab' : '';
  } else cur = cam.drag && cam.drag.moved ? 'grabbing' : hitTest(p.x, p.y) || itemAt(p.x, p.y) ? 'pointer' : '';
  if (screenCv.style.cursor !== cur) screenCv.style.cursor = cur;
});
screenCv.addEventListener('mouseleave', () => { screenCv.style.cursor = ''; edit.hover = null; });

/** Піксельний емодзі-бабл над персонажем (екранна роздільність, але «пікселями світу»). */
function drawEmote(wx, wy, icon, alpha) {
  const rows = EMOTE_ICONS[icon];
  if (!rows) return;
  const u = Math.max(1, Math.round(S)), bw = 11 * u, bh = 10 * u;
  const bx = Math.round(sx(wx) - bw / 2), by = Math.round(sy(wy) - bh);
  sctx.save(); sctx.globalAlpha = alpha;
  pixelBox(bx, by, bw, bh, u, '#fff8ea', '#7a4a2a');
  sctx.fillStyle = '#7a4a2a'; sctx.fillRect(bx + 5 * u, by + bh, u, u);      // «носик» бабла
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const c = EMOTE_COLORS[row[x]];
      if (c) { sctx.fillStyle = c; sctx.fillRect(bx + (2 + x) * u, by + (2 + y) * u, u, u); }
    }
  });
  sctx.restore();
}
function emoteFor(r, headTop) {
  const re = r.react;
  if (!re || !re.emote) return;
  const k = re.t / re.dur, rise = Math.min(1, re.t / 0.25) * 2;
  drawEmote(r.x + (r.bubble ? 14 : 0), headTop - rise, re.emote, k > 0.8 ? (1 - k) / 0.2 : 1);
}
/** Піксель «світу» прямо на екранному шарі (поверх табличок і хмаринок). */
function ovPix(wx, wy, w, h, c) {
  sctx.fillStyle = c;
  sctx.fillRect(Math.round(sx(wx)), Math.round(sy(wy)), Math.ceil(w * S), Math.ceil(h * S));
}
/** Сердечко, що плавно злітає над котом після погладжування (оверлей — не ховається за бульбашкою). */
function drawCatHeart() {
  const p = cat.pet;
  if (!p) return;
  const k = p.t / p.dur, x = Math.round(cat.x) + (cat.dir === 'left' ? -9 : 5) + Math.round(Math.sin(p.t * 5) * 1.5);
  const y = Math.round(cat.y - 10 - k * 16);
  const px = [[0, 0], [1, 0], [3, 0], [4, 0], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [1, 2], [2, 2], [3, 2], [2, 3]];
  sctx.save(); sctx.globalAlpha = k > 0.6 ? (1 - k) / 0.4 : 1;
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) for (const [hx, hy] of px) ovPix(x + hx + dx, y + hy + dy, 1, 1, CH_OUT);
  for (const [hx, hy] of px) ovPix(x + hx, y + hy, 1, 1, '#ff5a7a');
  ovPix(x, y, 1, 1, '#ffc0cc');
  sctx.restore();
}
/** Солодкий сон: z Z z злітають збоку від голови (оверлей — поверх таблички з ім'ям). */
function drawSleepZ(r) {
  const y0 = Math.round(r.y) - 15;
  sctx.save();
  for (let i = 0; i < 3; i++) {
    const ph = (time * 0.45 + i / 3 + r.seed) % 1, s = i === 1 ? 4 : 3;
    const zx = Math.round(r.x) + 8 + Math.round(Math.sin(ph * 6 + i) * 1.5) + i * 2, zy = y0 + 4 - Math.floor(ph * 14);
    sctx.globalAlpha = Math.min(1, (1 - ph) * 1.6);
    const Z = (x, y, w) => { ovPix(x, y, w, 1, '#f4f0ff'); };
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      ovPix(zx + dx, zy + dy, s, 1, '#5a4a7a'); ovPix(zx + dx, zy + s - 1 + dy, s, 1, '#5a4a7a');
      for (let k = 1; k < s - 1; k++) ovPix(zx + s - 1 - k + dx, zy + k + dy, 1, 1, '#5a4a7a');
    }
    Z(zx, zy, s); for (let k = 1; k < s - 1; k++) Z(zx + s - 1 - k, zy + k, 1); Z(zx, zy + s - 1, s);
  }
  sctx.restore();
}

// ==========================================================================
//   v2.4: ВИПАДКОВІ ПОДІЇ В ОФІСІ — піца, вимкнення світла, злива з грозою, кава-брейк, натхнення
// ==========================================================================
// Події суто ігрові: залучають лише вільних персонажів (IDLE, не за столом, не в сценці «Звільнити»),
// не чіпають реальний стан ШІ (r.ai), трекінг і статистику. Робота за столом завжди має пріоритет.
const EVENT_KINDS = ['pizza', 'blackout', 'storm', 'coffee', 'eureka'];
const EVENT_NAMES = { pizza: '🍕 Кур\'єр із піцою', blackout: '💡 Вимкнення світла', storm: '⛈ Злива з грозою',
  coffee: '☕ Кава-брейк', eureka: '💡 Натхнення' };
const EVENT_GAP = [240, 600];             // с між автоматичними подіями
const PIZZA_SLICES = 8;
const officeEv = { cur: null, next: rand(150, 330), flash: 0, flashT: 0, aroma: 0, courier: null, box: false, pizza: 0, seq: 0 };
const isFreeBot = r => !r.busy && !r.hidden && r.mode() === 'IDLE' && !r.atDesk && !r.goingDesk;
const eventOn = kind => !!officeEv.cur && officeEv.cur.kind === kind;
const stormOn = () => eventOn('storm') && officeEv.cur.t < officeEv.cur.dur;
/** Погода для рендеру: під час зливи — дощ (налаштування користувача не змінюються). */
function weatherNow() { return stormOn() ? 'rain' : settings.weather; }
/** 0..1 — наскільки «вимкнене» верхнє світло (плавне згасання/повернення, мерехтіння на старті). */
function blackoutK() {
  const e = officeEv.cur;
  if (!e || e.kind !== 'blackout') return 0;
  if (e.t < 0.9) return hash(Math.floor(e.t * 14) + e.seed) > 0.45 ? Math.min(1, e.t / 0.9) : 0.15;
  return clamp(Math.min(1, (e.dur - e.t) / 1.6), 0, 1);
}

/** Запустити подію (kind або випадкову). Повертає подію або null (уже триває подія / сценка ТЦК / немає кому). */
function startEvent(kind) {
  if (officeEv.cur || raid || !EVENT_KINDS.includes(kind)) return null;
  const e = { kind, t: 0, dur: 30, seed: Math.random() * 100, id: ++officeEv.seq, ate: new Set(), bot: null };
  const visible = robots.filter(r => !r.hidden && !r.busy);
  const freeBots = robots.filter(isFreeBot);
  if (kind === 'pizza') {
    if (!PIZZA_DROP) return null;   // v2.5: без столика піцу нікуди поставити
    e.dur = 55;
    officeEv.box = false; officeEv.pizza = 0;
    officeEv.courier = { x: VX0 - 14, y: 240, dir: 'right', walkT: 0, moving: false, box: true, t: 0, phase: 'in', bubble: null,
      path: [{ x: 240, y: 240 }].concat(findPath(240, 240, PIZZA_DROP.x, PIZZA_DROP.y) || [{ x: PIZZA_DROP.x, y: PIZZA_DROP.y }]) };
  } else if (kind === 'blackout') {
    e.dur = rand(20, 30);
    visible.forEach((r, i) => { if (i < 3 || Math.random() < 0.5) r.say(line('blackout', r), 2.8); });
    if (cat.state !== 'purr') catSay('Мяу?!', 1.8);
  } else if (kind === 'storm') {
    e.dur = rand(35, 55);
    officeEv.flashT = rand(1.5, 4);
    const r = pick(freeBots.length ? freeBots : visible);
    if (r) r.say(line('storm', r), 2.8);
  } else if (kind === 'coffee') {
    const spot = SPOTS.coffee[0];
    if (!spot) return null;   // v2.5: кавомашину прибрали в редакторі
    const r = spot.occ && robots.includes(spot.occ) && isFreeBot(spot.occ) ? spot.occ : pick(freeBots.filter(o => !spot.occ || o === spot.occ));
    if (!r) return null;
    r.clearTasks(); spot.occ = r;
    r.tasks = [{ type: 'go', x: spot.x, y: spot.y, dir: spot.dir },
      { type: 'wait', t: 2.6, dir: spot.dir, event: 'brew', say: 'Заварю свіжої...' },
      { type: 'wait', t: rand(4, 6), say: line('coffee', r), pose: 'drink', dir: 'down', cup: 'mug', spot }];
    e.dur = 25; e.bot = r;
  } else if (kind === 'eureka') {
    const r = pick(freeBots.length ? freeBots : visible);
    if (!r) return null;
    r.react = { kind: freeBots.includes(r) ? 'jump' : 'emote', emote: 'bulb', t: 0, dur: 3.2 };
    r.say(line('eureka', r), 2.8);
    e.dur = 4; e.bot = r;
  }
  officeEv.cur = e;
  Sound.play('notify');
  return e;
}
/** Випадкова подія: пробує види у випадковому порядку, доки одна не почнеться. */
function triggerRandomEvent() {
  const kinds = EVENT_KINDS.slice().sort(() => Math.random() - 0.5);
  for (const k of kinds) { const e = startEvent(k); if (e) return e; }
  return null;
}
/** Покликати вільних персонажів до піци (відразу після доставки або коли персонаж звільнився). */
function joinPizza(r) {
  const e = officeEv.cur;
  if (!e || e.kind !== 'pizza' || !officeEv.box || officeEv.pizza <= 0 || e.ate.has(r) || !isFreeBot(r)) return false;
  const taken = new Set(robots.flatMap(o => o.tasks.filter(t => t.pizzaSpot).map(t => t.pizzaSpot)));
  const spot = PIZZA_SPOTS.find(sp => !taken.has(sp));
  if (!spot) return false;
  e.ate.add(r);
  r.clearTasks();
  r.tasks = [{ type: 'go', x: spot.x, y: spot.y, dir: spot.dir, pizzaSpot: spot },
    { type: 'wait', t: rand(5, 8), dir: spot.dir, event: 'pizza', say: line('pizza', r), pizzaSpot: spot },
    { type: 'wait', t: rand(0.5, 1.5) }];
  return true;
}
/** Початок «подієвого» кроку завдання (Robot.runTasks): шматочок піци / заварювання кави. */
function eventTaskStarted(r, tk) {
  if (tk.event === 'pizza') {
    if (officeEv.pizza > 0) officeEv.pizza--;
    r.react = { kind: 'emote', emote: pick(['heart', 'smile']), t: 0, dur: 2.2 };
  } else if (tk.event === 'brew') {
    officeEv.aroma = 9;
    Sound.play('coffee');
  }
}
function updateCourier(c, dt) {
  c.t += dt;
  if (c.bubble && (c.bubble.t -= dt) <= 0) c.bubble = null;
  if (c.phase === 'in') {
    if (followPath(c, 46, dt)) { c.phase = 'drop'; c.t = 0; c.dir = 'up'; }
  } else if (c.phase === 'drop') {
    if (c.box && c.t > 0.6) {
      c.box = false; officeEv.box = true; officeEv.pizza = PIZZA_SLICES;
      c.bubble = { text: 'Піца для офісу! 🍕', t: 2.6 };
      Sound.play('notify');
      for (const r of robots) joinPizza(r);
    }
    if (c.t > 1.8) {
      c.phase = 'out'; c.t = 0;
      c.path = (findPath(c.x, c.y, 240, 240) || [{ x: 240, y: 240 }]).concat([{ x: VX1 + 16, y: 240 }]);
    }
  } else if (c.phase === 'out' && followPath(c, 50, dt)) {
    officeEv.courier = null;
  }
}
function updateEvents(dt) {
  officeEv.flash = Math.max(0, officeEv.flash - dt * 3.2);
  if (officeEv.aroma > 0) officeEv.aroma = Math.max(0, officeEv.aroma - dt);
  const e = officeEv.cur;
  if (!e) {
    if (!raid && (officeEv.next -= dt) <= 0) { triggerRandomEvent(); officeEv.next = rand(...EVENT_GAP); }
    return;
  }
  e.t += dt;
  if (officeEv.courier) updateCourier(officeEv.courier, dt);
  if (e.kind === 'storm' && e.t < e.dur - 3 && (officeEv.flashT -= dt) <= 0) {
    officeEv.flash = 1; officeEv.flashT = rand(7, 15);       // рідкісний м'який спалах + далекий грім
    Sound.play('thunder');
  }
  if (e.kind === 'blackout' && e.t >= e.dur - 1.6 && !e.back) {
    e.back = true;
    const r = pick(robots.filter(o => !o.hidden && !o.busy));
    if (r) r.say(pick(['О, світло є!', 'Ура, світло!', 'Нарешті!']), 2.4);
  }
  const done = e.t >= e.dur && !officeEv.courier &&
    !(e.kind === 'pizza' && robots.some(r => r.tasks.some(t => t.pizzaSpot)) && e.t < e.dur + 15);
  if (done) {
    if (e.kind === 'pizza') { officeEv.box = false; officeEv.pizza = 0; }
    officeEv.cur = null;
    officeEv.next = rand(...EVENT_GAP);
  }
}
/** Коробка піци на столі відпочинку (slices — скільки шматочків лишилось). */
function drawPizzaBox(x, y, slices) {
  R(x - 1, y - 1, 12, 10, OUT); R(x, y, 10, 8, '#d8b078'); R(x, y, 10, 1, '#f0d098'); R(x, y + 7, 10, 1, '#b08850');
  R(x + 1, y + 1, 8, 6, '#c89a5a');
  const px = [[2, 1], [3, 1], [4, 1], [5, 1], [1, 2], [2, 2], [3, 2], [4, 2], [5, 2], [6, 2],
    [1, 3], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3], [1, 4], [2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [2, 5], [3, 5], [4, 5], [5, 5]];
  const left = Math.ceil(px.length * clamp(slices, 0, PIZZA_SLICES) / PIZZA_SLICES);
  px.slice(0, left).forEach(([dx, dy], i) => R(x + 1 + dx, y + dy, 1, 1, i % 7 === 3 ? '#c8402a' : (dy === 1 || dx === 1 || dx === 6) ? '#d89040' : '#f4c84a'));
  if (slices > 0) steam(x + 5, y, 2, 0.7);
}
/** Кур'єр піцерії: червона кепка й сорочка, коробка в руках. */
function drawCourier(c) {
  const fr = Math.floor((c.walkT || 0) * 8) % 4, walking = c.moving, bob = walking && fr % 2 ? -1 : 0;
  const fx = Math.round(c.x), fy = Math.round(c.y), x0 = fx - 6, y0 = fy - 19 + bob;
  const SH = '#d8443a', SHD = '#a82a24', SK = '#f0c8a0';
  shadowE(fx, fy, 6, 1, 0.3);
  let l1 = 3, l2 = 3; if (walking) { if (fr === 1) l1 = 2; if (fr === 3) l2 = 2; }
  drawParts(x0, y0, [[3, 16, 2, l1, '#3a3050'], [7, 16, 2, l2, '#3a3050'], [1, 9, 10, 7, SH], [2, 2, 8, 7, SK], [1, 0, 10, 3, SH]]);
  R(x0 + 1, y0 + 12, 10, 1, '#ffe06a'); R(x0 + 1, y0 + 2, 10, 1, SHD);
  if (c.dir === 'down') { R(x0 + 4, y0 + 5, 1, 1, '#222'); R(x0 + 7, y0 + 5, 1, 1, '#222'); R(x0 + 5, y0 + 7, 2, 1, '#c86a5a'); R(x0 + 2, y0 + 3, 8, 1, SHD); }
  else if (c.dir === 'up') R(x0 + 2, y0 + 3, 8, 4, '#5a3a20');
  else { const L = c.dir === 'left'; R(x0 + (L ? 3 : 8), y0 + 5, 1, 1, '#222'); R(x0 + (L ? 7 : 2), y0 + 3, 3, 4, '#5a3a20'); R(x0 + (L ? -1 : 10), y0 + 2, 3, 1, SHD); }
  if (c.box) {
    const bx = x0 + (c.dir === 'left' ? -4 : c.dir === 'right' ? 6 : 1), by = y0 + 9;
    R(bx - 1, by - 1, 12, 6, OUT); R(bx, by, 10, 4, '#d8b078'); R(bx, by, 10, 1, '#f0d098'); R(bx + 3, by + 1, 4, 2, SH);
  }
}

// ==========================================================================
//   v2.6: ПРОГРЕСІЯ В ГРІ — «живий» XP, спливаючі «+XP», новий рівень, лаунж
// ==========================================================================
const XP_TASK = PROG_LIB ? PROG_LIB.XP_PER_TASK : 15;
const xpPops = [];
const levelToast = { t: 99, dur: 6, level: 1, name: '', unlocks: '' };
function xpPopup(r, n) {
  xpPops.push({ x: r.x, y: r.y - (r.pose === 'sit' ? 30 : 34), n, t: 0, dur: 1.7 });
  if (xpPops.length > 24) xpPops.shift();
}
/** Нарахувати XP (за роботу агента r чи завершене завдання) зі спливаючим індикатором над персонажем. */
function gainXP(r, n) {
  if (!(n > 0)) return null;
  const ev = Prog.add(n);
  if (r && !r.hidden) xpPopup(r, n);
  handleLevelEvent(ev);
  return ev;
}
/** Що відкривається на рівнях (from, to]: меблі, підлога / стіни, лаунж. */
function unlocksFor(to, from = to - 1) {
  const out = [];
  if (from < LAY.LOUNGE_LEVEL && to >= LAY.LOUNGE_LEVEL) out.push('лаунж-зона');
  for (const k of LAY.CATALOG_ORDER) { const l = LAY.typeLevel(k); if (l > from && l <= to) out.push(LAY.TYPES[k].name.toLowerCase()); }
  for (const [k, l] of Object.entries(LAY.FLOOR_LVL)) if (l > from && l <= to) out.push('підлога «' + LAY.FLOORS[k] + '»');
  for (const [k, l] of Object.entries(LAY.WALL_LVL)) if (l > from && l <= to) out.push('стіни «' + LAY.WALLS[k] + '»');
  return out.join(', ');
}
function handleLevelEvent(ev) {
  if (!ev || !ev.levelUp) return false;
  const L = ev.levelUp;
  Object.assign(levelToast, { t: 0, dur: 6, level: L.to, name: L.name, unlocks: unlocksFor(L.to, L.from), title: null, body: null });
  Sound.play('fanfare');
  confetti();
  officeNote(`⭐ Новий рівень ${L.to}: ${L.name}!`);
  checkLoungeUnlock();
  buildCatalog();
  refreshLevel();
  return true;
}
function confetti() {
  const cols = ['#ff5a7a', '#ffd84a', '#5ad1ff', '#7aff8a', '#c08aff', '#ff9a3a'];
  for (let i = 0; i < 90; i++) particles.push({ k: 'confetti', x: rand(VX0, VX1), y: VY0 + rand(-20, 30), vx: rand(-10, 10), vy: rand(8, 26), life: 0, max: rand(2.6, 4.2), ph: rand(0, 6), c: pick(cols) });
}
/** Відкрити лаунж, щойно рівень дозволяє (або кнопка тесту): сітка, «подарунок новосілля», камера. */
function checkLoungeUnlock(silent = false) {
  const want = Prog.loungeOpen();
  if (want === LAY.loungeOpen()) return false;
  LAY.setLounge(want);
  const next = cloneLayout(layout);
  if (want && !next.items.some(it => LAY.itemRect(it).x >= LAY.LOUNGE_BLD.x0 - 2)) {
    for (const s of LAY.loungeStarter()) {
      const it = Object.assign({ id: LAY.nextId(next, s.type) }, s);
      if (LAY.canPlace(next, it).ok) next.items.push(it);
    }
  }
  applyLayout(next);
  resize();   // межі світу й «домашній» кадр камери змінилися
  if (!silent) { officeNote('🛋 Лаунж-зона відкрита! Двері — у правій стіні залу.'); Sound.play('pop'); }
  refreshEditor();
  return true;
}
function updateXP(dt) {
  if (Prog.loungeOpen() !== LAY.loungeOpen()) checkLoungeUnlock();   // рівень 2 (будь-яким шляхом) — лаунж відкривається
  if (backend.online) {
    for (const r of robots) if (r.ai && r.ai.working && !r.busy) { const n = Prog.work(r.key, dt); if (n) gainXP(r, n); }
  }
  for (const p of xpPops) p.t += dt;
  for (let i = xpPops.length - 1; i >= 0; i--) if (xpPops[i].t >= xpPops[i].dur) xpPops.splice(i, 1);
  if (levelToast.t < levelToast.dur) levelToast.t += dt;
}
let progSyncing = false;
/** База XP з історії (GET /api/stats → all_time): раз на хвилину, поки трекер на зв'язку. */
async function syncProgress(data) {
  if (data) { updateMVP(data); handleLevelEvent(Prog.syncStats(data)); refreshLevel(); return true; }
  if (!backend.online || progSyncing) return false;
  progSyncing = true;
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 3000);
    const res = await fetch(API_BASE + '/api/stats', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(to);
    const j = await res.json();
    if (res.ok && j.ok) { updateMVP(j); handleLevelEvent(Prog.syncStats(j)); refreshLevel(); return true; }
  } catch { /* наступна спроба — за хвилину */ } finally { progSyncing = false; }
  return false;
}
function updateFurnitureFx(dt) {
  for (const it of FIREPLACES) {
    if (it.x + 40 < VX0 || it.x > VX1 || Math.random() >= dt * 3.5) continue;
    particles.push({ k: 'spark', x: it.x + 13 + rand(0, 14), y: it.y + 8, vx: rand(-12, 12), vy: rand(-16, -7), life: 0, max: rand(0.4, 0.8), ph: rand(0, 6) });
  }
  for (const r of robots) {
    if (r.pose !== 'play' || r.hidden || Math.random() >= dt * 4) continue;
    particles.push({ k: 'spark', x: r.x + rand(-5, 5), y: r.y - 30, vx: rand(-14, 14), vy: rand(-16, -5), life: 0, max: rand(0.3, 0.6), ph: rand(0, 6), c: pick(['#ff6ab0', '#6ac8ff', '#ffe04a']) });
  }
}
// ---------- оверлеї: «+XP», новий рівень, «ЛЯП!», зірочки ----------
function ovText3(str, wx, wy, col, alpha) {
  sctx.save(); sctx.globalAlpha = alpha;
  const w = font3(str, 0, 0, () => {}), x0 = Math.round(wx - w / 2), y0 = Math.round(wy);
  const pts = [];
  font3(str, x0, y0, (x, y) => pts.push([x, y]));
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [1, 1]]) for (const [x, y] of pts) ovPix(x + dx, y + dy, 1, 1, '#3a1f0e');
  for (const [x, y] of pts) ovPix(x, y, 1, 1, col);
  sctx.restore();
}
function drawXPPops() {
  for (const p of xpPops) {
    const k = p.t / p.dur;
    ovText3('+' + p.n + ' XP', p.x, p.y - k * 12, k < 0.15 ? '#fff8c0' : '#ffd84a', k > 0.7 ? (1 - k) / 0.3 : 1);
  }
}
function drawLevelToast() {
  const L = levelToast;
  if (L.t >= L.dur) return;
  const a = L.t < 0.4 ? L.t / 0.4 : L.t > L.dur - 0.7 ? (L.dur - L.t) / 0.7 : 1;
  const fs = Math.max(12, Math.round(6 * S)), fs2 = Math.max(10, Math.round(4 * S)), u = Math.max(2, Math.round(S * 0.8));
  sctx.save(); sctx.globalAlpha = clamp(a, 0, 1);
  sctx.font = `bold ${fs}px ${FONT}`;
  const t1 = L.title || `⭐ РІВЕНЬ ${L.level} · ${L.name}`, t2 = L.title ? L.body || '' : L.unlocks ? 'Відкрито: ' + L.unlocks : 'Офіс росте!';
  const w1 = sctx.measureText(t1).width; sctx.font = `${fs2}px ${FONT}`;
  const lines = wrap(t2, Math.max(w1, screenCv.width * 0.4));
  const w2 = Math.max(...lines.map(l => sctx.measureText(l).width));
  const bw = Math.round(Math.max(w1, w2) + fs * 2), bh = Math.round(fs * 1.9 + lines.length * fs2 * 1.3 + u * 4);
  const bx = Math.round(screenCv.width / 2 - bw / 2), by = Math.round(u * 4 + (L.t < 0.4 ? -(1 - L.t / 0.4) * bh * 0.5 : 0));
  pixelBox(bx, by, bw, bh, u, '#f8e7bd', '#6b3a1c');
  sctx.fillStyle = '#d9a55f'; sctx.fillRect(bx + 2 * u, by + 2 * u, bw - 4 * u, Math.round(fs * 1.5));
  sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
  sctx.font = `bold ${fs}px ${FONT}`; sctx.fillStyle = '#3a1f0e';
  sctx.fillText(t1, bx + bw / 2, by + 2 * u + fs * 0.78);
  sctx.font = `${fs2}px ${FONT}`; sctx.fillStyle = '#5e3a1e';
  lines.forEach((l, i) => sctx.fillText(l, bx + bw / 2, by + 2 * u + fs * 1.5 + fs2 * (0.9 + i * 1.3)));
  sctx.restore();
}
function drawPop(p) {
  const k = p.t / 0.7, fs = Math.max(11, Math.round((4.5 + Math.min(1, k * 4) * 1.5) * S));
  sctx.save(); sctx.globalAlpha = k > 0.6 ? (1 - k) / 0.4 : 1;
  sctx.font = `bold ${fs}px ${FONT}`; sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
  sctx.lineWidth = Math.max(2, S * 0.9); sctx.strokeStyle = '#3a1f0e'; sctx.fillStyle = '#ffe04a';
  const x = sx(p.x), y = sy(p.y - k * 6);
  sctx.strokeText(p.text, x, y); sctx.fillText(p.text, x, y);
  sctx.restore();
}
function drawDizzy(r) {
  const top = r.y - (r.pose === 'sit' ? 15 : 18) - 2;
  sctx.save(); sctx.globalAlpha = Math.min(1, r.dizzy);
  for (let i = 0; i < 3; i++) {
    const a = time * 4.5 + i * 2.094, x = Math.round(r.x + Math.cos(a) * 7), y = Math.round(top + Math.sin(a) * 2);
    for (const [dx, dy] of [[0, -1], [-1, 0], [1, 0], [0, 1]]) ovPix(x + dx * 2, y + dy * 2, 1, 1, '#6a4a1a');
    ovPix(x, y - 1, 1, 3, '#ffe04a'); ovPix(x - 1, y, 3, 1, '#ffe04a');
  }
  sctx.restore();
}
/** Мультяшна хмарка пилу «виховної бесіди»: кінцівки, ремінь, зірочки (без жодних подробиць). */
function drawBrawl(z) {
  const { x, y } = z.cloud, t = z.t, r = z.r, lk = r.look || lookFor(r.key, r.color);
  shadowE(x, y + 2, 20, 3, 0.3);
  const blobs = [[-12, -8, 7], [-3, -14, 8], [7, -12, 8], [13, -5, 7], [-9, 0, 7], [3, -3, 9], [12, 3, 5], [-15, 2, 4]];
  const wob = (b, k) => Math.round(Math.sin(t * 14 + b * 0.7 + k) * 1.2);
  for (const [bx, by, rr] of blobs) circ(x + bx + wob(bx, 0), y + by + wob(by, 1), rr + 1, CH_OUT);
  for (const [bx, by, rr] of blobs) circ(x + bx + wob(bx, 0), y + by + wob(by, 1), rr, '#efe4cc');
  for (const [bx, by, rr] of blobs) circ(x + bx - 1 + wob(bx, 0), y + by - 2 + wob(by, 1), Math.max(1, rr - 4), '#fffaf0');
  const ph = Math.floor(t * 9) % 4;
  if (ph === 0) { R(x - 22, y - 9, 6, 3, CH_OUT); R(x - 21, y - 8, 5, 1, lk.top); R(x - 23, y - 8, 2, 1, lk.skin); }
  if (ph === 1) { R(x + 17, y - 14, 7, 3, CH_OUT); R(x + 18, y - 13, 5, 1, '#5d6b3a'); R(x + 23, y - 13, 1, 1, '#f0c8a0'); }
  if (ph === 2) { R(x - 7, y + 6, 3, 6, CH_OUT); R(x - 6, y + 7, 1, 4, lk.pants); R(x - 7, y + 11, 3, 1, '#2a1c18'); }
  if (ph === 3) { R(x + 8, y + 6, 3, 6, CH_OUT); R(x + 9, y + 7, 1, 4, '#2a2418'); R(x + 8, y + 11, 3, 1, '#2a2418'); }
  const ba = t * 9, bx2 = x + Math.cos(ba) * 15, by2 = y - 18 + Math.sin(ba) * 4;   // ремінь
  pxLine(x + 2, y - 14, bx2, by2, '#6a3a1e'); pxLine(x + 2, y - 13, bx2, by2 + 1, '#8a5030'); R(bx2 - 1, by2 - 1, 3, 3, '#d8b860');
  for (let i = 0; i < 3; i++) {
    const a = t * 5 + i * 2.1, px = Math.round(x + Math.cos(a) * 19), py = Math.round(y - 10 + Math.sin(a * 1.3) * 8);
    R(px, py - 1, 1, 3, '#ffe04a'); R(px - 1, py, 3, 1, '#ffe04a'); R(px, py, 1, 1, '#fff8d0');
  }
}

// ==========================================================================
//   ГОЛОВНИЙ ЦИКЛ
// ==========================================================================
function update(dt) {
  time += dt;
  stepAmbient(dt);   // v2.5: плавний перехід часу доби
  if (donut.bites >= 3 && (donut.refillT -= dt) <= 0) donut.bites = 0;
  for (const r of robots) r.update(dt);
  updateChats(dt);
  updateRaid(dt);
  updateCat(dt);
  updateReactions(dt);
  updateEvents(dt);
  updateFurnitureFx(dt);   // v2.6: іскри каміна й аркади
  updateHamster(dt); updateMail(dt); updateMusicNotes(dt);   // v2.7
  updateParticles(dt);
  updateXP(dt);            // v2.6: «живий» XP і спливаючі «+XP»
  updateCamKeys(dt);       // v2.7: A / D у редакторі — плавна панорама
  updateCamera(dt);        // v2.6: панорамування / слідування за сценкою
  // v2.4: ембієнт — клавіші персонажів, що друкують за столом, і шум дощу / зливи (v2.6: + потріскування каміна)
  Sound.tick(dt, {
    typing: robots.filter(r => r.atDesk && !r.busy && !r.hidden && (animOf(r) === 'type' || animOf(r) === 'tool')).length,
    rain: weatherNow() === 'rain' ? (stormOn() ? 2 : 1) : 0,
    fire: FIREPLACES.length,
  });
}
function render() {
  AMB = computeAmbient();
  g = ctx; lights = [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  ctx.drawImage(staticCv, SX0 - VX0, 0);   // v2.6: статичний шар світу, зсунутий камерою
  ctx.setTransform(1, 0, 0, 1, OFFX, OFFY);
  WINDOWS.forEach((w, i) => { if (w.id !== editHiddenId()) drawWindow(w, i === WINDOWS.length - 1 ? 2 : i); });   // сонце / місяць — у крайньому правому
  drawWingLeds();
  if (settings.season === 'winter') drawGarland();
  if (weatherNow() === 'rain') drawPuddles();
  lights.push({ x: 240, y: 20, r: 60, c: '#ff9a3c', a: 0.5 });

  // настінні анімовані об'єкти (годинники, неон, гірлянда) — v2.6: усі з layer 'wall', крім вікон
  for (const it of layout.items) if (ART[it.type].layer === 'wall' && it.type !== 'window' && it.id !== editHiddenId()) drawItem(ctx, it);
  drawVKDynamic();   // v2.6: вікна, ліхтарі й прапор Воєнкомату

  const items = [];
  if (LAY.loungeOpen()) items.push({ y: LDOOR.y0, f: drawLoungeDoor });
  if (raid && raid.cloud) items.push({ y: raid.cloud.y + 1, f: () => drawBrawl(raid) });
  layoutSceneItems(items);   // v2.5: меблі — з планування (редактор)
  for (const x of LAMPS_ALL) if (x > VX0 - 40 && x < VX1 + 40) items.push({ y: 247, f: () => drawLamp(x) });
  for (const x of TREES_ALL) if (x > VX0 - 20 && x < VX1 + 20) items.push({ y: 244, f: () => drawTree(x) });
  items.push({ y: 236, f: drawSeasonProp });
  items.push({ y: cat.y, f: drawCat });
  if (officeEv.courier) items.push({ y: officeEv.courier.y, f: () => drawCourier(officeEv.courier) });
  for (const r of robots) if (!r.hidden) items.push({ y: r.y, f: () => drawRobot(r) });
  if (raid) {
    items.push({ y: raid.van.y + 34, f: () => drawVan(raid.van) });
    for (const o of raid.officers) if (!o.hidden) items.push({ y: o.y, f: () => drawOfficer(o) });
  }
  items.sort((a, b) => a.y - b.y);
  for (const it of items) it.f();
  drawParticles();

  lightingPass();
  if (!snapClean) drawEditorOverlay();   // v2.5: сітка й привид редактора (поверх освітлення; v2.7: не на знімку)

  // на екран: цілочисельне масштабування без згладжування + віньєтка
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.imageSmoothingEnabled = false;
  sctx.drawImage(world, OX, OY, WW * S, WH * S);
  // v2.5: затишна віньєтка — м'яка вдень, глибша вночі (тепло-фіолетова)
  sctx.globalAlpha = 0.4 + 0.22 * AMB.night + 0.08 * AMB.golden;
  sctx.fillStyle = vignette; sctx.fillRect(0, 0, screenCv.width, screenCv.height);
  sctx.globalAlpha = 1;
  drawOverlays();
}
function drawOverlays() {
  drawSignText();
  if (!LAY.loungeOpen() && 546 > VX0 && 546 < VX1) drawWoodSign(546, 194, '🔒 Лаунж · Рів. ' + LAY.LOUNGE_LEVEL);
  if (raid) {
    const v = raid.van;
    if (raid.vkSay) drawBubble(VK.door.x, VK.wallY + 2, raid.vkSay.text, { fill: '#eef0dc', stroke: '#39421f' });
    if (raid.pops) for (const p of raid.pops) drawPop(p);
    for (const o of raid.officers) {
      if (o.hidden) continue;
      if (o.bubble) drawBubble(o.x, o.y - 24, o.bubble.text, { fill: '#eef0dc', stroke: '#39421f' });
    }
    if (v.say && v.x < VX1) drawBubble(clamp(v.x + 40, VX0 + 30, VX1 - 30), v.y - 6, v.say);
  }
  if (cat.bubble) drawBubble(cat.x, cat.y - 11, cat.bubble.text, { fill: '#fff4e0', stroke: '#8a4a1a', color: '#6a3a10' });
  const cr = officeEv.courier;
  if (cr && cr.bubble) drawBubble(cr.x, cr.y - 23, cr.bubble.text, { fill: '#fff4e0', stroke: '#a82a24' });
  drawCatHeart();
  const vis = robots.filter(r => !r.hidden).sort((a, b) => a.y - b.y);
  for (const r of vis) {
    const crown = mvp.key === r.key;   // v2.7: корона «MVP дня»
    if (r.atDesk && !r.busy) { // за столом: табличка і статус під кріслом, щоб не закривати монітор
      if (crown) drawCrown(r.x, r.y - 15);
      const lh = labelHeight(), top = r.y + 5;
      drawNeonLabel(r.x, top + lh, r.name, r.neon);
      drawStatusTag(r.x, top + lh + 1 + tagHeight(), WORK_STATUSES[r.statusIdx], r.neon);
      if (r.bubble) drawBubble(r.x, r.y - 19, r.bubble.text);
      emoteFor(r, r.y - 19 - (animOf(r) === 'think' ? 12 : 0));
      continue;
    }
    let headTop = r.y - (r.pose === 'sit' || r.pose === 'sleep' ? 15 : 18) - 3 - reactHop(r.react);
    if (crown) { drawCrown(r.x, headTop + 3); headTop -= 5; }
    const lh = drawNeonLabel(r.x, headTop, r.name, r.neon);
    if (r.bubble) drawBubble(r.x, headTop - lh - 1, r.bubble.text);
    if (r.pose === 'sleep' && !r.busy) drawSleepZ(r);
    emoteFor(r, headTop - lh - 1);
  }
  for (const r of vis) if (r.dizzy > 0) drawDizzy(r);
  drawXPPops();
  drawLevelToast();
}
let lastT = performance.now();
// v3.0: обмеження FPS — у режимі шпалер і коли вікно у фоні (не забирати кадри в ігор); Wallpaper Engine може
// задати ще нижчу межу (applyGeneralProperties.fps) або поставити шпалери на паузу (setPaused)
const BG_FPS = 30;
const PANEL_FPS = 60;   // v3.0: шпалери з відкритою панеллю — плавний редактор меблів
const perf = { focused: true, paused: false, fpsCap: 0, last: -1e9 };
window.addEventListener('focus', () => { perf.focused = true; });
window.addEventListener('blur', () => { perf.focused = false; });
/** Мінімальний інтервал між кадрами, мс (0 — без обмеження, як раніше). */
function frameInterval() {
  let cap = Infinity;
  if (wallpaperOn() && !settings.collapsed && !document.hidden) cap = PANEL_FPS;
  else if (wallpaperOn() || !perf.focused || document.hidden) cap = BG_FPS;
  if (perf.fpsCap > 0) cap = Math.min(cap, perf.fpsCap);
  return cap === Infinity ? 0 : 1000 / cap;
}
function frame(now) {
  requestAnimationFrame(frame);
  if (perf.paused) { lastT = now; return; }
  const iv = frameInterval();
  if (iv && now - perf.last < iv - 1) return;   // пропуск кадру монітора — сцена не оновлюється й не малюється
  perf.last = now;
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  try { update(dt); render(); if (DIAG.pending) diagStage('frame:ok'); }
  catch (e) { if (!DIAG.err) diagError(e, 'frame'); else console.error(e); }
}

// ==========================================================================
//   АГЕНТИ: створення / видалення
// ==========================================================================
function spawnRobot(def, fromStreet) {
  const r = new Robot(def);
  r.desk = freeDeskFor(r);   // v2.5: спершу стіл, закріплений за агентом у редакторі
  if (!r.desk) return null;
  r.desk.owner = r;
  if (fromStreet) {
    r.x = rand(30, 450); r.y = 240;
    r.say('Привіт, колеги!', 3);
    r.tasks = [{ type: 'go', x: 240, y: 190 }, { type: 'wait', t: 1 }];
  } else {
    const p = randomFloorPoint(); r.x = p.x; r.y = p.y;
  }
  robots.push(r);
  return r;
}
function removeRobot(r) {
  if (r.busy || (raid && raid.r === r)) return;
  const qi = raidQueue.indexOf(r); if (qi >= 0) raidQueue.splice(qi, 1);
  r.clearTasks();
  if (r.desk) r.desk.owner = null;
  robots = robots.filter(o => o !== r);
  settings.custom = settings.custom.filter(c => c.name !== r.name);
  delete settings.modes[r.name];
  save(); buildAgentRows();
}

// ==========================================================================
//   ТРЕКЕР (локальний бекенд)
// ==========================================================================
// Ігрова поведінка (mode/autoActive) відокремлена від реального стану ШІ (r.ai).
// Короткі обриви зв'язку (< TRACKER_GRACE) не змінюють поведінку персонажів;
// довгий обрив — персонажі відпочивають, а панель чесно показує «немає зв'язку».
const TRACKER_GRACE = 10;   // с
const backend = { online: false, data: null, fails: 0, lastOk: 0, lost: false, everOnline: false, offset: 0 };
function applyStatus(j, nowS = Date.now() / 1000) {
  backend.online = true; backend.lost = false; backend.everOnline = true;
  backend.data = j; backend.fails = 0; backend.lastOk = nowS;
  backend.offset = typeof j.server_time === 'number' ? nowS - j.server_time : 0;
  let finished = 0;
  for (const r of robots) {
    const a = j.agents && j.agents[r.key];
    // v2.4: завдання щойно завершилось (не помилкою) — дзвіночок (v2.6: + XP за завдання)
    if (r.ai && r.ai.working && a && !a.working && a.state !== 'ERROR') { finished++; gainXP(r, XP_TASK); }
    r.ai = a || null;
    r.autoActive = !!(a && a.working);
  }
  if (finished) Sound.play('chime');
  return finished;
}
function connectionFailed(nowS = Date.now() / 1000) {
  backend.fails++;
  // перший запуск без трекера — одразу офлайн; після успішного зв'язку — пільговий період
  if (!backend.everOnline ? backend.fails >= 2 : nowS - backend.lastOk > TRACKER_GRACE) {
    backend.online = false; backend.lost = backend.everOnline;
    for (const r of robots) r.autoActive = false;
  }
}
async function poll() {
  let ok = false;
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 1500);
    const res = await fetch(API_BASE + '/api/status', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(to);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    if (!backend.everOnline && API_BASE) loadDialogues();   // v3.0: трекер стартував після сторінки (шпалери) — репліки з файлу
    applyStatus(j);
    ok = true;
  } catch {
    connectionFailed();
  }
  // v3.0: сторінка не з трекера (file:// — Wallpaper Engine): трекер міг стартувати на резервному порту
  if (!ok && API_BASE && backend.fails % 3 === 0) await discoverApi();
  setTimeout(poll, pollDelay(ok));
}
/** v3.0: плавне очікування трекера в режимі шпалер — 1 с, далі рідше (до 5 с); у звичайному вікні — завжди 1 с. */
function pollDelay(ok) {
  if (ok || backend.online || !wallpaperOn()) return 1000;
  return Math.min(5000, 1000 + backend.fails * 250);
}
const API_PORTS = Array.from({ length: 11 }, (_, i) => 8765 + i);   // як у tracker.py (PORT_FALLBACK) і розширенні
/** v3.0: шукає запущений трекер AI Office на 127.0.0.1:8765–8775 (/api/health). Повертає адресу або null. */
async function discoverApi() {
  const probe = async port => {
    const base = 'http://127.0.0.1:' + port;
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 800);
    try {
      const res = await fetch(base + '/api/health', { cache: 'no-store', signal: ctl.signal });
      const j = await res.json();
      return j && j.ok && j.app === 'AI Office' ? base : null;
    } catch { return null; } finally { clearTimeout(to); }
  };
  const found = (await Promise.all(API_PORTS.map(probe))).find(Boolean) || null;
  if (found) API_BASE = found;
  return found;
}
function fmtAgo(s) {
  if (s == null) return '—';
  if (s < 60) return Math.round(s) + 'с тому';
  if (s < 3600) return Math.round(s / 60) + 'хв тому';
  if (s < 86400) return Math.round(s / 3600) + 'год тому';
  return Math.round(s / 86400) + 'д тому';
}
const pad2 = n => String(n).padStart(2, '0');
function fmtHMS(sec) {
  if (sec == null || !isFinite(sec) || sec < 0) return '--:--:--';
  sec = Math.floor(sec);
  return `${pad2(Math.floor(sec / 3600))}:${pad2(Math.floor(sec / 60) % 60)}:${pad2(sec % 60)}`;
}
const AI_STATES = {
  IDLE: ['Відпочиває', ''], WORKING: ['Працює', 'work'], THINKING: ['Думає', 'think'], TOOL_USE: ['Інструменти', 'tool'],
  WAITING: ['Чекає дозволу', 'wait'], ERROR: ['Помилка', 'err'], OFFLINE: ['Офлайн', 'off'],
};
const SOURCE_NAMES = {
  'claude-hooks': 'Claude Code hooks', 'gemini-hooks': 'Gemini CLI hooks', 'antigravity-hooks': 'Antigravity', 'codex-hooks': 'Codex',
  browser: 'розширення браузера',
  'event-api': 'API подій', files: '~/.claude (файли)', window: 'вікно (Enter/клік)', api: 'API активності', none: 'немає',
};
// v2.5: короткі теги джерела для компактного рядка телеметрії (повна назва — у підказці)
const SOURCE_SHORT = {
  'claude-hooks': 'Claude hooks', 'gemini-hooks': 'Gemini hooks', 'antigravity-hooks': 'Antigravity', 'codex-hooks': 'Codex', browser: 'браузер', 'event-api': 'API подій',
  files: '~/.claude', window: 'вікно', api: 'API',
};
// v3.1: джерело (клієнт) окремо від агента: «Codex · codex · gpt-…» — клієнт і модель лише коли їх підтвердив сам клієнт
function sourceDetail(a) {
  const base = SOURCE_NAMES[a.source] || a.source || '—';
  if (a.source !== 'antigravity-hooks' && a.source !== 'codex-hooks') return base;
  const extra = [a.client && a.client !== a.source ? a.client : '', a.model || ''].filter(Boolean);
  return extra.length ? base + ' · ' + extra.join(' · ') : base;
}
// Реальний стан ШІ для панелі: {label, cls, timer, sessions, source, exact, note}
function aiView(r, nowS = Date.now() / 1000) {
  if (!backend.online) {
    return backend.lost
      ? { label: 'Немає зв\'язку', cls: 'off', timer: '--:--:--', sessions: '—', source: 'трекер', exact: null,
        note: `зв'язок із трекером втрачено ${fmtAgo(nowS - backend.lastOk)}` }
      : { label: 'Трекер офлайн', cls: 'off', timer: '--:--:--', sessions: '—', source: '—', exact: null, note: 'трекер офлайн — лише ручний режим' };
  }
  const a = r.ai;
  if (!a) return { label: 'Немає даних', cls: 'off', timer: '--:--:--', sessions: '0', source: '—', exact: null, note: 'немає авто-джерела (можна через /api/event)' };
  const [label, cls] = AI_STATES[a.state] || [a.state, ''];
  const reconnecting = backend.fails > 0;
  const serverNow = nowS - backend.offset;
  const timer = a.working && a.task_started ? fmtHMS(serverNow - a.task_started) : '--:--:--';
  const exact = a.confidence === 'exact';
  let note;
  if (reconnecting) note = 'перепідключення до трекера…';
  else if (a.working) note = (a.tool || a.detail || 'виконує завдання') + (!exact && a.seconds_left ? ` · ще ${Math.ceil(a.seconds_left)}с` : '');
  else if (a.state === 'ERROR') note = a.detail || 'помилка';
  else if (a.state === 'OFFLINE') note = 'джерело даних не підключене';
  else note = a.seconds_ago != null ? `остання активність ${fmtAgo(a.seconds_ago)}` : 'очікую активності';
  return {
    label, cls, timer, sessions: String(a.active_sessions || 0) + (a.sessions > a.active_sessions ? `/${a.sessions}` : ''),
    source: sourceDetail(a), exact, note,
  };
}
function agentInfo(r) { return aiView(r).note; }

// Діагностика інтеграцій: «встановлено» (є налаштування) ≠ «реально надходять події»
const INTEG_STATES = {
  not_connected: ['Не підключено', 'off'], configured: ['Очікує першої події', 'wait'],
  connected: ['Підключено', 'work'], no_link: ['Немає зв\'язку', 'err'], error: ['Помилка', 'err'],
};
function integView(nowS = Date.now() / 1000) {
  const list = backend.online && backend.data && backend.data.integrations;
  if (!list) return [];
  return ['claude', 'gemini', 'antigravity', 'codex', 'browser'].filter(k => list[k]).map(k => {
    const v = list[k];
    const [label, cls] = INTEG_STATES[v.state] || [v.state, ''];
    const ago = v.last_event ? fmtAgo(nowS - backend.offset - v.last_event) : 'подій ще не було';
    const showHint = v.state === 'not_connected' || v.state === 'configured' || v.state === 'no_link' || v.state === 'error';
    return { key: k, state: v.state, name: v.label, label, cls, ago, note: v.note || '', hint: showHint ? v.hint : '' };
  });
}

// ==========================================================================
//   ПАНЕЛЬ КЕРУВАННЯ
// ==========================================================================
const $ = s => document.querySelector(s);
const panel = $('#panel'), mini = $('#mini');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function setCollapsed(v) {
  settings.collapsed = v; save();
  panel.classList.toggle('hidden', v); mini.classList.toggle('hidden', !v);
  $('#wpGear').classList.toggle('hidden', !v);   // v3.0: ⚙️ — видно лише в режимі шпалер (CSS body.wallpaper)
}
$('#collapse').onclick = () => setCollapsed(true);
$('#wpGear').onclick = () => setCollapsed(false);   // v3.0: шпалери — клавіатура й подвійний клік недоступні
mini.onclick = () => setCollapsed(false);
window.addEventListener('keydown', e => {
  if ((e.key === 'h' || e.key === 'H' || e.key === 'р' || e.key === 'Р') && document.activeElement.tagName !== 'INPUT') setCollapsed(!settings.collapsed);
});

// v2.5: вкладки панелі — лише CSS-класи (active / on), id і data-атрибути елементів не змінюються
const TABS = ['office', 'design', 'world'];
function setTab(name) {
  const tab = TABS.includes(name) ? name : 'office';
  settings.tab = tab; save();
  for (const b of document.querySelectorAll('#tabs .tab')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const p of document.querySelectorAll('#panel .tab-pane')) p.classList.toggle('active', p.dataset.pane === tab);
  if (tab !== 'design' && edit.on) setEditor(false);   // редактор живе лише у вкладці «Дизайн»
  return tab;
}
for (const b of document.querySelectorAll('#tabs .tab')) b.onclick = () => setTab(b.dataset.tab);
$('#helpBtn').onclick = () => {
  const open = $('#helpBox').classList.toggle('hidden') === false;
  $('#helpBtn').classList.toggle('on', open);
  $('#helpBtn').textContent = open ? '× Сховати підказку' : '? Підказка';
};

function buildAgentRows() {
  const box = $('#agents');
  // v2.5: один бейдж стану, компактна телеметрія (⏱ + тег джерела), «Звільнити» — окремо внизу картки
  box.innerHTML = robots.map(r => `
    <div class="agent" data-name="${esc(r.name)}">
      <div class="arow">
        <span class="dot" style="--c:${r.color};--g:${r.neon}"></span><b>${esc(r.name)}</b>
        <span class="ai-st" title="Стан агента"></span>
        ${r.custom ? '<button class="btn rm" title="Прибрати агента">×</button>' : ''}
      </div>
      <div class="seg mode">
        <button class="btn" data-m="auto" title="Стан — за даними трекера">Авто</button>
        <button class="btn" data-m="work">Працює</button>
        <button class="btn" data-m="rest">Відпочиває</button>
      </div>
      <div class="tele">
        <span class="ai-tm" title="Тривалість поточного завдання"></span>
        <span class="ai-conf"></span>
        <span class="ai-ses" title="Активні сесії / усі сесії"></span>
      </div>
      <div class="info"></div>
      <div class="afoot"><button class="btn rst" title="Скинути завислу сесію: закрити поточне завдання за останньою реальною подією (якщо таймер «завис»)">⟲ Скинути сесію</button>
        <button class="btn fire" title="Звільнити — приїде бусик ТЦК">🚐 Звільнити</button></div>
    </div>`).join('');
  for (const el of box.querySelectorAll('.agent')) {
    const r = robots.find(o => o.name === el.dataset.name);
    for (const b of el.querySelectorAll('.mode .btn')) b.onclick = () => { r.manual = b.dataset.m; refreshPanel(); };
    el.querySelector('.fire').onclick = () => { requestRaid(r); refreshPanel(); };
    el.querySelector('.rst').onclick = () => { resetSession(r); refreshPanel(); };   // v2.7
    const rm = el.querySelector('.rm'); if (rm) rm.onclick = () => removeRobot(r);
  }
  $('#addAgent').disabled = robots.length >= MAX_AGENTS;
  refreshPanel();
}
/** v2.5: єдиний бейдж стану картки: «На перевірці» → ручний режим / трекер недоступний → фактичний стан ШІ. */
function agentBadge(r, v, cd) {
  if (cd !== null) return { label: 'На перевірці', cls: 'raid', title: 'Сценка «Звільнити» — агент повернеться' };
  if (r.manual !== 'auto' || !backend.online) {
    const work = r.mode() === 'WORKING';
    return { label: work ? 'Працює' : 'Відпочиває', cls: work ? 'work' : '', title: r.manual !== 'auto' ? 'Ручний режим' : v.note };
  }
  return { label: v.label, cls: v.cls, title: 'Фактичний стан ШІ за даними трекера' };
}
function refreshPanel() {
  const conn = $('#conn');
  const recon = backend.online && backend.fails > 0;
  conn.className = backend.online && !recon ? 'on' : 'off';
  conn.textContent = !backend.online ? (backend.lost ? '● немає зв\'язку' : '● офлайн') : recon ? '● зв\'язок…' : '● трекер';
  conn.title = backend.online ? (recon ? 'Короткий обрив зв\'язку — стан персонажів збережено' : 'Локальний трекер підключено (127.0.0.1)')
    : backend.lost ? 'Зв\'язок із трекером втрачено — персонажі відпочивають' : 'Трекер не запущено — працює ручний режим';
  const nowS = Date.now() / 1000;
  for (const el of document.querySelectorAll('#agents .agent')) {
    const r = robots.find(o => o.name === el.dataset.name); if (!r) continue;
    const cd = raidCountdown(r);
    for (const b of el.querySelectorAll('.mode .btn')) b.classList.toggle('on', b.dataset.m === r.manual);
    const v = aiView(r, nowS), badge = agentBadge(r, v, cd);
    const ast = el.querySelector('.ai-st');
    ast.textContent = badge.label; ast.className = 'ai-st ' + badge.cls; ast.title = badge.title;
    el.querySelector('.ai-tm').textContent = '⏱ ' + v.timer;
    el.querySelector('.ai-ses').textContent = v.sessions === '—' ? '' : 'сесій ' + v.sessions;
    const conf = el.querySelector('.ai-conf'), src = r.ai && r.ai.source;
    conf.textContent = v.exact === null ? v.source : (v.exact ? 'Точний' : 'Приблизний') + ' · ' + (SOURCE_SHORT[src] || v.source);
    conf.className = 'ai-conf ' + (v.exact === null ? '' : v.exact ? 'exact' : 'est') + (v.source === '—' ? ' hidden' : '');
    conf.title = 'Джерело: ' + v.source + (v.exact === null ? '' : v.exact ? ' (точне)' : ' (приблизне)');
    const info = el.querySelector('.info');
    info.textContent = v.note; info.title = v.note;
    const rb = el.querySelector('.rst');   // v2.7: «Скинути завислу сесію» — лише коли є що скидати
    const armed = r.resetArm && Date.now() - r.resetArm < 4000;
    rb.disabled = !backend.online || !(r.ai && (r.ai.working || r.ai.active_sessions > 0));
    rb.textContent = armed ? '⟲ Точно? Ще раз' : '⟲ Скинути сесію';
    rb.classList.toggle('on', !!armed);
    const fb = el.querySelector('.fire'), rm = el.querySelector('.rm');
    fb.disabled = cd !== null;
    fb.textContent = raidButtonText(r, cd);   // v2.6: етапи сценки з Воєнкоматом
    if (rm) rm.disabled = cd !== null;
  }
  const ib = $('#integ');
  if (ib) {
    const rows = integView(nowS);
    const html = !rows.length
      ? `<div class="integ-off">${backend.online ? 'немає даних' : 'трекер офлайн — стан інтеграцій невідомий'}</div>`
      // v2.5: рівні однорядкові позиції; примітка й інструкція з підключення — у підказці (без обірваних підписів)
      : rows.map(v => `<div class="integ" title="${esc([v.note, v.hint].filter(Boolean).join(' — '))}"><b>${esc(v.name)}</b>
      <span class="ai-st ${v.cls}">${esc(v.label)}</span><span class="integ-ago">${esc(v.ago)}</span></div>`).join('');
    if (ib.dataset.html !== html) { ib.innerHTML = html; ib.dataset.html = html; }   // без зайвих перемальовувань
  }
  for (const b of document.querySelectorAll('#season .btn')) b.classList.toggle('on', b.dataset.v === settings.season);
  for (const b of document.querySelectorAll('#weather .btn')) b.classList.toggle('on', b.dataset.v === settings.weather);
  for (const b of document.querySelectorAll('#tod .btn')) b.classList.toggle('on', b.dataset.v === settings.tod);
  refreshEditor();
  refreshLevel(); refreshWorldButtons();   // v2.6
}
for (const b of document.querySelectorAll('#season .btn')) b.onclick = () => { settings.season = b.dataset.v; particles = []; save(); buildStatic(); refreshPanel(); };
for (const b of document.querySelectorAll('#weather .btn')) b.onclick = () => { settings.weather = b.dataset.v; particles = []; save(); refreshPanel(); };
for (const b of document.querySelectorAll('#tod .btn')) b.onclick = () => { settings.tod = b.dataset.v; save(); refreshPanel(); };

// ---------- v2.4: події, репліки, звук ----------
let noteT = 0;
function officeNote(text, err = false) {
  const el = $('#officeNote');
  el.textContent = text; el.className = 'onote' + (err ? ' err' : '');
  clearTimeout(noteT); noteT = setTimeout(() => { el.textContent = ''; }, 6000);
}
function dlgNoteText(st) {
  return st.source === 'file' ? `Репліки: ${st.count} з dialogues.json` : `Вбудовані репліки (${st.error || 'файл недоступний'})`;
}
$('#eventBtn').onclick = () => {
  const e = triggerRandomEvent();
  if (e) officeNote('Подія: ' + EVENT_NAMES[e.kind]);
  else officeNote(raid ? 'Під час сценки «Звільнити» подій немає' : 'Зачекайте — подія ще триває', true);
};
$('#dlgBtn').onclick = async () => {
  officeNote('Оновлюю репліки…');
  const st = await loadDialogues();
  officeNote(dlgNoteText(st), st.source !== 'file');
};
function refreshSound() {
  const st = Sound.settings, tg = $('#sndToggle'), amb = $('#sndAmb'), vol = $('#sndVol');
  tg.textContent = st.enabled ? '🔊 Увімк' : '🔇 Без звуку'; tg.classList.toggle('on', st.enabled);
  amb.textContent = st.ambient ? '🌧 Ембієнт: так' : '🌧 Ембієнт: ні'; amb.classList.toggle('on', st.ambient);
  amb.disabled = vol.disabled = !st.enabled;
  if (String(vol.value) !== String(Math.round(st.volume * 100))) vol.value = Math.round(st.volume * 100);
  $('#sndVolV').textContent = Math.round(st.volume * 100) + '%';
}
$('#sndToggle').onclick = () => { Sound.unlock(); Sound.setEnabled(!Sound.settings.enabled); refreshSound(); };
$('#sndAmb').onclick = () => { Sound.setAmbient(!Sound.settings.ambient); refreshSound(); };
$('#sndVol').oninput = e => { Sound.setVolume(Number(e.target.value) / 100); refreshSound(); };
$('#sndVol').onchange = () => Sound.play('ui', { gesture: true });
// AudioContext — лише після жесту користувача (правила автозапуску браузерів)
window.addEventListener('pointerdown', () => Sound.unlock(), true);
window.addEventListener('keydown', () => Sound.unlock(), true);
panel.addEventListener('click', e => { if (e.target && e.target.closest && e.target.closest('.btn')) Sound.play('ui', { gesture: true }); });

const EXTRA_COLORS = ['#e05a8a', '#d8b030', '#30b8c8', '#9a7ad8', '#d85a3a', '#8a9aa8'];
function nextColor() { return EXTRA_COLORS[(settings.custom.length) % EXTRA_COLORS.length]; }
$('#newColor').value = nextColor();
$('#addAgent').onclick = () => {
  const inp = $('#newName');
  let name = inp.value.trim().toUpperCase().replace(/[^A-ZА-ЯІЇЄҐ0-9_\- ]/g, '').slice(0, 10);
  if (!name) name = 'BOT-' + (robots.length + 1);
  if (robots.some(r => r.name === name)) { inp.value = ''; inp.placeholder = 'Таке ім\'я вже є'; return; }
  if (robots.length >= MAX_AGENTS) return;
  const color = $('#newColor').value;
  const def = { name, color, neon: shade(color, 0.4), custom: true };
  if (spawnRobot(def, true)) { settings.custom.push(def); save(); }
  inp.value = ''; $('#newColor').value = nextColor();
  buildAgentRows();
};
$('#newName').addEventListener('keydown', e => { if (e.key === 'Enter') $('#addAgent').click(); });

/** v2.7: «Скинути завислу сесію» (POST /api/reset): перший клік — підтвердження, другий (протягом 4 с) — скидання. */
async function resetSession(r, confirmed = false) {
  if (!r) return null;
  if (!confirmed && !(r.resetArm && Date.now() - r.resetArm < 4000)) {
    r.resetArm = Date.now();
    officeNote(`${r.name}: клацніть «Точно?» ще раз, щоб закрити завдання за останньою реальною подією`);
    return 'armed';
  }
  r.resetArm = 0;
  if (!backend.online) { officeNote('Трекер офлайн — скидати нічого', true); return null; }
  try {
    const res = await fetch(API_BASE + '/api/reset', { method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: r.key }) });
    const j = await res.json();
    if (!res.ok || !j.ok) throw new Error(j.error || 'HTTP ' + res.status);
    officeNote(`⟲ ${r.name}: сесію скинуто (закрито завдань: ${j.closed})`);
    return j;
  } catch (e) {
    officeNote('Не вдалося скинути сесію: ' + (e && e.message || e), true);
    return null;
  }
}

/** v2.7: «📷 Знімок офісу» — чистий PNG сцени (без бічної панелі й сітки редактора). */
let snapClean = false;
function snapshotOffice() {
  const name = `ai-office_${statsStamp()}.png`;
  snapClean = true;
  try { render(); } catch (e) { console.error(e); } finally { snapClean = false; }
  const done = blob => {
    if (!blob) { officeNote('Не вдалося зберегти знімок', true); return; }
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    officeNote('📷 Знімок збережено: ' + name);
    Sound.play('ui');
  };
  if (typeof screenCv.toBlob === 'function') screenCv.toBlob(done, 'image/png'); else done(null);
  return name;
}
$('#snapBtn').onclick = () => snapshotOffice();

// ==========================================================================
//   СТАТИСТИКА (v2.2) — вікно «Журнал офісу» за даними GET /api/stats
// ==========================================================================
// Дані опитуються лише поки вікно відкрите (кожні 2 с); між опитуваннями час
// агентів, що працюють зараз, домальовується локально — секунди йдуть рівно.
const STATS_POLL = 2000;
const STATS_PERIODS = { today: 'Сьогодні', week: 'За 7 днів', all_time: 'За весь час' };
const statsUI = { open: false, period: 'today', data: null, fetchedAt: 0, error: '', poll: 0, tick: 0 };
const pctText = v => (v == null ? '—' : (Math.round(v * 10) / 10) + '%');
function agentColor(key) { const r = robots.find(o => o.key === key); return r ? r.color : '#9a7a5a'; }
// Чиста функція (тестується): дані періоду -> картки з відносною шкалою, office-блок
function statsView(data, period, extraSec = 0, robotKeys = []) {
  const p = data && data.periods && data.periods[period];
  if (!p) return null;
  const agents = Object.values(p.agents).map(a => Object.assign({}, a));
  for (const k of robotKeys) {
    if (!agents.some(a => a.agent === k)) {
      agents.push({ agent: k, label: k, work_seconds: 0, tasks_completed: 0, tasks_cancelled: 0, tasks_error: 0,
        tool_count: 0, avg_task_seconds: 0, peak_hour_label: '—', accuracy_pct: null, active_now: false });
    }
  }
  let live = 0;
  for (const a of agents) {
    if (a.active_now && extraSec > 0) { a.work_seconds += extraSec; live++; }
    a.work_hms = fmtHMS(a.work_seconds);
  }
  agents.sort((x, y) => y.work_seconds - x.work_seconds || (x.label < y.label ? -1 : 1));
  const max = Math.max(1, ...agents.map(a => a.work_seconds));
  for (const a of agents) a.pct = a.work_seconds > 0 ? Math.max(2, Math.round(100 * a.work_seconds / max)) : 0;
  const office = Object.assign({}, p.office);
  office.total_seconds += extraSec * live;
  office.total_hms = fmtHMS(office.total_seconds);
  return { label: p.label, agents, office };
}
const CSV_COLS = ['period', 'agent', 'label', 'work_seconds', 'work_hms', 'tasks_completed', 'tasks_cancelled', 'tasks_error',
  'tool_count', 'avg_task_seconds', 'avg_task_hms', 'peak_hour', 'accuracy_pct', 'active_now'];
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function statsToCSV(data) {
  const lines = [CSV_COLS.join(',')];
  for (const period of Object.keys(STATS_PERIODS)) {
    const p = data && data.periods && data.periods[period];
    if (!p) continue;
    for (const a of Object.values(p.agents)) lines.push(CSV_COLS.map(c => csvCell(c === 'period' ? period : a[c])).join(','));
    const o = p.office;
    lines.push(CSV_COLS.map(c => csvCell({
      period, agent: 'OFFICE', label: 'Офіс (усі ШІ)', work_seconds: o.total_seconds, work_hms: o.total_hms,
      tasks_completed: o.tasks_completed, tool_count: o.tool_count, peak_hour: o.peak_hour,
      active_now: o.active_agents > 0,
    }[c])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
function downloadText(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function statsStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}
async function loadStats() {
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 3000);
    const res = await fetch(API_BASE + '/api/stats', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(to);
    const j = await res.json();
    if (!res.ok || !j.ok) throw new Error(j.error || 'HTTP ' + res.status);
    statsUI.data = j; statsUI.fetchedAt = Date.now() / 1000; statsUI.error = '';
    syncProgress(j);   // v2.6: свіжа історія — і база XP офісу
  } catch (e) {
    statsUI.error = backend.online ? 'не вдалося отримати статистику: ' + (e && e.message || e) : 'трекер офлайн — статистика недоступна';
  }
  renderStats();
}
// без зайвих перемальовувань: підказки й анімація барів не «блимають» щосекунди
function setHTML(el, html) { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } }
function statCell(icon, label, value, title = '') {
  // v2.5: ієрархія — велике значення зверху, акуратний підпис знизу
  return `<div class="sm-cell" title="${esc(title)}"><b>${esc(value)}</b><span>${icon} ${esc(label)}</span></div>`;
}
function renderStats() {
  if (!statsUI.open) return;
  for (const b of document.querySelectorAll('#statsPeriod .btn')) b.classList.toggle('on', b.dataset.p === statsUI.period);
  const extra = statsUI.fetchedAt ? Math.max(0, Math.min(STATS_POLL / 1000 * 3, Date.now() / 1000 - statsUI.fetchedAt)) : 0;
  const v = statsView(statsUI.data, statsUI.period, extra, robots.map(r => r.key));
  const note = $('#statsNote');
  note.textContent = statsUI.error || (v ? `${v.label} · оновлюється наживо` : 'завантаження…');
  note.className = statsUI.error ? 'err' : '';
  $('#statsJson').disabled = $('#statsCsv').disabled = !statsUI.data;
  if (!v) { setHTML($('#statsOffice'), ''); setHTML($('#statsAgents'), ''); return; }
  const o = v.office;
  const maxH = Math.max(1, ...(o.hourly || [0]));
  // v2.5: кожна година — колонка на всю висоту (підказка й на порожніх годинах), текст підказки — data-tip
  const bars = (o.hourly || []).map((s, h) => `<span class="col" data-tip="${hourTip(h, s, h === o.peak_hour)}"><i style="height:${s > 0 ? Math.max(8, Math.round(100 * s / maxH)) : 0}%"
    class="${h === o.peak_hour ? 'pk' : ''}"></i></span>`).join('');
  setHTML($('#statsOffice'), `<div class="sm-office">
    <div class="sm-otitle">🏠 Офіс загалом</div>
    <div class="sm-grid">
      ${statCell('⏱', 'Сумарний час усіх ШІ', o.total_hms, 'Сума часу роботи кожного агента')}
      ${statCell('🏆', 'Найактивніший', o.most_active_agent ? o.most_active_label : '—')}
      ${statCell('☀', 'Пікова година', o.peak_hour_label)}
      ${statCell('✔', 'Завдань / інструментів', `${o.tasks_completed} / ${o.tool_count}`)}
    </div>
    <div class="sm-hours">${bars}</div>
    <div class="sm-hlabels"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
  </div>`);
  setHTML($('#statsAgents'), v.agents.map(a => `<div class="sm-card">
    <div class="sm-crow"><span class="dot" style="--c:${esc(agentColor(a.agent))};--g:${esc(agentColor(a.agent))}"></span>
      <b>${esc(a.label)}</b>${a.active_now ? '<span class="ai-st work">● працює зараз</span>' : ''}
      <span class="sm-time">${esc(a.work_hms)}</span></div>
    <div class="sm-bar" title="${a.pct}% від найактивнішого агента"><i style="width:${a.pct}%;--c:${esc(agentColor(a.agent))}"></i></div>
    <div class="sm-grid">
      ${statCell('✔', 'Завдань', a.tasks_completed, `перервано: ${a.tasks_cancelled || 0}, з помилкою: ${a.tasks_error || 0}`)}
      ${statCell('🔧', 'Інструментів', a.tool_count)}
      ${statCell('⌛', 'Середнє', fmtHMS(a.avg_task_seconds), 'Середня тривалість завершеного завдання')}
      ${statCell('☀', 'Пікова година', a.peak_hour_label)}
      ${statCell('🎯', 'Точний трекінг', pctText(a.accuracy_pct), 'Частка часу з точних джерел (hooks / API подій)')}
    </div>${sourceRow(a)}</div>`).join(''));
}
/** v3.1: «За клієнтом» — час по джерелах агента (Codex, Antigravity, браузер…). Загальний час агента — об'єднання
 *  інтервалів, тож сума клієнтів може перевищувати його (перекриття враховано один раз). */
function sourceRow(a) {
  const src = a.by_source ? Object.values(a.by_source).filter(x => x.work_seconds > 0) : [];
  if (!src.length) return '';
  const items = src.map(x => `${esc(x.label)} ${esc(fmtHMS(x.work_seconds))}${x.active_now ? ' ●' : ''}`).join(' · ');
  return `<div class="sm-src" title="Час за клієнтом (джерелом). Перекриття між клієнтами в загальному часі рахується один раз">За клієнтом: ${items}</div>`;
}
/** Текст підказки стовпчика 24-годинної гістограми. */
function hourTip(h, sec, peak) {
  return `${pad2(h)}:00–${pad2((h + 1) % 24)}:00 · ${sec > 0 ? fmtHMS(sec) : 'без активності'}${peak ? ' · пік' : ''}`;
}
// Спливаюча підказка над стовпчиками гістограми (делегування подій — HTML перемальовується)
function statsTipAt(target, clientX, clientY) {
  const tip = $('#statsTip'), col = target && target.closest ? target.closest('.sm-hours .col') : null;
  if (!col) { tip.classList.add('hidden'); return null; }
  const box = $('#statsModal .sm-box').getBoundingClientRect();
  tip.textContent = col.dataset.tip;
  tip.classList.remove('hidden');
  tip.style.left = Math.round(clamp(clientX - box.left + 12, 4, box.width - tip.offsetWidth - 8)) + 'px';
  tip.style.top = Math.round(clientY - box.top - tip.offsetHeight - 10) + 'px';
  return col.dataset.tip;
}
$('#statsOffice').addEventListener('mousemove', e => statsTipAt(e.target, e.clientX, e.clientY));
$('#statsOffice').addEventListener('mouseleave', () => $('#statsTip').classList.add('hidden'));

function openStats() {
  statsUI.open = true;
  $('#statsModal').classList.remove('hidden');
  renderStats(); loadStats();
  clearInterval(statsUI.poll); clearInterval(statsUI.tick);
  statsUI.poll = setInterval(loadStats, STATS_POLL);
  statsUI.tick = setInterval(renderStats, 1000);
}
function closeStats() {
  statsUI.open = false;
  $('#statsModal').classList.add('hidden'); $('#statsTip').classList.add('hidden');
  clearInterval(statsUI.poll); clearInterval(statsUI.tick);
}
$('#statsBtn').onclick = openStats;
$('#statsClose').onclick = closeStats;
$('#statsModal').onclick = e => { if (e.target === $('#statsModal')) closeStats(); };
for (const b of document.querySelectorAll('#statsPeriod .btn')) b.onclick = () => { statsUI.period = b.dataset.p; renderStats(); };
$('#statsJson').onclick = () => statsUI.data && downloadText(`ai-office-stats_${statsStamp()}.json`,
  JSON.stringify(statsUI.data, null, 2), 'application/json');
$('#statsCsv').onclick = () => statsUI.data && downloadText(`ai-office-stats_${statsStamp()}.csv`,
  '﻿' + statsToCSV(statsUI.data), 'text/csv;charset=utf-8');
window.addEventListener('keydown', e => { if (e.key === 'Escape' && statsUI.open) closeStats(); });

// ==========================================================================
//   v2.7: ЖИВІ ДЕТАЛІ — пошта, дошка завдань, вініл, корона MVP, втома, клік по меблях
// ==========================================================================
// ---------- поштова скринька: лист із бонусом +XP, жартом або колекційним сувеніром ----------
const MAIL_KEY = 'ai-office-mail';
const MAIL_JOKES = [
  'Шановний офісе! Ваш кіт подав заявку на посаду тимлід. Розглянемо після обіду. — HR',
  'Нагадування: «працює на моїй машині» — не аргумент на code review.',
  'Лист від GPU: «Я втомився. Дайте мені вихідний і трохи термопасти».',
  'Рецепт продуктивності: 1 кава, 2 тести, 0 мітингів.',
  'Клієнт пише: «Можна те саме, але інакше?» Відповідь: «Звісно».',
  'Офіційно: стікер «Не чіпати — працює» визнано архітектурним патерном.',
];
const MAIL_SOUVENIRS = ['🎟 Квиток на ШІ-конференцію', '🧸 Плюшевий робот', '🪐 Значок «Хмарні обчислення»', '🍀 Щасливий конденсатор',
  '📼 Касета з lo-fi', '🧲 Магніт «main не чіпати»', '🎖 Медаль «0 багів за день»', '🗝 Ключ від серверної', '🌵 Мінікактус-тестувальник',
  '🖋 Перо «Чистий код»', '🦆 Гумова качечка для дебагу', '🍪 Печиво з передбаченням'];
const mail = { pending: null, nextT: rand(90, 240), opened: 0, souvenirs: [] };
try { const o = JSON.parse(localStorage.getItem(MAIL_KEY) || 'null'); if (o && Array.isArray(o.souvenirs)) mail.souvenirs = o.souvenirs.filter(s => MAIL_SOUVENIRS.includes(s)); } catch { /* ignore */ }
const mailboxItem = () => layout.items.find(it => it.type === 'mailbox') || null;
function updateMail(dt) {
  if (mail.pending || !mailboxItem()) return false;
  if ((mail.nextT -= dt) > 0) return false;
  deliverMail();
  return true;
}
/** Новий лист у скриньці (прапорець піднімається). kind — 'xp' | 'joke' | 'souvenir' (для тестів). */
function deliverMail(kind) {
  const k = kind || pick(['xp', 'xp', 'joke', 'souvenir']);
  mail.pending = { kind: k, at: time };
  Sound.play('notify');
  officeNote('📬 У поштовій скриньці лист! Клацніть по скриньці біля входу');
  return mail.pending;
}
/** Відкрити лист (клік по скриньці): нарахувати бонус / показати жарт / додати сувенір у колекцію. */
function openMail() {
  const m = mail.pending;
  if (!m) { officeNote('📭 Пошти поки немає — листоноша заходить кожні кілька хвилин'); return null; }
  mail.pending = null; mail.nextT = rand(240, 600); mail.opened++;
  let title = '📬 Лист', body = '';
  if (m.kind === 'xp') {
    const n = randi(10, 30); m.xp = n;
    const ev = Prog.add(n); handleLevelEvent(ev); refreshLevel();
    const mb = mailboxItem(); if (mb) xpPops.push({ x: mb.x + 4, y: mb.y - 22, n, t: 0, dur: 1.7 });
    title = '📬 Лист від вдячного клієнта'; body = `Бонус: +${n} XP для всього офісу!`;
  } else if (m.kind === 'joke') {
    title = '📬 Лист-жарт'; body = pick(MAIL_JOKES);
  } else {
    const fresh = MAIL_SOUVENIRS.filter(s => !mail.souvenirs.includes(s));
    const s = fresh.length ? pick(fresh) : pick(MAIL_SOUVENIRS);
    if (!mail.souvenirs.includes(s)) mail.souvenirs.push(s);
    try { localStorage.setItem(MAIL_KEY, JSON.stringify({ souvenirs: mail.souvenirs })); } catch { /* ignore */ }
    m.souvenir = s;
    title = '📬 Посилка з сувеніром'; body = `${s} — у колекції ${mail.souvenirs.length} / ${MAIL_SOUVENIRS.length}`;
  }
  showToast(title, body);
  officeNote(`${title}: ${body}`);
  Sound.play('chime', { gesture: true });
  return m;
}
/** Табличка-сповіщення вгорі екрана (та сама, що й «новий рівень»). */
function showToast(title, body, dur = 6) {
  Object.assign(levelToast, { t: 0, dur, title, body });
  return levelToast;
}

// ---------- дошка завдань Kanban: локальний список задач на день ----------
const TODO_KEY = 'ai-office-todo', TODO_MAX = 30;
const TODO_CHEERS = ['Ура, ще одна задача!', 'Так тримати!', 'Галочка — найкращий звук!', 'Продуктивно!', 'Ми команда!'];
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const cleanTodo = v => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '');
/** Чиста функція: збережений стан → список на сьогодні (новий день — виконані задачі прибираються, невиконані лишаються). */
function normalizeTodo(o, day = dayKey()) {
  let items = Array.isArray(o && o.items) ? o.items : [];
  items = items.slice(0, TODO_MAX).map((i, k) => ({ id: String((i && i.id) || 't' + k).replace(/[^\w-]/g, '').slice(0, 16) || 't' + k,
    text: cleanTodo(i && i.text), done: !!(i && i.done) })).filter(i => i.text);
  const same = !!o && o.day === day;
  if (!same) items = items.filter(i => !i.done);
  return { day, items, doneToday: same ? Math.max(0, Number(o.doneToday) || 0) : 0 };
}
let todo = (() => { try { return normalizeTodo(JSON.parse(localStorage.getItem(TODO_KEY) || 'null')); } catch { return normalizeTodo(null); } })();
function saveTodo() { try { localStorage.setItem(TODO_KEY, JSON.stringify(todo)); } catch { /* ignore */ } }
function todoFresh() { if (todo.day !== dayKey()) { todo = normalizeTodo(todo); saveTodo(); } return todo; }
function todoAdd(text) {
  todoFresh();
  const t = cleanTodo(text);
  if (!t || todo.items.length >= TODO_MAX) return null;
  let id; do id = 't' + Math.random().toString(36).slice(2, 8); while (todo.items.some(i => i.id === id));
  const it = { id, text: t, done: false };
  todo.items.push(it); saveTodo(); renderTodo();
  return it;
}
/** Позначити «Виконано» (або зняти позначку). Виконання — піксельне конфеті й радість ШІ. */
function todoToggle(id) {
  todoFresh();
  const it = todo.items.find(i => i.id === id);
  if (!it) return null;
  it.done = !it.done;
  if (it.done) { todo.doneToday++; celebrateTask(it); }
  saveTodo(); renderTodo();
  return it.done;
}
function todoRemove(id) {
  const n = todo.items.length;
  todo.items = todo.items.filter(i => i.id !== id);
  saveTodo(); renderTodo();
  return todo.items.length < n;
}
/** Радість офісу: конфеті над дошкою, вільні ШІ підстрибують зі смайлом і вітають. */
function celebrateTask(it) {
  const board = layout.items.find(o => o.type === 'taskboard');
  const bx = board ? board.x + 15 : (VX0 + VX1) / 2, by = board ? board.y + 10 : 40;
  const cols = ['#ff5a7a', '#ffd84a', '#5ad1ff', '#7aff8a', '#c08aff', '#ff9a3a'];
  for (let i = 0; i < 46; i++) particles.push({ k: 'confetti', x: bx + rand(-16, 16), y: by + rand(-4, 8), vx: rand(-26, 26), vy: rand(-30, 4), life: 0, max: rand(1.8, 3), ph: rand(0, 6), c: pick(cols) });
  let cheered = 0;
  for (const r of robots) {
    if (r.hidden || r.busy) continue;
    r.react = { kind: 'jump', emote: 'smile', t: 0, dur: REACT_DUR.jump };
    if (cheered++ < 2 && !r.bubble) r.say(pick(TODO_CHEERS), 2.4);
  }
  Sound.play('chime', { gesture: true });
  officeNote(`✔ Виконано: «${it.text}» — офіс радіє!`);
  return cheered;
}
function renderTodo() {
  const list = $('#todoList');
  if (!list) return;
  const html = todo.items.length ? todo.items.map(i => `<div class="td-item${i.done ? ' done' : ''}" data-id="${esc(i.id)}">
      <input type="checkbox"${i.done ? ' checked' : ''} title="Виконано"><span>${esc(i.text)}</span>
      <button class="btn rm" title="Прибрати задачу">×</button></div>`).join('')
    : '<div class="onote">Список порожній — додайте першу задачу на сьогодні.</div>';
  setHTML(list, html);
  for (const el of list.querySelectorAll('.td-item')) {
    const id = el.dataset.id;
    el.querySelector('input').onchange = () => todoToggle(id);
    el.querySelector('.rm').onclick = () => todoRemove(id);
  }
  const open = todo.items.filter(i => !i.done).length;
  $('#todoNote').textContent = `Сьогодні виконано: ${todo.doneToday} · залишилось: ${open} · зберігається лише на цьому ПК`;
}
const todoUI = { open: false };
function openTodo() { todoFresh(); todoUI.open = true; $('#todoModal').classList.remove('hidden'); renderTodo(); return true; }
function closeTodo() { todoUI.open = false; $('#todoModal').classList.add('hidden'); }
$('#todoBtn').onclick = openTodo;
$('#todoClose').onclick = closeTodo;
$('#todoModal').onclick = e => { if (e.target === $('#todoModal')) closeTodo(); };
$('#todoAdd').onclick = () => { const inp = $('#todoText'); if (todoAdd(inp.value)) inp.value = ''; inp.focus(); };
$('#todoText').addEventListener('keydown', e => { if (e.key === 'Enter') $('#todoAdd').click(); });
window.addEventListener('keydown', e => { if (e.key === 'Escape' && todoUI.open) closeTodo(); });

// ---------- клік по інтерактивних меблях (поза редактором) ----------
const INTERACTIVE = new Set(['vinyl', 'taskboard', 'mailbox', 'hamster']);
function itemAt(wx, wy) {
  let best = null, bk = -Infinity;
  for (const it of layout.items) {
    if (!INTERACTIVE.has(it.type)) continue;
    const v = visualRect(it);
    if (wx < v.x || wx >= v.x + v.w || wy < v.y || wy >= v.y + v.h) continue;
    if (v.y + v.h > bk) { bk = v.y + v.h; best = it; }
  }
  return best;
}
/** Вініл: вимкнено → платівка 1 → 2 → 3 → вимкнено (процедурний 8-bit lo-fi, sound.js). */
function toggleVinyl() {
  const i = Sound.musicNext ? Sound.musicNext({ gesture: true }) : -1;
  if (!Sound.settings.enabled) officeNote('🔇 Звук вимкнено — увімкніть його у вкладці «Світ і Звук»', true);
  else officeNote(i >= 0 ? `🎵 Платівка: «${VINYL_TRACKS[i]}» (клік — наступна)` : '⏹ Програвач вимкнено');
  return i;
}
function useItem(it) {
  if (!it) return null;
  if (it.type === 'vinyl') toggleVinyl();
  else if (it.type === 'taskboard') openTodo();
  else if (it.type === 'mailbox') openMail();
  else if (it.type === 'hamster') { officeNote(hamster.asleep ? '🐹 Хом\'як спить — усі ШІ відпочивають' : `🐹 Хом'як біжить: працюють ${hamster.n} ШІ`); Sound.play('ui', { gesture: true }); }
  return it.type;
}
function updateMusicNotes(dt) {
  if (!(Sound.musicTrack >= 0)) return;
  for (const it of layout.items) {
    if (it.type !== 'vinyl' || Math.random() >= dt * 2.2) continue;
    particles.push({ k: 'note', x: it.x + 8 + rand(-3, 3), y: it.y - 8, vx: rand(-4, 4), vy: rand(-12, -7), life: 0, max: rand(1.4, 2.2), ph: rand(0, 6), c: pick(['#ffd84a', '#ff9ac0', '#9ad8ff']) });
  }
}

// ---------- корона «MVP дня» ----------
const mvp = { key: null };
/** Хто напрацював найбільше часу за сьогодні (GET /api/stats → periods.today). */
function updateMVP(data) {
  const p = data && data.periods && data.periods.today, k = p && p.office && p.office.most_active_agent;
  mvp.key = k && p.agents && p.agents[k] && p.agents[k].work_seconds > 0 ? k : null;
  return mvp.key;
}
const CROWN = ['Y...Y...Y', 'YY.YRY.YY', 'YYYYYYYYY', 'YBYYRYYBY', 'YYYYYYYYY'];
function drawCrown(wx, wy) {   // wy — нижній край корони (світові координати)
  const x0 = Math.round(wx - 4), y0 = Math.round(wy - 5), col = { Y: '#ffd24a', R: '#e8445a', B: '#5ab0ff' };
  for (let r = 0; r < 5; r++) for (let c = 0; c < 9; c++) if (CROWN[r][c] !== '.') ovPix(x0 + c - 1, y0 + r, 3, 1, '#7a4a10');
  for (let r = 0; r < 5; r++) for (let c = 0; c < 9; c++) if (CROWN[r][c] !== '.') ovPix(x0 + c, y0 + r - 1, 1, 3, '#7a4a10');
  for (let r = 0; r < 5; r++) for (let c = 0; c < 9; c++) { const ch = CROWN[r][c]; if (ch !== '.') ovPix(x0 + c, y0 + r, 1, 1, col[ch]); }
  ovPix(x0 + 1, y0 + 2, 1, 1, '#fff6c0');
}

// ---------- втома: 30+ хв безперервної роботи — позіхання й бажання кави ----------
const TIRED_AFTER = 30 * 60;   // с
const YAWN_LINES = ['Позіх... Кави б!', 'Ох, 30 хвилин без перерви...', 'Мені потрібна кава. Терміново.', 'Аааах... ще один коміт — і кава'];
function updateFatigue(r, dt) {
  if (r.mode() === 'WORKING' && r.atDesk) r.workT += dt;
  else if (r.idleT > 120) r.workT = 0;
  if (r.workT < TIRED_AFTER || r.hidden || r.busy) return false;
  if ((r.yawnT -= dt) > 0) return false;
  r.yawnT = rand(45, 90); r.wantCoffee = true;
  r.react = { kind: 'emote', emote: 'yawn', t: 0, dur: 2.4 };
  if (!r.bubble) r.say(pick(YAWN_LINES), 2.6);
  return true;
}

// ==========================================================================
//   v2.5: РЕДАКТОР ПЛАНУВАННЯ (вкладка «🏗️ Дизайн»)
// ==========================================================================
// Модель і перевірки — editor.js (AIOfficeLayout). Тут — миша / клавіші, привид об'єкта, сітка й кнопки.
// Будь-яка зміна проходить LAY.canPlace(): межі, перетини й досяжність столів, кави, дивана та виходу —
// тож після перестановки персонажі й кіт завжди мають шлях (сітка й місця перераховуються в syncLayout()).
// v2.6: tool — 'select' (вибір / перетягування) або 'move' (клік — підняти в руку, ще клік — поставити);
// cat — категорія каталогу; room — кімната для стилів підлоги / стін (office | lounge)
const edit = { on: false, sel: null, drag: null, place: null, hover: null, resetArm: 0, tool: 'select', cat: 'work', room: 'office' };
function editHiddenId() {
  if (edit.place && edit.place.lifted) return edit.place.it.id;   // піднятий у руку предмет — лише привид
  return edit.drag && edit.drag.moved ? edit.drag.id : null;
}
const layoutItem = id => (id ? layout.items.find(it => it.id === id) || null : null);
const cloneLayout = l => ({ v: l.v, floor: l.floor, wall: l.wall, floor2: l.floor2 || 'carpet', wall2: l.wall2 || 'wood',
  floor3: l.floor3 || 'walnut', wall3: l.wall3 || 'paper', items: l.items.map(it => Object.assign({}, it)) });
const isStaticItem = it => !!it && ART[it.type].layer === 'static';
function editNote(text, err = false) {
  const el = $('#edNote');
  edit.note = text;
  el.textContent = text; el.className = 'onote' + (err ? ' err' : '');
}
/** Застосувати нове планування: сітка, місця, столи, персонажі (переплановують маршрут), статичний шар, збереження. */
// v3.1: діагностика розміщення меблів. Етапи пишуться в localStorage (`ai-office-diag`): якщо сторінка зависне, після
// перезапуску видно останній завершений етап (editPlaceCommit → applyLayout → syncLayout → buildStatic → store → sound →
// refresh → frame). Кадри й панель працюють, поки є хоча б один успішний render().
const DIAG_KEY = 'ai-office-diag';
const DIAG = { stage: 'idle', err: null, pending: false, prev: null };
function diagStage(stage) {
  DIAG.stage = stage; DIAG.pending = stage !== 'frame:ok';
  try { localStorage.setItem(DIAG_KEY, JSON.stringify({ stage, t: Date.now(), err: DIAG.err })); } catch { /* ignore */ }
}
function diagError(e, where) {
  const text = ((e && e.stack) || String(e)).split('\n').slice(0, 6).join(' | ');
  if (!DIAG.err) DIAG.err = { where: where || DIAG.stage, text };   // перший виняток зі стеком
  try { console.error('[AI Office] ' + (where || DIAG.stage) + ':', e); } catch { /* ignore */ }
  try { localStorage.setItem(DIAG_KEY, JSON.stringify({ stage: DIAG.stage, t: Date.now(), err: DIAG.err })); } catch { /* ignore */ }
}
try {
  const raw = localStorage.getItem(DIAG_KEY);
  DIAG.prev = raw ? JSON.parse(raw) : null;
  if (DIAG.prev && DIAG.prev.stage !== 'frame:ok' && DIAG.prev.stage !== 'idle') console.warn('[AI Office] попередній сеанс завершився на етапі «' + DIAG.prev.stage + '»', DIAG.prev.err || '');
} catch { DIAG.prev = null; }
window.addEventListener('error', e => { if (DIAG.pending) diagError(e && (e.error || e.message), 'window.onerror'); });
window.addEventListener('unhandledrejection', e => { if (DIAG.pending) diagError(e && e.reason, 'unhandledrejection'); });
/** Застосувати нове планування як транзакцію: якщо будь-який етап кидає виняток — планування й залежний стан
 *  (сітка, столи, місця, статичний шар) відкочуються до попереднього, у сховище нічого не потрапляє. Повертає false при збої. */
function applyLayout(next, persist = true) {
  const prev = layout;
  try { return applyLayoutRaw(next, persist); }
  catch (e) {
    diagError(e, 'applyLayout:' + DIAG.stage);
    layout = prev;
    try { syncLayout(); buildStatic(); } catch (e2) { diagError(e2, 'rollback'); }
    diagStage('rollback');
    return false;
  }
}
function applyLayoutRaw(next, persist) {
  diagStage('applyLayout');
  const deskKey = d => (d ? `${d.id}:${d.x},${d.y},${d.it.rot || 0}` : '');
  const before = new Map(robots.map(r => [r, deskKey(r.desk)]));
  layout = next;
  diagStage('syncLayout');
  syncLayout();
  for (const r of robots) {
    if (r.busy) continue;   // сценка «Звільнити» керує сама
    if (r.atDesk || r.goingDesk) {
      if (before.get(r) !== deskKey(r.desk)) { r.atDesk = r.goingDesk = false; r.pose = 'stand'; r.path = []; r.moving = false; }
    } else { r.clearTasks(); r.pose = 'stand'; r.cup = null; }
  }
  if (cat.state === 'walk' || cat.state === 'sleep') { cat.path = []; cat.next = null; cat.moving = false; cat.state = 'sit'; cat.t = rand(0.4, 1.2); }
  diagStage('buildStatic');
  buildStatic();
  diagStage('store');
  if (persist) LAY.store(localStorage, layout);
  diagStage('applied');
  return true;
}
function commitItem(item) {
  const next = cloneLayout(layout), i = next.items.findIndex(o => o.id === item.id);
  if (i >= 0) next.items[i] = Object.assign({}, item); else next.items.push(Object.assign({}, item));
  return applyLayout(next);
}
function editCheck(g0) { const c = LAY.canPlace(layout, g0.it); g0.ok = c.ok; g0.reason = c.reason; return c.ok; }
function setEditor(on) {
  edit.on = !!on;
  if (!edit.on) {
    const s = (edit.drag && isStaticItem(layoutItem(edit.drag.id))) || (edit.place && edit.place.lifted && isStaticItem(edit.place.it));
    edit.drag = null; edit.place = null; edit.tool = 'select';
    if (s) buildStatic();
  }
  if (document.body) document.body.classList.toggle('editing', edit.on);
  screenCv.style.cursor = '';
  editNote(edit.on ? 'Перетягуйте об\'єкти мишею · R / правий клік — повернути · M — перемістити · Del — видалити · Esc — скасувати' : '');
  refreshEditor();
  return edit.on;
}
/** Об'єкт під курсором (світові координати): меблі попереду — вище, килими — в останню чергу. */
function editPick(wx, wy) {
  let best = null, bestK = -Infinity;
  for (const it of layout.items) {
    const t = LAY.TYPES[it.type], r = LAY.itemRect(it);
    if (wx < r.x || wx >= r.x + r.w || wy < r.y - (t.top || 0) || wy >= r.y + r.h) continue;
    const k = t.flat ? r.y - 1000 : t.wall ? 400 + r.y : r.y + (ART[it.type].sy || 0);
    if (k > bestK) { bestK = k; best = it; }
  }
  return best;
}
function editDown(p) {
  edit.hover = p;
  if (edit.place) { editPlaceCommit(); return; }
  const it = editPick(p.x, p.y);
  edit.sel = it ? it.id : null;
  if (it && edit.tool === 'move') { editLift(it, p); return; }   // v2.6: «Перемістити / Підняти»
  if (it) {
    const r = LAY.itemRect(it);
    edit.drag = { id: it.id, it: Object.assign({}, it), offX: p.x - (r.x + r.w / 2), offY: p.y - (r.y + r.h / 2), sx: p.x, sy: p.y, moved: false, ok: true, reason: '' };
  }
  refreshEditor();
}
function editMove(p) {
  edit.hover = p;
  const d = edit.drag, g0 = d || edit.place;
  if (!g0) return;
  if (d && !d.moved) {
    if (Math.hypot(p.x - d.sx, p.y - d.sy) < 3) return;
    d.moved = true;
    if (isStaticItem(d.it)) buildStatic();   // «підняти» килим / картину зі статичного шару
  }
  const s = LAY.snap(g0.it, p.x - (g0.offX || 0), p.y - (g0.offY || 0));
  if (s.x !== g0.it.x || s.y !== g0.it.y || g0.ok == null) { g0.it.x = s.x; g0.it.y = s.y; editCheck(g0); }
}
function editUp() {
  const d = edit.drag;
  if (!d) return false;
  edit.drag = null;
  if (!d.moved) return false;
  if (d.ok) {
    if (!commitItem(d.it)) { editCommitFailed(); return false; }
    editSound(); editNote('Переставлено: ' + LAY.TYPES[d.it.type].name); refreshEditor(); return true;
  }
  editNote('Не можна: ' + d.reason, true);
  if (isStaticItem(d.it)) buildStatic();
  return false;
}
/** v2.6: підняти вже поставлений предмет у руку (без видалення): привид іде за курсором, клік — поставити, Esc — повернути. */
function editLift(it, p) {
  const r = LAY.itemRect(it);
  edit.place = { it: Object.assign({}, it), ok: true, reason: '', lifted: true, offX: p ? p.x - (r.x + r.w / 2) : 0, offY: p ? p.y - (r.y + r.h / 2) : 0 };
  edit.drag = null; edit.sel = it.id;
  editCheck(edit.place);
  if (isStaticItem(it)) buildStatic();
  Sound.play('pop', { gesture: true });
  editNote(`У руці: «${LAY.TYPES[it.type].name}» — клацніть, щоб поставити · R — повернути · Esc — повернути на місце`);
  refreshEditor();
  return edit.place;
}
/** Скасувати розміщення / підняття (Esc). */
function editCancelPlace() {
  const pl = edit.place;
  if (!pl) return false;
  edit.place = null;
  if (pl.lifted && isStaticItem(pl.it)) buildStatic();
  editNote(pl.lifted ? 'Предмет повернуто на місце' : 'Розміщення скасовано');
  refreshEditor();
  return true;
}
const officeLevel = () => Prog.level;
/** Почати розміщення нового об'єкта з каталогу: привид іде за курсором, клік — поставити. */
function editStartPlace(type, v = 0) {
  const t = LAY.TYPES[type];
  if (!t) return null;
  if (!LAY.unlocked(type, officeLevel())) {   // v2.6: преміум-меблі — за рівнем офісу
    editNote(`🔒 «${t.name}» відкриється на рівні ${LAY.typeLevel(type)} (зараз — ${officeLevel()})`, true);
    return null;
  }
  if (!edit.on) setEditor(true);
  const it = { id: LAY.nextId(layout, type), type, x: 0, y: 0, rot: t.rots[0] };
  if (t.variants) it.v = clamp(v, 0, t.variants.length - 1);
  const p = edit.hover || (t.wall ? { x: 30, y: 30 } : t.outdoor ? { x: 284, y: 232 } : { x: 240, y: 170 });
  const s = LAY.snap(it, p.x, p.y); it.x = s.x; it.y = s.y;
  edit.place = { it, ok: null, reason: '' }; editCheck(edit.place);
  edit.drag = null; edit.sel = null;
  editNote(`Клацніть на офісі, щоб поставити «${t.name}» · R — повернути · Esc — скасувати`);
  refreshEditor();
  return edit.place;
}
function editCommitFailed() {
  editNote('Не вдалося застосувати планування — зміну скасовано (деталі в консолі та ai-office-diag)', true);
  refreshEditor();
}
/** Звук підтвердження: збій аудіо ніколи не переривав розміщення. */
function editSound() {
  diagStage('sound');
  try { Sound.play('pop', { gesture: true }); } catch (e) { diagError(e, 'sound'); }
}
function editPlaceCommit() {
  const pl = edit.place;
  if (!pl) return false;
  if (!editCheck(pl)) { editNote('Тут не можна: ' + pl.reason, true); return false; }
  diagStage('editPlaceCommit');
  if (!commitItem(pl.it)) { editCommitFailed(); return false; }   // збій: планування відкочено, предмет лишається в руці
  edit.sel = pl.it.id; edit.place = null;
  editSound();
  editNote((pl.lifted ? 'Переставлено: ' : 'Додано: ') + LAY.TYPES[pl.it.type].name);
  refreshEditor();
  return true;
}
function editTarget() { return edit.place ? edit.place.it : edit.drag && edit.drag.moved ? edit.drag.it : layoutItem(edit.sel); }
/** v2.7: «🚫 Скасувати вибір» / Esc — прибрати предмет із курсора (розміщення, підняття, перетягування) і зняти виділення,
 *  не вимикаючи редактор. Піднятий предмет лишається на старому місці. Повертає true, якщо було що скасовувати. */
function editClearSelection() {
  const had = !!(edit.place || edit.drag || edit.sel);
  const st = (edit.place && edit.place.lifted && isStaticItem(edit.place.it)) || (edit.drag && edit.drag.moved && isStaticItem(edit.drag.it));
  const lifted = edit.place && edit.place.lifted;
  edit.place = null; edit.drag = null; edit.sel = null;
  if (st) buildStatic();
  if (had) editNote(lifted ? 'Вибір скасовано — предмет лишився на місці' : 'Вибір скасовано');
  refreshEditor();
  return had;
}
/** Наступна орієнтація (R): дзеркало або поворот на 90° (килими) — лише якщо нова розстановка коректна. */
function editRotate() {
  const tgt = editTarget();
  if (!tgt) return false;
  const t = LAY.TYPES[tgt.type];
  if (t.rots.length < 2) { editNote('Цей об\'єкт не повертається', true); return false; }
  const cand = Object.assign({}, tgt, { rot: t.rots[(t.rots.indexOf(tgt.rot) + 1) % t.rots.length] });
  if ((cand.rot % 2) !== (tgt.rot % 2)) {   // 90° — навколо центру сліду
    const r0 = LAY.itemRect(tgt), s = LAY.snap(cand, r0.x + r0.w / 2, r0.y + r0.h / 2); cand.x = s.x; cand.y = s.y;
  }
  return editModify(tgt, cand, 'Не можна повернути');
}
/** Наступний варіант (рослина, вікно, картина, постер). */
function editVariant() {
  const tgt = editTarget();
  if (!tgt || !LAY.TYPES[tgt.type].variants) return false;
  const n = LAY.TYPES[tgt.type].variants.length;
  return editModify(tgt, Object.assign({}, tgt, { v: ((tgt.v || 0) + 1) % n }), 'Не вміщується');
}
function editModify(tgt, cand, failText) {
  const g0 = edit.place || (edit.drag && edit.drag.moved ? edit.drag : null);
  if (g0) { Object.assign(g0.it, cand); editCheck(g0); refreshEditor(); return true; }
  const c = LAY.canPlace(layout, cand);
  if (!c.ok) { editNote(failText + ': ' + c.reason, true); return false; }
  commitItem(cand); refreshEditor();
  return true;
}
function editDelete() {
  const it = layoutItem(edit.sel);
  if (!it || edit.place) return false;
  if (LAY.isDesk(it) && DESKS.length <= robots.length) { editNote('Кожному агентові потрібен стіл — спершу приберіть агента', true); return false; }
  const next = cloneLayout(layout);
  next.items = next.items.filter(o => o.id !== it.id);
  if (!applyLayout(next)) { editCommitFailed(); return false; }
  edit.sel = null;
  editNote('Видалено: ' + LAY.TYPES[it.type].name);
  refreshEditor();
  return true;
}
/** Закріпити стіл за агентом ('' — вільний стіл). */
function editBindAgent(key) {
  const it = layoutItem(edit.sel);
  if (!it || !LAY.isDesk(it)) return false;
  const next = cloneLayout(layout);
  for (const o of next.items) if (LAY.isDesk(o) && key && o.agent === key) delete o.agent;
  const me = next.items.find(o => o.id === it.id);
  if (key) me.agent = key; else delete me.agent;
  applyLayout(next); refreshEditor();
  return true;
}
/** Стиль підлоги / стін; room — 'office' (основний зал) або 'lounge' (v2.6), частина стилів — за рівнем. */
function editStyle(kind, v, room = edit.room) {
  const names = kind === 'floor' ? LAY.FLOORS : LAY.WALLS, lvl = (kind === 'floor' ? LAY.FLOOR_LVL : LAY.WALL_LVL)[v] || 1;
  if (!names[v]) return false;
  if (lvl > officeLevel()) { editNote(`🔒 «${names[v]}» відкриється на рівні ${lvl}`, true); return false; }
  const key = room === 'lounge' ? kind + '2' : room === 'wing' ? kind + '3' : kind;   // v2.7: ліва кімната
  const next = cloneLayout(layout); next[key] = v;
  applyLayout(next); refreshEditor();
  return true;
}
function resetLayout() {
  edit.drag = edit.place = null; edit.sel = null;
  applyLayout(LAY.defaultLayout(), false);
  LAY.clear(localStorage);
  editNote('Стандартне планування відновлено');
  refreshEditor();
  return true;
}
/** Імпорт JSON-планування: { ok, error }. Столів має вистачати всім агентам. */
function importLayoutText(text) {
  if (typeof text !== 'string' || text.length > 256 * 1024) return { ok: false, error: 'файл завеликий' };
  const p = LAY.parse(text);
  if (p.error) return { ok: false, error: p.error };
  const desks = p.layout.items.filter(LAY.isDesk).length;
  if (desks < robots.length) return { ok: false, error: `столів ${desks}, а агентів ${robots.length}` };
  edit.drag = edit.place = null; edit.sel = null;
  applyLayout(p.layout);
  return { ok: true, error: '' };
}
function exportLayoutText() { return LAY.serialize(layout); }

function refreshEditor() {
  const tg = $('#edToggle');
  tg.textContent = edit.on ? '✋ Вимкнути редактор' : '🏗️ Увімкнути редактор'; tg.classList.toggle('on', edit.on);
  const it = edit.place ? edit.place.it : layoutItem(edit.sel), t = it && LAY.TYPES[it.type];
  const html = !t ? '<span class="ed-none">Нічого не вибрано — клацніть по об\'єкту в офісі або в каталозі</span>'
    : `<b>${t.icon} ${esc(t.name)}</b>${t.variants ? ` <span class="ed-var">${esc(t.variants[it.v || 0])}</span>` : ''}` +
      (edit.place ? ` <span class="ed-var">— ${edit.place.lifted ? 'у руці' : 'розміщення'}</span>` : '');
  setHTML($('#edSel'), html);
  $('#edRotate').disabled = !t || t.rots.length < 2;
  $('#edVariant').disabled = !t || !t.variants;
  $('#edDelete').disabled = !t || !!edit.place;
  $('#edCancel').disabled = !t && !edit.drag;   // v2.7
  const mv = $('#edMove');   // v2.6: інструмент «Перемістити / Підняти»
  mv.classList.toggle('on', edit.tool === 'move');
  mv.textContent = edit.tool === 'move' ? '✋ Перемістити: увімк (клік — узяти)' : '✋ Перемістити / Підняти';
  $('#edCam').classList.toggle('on', edit.tool === 'cam');
  const deskSel = !!t && !!t.desk && !edit.place;
  $('#edAgentRow').classList.toggle('hidden', !deskSel);
  if (deskSel) {
    const sel = $('#edAgent'), opts = '<option value="">— вільний стіл —</option>' +
      robots.map(r => `<option value="${esc(r.key)}">${esc(r.name)}</option>`).join('');
    if (sel.dataset.html !== opts) { sel.innerHTML = opts; sel.dataset.html = opts; }
    const d = DESKS.find(o => o.id === it.id);
    sel.value = it.agent || '';
    $('#edDeskOwner').textContent = d && d.owner ? 'зараз сидить: ' + d.owner.name : 'стіл вільний';
  }
  // v2.6: стилі — для вибраної кімнати (зал / лаунж), заблоковані — з позначкою «Рів. N»
  const lounge = LAY.loungeOpen();
  if (!lounge && edit.room === 'lounge') edit.room = 'office';
  const sfx = edit.room === 'lounge' ? '2' : edit.room === 'wing' ? '3' : '';   // v2.7: зал / лаунж / ліва кімната
  const fl = layout['floor' + sfx], wl = layout['wall' + sfx], lvl = officeLevel();
  for (const b of document.querySelectorAll('#edRoom .btn')) { b.classList.toggle('on', b.dataset.room === edit.room); if (b.dataset.room === 'lounge') b.disabled = !lounge; }
  const styleBtns = (sel, cur, lvls) => {
    for (const b of document.querySelectorAll(sel)) {
      const need = lvls[b.dataset.v] || 1;
      b.classList.toggle('on', b.dataset.v === cur);
      b.classList.toggle('locked', need > lvl);
      b.title = need > lvl ? `🔒 Відкриється на рівні ${need}` : '';
    }
  };
  styleBtns('#edFloor .btn', fl, LAY.FLOOR_LVL);
  styleBtns('#edWall .btn', wl, LAY.WALL_LVL);
  for (const b of document.querySelectorAll('#edCatalog .btn')) b.classList.toggle('on', !!edit.place && !edit.place.lifted && b.dataset.type === edit.place.it.type);
  for (const b of document.querySelectorAll('#edCats .btn')) b.classList.toggle('on', b.dataset.cat === edit.cat);
  $('#edSurface').classList.toggle('hidden', edit.cat !== 'surface');
  $('#edCatalog').classList.toggle('hidden', edit.cat === 'surface');
  const lb = $('#edLounge');
  lb.disabled = lounge;
  lb.textContent = lounge ? '🛋 Лаунж відкрито' : '🔓 Відкрити лаунж (тест)';
  $('#edLoungeInfo').textContent = lounge
    ? (Prog.level >= LAY.LOUNGE_LEVEL ? 'Відкрито на рівні ' + LAY.LOUNGE_LEVEL + ' — двері в правій стіні залу.' : 'Відкрито в тестовому режимі — двері в правій стіні залу.')
    : `Кімната відпочинку праворуч відкриється на рівні ${LAY.LOUNGE_LEVEL} (зараз — ${Prog.level}).`;
}
function outlineRect(c, x, y, w, h, col) {
  c.fillStyle = col;
  c.fillRect(x, y, w, 1); c.fillRect(x, y + h - 1, w, 1); c.fillRect(x, y, 1, h); c.fillRect(x + w - 1, y, 1, h);
}
function visualRect(it) { const r = LAY.itemRect(it), top = LAY.TYPES[it.type].top || 0; return { x: r.x - 1, y: r.y - top - 1, w: r.w + 2, h: r.h + top + 2 }; }
/** Оверлей редактора у світових координатах: тайлова сітка (зал + лаунж), привид, підсвітка вільних / зайнятих клітинок. */
function drawEditorOverlay() {
  if (!edit.on) return;
  const c = ctx, rooms = [LAY.ROOM, LAY.WING].concat(LAY.loungeOpen() ? [LAY.LOUNGE] : []);
  const walls = [LAY.WALL, LAY.WING_WALL].concat(LAY.loungeOpen() ? [LAY.LOUNGE_WALL] : []);
  c.save();
  c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  c.fillStyle = 'rgba(255,244,214,0.16)';
  for (const RM of rooms) {
    for (let x = RM.x0; x <= RM.x1; x += T) c.fillRect(x, 56, 1, RM.y1 - 56);
    for (let y = 56; y <= RM.y1; y += T) c.fillRect(RM.x0, y, RM.x1 - RM.x0, 1);
  }
  for (const WL of walls) outlineRect(c, WL.x0, WL.y0, WL.x1 - WL.x0, WL.y1 - WL.y0, 'rgba(255,244,214,0.3)');
  if (LAY.loungeOpen()) { const D = LAY.LOUNGE_DOOR; outlineRect(c, D.x0, D.y0, D.x1 - D.x0, D.y1 - D.y0, 'rgba(120,200,255,0.6)'); }   // прохід — не замуровувати
  { const D = LAY.WING_DOOR; outlineRect(c, D.x0 - 8, D.y0, D.x1 - D.x0 + 16, D.y1 - D.y0, 'rgba(120,200,255,0.6)'); }   // v2.7: прохід лівої кімнати
  const pl = edit.place && LAY.TYPES[edit.place.it.type];
  if (pl && pl.outdoor) { const O = LAY.OUTDOOR; outlineRect(c, O.x0, O.y0, O.x1 - O.x0, O.y1 - O.y0, 'rgba(255,244,214,0.45)'); }   // тротуар
  for (const d of DESKS) { const s = seatOf(d); c.fillStyle = 'rgba(120,200,255,0.55)'; c.fillRect(LAY.cellToX(LAY.cellX(s.x)) + 3, Math.floor(s.y / T) * T + 3, 2, 2); }
  const g0 = edit.place || (edit.drag && edit.drag.moved ? edit.drag : null);
  if (g0) {
    const L0 = lights.length;
    c.globalAlpha = 0.75; drawItem(c, g0.it); c.globalAlpha = 1;
    lights.length = L0;
    const r = LAY.itemRect(g0.it), t = LAY.TYPES[g0.it.type];
    c.fillStyle = g0.ok ? 'rgba(90,220,120,0.38)' : 'rgba(240,80,70,0.45)';
    if (t.wall || t.flat) c.fillRect(r.x, r.y, r.w, r.h);
    else for (const fr of LAY.footRects(g0.it)) for (const cell of LAY.cellsOf(fr)) c.fillRect(LAY.cellToX(cell % GW), ((cell / GW) | 0) * T, T, T);
    outlineRect(c, r.x, r.y, r.w, r.h, g0.ok ? '#5adc78' : '#f05046');
  } else if (edit.hover) {
    const h = edit.hover, hv = editPick(h.x, h.y);
    if (hv) { const v = visualRect(hv); outlineRect(c, v.x, v.y, v.w, v.h, edit.tool === 'move' ? '#8ad0ff' : 'rgba(255,255,255,0.7)'); }
    const cx = LAY.cellX(h.x), cy = Math.floor(h.y / T);
    if (rooms.some(RM => h.x >= RM.x0 && h.x < RM.x1 && h.y >= 56 && h.y < RM.y1)) {
      c.fillStyle = free(cx, cy) ? 'rgba(90,220,120,0.4)' : 'rgba(240,80,70,0.45)';
      c.fillRect(LAY.cellToX(cx), cy * T, T, T);
    }
  }
  const s = layoutItem(edit.sel);
  if (s && editHiddenId() !== s.id) { const v = visualRect(s); outlineRect(c, v.x, v.y, v.w, v.h, '#ffd84a'); }
  c.restore();
}
/** v2.6: інструмент «Перемістити / Підняти» (кнопка або M). */
/** v3.1: інструмент «🎥 Камера» в редакторі: ЛКМ-перетягування рухає камеру (працює і в шпалерах). */
function setCamTool(on) {
  edit.tool = on ? 'cam' : 'select';
  if (on && !edit.on) setEditor(true);
  editNote(on ? 'Камера: перетягніть сцену лівою кнопкою · Esc — вийти' : 'Інструмент: вибір і перетягування');
  refreshEditor();
  return edit.tool;
}
function setMoveTool(on) {
  edit.tool = on ? 'move' : 'select';
  if (on && !edit.on) setEditor(true);
  editNote(on ? 'Перемістити: клацніть по предмету — він у руці; ще клік — поставити · Esc — повернути' : 'Інструмент: вибір і перетягування');
  refreshEditor();
  return edit.tool;
}
// ---------- миша й клавіші: редактор + камера ----------
// v2.7: камера в редакторі — права / середня кнопка або Пробіл + ЛКМ (ліва без Пробілу — меблі), A / D — плавно
const camKeys = new Map();
let spaceHeld = false;
const CAM_KEYS = { a: -1, A: -1, 'ф': -1, 'Ф': -1, d: 1, D: 1, 'в': 1, 'В': 1 };
const CAM_STEP = 64;         // v3.1: крок кнопок ← / → (світові px)
const CAM_KEY_SPEED = 240;   // світових px/с
function updateCamKeys(dt) {
  if (!camKeys.size) return 0;
  let dir = 0; for (const v of camKeys.values()) dir += v;
  if (dir) panCamera(clamp(dir, -1, 1) * CAM_KEY_SPEED * dt);
  return dir;
}
window.addEventListener('keyup', e => { camKeys.delete(e.key); if (e.key === ' ') spaceHeld = false; });
window.addEventListener('blur', () => { camKeys.clear(); spaceHeld = false; });
/** v3.1: чи дозволені «неявні» жести камери (перетягування по порожньому, права/середня кнопка, Пробіл, коліщатко).
 *  У Wallpaper Engine миша й коліщатко надходять із робочого столу (рамка виділення, перетягування іконок, прокрутка),
 *  тому там камера рухається лише явно: кнопки ← / → / «До офісу» та інструмент «🎥 Камера» в редакторі. */
function implicitCamOk() { return !wallpaperOn(); }
/** Чи цей натиск миші починає панораму камери. Чиста функція (тестується). */
function camPanStarts(button, hitsSomething) {
  if (edit.on && edit.tool === 'cam' && button === 0) return true;          // явний інструмент камери — скрізь
  if (!implicitCamOk()) return false;                                        // шпалери: жодних неявних жестів
  return button === 1 || button === 2 || (button === 0 && edit.on && spaceHeld) || (button === 0 && !edit.on && !hitsSomething);
}
screenCv.addEventListener('mousedown', e => {
  const pan = camPanStarts(e.button, edit.on ? true : !!hitTest(...Object.values(toWorld(e.clientX, e.clientY))));
  if (pan) {
    cam.drag = { sx: e.clientX, cx: cam.x, moved: false, button: e.button };   // v2.6: перетягування сцени — панорама
    e.preventDefault();
    return;
  }
  if (!edit.on || e.button !== 0) return;
  e.preventDefault(); editDown(toWorld(e.clientX, e.clientY));
});
window.addEventListener('mousemove', e => {
  const d = cam.drag;
  if (!d) return;
  const dx = (e.clientX - d.sx) * (window.devicePixelRatio || 1) / S;
  if (!d.moved && Math.abs(dx) < 3) return;
  d.moved = true; cam.dragged = true;
  cam.mode = 'user'; cam.goal = null; cam.x = camClamp(d.cx - dx); applyCam();
  screenCv.style.cursor = 'grabbing';
});
window.addEventListener('mouseup', () => {
  if (cam.drag) {
    if (cam.drag.moved && cam.drag.button === 2) cam.ctxSkip = true;   // v2.7: ПКМ-панорама — без повороту предмета
    cam.drag = null; setTimeout(() => { cam.dragged = false; }, 0);
  }
  if (edit.on) editUp();
});
screenCv.addEventListener('wheel', e => {   // коліщатко — огляд лаунжу й сусідньої будівлі
  if (!implicitCamOk()) return;   // v3.1: у шпалерах прокрутка робочого столу камеру не рухає
  e.preventDefault();
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  panCamera(clamp(d, -240, 240) * 0.35 * (window.devicePixelRatio || 1) / S * 2);
}, { passive: false });
const takeCtxSkip = () => { const s = !!cam.ctxSkip; cam.ctxSkip = false; return s; };   // v2.7: після ПКМ-панорами
screenCv.addEventListener('contextmenu', e => {   // правий клік у редакторі — повернути предмет
  e.preventDefault();
  if (!takeCtxSkip() && edit.on) editRotate();
});
// v2.7: подвійний клік по персонажу — камера плавно стежить за ним
screenCv.addEventListener('dblclick', e => {
  if (edit.on) return;
  const p = toWorld(e.clientX, e.clientY), h = hitTest(p.x, p.y);
  if (h && h.kind === 'robot') { if (implicitCamOk()) camFollow(h.r); }   // v3.1: у шпалерах подвійний клік із стола камеру не чіпає
  else if (!h && !itemAt(p.x, p.y) && settings.collapsed) setCollapsed(false);   // v3.0: порожнє місце — повернути панель
});
window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  const k = e.key;
  if (k === 'ArrowLeft' || k === 'ArrowRight') { panCamera((k === 'ArrowLeft' ? -1 : 1) * 32); e.preventDefault(); return; }
  if (k === 'Home') { camShow('home'); e.preventDefault(); return; }
  if (!edit.on) return;
  if (k === ' ') { spaceHeld = true; e.preventDefault(); return; }   // v2.7: Пробіл + ЛКМ — панорама
  if (CAM_KEYS[k] != null && !e.ctrlKey && !e.altKey) { camKeys.set(k, CAM_KEYS[k]); e.preventDefault(); return; }   // A / D
  if (k === 'r' || k === 'R' || k === 'к' || k === 'К') { editRotate(); e.preventDefault(); }
  else if (k === 'm' || k === 'M' || k === 'ь' || k === 'Ь') { setMoveTool(edit.tool !== 'move'); e.preventDefault(); }
  else if (k === 'Delete' || k === 'Backspace') { editDelete(); e.preventDefault(); }
  else if (k === 'Escape') {
    // v2.7: Esc миттєво скидає активний вибір (предмет у курсорі / у руці / виділення); без вибору — вимикає «Перемістити»
    if (!editClearSelection() && edit.tool === 'move') setMoveTool(false);
    else if (edit.tool === 'cam') setCamTool(false);
  }
});
$('#edToggle').onclick = () => setEditor(!edit.on);
$('#edRotate').onclick = () => editRotate();
$('#edVariant').onclick = () => editVariant();
$('#edDelete').onclick = () => editDelete();
$('#edCancel').onclick = () => editClearSelection();   // v2.7
$('#edMove').onclick = () => setMoveTool(edit.tool !== 'move');
$('#edCam').onclick = () => setCamTool(edit.tool !== 'cam');
$('#edAgent').onchange = e => editBindAgent(e.target.value);
for (const b of document.querySelectorAll('#edFloor .btn')) b.onclick = () => editStyle('floor', b.dataset.v);
for (const b of document.querySelectorAll('#edWall .btn')) b.onclick = () => editStyle('wall', b.dataset.v);
for (const b of document.querySelectorAll('#edRoom .btn')) b.onclick = () => { if (b.dataset.room !== 'lounge' || LAY.loungeOpen()) edit.room = b.dataset.room; refreshEditor(); };
// v2.7: пресети стилю — підтвердження другим кліком (4 с)
const presetArm = { key: null, at: 0 };
function applyStylePreset(key, confirmed = false) {
  const P = LAY.PRESETS[key];
  if (!P) return null;
  if (!confirmed && (presetArm.key !== key || Date.now() - presetArm.at > 4000)) {
    presetArm.key = key; presetArm.at = Date.now();
    editNote(`Стиль «${P.name}» замінить підлогу, стіни й декор (столи, кухня й шафи лишаються). Клацніть ще раз, щоб підтвердити`);
    refreshPresetButtons();
    return 'armed';
  }
  presetArm.key = null;
  const res = LAY.applyPreset(key, layout, officeLevel());
  if (res.error) { editNote(res.error, true); return null; }
  edit.drag = edit.place = null; edit.sel = null;
  applyLayout(res.layout);
  Sound.play('fanfare'); confetti();
  editNote(`✨ Стиль «${res.name}»: додано ${res.added} предметів` + (res.skipped ? `, пропущено ${res.skipped} (рівень або місце)` : ''));
  refreshPresetButtons(); refreshEditor();
  return res;
}
function refreshPresetButtons() {
  for (const b of document.querySelectorAll('#edPresets .btn')) {
    const P = LAY.PRESETS[b.dataset.preset];
    if (!P) continue;
    const armed = presetArm.key === b.dataset.preset && Date.now() - presetArm.at <= 4000;
    b.textContent = armed ? '✔ Точно? Клацніть ще раз' : `${P.icon} ${P.name}`;
    b.classList.toggle('on', armed);
  }
}
for (const b of document.querySelectorAll('#edPresets .btn')) b.onclick = () => { applyStylePreset(b.dataset.preset); setTimeout(refreshPresetButtons, 4100); };
$('#edLounge').onclick = () => { Prog.unlockLounge(); checkLoungeUnlock(); camShow('home'); };
$('#edReset').onclick = () => {
  const b = $('#edReset');
  if (Date.now() - edit.resetArm > 4000) {
    edit.resetArm = Date.now(); b.textContent = '↺ Точно? Клацніть ще раз';
    setTimeout(() => { b.textContent = '↺ Скинути до стандартного'; }, 4000);
    return;
  }
  edit.resetArm = 0; b.textContent = '↺ Скинути до стандартного';
  resetLayout();
};
$('#edExport').onclick = () => { downloadText(`ai-office-layout_${statsStamp()}.json`, exportLayoutText(), 'application/json'); editNote('Планування збережено у файл'); };
$('#edImport').onclick = () => $('#edFile').click();
$('#edFile').onchange = async e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const res = f.size > 256 * 1024 ? { ok: false, error: 'файл завеликий' } : importLayoutText(await f.text());
  editNote(res.ok ? 'Планування імпортовано' : 'Імпорт не вдався: ' + res.error, !res.ok);
  refreshEditor();
};
/** v2.6: каталог за категоріями; преміум-меблі — з позначкою «Рів. N» (заблоковані — напівпрозорі, з 🔒). */
function buildCatalog() {
  const cats = $('#edCats'), lvl = officeLevel();
  setHTML(cats, LAY.CATEGORIES.map(c => `<button class="btn" data-cat="${c.id}" title="${esc(c.name)}">${c.icon} ${esc(c.name)}</button>`).join(''));
  for (const b of cats.querySelectorAll('.btn')) b.onclick = () => { edit.cat = b.dataset.cat; buildCatalog(); refreshEditor(); };
  const cat = LAY.CATEGORIES.find(c => c.id === edit.cat) || LAY.CATEGORIES[0];
  const box = $('#edCatalog');
  setHTML(box, cat.items.map(k => {
    const t = LAY.TYPES[k], need = LAY.typeLevel(k), locked = need > lvl;
    const tip = `${t.name}${t.variants ? ' (варіанти: ' + t.variants.join(', ') + ')' : ''}${need > 1 ? (locked ? ` — 🔒 відкриється на рівні ${need}` : ` — рівень ${need}`) : ''}`;
    return `<button class="btn ed-item${locked ? ' locked' : ''}" data-type="${k}" title="${esc(tip)}">` +
      (need > 1 ? `<span class="ed-lvl">${locked ? '🔒' : ''}Рів. ${need}</span>` : '') +
      `<span class="ed-ic">${t.icon}</span><span class="ed-nm">${esc(t.name)}</span></button>`;
  }).join(''));
  for (const b of box.querySelectorAll('.ed-item')) b.onclick = () => editStartPlace(b.dataset.type);
  const badge = (sel, lvls) => { for (const b of document.querySelectorAll(sel)) if (lvls[b.dataset.v] && !b.querySelector('.ed-lvl')) b.insertAdjacentHTML('beforeend', `<span class="ed-lvl">Рів. ${lvls[b.dataset.v]}</span>`); };
  badge('#edFloor .btn', LAY.FLOOR_LVL); badge('#edWall .btn', LAY.WALL_LVL);
}
// ---------- v2.6: смужка рівня (вкладка «Офіс»), Воєнкомат і камера (вкладка «Світ і Звук») ----------
function refreshLevel() {
  const L = Prog.info, set = (id, v) => { const el = $(id); if (el.textContent !== v) el.textContent = v; };
  set('#lvlNum', '⭐ ' + L.level);
  set('#lvlName', L.name);
  set('#lvlXp', L.max ? L.xp + ' XP · максимум' : `${L.xp} / ${L.next} XP`);
  const w = Math.round(L.frac * 100) + '%', bar = $('#lvlBar');
  if (bar.style.width !== w) bar.style.width = w;
  const nx = L.max ? '👑 Максимальний рівень — справжня ШІ-Імперія!' : `Далі — рівень ${L.level + 1} «${L.nextName}» (ще ${L.toNext} XP)` +
    (unlocksFor(L.level + 1) ? ': ' + unlocksFor(L.level + 1) : '');
  set('#lvlNext', nx);
}
function refreshWorldButtons() {
  const b = $('#vkToggle'), on = vkOn();
  const txt = on ? '🏛 Будівля Воєнкомат: Увімк' : '🏛 Будівля Воєнкомат: Вимк';
  if (b.textContent !== txt) b.textContent = txt;
  b.classList.toggle('on', on);
  $('#camVK').disabled = !on;
  const w = $('#wpToggle'), wp = wallpaperOn();   // v3.0
  const wt = wp ? '🖼 Режим шпалер: Увімк' : '🖼 Режим шпалер: Вимк';
  if (w.textContent !== wt) w.textContent = wt;
  w.classList.toggle('on', wp);
  w.disabled = WP_URL;   // увімкнено адресою ?wallpaper=1 — вимикається лише разом з адресою
}
/** Увімкнути / вимкнути будівлю «Воєнкомат» (і фінал сценки «Звільнити» в ній). */
function setVoenkomat(on) {
  settings.voenkomat = !!on; save();
  buildStatic();
  if (!on && cam.mode === 'user') camShow('home');
  refreshWorldButtons();
  return settings.voenkomat;
}
$('#vkToggle').onclick = () => setVoenkomat(!vkOn());
$('#camVK').onclick = () => camShow('vk');
$('#camHome').onclick = () => camShow('home');
$('#camLeft').onclick = () => panCamera(-CAM_STEP);    // v3.1: явне керування камерою (працює і в шпалерах)
$('#camRight').onclick = () => panCamera(CAM_STEP);

// ==========================================================================
//   v3.0: РЕЖИМ ЖИВИХ ШПАЛЕР (Wallpaper Engine)
// ==========================================================================
// Увімкнення: адреса index.html?wallpaper=1 (project.json), перемикач у «⚙️ Світ і Звук» або сам Wallpaper Engine
// (викликає window.wallpaperPropertyListener). Панель схована (H / подвійний клік по порожньому — повернути),
// кнопки 🤖 немає, рендер — до 30 FPS, до трекера — автопідключення з плавним очікуванням (poll / discoverApi).
const wpEngine = { active: false };
function wallpaperOn() { return WP_URL || wpEngine.active || !!settings.wallpaper; }
function applyWallpaper(on) {
  const body = document.body;
  if (body && body.classList) body.classList.toggle('wallpaper', !!on);
  if (on) setCollapsed(true);
  refreshWorldButtons();
  return !!on;
}
/** Перемикач «Режим шпалер» (зберігається). Адресу ?wallpaper=1 він не скасовує. */
function setWallpaperMode(on) {
  settings.wallpaper = !!on; save();
  const res = applyWallpaper(wallpaperOn());
  if (res) wpNote('🖼 Режим шпалер: панель — кнопка ⚙️ у правому верхньому куті', 5);
  return res;
}
$('#wpToggle').onclick = () => setWallpaperMode(!settings.wallpaper);
// Підказка поверх сцени: коротке повідомлення або «очікую трекер» (лише в режимі шпалер)
const wpHint = { text: '', until: 0 };
function wpNote(text, sec) { wpHint.text = text; wpHint.until = Date.now() + sec * 1000; refreshWallpaperHint(); }
function refreshWallpaperHint() {
  const el = $('#wpWait');
  let text = Date.now() < wpHint.until ? wpHint.text : '';
  if (!text && wallpaperOn() && !backend.online && backend.fails > 0) {
    text = backend.lost ? '⏳ Зв\'язок із трекером AI Office втрачено — перепідключаюсь…'
      : '⏳ Очікую фоновий трекер AI Office (start.bat --headless)…';
  }
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('hidden', !text);
}
setInterval(refreshWallpaperHint, 500);
// API Wallpaper Engine: властивості з project.json, загальна межа FPS, пауза (гра на весь екран тощо)
window.wallpaperPropertyListener = {
  applyUserProperties(p) {
    if (!wpEngine.active) { wpEngine.active = true; applyWallpaper(true); }
    const v = k => (p && p[k] && typeof p[k] === 'object' && 'value' in p[k] ? p[k].value : undefined);
    const season = v('season'), weather = v('weather'), tod = v('tod');
    if (['summer', 'autumn', 'winter'].includes(season) && season !== settings.season) {
      settings.season = season; particles = []; buildStatic();
    }
    if (['clear', 'snow', 'rain'].includes(weather) && weather !== settings.weather) { settings.weather = weather; particles = []; }
    if (['auto', 'morning', 'day', 'evening', 'night'].includes(tod)) settings.tod = tod;
    save();
    if (typeof v('voenkomat') === 'boolean' && v('voenkomat') !== vkOn()) setVoenkomat(v('voenkomat'));
    if (typeof v('sound') === 'boolean') { Sound.setEnabled(v('sound')); refreshSound(); }
    if (typeof v('show_panel') === 'boolean') setCollapsed(!v('show_panel'));   // v3.0: «Панель керування»
    refreshPanel();
  },
  applyGeneralProperties(p) {
    if (!wpEngine.active) { wpEngine.active = true; applyWallpaper(true); }
    if (p && typeof p.fps === 'number') perf.fpsCap = p.fps > 0 ? p.fps : 0;
  },
  setPaused(paused) { perf.paused = !!paused; },
};
// v3.0: «Скинути прив'язку розширення» — після перевстановлення розширення чи переходу на інший браузер
$('#pairReset').onclick = async () => {
  const b = $('#pairReset');
  try {
    const res = await fetch(API_BASE + '/api/pair/reset', { method: 'POST', cache: 'no-store' });
    b.textContent = res.ok ? '✓ Прив\'язку скинуто — підключіть розширення знову' : '✗ Скидання — лише у вікні симулятора';
  } catch {
    b.textContent = '✗ Трекер недоступний';
  }
  setTimeout(() => { b.textContent = '🔗 Скинути прив\'язку розширення'; }, 4000);
};

// Heartbeat: трекер (AI-Office.exe) живе, доки відкрите це вікно.
// Кожні 3 с — пінг; при закритті вікна — сигнал «bye», і процес сам вимикається.
// v3.0: шпалери (?wallpaper=1) — не «вікно» трекера: не тримають його живим і не вимикають.
if (location.protocol.startsWith('http') && !WP_URL) {
  const beat = () => fetch(API_BASE + '/api/heartbeat', { method: 'POST', cache: 'no-store', keepalive: true }).catch(() => {});
  beat();
  setInterval(beat, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
  window.addEventListener('pagehide', () => { try { navigator.sendBeacon(API_BASE + '/api/bye', ''); } catch {} });
}

// ==========================================================================
//   СТАРТ
// ==========================================================================
console.info(`AI OFFICE v${VERSION}`);
syncLayout();   // v2.5: планування з localStorage (або стандартне)
resize();
for (const p of PRESETS) spawnRobot(p, false);
for (const c of settings.custom.slice(0, MAX_AGENTS - PRESETS.length)) spawnRobot(Object.assign({}, c, { custom: true }), false);
buildCatalog();
buildAgentRows();
refreshLevel(); refreshWorldButtons();
setTab(settings.tab);
setCollapsed(!!settings.collapsed);
applyWallpaper(wallpaperOn());   // v3.0: режим шпалер — панель схована
if (layoutBoot.error) { editNote('Збережене планування пошкоджене — завантажено стандартне (' + layoutBoot.error + ')', true); console.warn('AI OFFICE: ' + layoutBoot.error); }
setInterval(refreshPanel, 300);
setTimeout(syncProgress, 2500); setInterval(syncProgress, 60000);   // v2.6: база XP з історії stats.db
refreshSound();
loadDialogues().then(st => { if (st.source !== 'file') console.info('AI OFFICE: ' + dlgNoteText(st)); });
poll();
requestAnimationFrame(frame);
