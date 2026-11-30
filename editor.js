'use strict';
/* ==========================================================================
   AI OFFICE v2.5 — модель планування офісу (редактор меблів)
   Чисті функції без DOM і рендерингу: каталог об'єктів, стандартне планування,
   нормалізація / імпорт / експорт, сітка проходимості, досяжність (BFS) і
   перевірка розстановки. Рендер і керування мишею — у game.js.
   Координати — у пікселях ядра сцени (480x300), тайл — 8 px.
   ========================================================================== */
(function (root) {
  const T = 8, W = 480, H = 300, GW = W / T, GH = Math.ceil(H / T);
  const FORMAT = 1;
  const STORAGE_KEY = 'ai-office-layout';
  const MAX_ITEMS = 120;
  const KITCHEN_X = 352, DOOR_X0 = 224, DOOR_X1 = 256;
  // Підлога, де можна ставити меблі (усередині будівлі, без кухонного «крила» за межами ядра)
  const ROOM = { x0: 8, y0: 64, x1: 472, y1: 208 };
  // Задня стіна офісу (вікна, годинник, дошка, картини, постери) — до кухонної плитки
  const WALL = { x0: 8, y0: 4, x1: KITCHEN_X, y1: 54 };
  // Неонова вивіска «AI OFFICE» — не рухається, на неї не можна вішати
  const WALL_RESERVED = [{ x: 186, y: 5, w: 108, h: 30 }];
  const DOOR = { x: 240, y: 200 };          // вхід у будівлю (зсередини)
  const EXIT = { x: 240, y: 236 };          // вулиця — «вихід» для персонажів
  const TREES = [120, 372];

  const FLOORS = { parquet: 'Теплий паркет', carpet: 'Килимове покриття', stone: 'Кам\'яна плитка', laminate: 'Затишний ламінат' };
  const WALLS = { paper: 'Світлі шпалери', wood: 'Дерев\'яні панелі', brick: 'Цегла' };

  // Каталог. w/h — «слід» (footprint) у px; top — наскільки спрайт виступає над слідом (для вибору мишею);
  // rots — дозволені орієнтації (0 — звичайна, 2 — дзеркально, 1 — поворот на 90°);
  // backWall — стоїть під задньою стіною (рухається лише по x); wall — висить на стіні; flat — килим (прохідний).
  // spots — місця активностей персонажів відносно сліду: k — вид, dir — куди дивитися, inObstacle — сісти «в» об'єкт.
  const TYPES = {
    desk: { name: 'Робочий стіл з ПК', icon: '🖥️', w: 56, h: 24, top: 14, rots: [0, 2], max: 8, seat: { dx: 28, dy: 35 } },
    chair: { name: 'Офісне крісло', icon: '🪑', w: 14, h: 8, top: 10, rots: [0, 2] },
    couch: { name: 'Диван', icon: '🛋️', w: 64, h: 16, top: 8, rots: [0, 2], catBed: { dx: 57, dy: 6 },
      spots: [{ k: 'couch', dx: 20, dy: 12, dir: 'down', pose: 'sit', inObstacle: true },
        { k: 'couch', dx: 44, dy: 12, dir: 'down', pose: 'sit', inObstacle: true }] },
    counter: { name: 'Кухонна стійка з кавомашиною', icon: '🍳', w: 64, h: 34, top: 12, rots: [0, 2], backWall: 40,
      spots: [{ k: 'coffee', dx: 14, dy: 42, dir: 'up', brew: true, face: 'down', pose: 'drink', cup: 'mug' }] },
    coffee: { name: 'Кавомашина', icon: '☕', w: 20, h: 12, top: 20, rots: [0, 2],
      spots: [{ k: 'coffee', dx: 10, dy: 20, dir: 'up', brew: true, face: 'down', pose: 'drink', cup: 'mug' }] },
    fridge: { name: 'Холодильник', icon: '🧊', w: 26, h: 40, top: 12, rots: [0], backWall: 40,
      spots: [{ k: 'fridge', dx: 13, dy: 48, dir: 'up' }] },
    cooler: { name: 'Кулер з водою', icon: '🚰', w: 14, h: 18, top: 14, rots: [0, 2],
      spots: [{ k: 'cooler', dx: -8, dy: 12, dir: 'right', pose: 'drink', cup: 'paper' }] },
    table: { name: 'Столик із пончиком', icon: '🍩', w: 40, h: 22, top: 2, rots: [0], drop: { dx: 20, dy: 32 },
      spots: [{ k: 'donut', dx: -8, dy: 18, dir: 'right' }, { k: 'donut', dx: 49, dy: 18, dir: 'left' },
        { k: 'pizza', dx: -8, dy: 18, dir: 'right' }, { k: 'pizza', dx: 49, dy: 18, dir: 'left' },
        { k: 'pizza', dx: 12, dy: 30, dir: 'up' }, { k: 'pizza', dx: 28, dy: 30, dir: 'up' }] },
    credenza: { name: 'Низька книжкова шафа', icon: '📚', w: 44, h: 12, top: 18, rots: [0, 2], backWall: 58,
      spots: [{ k: 'books', dx: 10, dy: 22, dir: 'up' }, { k: 'books', dx: 34, dy: 22, dir: 'up' }] },
    bookshelf: { name: 'Висока книжкова шафа', icon: '📖', w: 30, h: 10, top: 38, rots: [0],
      spots: [{ k: 'books', dx: 15, dy: 18, dir: 'up' }] },
    rack: { name: 'Серверна стійка', icon: '🗄️', w: 16, h: 14, top: 30, rots: [0, 2],
      spots: [{ k: 'server', dx: 23, dy: 10, dir: 'left', alt: 1 }, { k: 'server', dx: -8, dy: 10, dir: 'right', alt: 1 }] },
    plant: { name: 'Кімнатна рослина', icon: '🪴', w: 12, h: 8, top: 22, rots: [0, 2], variants: ['Монстера', 'Фікус', 'Сансевієрія'],
      spots: [{ k: 'plant', dx: -8, dy: 6, dir: 'right', alt: 1 }, { k: 'plant', dx: 20, dy: 6, dir: 'left', alt: 1 }] },
    lamp: { name: 'Торшер', icon: '🛋', w: 8, h: 6, top: 30, rots: [0] },
    aquarium: { name: 'Акваріум', icon: '🐠', w: 30, h: 10, top: 22, rots: [0],
      spots: [{ k: 'aquarium', dx: 15, dy: 18, dir: 'up' }] },
    arcade: { name: 'Аркадний автомат', icon: '🕹️', w: 18, h: 14, top: 24, rots: [0],
      spots: [{ k: 'arcade', dx: 9, dy: 24, dir: 'up' }] },
    guitar: { name: 'Гітара', icon: '🎸', w: 10, h: 8, top: 24, rots: [0, 2],
      spots: [{ k: 'guitar', dx: 20, dy: 6, dir: 'left', alt: 1 }, { k: 'guitar', dx: -10, dy: 6, dir: 'right', alt: 1 }] },
    rug_runner: { name: 'Довгий килим', icon: '🟦', w: 268, h: 24, top: 0, rots: [0, 1], flat: true },
    rug_lounge: { name: 'Візерунковий килим', icon: '🟥', w: 88, h: 36, top: 0, rots: [0, 1], flat: true },
    window: { name: 'Вікно', icon: '🪟', w: 60, h: 43, top: 0, rots: [0], wall: true, variants: ['Широке', 'Вузьке'],
      spots: [{ k: 'window', dx: 30, absY: 68, dir: 'up' }] },
    clock: { name: 'Настінний годинник', icon: '🕰️', w: 16, h: 17, top: 0, rots: [0], wall: true, max: 4 },
    kanban: { name: 'Дошка зі стікерами', icon: '📋', w: 24, h: 24, top: 0, rots: [0], wall: true },
    painting: { name: 'Картина', icon: '🖼️', w: 22, h: 16, top: 0, rots: [0], wall: true, variants: ['Пейзаж', 'Захід сонця', 'Кіт'] },
    poster: { name: 'Постер', icon: '📜', w: 14, h: 20, top: 0, rots: [0], wall: true, variants: ['«AI»', 'Ракета', 'Кава'] },
  };
  // Вузьке вікно (над низькою шафою) — 48 px скла замість 52
  const variantW = (type, v) => (type === 'window' && v === 1 ? 56 : TYPES[type].w);
  const CATALOG_ORDER = ['desk', 'chair', 'couch', 'counter', 'coffee', 'fridge', 'cooler', 'table', 'credenza', 'bookshelf',
    'rack', 'plant', 'lamp', 'aquarium', 'arcade', 'guitar', 'rug_runner', 'rug_lounge', 'window', 'clock', 'kanban', 'painting', 'poster'];
  // Без чого персонажам не обійтися: шлях до цих місць має існувати завжди
  const REQUIRED_SPOTS = ['coffee', 'couch'];

  /** Стандартне планування — точно як в офісі до v2.5. */
  function defaultLayout() {
    const items = [];
    const add = (type, x, y, extra) => items.push(Object.assign({ id: type[0] + (items.length + 1), type, x, y, rot: 0 }, extra || {}));
    const agents = ['CLAUDE', 'GEMINI', 'GPT'];
    let n = 0;
    for (const y of [84, 150]) for (const x of [28, 120, 212]) { add('desk', x, y - 2, n < 3 ? { agent: agents[n] } : null); n++; }
    for (const [x, y, v] of [[292, 100, 0], [292, 168, 1], [8, 206, 1], [332, 206, 0], [8, 72, 2]]) add('plant', x, y - 8, { v });
    add('counter', 372, 40); add('fridge', 444, 40); add('cooler', 456, 120); add('table', 392, 128); add('couch', 380, 184);
    add('credenza', 302, 58); add('rack', 8, 118); add('arcade', 452, 162); add('guitar', 354, 196);
    add('rug_runner', 18, 118); add('rug_lounge', 370, 172);
    add('window', 20, 5, { v: 0 }); add('window', 108, 5, { v: 0 }); add('window', 296, 5, { v: 1 });
    add('kanban', 82, 8); add('clock', 169, 12);
    return { v: FORMAT, floor: 'parquet', wall: 'paper', items };
  }

  // ---------- геометрія ----------
  /** Прямокутник сліду з урахуванням повороту на 90°. */
  function itemRect(it) {
    const w = variantW(it.type, it.v), h = TYPES[it.type].h, q = it.rot === 1 || it.rot === 3;
    return { x: it.x, y: it.y, w: q ? h : w, h: q ? w : h };
  }
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  function cellsOf(r) {
    const out = [];
    for (let cy = Math.floor(r.y / T); cy <= Math.floor((r.y + r.h - 1) / T); cy++)
      for (let cx = Math.floor(r.x / T); cx <= Math.floor((r.x + r.w - 1) / T); cx++)
        if (cx >= 0 && cy >= 0 && cx < GW && cy < GH) out.push(cy * GW + cx);
    return out;
  }
  const blocksPath = it => { const t = TYPES[it.type]; return !t.flat && !t.wall; };
  /** Місце за столом (сидіння крісла). */
  function seatOf(it) { const r = itemRect(it), s = TYPES.desk.seat; return { x: r.x + s.dx, y: r.y + s.dy }; }
  const FLIP_DIR = { left: 'right', right: 'left' };
  /** Місця активностей у координатах світу (дзеркало — відбиває dx і напрямок). */
  function itemSpots(it) {
    const t = TYPES[it.type], r = itemRect(it), out = [];
    for (const s of t.spots || []) {
      const flip = it.rot === 2;
      const dx = s.k === 'window' ? r.w / 2 : flip ? r.w - s.dx : s.dx;
      const sp = Object.assign({}, s, { x: r.x + dx, y: s.absY != null ? s.absY : r.y + s.dy, item: it.id });
      if (flip) { if (FLIP_DIR[sp.dir]) sp.dir = FLIP_DIR[sp.dir]; if (FLIP_DIR[sp.face]) sp.face = FLIP_DIR[sp.face]; }
      delete sp.dx; delete sp.dy; delete sp.absY;
      out.push(sp);
    }
    return out;
  }
  function pointOf(it, key) {
    const p = TYPES[it.type][key];
    if (!p) return null;
    const r = itemRect(it);
    return { x: r.x + (it.rot === 2 ? r.w - p.dx : p.dx), y: r.y + p.dy };
  }

  // ---------- сітка проходимості ----------
  function blockRect(grid, x, y, w, h) { for (const c of cellsOf({ x, y, w, h })) grid[c] = 1; }
  /** Нерухомі перешкоди будівлі (стіни, бордюр, дорога, дерева) — як у buildGrid() до v2.5. */
  function buildStructure(grid) {
    grid.fill(0);
    blockRect(grid, 0, 0, W, 60);                      // задня стіна
    blockRect(grid, 0, 208, DOOR_X0, 16);              // передня стіна (зліва від дверей)
    blockRect(grid, DOOR_X1, 208, W - DOOR_X1, 16);    // передня стіна (справа)
    blockRect(grid, 0, 248, W, H - 248);               // бордюр і дорога
    blockRect(grid, 0, 0, 8, H); blockRect(grid, W - 8, 0, 8, H);   // краї
    for (const t of TREES) blockRect(grid, t - 8, 236, 16, 8);
    return grid;
  }
  /** Повна сітка: будівля + меблі, що перекривають прохід (килими й настінний декор — прохідні). skip — id «піднятого» об'єкта. */
  function buildGrid(layout, grid, skip) {
    grid = grid || new Uint8Array(GW * GH);
    buildStructure(grid);
    for (const it of layout.items) if (it.id !== skip && blocksPath(it)) for (const c of cellsOf(itemRect(it))) grid[c] = 1;
    return grid;
  }
  const cellAt = (x, y) => ({ cx: Math.floor(x / T), cy: Math.floor(y / T) });
  const freeIn = (grid, cx, cy) => cx >= 0 && cy >= 0 && cx < GW && cy < GH && !grid[cy * GW + cx];
  /** BFS по 8 напрямках (без «зрізання кутів», як у A* персонажів) від точки from. */
  function reachMap(grid, from) {
    const seen = new Uint8Array(GW * GH);
    const { cx, cy } = cellAt(from.x, from.y);
    if (!freeIn(grid, cx, cy)) return seen;
    const q = [cy * GW + cx]; seen[q[0]] = 1;
    for (let i = 0; i < q.length; i++) {
      const c = q[i], x = c % GW, y = (c / GW) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (!freeIn(grid, nx, ny)) continue;
        if (dx && dy && (!freeIn(grid, x + dx, y) || !freeIn(grid, x, y + dy))) continue;
        const ni = ny * GW + nx;
        if (!seen[ni]) { seen[ni] = 1; q.push(ni); }
      }
    }
    return seen;
  }
  /** Чи досяжна точка: її клітинка вільна й досяжна (inObstacle — достатньо сусідньої клітинки, як диван). */
  function reachablePoint(grid, reach, p, inObstacle) {
    const { cx, cy } = cellAt(p.x, p.y);
    if (freeIn(grid, cx, cy)) return !!reach[cy * GW + cx];
    if (!inObstacle) return false;
    for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
      const nx = cx + dx, ny = cy + dy;
      if (freeIn(grid, nx, ny) && reach[ny * GW + nx]) return true;
    }
    return false;
  }
  /** Робочі місця активностей: лише досяжні; з групи alt — перше досяжне. */
  function usableSpots(layout, grid, reach) {
    const out = [];
    for (const it of layout.items) {
      let altTaken = false;
      for (const s of itemSpots(it)) {
        if (s.alt && altTaken) continue;
        if (reachablePoint(grid, reach, s, s.inObstacle)) { out.push(s); if (s.alt) altTaken = true; }
      }
    }
    return out;
  }

  // ---------- перевірка розстановки ----------
  const TNAME = it => (TYPES[it.type] ? TYPES[it.type].name : it.type);
  /** Межі для одного об'єкта: '' — гаразд, інакше причина. */
  function boundsError(it) {
    const t = TYPES[it.type], r = itemRect(it);
    if (t.wall) {
      if (r.x < WALL.x0 || r.x + r.w > WALL.x1 || r.y < WALL.y0 || r.y + r.h > WALL.y1) return 'лише на задній стіні офісу';
      if (WALL_RESERVED.some(z => overlaps(z, r))) return 'тут висить вивіска «AI OFFICE»';
      return '';
    }
    if (t.backWall != null) {
      if (r.y !== t.backWall) return 'стоїть лише під задньою стіною';
      if (r.x < ROOM.x0 || r.x + r.w > ROOM.x1) return 'за межами кімнати';
      return '';
    }
    const y0 = t.flat ? 56 : ROOM.y0;
    if (r.x < ROOM.x0 || r.y < y0 || r.x + r.w > ROOM.x1 || r.y + r.h > ROOM.y1) return 'за межами кімнати';
    return '';
  }
  /**
   * Повна перевірка: межі, перетини (меблі — за клітинками сітки, настінні — за прямокутниками),
   * а також досяжність виходу, усіх робочих місць і обов'язкових місць (кава, диван) від дверей.
   * Повертає { ok, errors: [{id, msg}], grid, reach }.
   */
  function validate(layout) {
    const errors = [];
    const err = (it, msg) => errors.push({ id: it ? it.id : null, msg: (it ? TNAME(it) + ': ' : '') + msg });
    const counts = {};
    for (const it of layout.items) {
      counts[it.type] = (counts[it.type] || 0) + 1;
      const b = boundsError(it);
      if (b) err(it, b);
    }
    for (const k in counts) if (TYPES[k].max && counts[k] > TYPES[k].max) err(null, `забагато: ${TYPES[k].name} (макс. ${TYPES[k].max})`);
    // перетини меблів між собою і з будівлею
    const struct = buildStructure(new Uint8Array(GW * GH)), owner = new Int32Array(GW * GH).fill(-1);
    layout.items.forEach((it, i) => {
      if (!blocksPath(it)) return;
      const bw = TYPES[it.type].backWall != null;
      for (const c of cellsOf(itemRect(it))) {
        if (struct[c] && !bw) { err(it, 'перекриває стіну або вулицю'); return; }
        if (owner[c] >= 0) { err(it, 'накладається на «' + TNAME(layout.items[owner[c]]) + '»'); return; }
        owner[c] = i;
      }
    });
    const walls = layout.items.filter(it => TYPES[it.type].wall);
    walls.forEach((a, i) => { for (const b of walls.slice(i + 1)) if (overlaps(itemRect(a), itemRect(b))) err(b, 'накладається на «' + TNAME(a) + '»'); });
    const grid = buildGrid(layout);
    const reach = reachMap(grid, EXIT);
    if (!reachablePoint(grid, reach, DOOR)) err(null, 'перекрито вхідні двері');
    for (const it of layout.items) {
      if (it.type === 'desk' && !reachablePoint(grid, reach, seatOf(it))) err(it, 'немає проходу до крісла');
      for (const s of itemSpots(it)) {
        if (REQUIRED_SPOTS.includes(s.k) && !s.alt && !reachablePoint(grid, reach, s, s.inObstacle)) { err(it, 'немає підходу'); break; }
      }
    }
    return { ok: !errors.length, errors, grid, reach };
  }
  /** Чи можна поставити об'єкт (новий або змінений) — перевіряється весь офіс разом із ним. */
  function canPlace(layout, item) {
    const items = layout.items.filter(o => o.id !== item.id).concat([item]);
    const res = validate(Object.assign({}, layout, { items }));
    const mine = res.errors.filter(e => e.id === item.id || e.id === null);
    const other = res.errors.filter(e => e.id !== item.id && e.id !== null);
    const first = mine[0] || other[0];
    return { ok: res.ok, reason: first ? first.msg : '', grid: res.grid, reach: res.reach };
  }
  /** Прив'язка позиції до сітки: меблі — по тайлах, настінні — по 2 px, «під стіною» — лише x. */
  function snap(item, x, y) {
    const t = TYPES[item.type], r = itemRect(Object.assign({}, item, { x: 0, y: 0 }));
    const step = t.wall ? 2 : T;
    let nx = Math.round((x - r.w / 2) / step) * step, ny = Math.round((y - r.h / 2) / step) * step;
    if (t.backWall != null) ny = t.backWall;
    return { x: nx, y: ny };
  }

  // ---------- нормалізація, імпорт, експорт ----------
  const AGENT_RE = /[^A-ZА-ЯІЇЄҐ0-9_\- ]/g;
  /** Перевіряє й чистить довільний об'єкт. Повертає { layout } або { error }. Без перевірки розстановки. */
  function normalize(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: 'очікується об\'єкт JSON' };
    if (!Array.isArray(obj.items)) return { error: 'немає списку items' };
    if (obj.items.length > MAX_ITEMS) return { error: `забагато об'єктів (макс. ${MAX_ITEMS})` };
    const ids = new Set(), items = [];
    for (const raw of obj.items) {
      if (!raw || typeof raw !== 'object' || !TYPES[raw.type]) return { error: 'невідомий об\'єкт: ' + String(raw && raw.type).slice(0, 20) };
      const t = TYPES[raw.type];
      const x = Number(raw.x), y = Number(raw.y);
      if (!isFinite(x) || !isFinite(y)) return { error: 'некоректні координати: ' + raw.type };
      const it = { id: '', type: raw.type, x: Math.round(x), y: Math.round(y), rot: t.rots.includes(raw.rot) ? raw.rot : 0 };
      if (t.variants) it.v = Number.isInteger(raw.v) && raw.v >= 0 && raw.v < t.variants.length ? raw.v : 0;
      if (raw.type === 'desk' && typeof raw.agent === 'string') {
        const a = raw.agent.toUpperCase().replace(AGENT_RE, '').slice(0, 10);
        if (a) it.agent = a;
      }
      let id = typeof raw.id === 'string' ? raw.id.replace(/[^\w-]/g, '').slice(0, 16) : '';
      if (!id || ids.has(id)) { let k = items.length + 1; do id = 'i' + k++; while (ids.has(id)); }
      ids.add(id); it.id = id;
      items.push(it);
    }
    // одна прив'язка агента — один стіл
    const bound = new Set();
    for (const it of items) if (it.agent) { if (bound.has(it.agent)) delete it.agent; else bound.add(it.agent); }
    return { layout: { v: FORMAT, floor: FLOORS[obj.floor] ? obj.floor : 'parquet', wall: WALLS[obj.wall] ? obj.wall : 'paper', items } };
  }
  /** Текст JSON (імпорт / localStorage) → { layout } або { error } (з перевіркою розстановки). */
  function parse(text) {
    let obj;
    try { obj = JSON.parse(text); } catch { return { error: 'файл не є коректним JSON' }; }
    const n = normalize(obj);
    if (n.error) return n;
    const v = validate(n.layout);
    if (!v.ok) return { error: 'планування некоректне — ' + v.errors[0].msg };
    return n;
  }
  function serialize(layout) {
    return JSON.stringify({ v: FORMAT, app: 'AI Office', floor: layout.floor, wall: layout.wall,
      items: layout.items.map(it => { const o = { id: it.id, type: it.type, x: it.x, y: it.y, rot: it.rot || 0 };
        if (it.v != null) o.v = it.v; if (it.agent) o.agent = it.agent; return o; }) }, null, 1);
  }
  /** Завантаження з localStorage: { layout, source: 'saved'|'default', error }. */
  function load(storage) {
    let text = null;
    try { text = storage && storage.getItem(STORAGE_KEY); } catch { /* ignore */ }
    if (!text) return { layout: defaultLayout(), source: 'default', error: '' };
    const p = parse(text);
    return p.error ? { layout: defaultLayout(), source: 'default', error: p.error } : { layout: p.layout, source: 'saved', error: '' };
  }
  function store(storage, layout) {
    try { storage.setItem(STORAGE_KEY, serialize(layout)); return true; } catch { return false; }
  }
  function clear(storage) { try { storage.removeItem ? storage.removeItem(STORAGE_KEY) : storage.setItem(STORAGE_KEY, ''); } catch { /* ignore */ } }
  function nextId(layout, type) {
    const ids = new Set(layout.items.map(i => i.id));
    let k = layout.items.length + 1, id;
    do id = (type || 'i').slice(0, 3) + k++; while (ids.has(id));
    return id;
  }

  const API = {
    T, W, H, GW, GH, FORMAT, STORAGE_KEY, ROOM, WALL, WALL_RESERVED, DOOR, EXIT, TREES, KITCHEN_X, DOOR_X0, DOOR_X1,
    FLOORS, WALLS, TYPES, CATALOG_ORDER, REQUIRED_SPOTS,
    defaultLayout, itemRect, overlaps, cellsOf, blocksPath, seatOf, itemSpots, pointOf, variantW,
    buildStructure, buildGrid, reachMap, reachablePoint, usableSpots,
    validate, canPlace, snap, normalize, parse, serialize, load, store, clear, nextId,
  };
  root.AIOfficeLayout = API;
  if (typeof module === 'object' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
