'use strict';
/* ==========================================================================
   AI OFFICE v2.7 — модель планування офісу (редактор меблів)
   Чисті функції без DOM і рендерингу: каталог об'єктів (6 категорій, 49 предметів,
   частина — за рівнем офісу), стандартне планування, нормалізація / імпорт / експорт,
   сітка проходимості, досяжність (BFS) і перевірка розстановки.
   v2.6: друга кімната — лаунж-зона праворуч від залу (відкривається на рівні 2,
   setLounge()), сітка проходимості розширена до 800 px (лаунж + вулиця до Воєнкомату),
   складні сліди (L-диван), місця для кота (миска, лежанка, дряпка, камін).
   v2.7: ліва кімната (архів / серверна, WING) — повноцінна частина планування: сітка зсунута ліворуч
   (GX0 = -176), стійки, шафи й тумби — звичайні предмети, свої підлога / стіни (floor3 / wall3), прохід у
   перегородці до залу (WING_DOOR) перевіряється так само, як двері лаунжу; +15 предметів каталогу
   (хом'як, вініл, Kanban-дошка, поштова скринька на тротуарі…), 3 пресети стилю (applyPreset), формат 2.
   Рендер і керування мишею — у game.js. Координати — пікселі сцени, тайл — 8 px.
   ========================================================================== */
(function (root) {
  // v2.7: сітка охоплює й ліву кімнату — початок GX0 (px) замість 0; клітинка cx = floor((x - GX0) / T)
  const T = 8, W = 480, H = 300, GRID_W = 800, GX0 = -176, GW = (GRID_W - GX0) / T, GH = Math.ceil(H / T);
  const FORMAT = 2;
  const STORAGE_KEY = 'ai-office-layout';
  const MAX_ITEMS = 160, MAX_DESKS = 10;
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
  // v2.6: лаунж-зона — прибудова праворуч від залу (стіна 472..488 з дверима, підлога 488..600)
  const LOUNGE_BLD = { x0: 482, x1: 610 };
  const LOUNGE = { x0: 488, y0: 64, x1: 600, y1: 208 };
  const LOUNGE_WALL = { x0: 488, y0: 4, x1: 600, y1: 54 };
  const LOUNGE_DOOR = { x0: 472, x1: 488, y0: 88, y1: 112 };   // прохід у стіні між залом і лаунжем
  const LOUNGE_LEVEL = 2;
  // v2.7: ліва кімната (архів / серверна) — завжди відкрита; прохід — у перегородці x 0..8
  const WING = { x0: -168, y0: 64, x1: 0, y1: 208 };
  const WING_WALL = { x0: -168, y0: 4, x1: -2, y1: 54 };
  const WING_DOOR = { x0: 0, x1: 8, y0: 128, y1: 160 };
  // v2.7: тротуар перед офісом — лише для «вуличних» предметів (outdoor: поштова скринька)
  const OUTDOOR = { x0: 8, y0: 226, x1: 472, y1: 246 };
  const state = { lounge: false };

  // Підлога й стіни; lvl — з якого рівня офісу доступно (без lvl — одразу)
  const FLOORS = { parquet: 'Теплий дубовий паркет', laminate: 'Затишний ламінат', carpet: 'Затишний ковролін',
    stone: 'Кам\'яна плитка', checker: 'Шахова плитка', loft: 'Темний лофт', walnut: 'Темний горіх' };
  const WALLS = { paper: 'Світлі шпалери', wood: 'Дерев\'яні панелі', brick: 'Тепла цегла', indigo: 'Нічний індиго',
    library: 'Бібліотечні панелі' };
  const FLOOR_LVL = { checker: 2, loft: 4 };
  const WALL_LVL = { indigo: 3, library: 5 };

  // Каталог. w/h — «слід» (footprint) у px; top — наскільки спрайт виступає над слідом (для вибору мишею);
  // rots — дозволені орієнтації (0 — звичайна, 2 — дзеркально, 1 — поворот на 90°);
  // backWall — стоїть під задньою стіною (рухається лише по x); wall — висить на стіні; flat — низьке (прохідне);
  // foot — складний слід (прямокутники відносно сліду, лише для rots 0/2); desk — робоче місце агента (seat);
  // spots — місця активностей персонажів відносно сліду: k — вид, dir — куди дивитися, inObstacle — сісти «в» об'єкт,
  //   brew / pick — спершу постояти обличчям до об'єкта, face — куди повернутися потім, pose / cup / emote — анімація;
  // cat — місце для кота (bowl / bed / scratch / warm); lvl — з якого рівня офісу відкривається в каталозі.
  const TYPES = {
    // ---- робочі місця ----
    desk: { name: 'Робочий стіл з ПК', icon: '🖥️', w: 56, h: 24, top: 14, rots: [0, 2], max: 8, desk: true, seat: { dx: 28, dy: 35 } },
    desk_dual: { name: 'Кутовий стіл з двома моніторами', icon: '🖥', w: 64, h: 24, top: 16, rots: [0, 2], desk: true,
      seat: { dx: 32, dy: 35 }, lvl: 4 },
    desk_neon: { name: 'Стіл розробника з неоном', icon: '🌈', w: 56, h: 24, top: 18, rots: [0, 2], desk: true,
      seat: { dx: 28, dy: 35 }, lvl: 6 },
    chair: { name: 'Офісне крісло', icon: '🪑', w: 14, h: 8, top: 10, rots: [0, 2] },
    chair_ergo: { name: 'Ергономічне крісло', icon: '💺', w: 14, h: 8, top: 14, rots: [0, 2], lvl: 2 },
    chair_gamer: { name: 'Геймерське крісло', icon: '🏎️', w: 14, h: 8, top: 17, rots: [0, 2], lvl: 5 },
    laptop_stand: { name: 'Ноутбук на тумбі', icon: '💻', w: 16, h: 10, top: 14, rots: [0, 2],
      spots: [{ k: 'laptop', dx: 8, dy: 18, dir: 'up', pose: 'tap' }] },
    rack: { name: 'Серверна стійка', icon: '🗄️', w: 16, h: 14, top: 30, rots: [0, 2],
      spots: [{ k: 'server', dx: 23, dy: 10, dir: 'left', alt: 1 }, { k: 'server', dx: -8, dy: 10, dir: 'right', alt: 1 }] },
    // v2.7: меблі лівої кімнати (раніше — намальовані «намертво») і нові робочі предмети
    cabinet: { name: 'Шафа-тумба для документів', icon: '🗃️', w: 16, h: 8, top: 32, rots: [0, 2] },
    archive_shelf: { name: 'Архівний стелаж із коробками', icon: '📦', w: 44, h: 8, top: 20, rots: [0, 2],
      spots: [{ k: 'books', dx: 22, dy: 16, dir: 'up', pick: true, face: 'down', pose: 'read' }] },
    retro_pc: { name: 'Ретро-ПК з пузатим CRT-монітором', icon: '📟', w: 24, h: 10, top: 22, rots: [0, 2],
      spots: [{ k: 'retro', dx: 12, dy: 18, dir: 'up', pose: 'tap' }] },
    printer3d: { name: '3D-принтер', icon: '🖨️', w: 16, h: 10, top: 22, rots: [0, 2], lvl: 3,
      spots: [{ k: 'printer', dx: 8, dy: 18, dir: 'up' }] },
    // ---- затишок і природа ----
    fireplace: { name: 'Затишний камін', icon: '🔥', w: 40, h: 14, top: 34, rots: [0], backWall: 56, lvl: 3,
      cat: { k: 'warm', dx: 20, dy: 22, dir: 'left' },
      spots: [{ k: 'fire', dx: 9, dy: 22, dir: 'up', pose: 'warm', emote: 'warm' },
        { k: 'fire', dx: 31, dy: 22, dir: 'up', pose: 'warm', emote: 'warm' }] },
    aquarium: { name: 'Акваріум', icon: '🐠', w: 30, h: 10, top: 22, rots: [0],
      spots: [{ k: 'aquarium', dx: 15, dy: 18, dir: 'up', emote: 'fish' }] },
    aquarium_big: { name: 'Великий акваріум', icon: '🐟', w: 46, h: 12, top: 30, rots: [0], lvl: 5,
      spots: [{ k: 'aquarium', dx: 14, dy: 20, dir: 'up', emote: 'fish' }, { k: 'aquarium', dx: 32, dy: 20, dir: 'up', emote: 'fish' }] },
    plant: { name: 'Кімнатна рослина', icon: '🪴', w: 12, h: 8, top: 22, rots: [0, 2], variants: ['Монстера', 'Фікус', 'Сансевієрія'],
      spots: [{ k: 'plant', dx: -8, dy: 6, dir: 'right', alt: 1 }, { k: 'plant', dx: 20, dy: 6, dir: 'left', alt: 1 }] },
    monstera: { name: 'Монстера у великому горщику', icon: '🌿', w: 16, h: 10, top: 28, rots: [0, 2], lvl: 3,
      spots: [{ k: 'plant', dx: -8, dy: 8, dir: 'right', alt: 1 }, { k: 'plant', dx: 24, dy: 8, dir: 'left', alt: 1 }] },
    ficus: { name: 'Фікус у кошику', icon: '🌳', w: 14, h: 8, top: 36, rots: [0, 2],
      spots: [{ k: 'plant', dx: -8, dy: 6, dir: 'right', alt: 1 }, { k: 'plant', dx: 22, dy: 6, dir: 'left', alt: 1 }] },
    succulents: { name: 'Сукуленти й кактуси', icon: '🌵', w: 24, h: 8, top: 16, rots: [0, 2],
      spots: [{ k: 'plant', dx: 12, dy: 16, dir: 'up' }] },
    lamp: { name: 'Теплий торшер', icon: '🛋', w: 8, h: 6, top: 30, rots: [0] },
    lamp_vintage: { name: 'Вінтажний торшер із теплим абажуром', icon: '🏮', w: 10, h: 6, top: 34, rots: [0, 2] },
    armchair: { name: 'Крісло для читання', icon: '🪑', w: 16, h: 8, top: 14, rots: [0, 2],
      spots: [{ k: 'armchair', dx: 8, dy: 4, dir: 'down', pose: 'read', inObstacle: true }] },
    mailbox: { name: 'Поштова скринька Stardew', icon: '📬', w: 8, h: 6, top: 18, rots: [0, 2], outdoor: true, max: 1 },
    rug_round: { name: 'Круглий в\'язаний килим', icon: '🧶', w: 40, h: 32, top: 0, rots: [0], flat: true, lvl: 2 },
    rug_big: { name: 'Великий візерунчастий килим', icon: '🟫', w: 120, h: 48, top: 0, rots: [0, 1], flat: true, lvl: 5 },
    rug_runner: { name: 'Довгий килим', icon: '🟦', w: 268, h: 24, top: 0, rots: [0, 1], flat: true },
    rug_lounge: { name: 'Візерунковий килим', icon: '🟥', w: 88, h: 36, top: 0, rots: [0, 1], flat: true },
    rug_cat: { name: 'Килим у формі кота', icon: '🐱', w: 48, h: 32, top: 0, rots: [0, 2], flat: true, lvl: 2 },
    // ---- відпочинок і розваги ----
    arcade: { name: 'Аркадний автомат', icon: '🕹️', w: 18, h: 14, top: 24, rots: [0],
      spots: [{ k: 'arcade', dx: 9, dy: 24, dir: 'up', pose: 'play', emote: 'joy' }] },
    minifridge: { name: 'Міні-холодильник з напоями', icon: '🥤', w: 16, h: 10, top: 18, rots: [0, 2], lvl: 2,
      spots: [{ k: 'minifridge', dx: 8, dy: 18, dir: 'up', pick: true, face: 'down', pose: 'drink', cup: 'can' }] },
    coffee_bar: { name: 'Преміум-кавобар', icon: '🫘', w: 40, h: 14, top: 22, rots: [0, 2], lvl: 4,
      spots: [{ k: 'coffee', dx: 20, dy: 22, dir: 'up', brew: true, face: 'down', pose: 'drink', cup: 'mug' }] },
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
    guitar: { name: 'Акустична гітара на стійці', icon: '🎸', w: 10, h: 8, top: 24, rots: [0, 2],
      spots: [{ k: 'guitar', dx: 20, dy: 6, dir: 'left', alt: 1 }, { k: 'guitar', dx: -10, dy: 6, dir: 'right', alt: 1 }] },
    hamster: { name: 'Клітка з хом\'яком у колесі', icon: '🐹', w: 24, h: 10, top: 18, rots: [0, 2], max: 2,
      spots: [{ k: 'hamster', dx: 12, dy: 18, dir: 'up', emote: 'heart' }] },
    vinyl: { name: 'Вініловий програвач із платівками', icon: '📀', w: 20, h: 10, top: 18, rots: [0, 2], lvl: 2, max: 1,
      spots: [{ k: 'vinyl', dx: 10, dy: 18, dir: 'up', emote: 'note' }] },
    beanbag: { name: 'Крісло-мішок', icon: '🫘', w: 16, h: 12, top: 6, rots: [0, 2],
      spots: [{ k: 'beanbag', dx: 8, dy: 6, dir: 'down', pose: 'sit', inObstacle: true }] },
    pizza_boxes: { name: 'Стопка коробок від піци', icon: '🍕', w: 14, h: 10, top: 14, rots: [0, 2] },
    espresso: { name: 'Еспресо-станція з кружками', icon: '☕', w: 30, h: 12, top: 22, rots: [0, 2], lvl: 3,
      spots: [{ k: 'coffee', dx: 15, dy: 20, dir: 'up', brew: true, face: 'down', pose: 'drink', cup: 'mug' }] },
    trophy_shelf: { name: 'Стелаж із фігурками та нагородами', icon: '🏆', w: 28, h: 10, top: 36, rots: [0, 2], lvl: 5,
      spots: [{ k: 'trophy', dx: 14, dy: 18, dir: 'up' }] },
    pouf: { name: 'М\'який пуф', icon: '🟠', w: 14, h: 10, top: 4, rots: [0], lvl: 2,
      spots: [{ k: 'pouf', dx: 7, dy: 6, dir: 'down', pose: 'sit', inObstacle: true }] },
    couch: { name: 'Диван', icon: '🛋️', w: 64, h: 16, top: 8, rots: [0, 2], catBed: { dx: 57, dy: 6 },
      spots: [{ k: 'couch', dx: 20, dy: 12, dir: 'down', pose: 'sit', inObstacle: true },
        { k: 'couch', dx: 44, dy: 12, dir: 'down', pose: 'sit', inObstacle: true }] },
    sofa_corner: { name: 'Великий кутовий диван', icon: '🛋', w: 80, h: 32, top: 9, rots: [0, 2], lvl: 4,
      foot: [[0, 0, 80, 16], [64, 16, 16, 16]], catBed: { dx: 8, dy: 6 },
      spots: [{ k: 'couch', dx: 20, dy: 12, dir: 'down', pose: 'sit', inObstacle: true },
        { k: 'couch', dx: 40, dy: 12, dir: 'down', pose: 'sit', inObstacle: true },
        { k: 'couch', dx: 72, dy: 28, dir: 'down', pose: 'sit', inObstacle: true }] },
    credenza: { name: 'Низька книжкова шафа', icon: '📚', w: 44, h: 12, top: 18, rots: [0, 2], backWall: 58,
      spots: [{ k: 'books', dx: 10, dy: 22, dir: 'up', pick: true, face: 'down', pose: 'read' },
        { k: 'books', dx: 34, dy: 22, dir: 'up', pick: true, face: 'down', pose: 'read' }] },
    bookshelf: { name: 'Висока книжкова шафа', icon: '📖', w: 30, h: 10, top: 38, rots: [0],
      spots: [{ k: 'books', dx: 15, dy: 18, dir: 'up', pick: true, face: 'down', pose: 'read' }] },
    // ---- для кота (низькі — прохідні) ----
    cat_bed: { name: 'Затишна лежанка для кота', icon: '🐈', w: 16, h: 12, top: 2, rots: [0], flat: true, lvl: 2,
      cat: { k: 'bed', dx: 8, dy: 8, dir: 'left' } },
    cat_bowl: { name: 'Миска з кормом і водою', icon: '🥣', w: 16, h: 8, top: 0, rots: [0, 2], flat: true,
      cat: { k: 'bowl', dx: -5, dy: 5, dir: 'right' } },
    cat_tree: { name: 'Дряпка-стовпчик', icon: '🐾', w: 14, h: 10, top: 30, rots: [0, 2], lvl: 3,
      cat: { k: 'scratch', dx: 7, dy: 16, dir: 'up' } },
    // ---- настінний декор ----
    window: { name: 'Вікно', icon: '🪟', w: 60, h: 43, top: 0, rots: [0], wall: true, variants: ['Широке', 'Вузьке'],
      spots: [{ k: 'window', dx: 30, absY: 68, dir: 'up' }] },
    clock: { name: 'Настінний годинник', icon: '🕰️', w: 16, h: 17, top: 0, rots: [0], wall: true, max: 4 },
    clock_cuckoo: { name: 'Годинник із зозулею', icon: '🐦', w: 16, h: 28, top: 0, rots: [0], wall: true, max: 2, lvl: 3 },
    kanban: { name: 'Дошка зі стікерами', icon: '📋', w: 24, h: 24, top: 0, rots: [0], wall: true },
    painting: { name: 'Картина', icon: '🖼️', w: 22, h: 16, top: 0, rots: [0], wall: true, variants: ['Пейзаж', 'Захід сонця', 'Кіт'] },
    wall_landscape: { name: 'Піксельний пейзаж у рамці', icon: '🏞️', w: 32, h: 22, top: 0, rots: [0], wall: true },
    poster: { name: 'Постер', icon: '📜', w: 14, h: 20, top: 0, rots: [0], wall: true, variants: ['«AI»', 'Ракета', 'Кава'] },
    poster_night: { name: 'Постер нічного неба', icon: '🌌', w: 18, h: 24, top: 0, rots: [0], wall: true, lvl: 2 },
    wall_shelf: { name: 'Полиця з книжками й фігурками', icon: '🗿', w: 36, h: 16, top: 0, rots: [0], wall: true, lvl: 3 },
    neon_code: { name: 'Неонова вивіска CODE', icon: '💡', w: 36, h: 14, top: 0, rots: [0], wall: true, lvl: 4 },
    neon_ai: { name: 'Неонова вивіска AI 24/7', icon: '🔆', w: 46, h: 16, top: 0, rots: [0], wall: true, lvl: 6 },
    garland_wall: { name: 'Гірлянда на стіну', icon: '✨', w: 60, h: 10, top: 0, rots: [0], wall: true },
    // v2.7: інтерактивна дошка завдань (клік — список задач на день), панорамне вікно, ліани, теплі вогники
    taskboard: { name: 'Дошка завдань Kanban', icon: '🗂️', w: 30, h: 24, top: 0, rots: [0], wall: true, max: 1 },
    window_pano: { name: 'Панорамне вікно з видом на гори', icon: '🏔️', w: 80, h: 40, top: 0, rots: [0], wall: true, lvl: 4, max: 2 },
    hanging_plant: { name: 'Підвісний вазон із ліанами', icon: '🌱', w: 16, h: 30, top: 0, rots: [0], wall: true },
    string_lights: { name: 'Гірлянда з теплими лампочками', icon: '💡', w: 64, h: 12, top: 0, rots: [0], wall: true },
  };
  // Вузьке вікно (над низькою шафою) — 48 px скла замість 52
  const variantW = (type, v) => (type === 'window' && v === 1 ? 56 : TYPES[type].w);
  // v2.6: 6 категорій вкладки «Дизайн» (остання — стилі підлоги й стін, без предметів)
  const CATEGORIES = [
    { id: 'work', name: 'Робочі місця', icon: '💼', items: ['desk', 'desk_dual', 'desk_neon', 'chair', 'chair_ergo', 'chair_gamer', 'laptop_stand', 'rack',
      'cabinet', 'archive_shelf', 'retro_pc', 'printer3d'] },
    { id: 'cozy', name: 'Затишок і природа', icon: '🌿', items: ['fireplace', 'aquarium', 'aquarium_big', 'plant', 'monstera', 'ficus',
      'succulents', 'lamp', 'lamp_vintage', 'armchair', 'rug_round', 'rug_big', 'rug_runner', 'rug_lounge', 'rug_cat', 'mailbox'] },
    { id: 'fun', name: 'Відпочинок і розваги', icon: '🎮', items: ['arcade', 'minifridge', 'coffee_bar', 'espresso', 'counter', 'coffee', 'fridge',
      'cooler', 'table', 'guitar', 'vinyl', 'hamster', 'pouf', 'beanbag', 'couch', 'sofa_corner', 'credenza', 'bookshelf', 'trophy_shelf', 'pizza_boxes'] },
    { id: 'cat', name: 'Для кота', icon: '🐈', items: ['cat_bed', 'cat_bowl', 'cat_tree'] },
    { id: 'wall', name: 'Настінний декор', icon: '🖼️', items: ['window', 'window_pano', 'clock', 'clock_cuckoo', 'kanban', 'taskboard', 'painting', 'wall_landscape',
      'poster', 'poster_night', 'wall_shelf', 'neon_code', 'neon_ai', 'garland_wall', 'string_lights', 'hanging_plant'] },
    { id: 'surface', name: 'Підлога та стіни', icon: '🧱', items: [] },
  ];
  const CATALOG_ORDER = CATEGORIES.flatMap(c => c.items);
  // Без чого персонажам не обійтися: шлях до цих місць має існувати завжди
  const REQUIRED_SPOTS = ['coffee', 'couch'];
  const isDesk = it => !!(TYPES[it.type] && TYPES[it.type].desk);

  /** Стандартне планування — точно як в офісі до v2.5 (лаунж — порожній). */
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
    for (const s of wingStarter()) add(s.type, s.x, s.y, s.v != null ? { v: s.v } : null);   // v2.7: ліва кімната
    add('mailbox', 264, 228);
    return { v: FORMAT, floor: 'parquet', wall: 'paper', floor2: 'carpet', wall2: 'wood', floor3: 'walnut', wall3: 'paper', items };
  }
  /** v2.7: ліва кімната (архів / серверна) — те, що до v2.6 було намальовано «намертво», тепер — предмети. */
  function wingStarter() {
    return [
      { type: 'bookshelf', x: -40, y: 64 }, { type: 'rack', x: -64, y: 64 }, { type: 'bookshelf', x: -96, y: 64 },
      { type: 'cabinet', x: -120, y: 64 }, { type: 'bookshelf', x: -160, y: 64 },
      { type: 'archive_shelf', x: -80, y: 136 }, { type: 'archive_shelf', x: -160, y: 136 },
      { type: 'armchair', x: -72, y: 184 }, { type: 'lamp', x: -48, y: 184 }, { type: 'plant', x: -144, y: 184, v: 1 },
    ].map(s => Object.assign({ rot: 0 }, s));
  }
  /** v2.6: «подарунок новосілля» — затишний набір для щойно відкритого лаунжу. */
  function loungeStarter() {
    return [
      { type: 'rug_round', x: 520, y: 128, rot: 0 }, { type: 'pouf', x: 520, y: 120, rot: 0 }, { type: 'pouf', x: 552, y: 120, rot: 0 },
      { type: 'cat_bed', x: 568, y: 184, rot: 0 }, { type: 'cat_bowl', x: 504, y: 192, rot: 0 }, { type: 'plant', x: 584, y: 64, rot: 0, v: 1 },
      { type: 'window', x: 512, y: 5, rot: 0, v: 1 }, { type: 'lamp', x: 496, y: 64, rot: 0 },
    ];
  }

  // ---------- геометрія ----------
  /** Прямокутник сліду з урахуванням повороту на 90°. */
  function itemRect(it) {
    const w = variantW(it.type, it.v), h = TYPES[it.type].h, q = it.rot === 1 || it.rot === 3;
    return { x: it.x, y: it.y, w: q ? h : w, h: q ? w : h };
  }
  /** Прямокутники сліду (складний слід — L-диван; дзеркало відбиває по x). */
  function footRects(it) {
    const t = TYPES[it.type], r = itemRect(it);
    if (!t.foot || it.rot === 1 || it.rot === 3) return [r];
    return t.foot.map(([x, y, w, h]) => ({ x: r.x + (it.rot === 2 ? r.w - x - w : x), y: r.y + y, w, h }));
  }
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  /** v2.7: координата → індекс стовпчика сітки (з урахуванням зсуву лівої кімнати) і назад. */
  const cellX = x => Math.floor((x - GX0) / T);
  const cellToX = cx => cx * T + GX0;
  function cellsOf(r) {
    const out = [];
    for (let cy = Math.floor(r.y / T); cy <= Math.floor((r.y + r.h - 1) / T); cy++)
      for (let cx = cellX(r.x); cx <= cellX(r.x + r.w - 1); cx++)
        if (cx >= 0 && cy >= 0 && cx < GW && cy < GH) out.push(cy * GW + cx);
    return out;
  }
  /** v2.7: індекс клітинки для точки та центр клітинки за індексом (світові координати). */
  const cellIndex = (x, y) => Math.floor(y / T) * GW + cellX(x);
  const cellCenter = i => ({ x: cellToX(i % GW) + T / 2, y: ((i / GW) | 0) * T + T / 2 });
  const footCells = it => footRects(it).flatMap(cellsOf);
  const blocksPath = it => { const t = TYPES[it.type]; return !t.flat && !t.wall; };
  /** Місце за столом (сидіння крісла). */
  function seatOf(it) { const r = itemRect(it), s = (TYPES[it.type].seat || TYPES.desk.seat); return { x: r.x + s.dx, y: r.y + s.dy }; }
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
  function setRect(grid, x, y, w, h, v) { for (const c of cellsOf({ x, y, w, h })) grid[c] = v; }
  const blockRect = (grid, x, y, w, h) => setRect(grid, x, y, w, h, 1);
  /** Нерухомі перешкоди (стіни, бордюр, дорога, дерева); праворуч від залу — лише тротуар і (якщо відкрито) лаунж. */
  function buildStructure(grid) {
    grid.fill(0);
    blockRect(grid, GX0, 0, GRID_W - GX0, 60);              // задня стіна (і лівої кімнати)
    blockRect(grid, GX0, 208, DOOR_X0 - GX0, 16);           // передня стіна (зліва від дверей, разом із лівою кімнатою)
    blockRect(grid, DOOR_X1, 208, GRID_W - DOOR_X1, 16);    // передня стіна (справа)
    blockRect(grid, GX0, 248, GRID_W - GX0, H - 248);       // бордюр і дорога
    blockRect(grid, GX0, 0, 8, H); blockRect(grid, GRID_W - 8, 0, 8, H);   // краї світу
    blockRect(grid, 0, 0, 8, 224);                          // v2.7: перегородка між лівою кімнатою і залом…
    setRect(grid, WING_DOOR.x0, WING_DOOR.y0, WING_DOOR.x1 - WING_DOOR.x0, WING_DOOR.y1 - WING_DOOR.y0, 0);   // …з проходом
    blockRect(grid, W - 8, 0, GRID_W - W + 8, 224);          // права стіна залу й усе, що за нею (до тротуару)
    for (const t of TREES) blockRect(grid, t - 8, 236, 16, 8);
    if (state.lounge) {
      setRect(grid, LOUNGE.x0, 60, LOUNGE.x1 - LOUNGE.x0, 148, 0);   // підлога лаунжу
      setRect(grid, LOUNGE_DOOR.x0, LOUNGE_DOOR.y0, LOUNGE_DOOR.x1 - LOUNGE_DOOR.x0, LOUNGE_DOOR.y1 - LOUNGE_DOOR.y0, 0);   // двері
    }
    return grid;
  }
  /** Повна сітка: будівля + меблі, що перекривають прохід (килими й настінний декор — прохідні). skip — id «піднятого» об'єкта. */
  function buildGrid(layout, grid, skip) {
    grid = grid || new Uint8Array(GW * GH);
    buildStructure(grid);
    for (const it of layout.items) if (it.id !== skip && blocksPath(it)) for (const c of footCells(it)) grid[c] = 1;
    return grid;
  }
  const cellAt = (x, y) => ({ cx: cellX(x), cy: Math.floor(y / T) });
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
  /** v2.6: місця для кота (миска, лежанка, дряпка, тепло біля каміна) — лише досяжні. */
  function catSpots(layout, grid, reach) {
    const out = [];
    for (const it of layout.items) {
      const c = TYPES[it.type].cat;
      if (!c) continue;
      const r = itemRect(it), flip = it.rot === 2;
      const p = { k: c.k, x: r.x + (flip ? r.w - c.dx : c.dx), y: r.y + c.dy, dir: flip && FLIP_DIR[c.dir] ? FLIP_DIR[c.dir] : c.dir, item: it.id };
      if (reachablePoint(grid, reach, p, true)) out.push(p);
    }
    return out;
  }
  /** v2.7: чи відкритий прохід між лівою кімнатою і залом (з боку кімнати є досяжна клітинка біля проходу). */
  function wingDoorOpen(grid, reach) {
    return [136, 144, 152].some(y => reachablePoint(grid, reach, { x: WING.x1 - 4, y }));
  }
  /** Чи відкритий прохід між залом і лаунжем (з боку лаунжу є досяжна клітинка дверей). */
  function loungeDoorOpen(grid, reach) {
    if (!state.lounge) return false;
    return [92, 100, 108].some(y => reachablePoint(grid, reach, { x: LOUNGE.x0 + 4, y }));
  }

  // ---------- перевірка розстановки ----------
  const TNAME = it => (TYPES[it.type] ? TYPES[it.type].name : it.type);
  const inRect = (r, R, y0) => r.x >= R.x0 && r.y >= (y0 != null ? y0 : R.y0) && r.x + r.w <= R.x1 && r.y + r.h <= R.y1;
  /** Межі для одного об'єкта: '' — гаразд, інакше причина. */
  function boundsError(it) {
    const t = TYPES[it.type], r = itemRect(it);
    const closed = !state.lounge && r.x + r.w > LOUNGE_BLD.x0 - 2 && r.x < LOUNGE_BLD.x1;
    const rooms = state.lounge ? [ROOM, WING, LOUNGE] : [ROOM, WING];
    if (t.outdoor) return inRect(r, OUTDOOR) ? '' : 'лише на тротуарі перед офісом';
    if (t.wall) {
      const walls = state.lounge ? [WALL, WING_WALL, LOUNGE_WALL] : [WALL, WING_WALL];
      if (!walls.some(z => inRect(r, z))) return closed ? 'лаунж-зона ще закрита' : 'лише на задній стіні офісу';
      if (WALL_RESERVED.some(z => overlaps(z, r))) return 'тут висить вивіска «AI OFFICE»';
      return '';
    }
    if (t.backWall != null) {
      if (r.y !== t.backWall) return 'стоїть лише під задньою стіною';
      if (!rooms.some(R => r.x >= R.x0 && r.x + r.w <= R.x1)) return closed ? 'лаунж-зона ще закрита' : 'за межами кімнати';
      return '';
    }
    if (!rooms.some(R => inRect(r, R, t.flat ? 56 : null))) return closed ? 'лаунж-зона ще закрита' : 'за межами кімнати';
    return '';
  }
  /**
   * Повна перевірка: межі, перетини (меблі — за клітинками сітки, настінні — за прямокутниками),
   * а також досяжність виходу, усіх робочих місць, обов'язкових місць (кава, диван) і проходу до лаунжу.
   * Повертає { ok, errors: [{id, msg}], grid, reach }.
   */
  function validate(layout) {
    const errors = [];
    const err = (it, msg) => errors.push({ id: it ? it.id : null, msg: (it ? TNAME(it) + ': ' : '') + msg });
    const counts = {};
    let desks = 0;
    for (const it of layout.items) {
      counts[it.type] = (counts[it.type] || 0) + 1;
      if (isDesk(it)) desks++;
      const b = boundsError(it);
      if (b) err(it, b);
    }
    for (const k in counts) if (TYPES[k].max && counts[k] > TYPES[k].max) err(null, `забагато: ${TYPES[k].name} (макс. ${TYPES[k].max})`);
    if (desks > MAX_DESKS) err(null, `забагато робочих столів (макс. ${MAX_DESKS})`);
    // перетини меблів між собою і з будівлею
    const struct = buildStructure(new Uint8Array(GW * GH)), owner = new Int32Array(GW * GH).fill(-1);
    layout.items.forEach((it, i) => {
      if (!blocksPath(it)) return;
      const bw = TYPES[it.type].backWall != null;
      for (const c of footCells(it)) {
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
    if (state.lounge && !loungeDoorOpen(grid, reach)) err(null, 'перекрито прохід між залом і лаунжем');
    if (!wingDoorOpen(grid, reach)) err(null, 'перекрито прохід між лівою кімнатою та залом');
    for (const it of layout.items) {
      if (isDesk(it) && !reachablePoint(grid, reach, seatOf(it))) err(it, 'немає проходу до крісла');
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
  /** v2.6: доступність у каталозі за рівнем офісу. */
  const typeLevel = type => (TYPES[type] && TYPES[type].lvl) || 1;
  const unlocked = (type, level) => typeLevel(type) <= (level || 1);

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
      if (t.desk && typeof raw.agent === 'string') {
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
    const layout = { v: FORMAT, floor: FLOORS[obj.floor] ? obj.floor : 'parquet', wall: WALLS[obj.wall] ? obj.wall : 'paper',
      floor2: FLOORS[obj.floor2] ? obj.floor2 : 'carpet', wall2: WALLS[obj.wall2] ? obj.wall2 : 'wood',
      floor3: FLOORS[obj.floor3] ? obj.floor3 : 'walnut', wall3: WALLS[obj.wall3] ? obj.wall3 : 'paper', items };
    if ((Number(obj.v) || 1) < 2) migrateV1(layout);
    return { layout };
  }
  /** v2.7: планування формату 1 (до v2.7) — ліва кімната була порожньою «декорацією»: додаємо її меблі
   *  й поштову скриньку там, де вони вміщуються (решта планування користувача не змінюється). */
  function migrateV1(layout) {
    if (layout.items.some(it => itemRect(it).x + itemRect(it).w <= 0)) return layout;
    const add = wingStarter().concat([{ type: 'mailbox', x: 264, y: 228, rot: 0 }]);
    for (const s of add) {
      if (layout.items.length >= MAX_ITEMS) break;
      const it = Object.assign({ id: nextId(layout, s.type) }, s);
      if (TYPES[s.type].max && layout.items.filter(o => o.type === s.type).length >= TYPES[s.type].max) continue;
      if (canPlace(layout, it).ok) layout.items.push(it);
    }
    return layout;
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
      floor2: layout.floor2 || 'carpet', wall2: layout.wall2 || 'wood', floor3: layout.floor3 || 'walnut', wall3: layout.wall3 || 'paper',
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
  function setLounge(v) { state.lounge = !!v; return state.lounge; }

  // ---------- v2.7: пресети стилю в 1 клік ----------
  // Пресет змінює підлогу й стіни всіх кімнат і тематичний набір декору. Столи (з прив'язками агентів), кухня,
  // диван, вікна, годинники, шафи / стійки лівої кімнати й поштова скринька лишаються. Кожен предмет пресету
  // має кілька запасних місць і ставиться лише через canPlace (прохідність, двері) та лише якщо відкритий рівнем.
  const PRESET_KEEP = new Set(['desk', 'desk_dual', 'desk_neon', 'counter', 'fridge', 'couch', 'sofa_corner', 'table', 'window', 'window_pano',
    'clock', 'clock_cuckoo', 'mailbox', 'rack', 'cabinet', 'archive_shelf', 'bookshelf', 'credenza', 'coffee', 'coffee_bar', 'espresso']);
  const PRESETS = {
    stardew: { name: 'Затишна ферма Stardew', icon: '🌾', floor: 'parquet', wall: 'wood', floor2: 'carpet', wall2: 'wood', floor3: 'walnut', wall3: 'wood',
      items: [['rug_lounge', [[370, 172]]], ['guitar', [[354, 196]]], ['ficus', [[296, 84], [296, 150]]], ['monstera', [[296, 160], [8, 200]]],
        ['plant', [[8, 198], [332, 198]], { v: 1 }], ['fireplace', [[520, 56], [392, 56]]], ['cat_bed', [[328, 188], [440, 190]]],
        ['cat_bowl', [[300, 198], [448, 200]]], ['hamster', [[440, 96], [328, 96]]], ['lamp_vintage', [[360, 88], [460, 150]]],
        ['rug_cat', [[-120, 168], [500, 150]]], ['hanging_plant', [[84, 8], [-24, 8]]], ['wall_landscape', [[-132, 10], [-90, 10]]],
        ['string_lights', [[-100, 40], [-168, 40], [500, 40]]], ['pouf', [[520, 120]]], ['vinyl', [[300, 92], [460, 140]]]] },
    loft: { name: 'Нічний лофт розробника', icon: '🌃', floor: 'loft', wall: 'brick', floor2: 'loft', wall2: 'indigo', floor3: 'loft', wall3: 'brick',
      items: [['retro_pc', [[300, 88], [300, 152]]], ['vinyl', [[300, 160], [440, 96]]], ['beanbag', [[330, 184], [440, 150]]],
        ['pizza_boxes', [[296, 196], [360, 200]]], ['arcade', [[452, 162]]], ['minifridge', [[440, 96], [330, 96]]],
        ['lamp_vintage', [[360, 88], [8, 200]]], ['neon_code', [[-130, 12], [-80, 12]]], ['poster_night', [[84, 8]]],
        ['string_lights', [[-170, 40], [-100, 40]]], ['trophy_shelf', [[520, 64], [-24, 160]]], ['printer3d', [[-32, 168], [8, 196]]],
        ['rug_round', [[-136, 168], [500, 150]]], ['chair_gamer', [[332, 120]]]] },
    classic: { name: 'Класичний IT-офіс', icon: '🏢', floor: 'laminate', wall: 'paper', floor2: 'stone', wall2: 'paper', floor3: 'stone', wall3: 'paper',
      items: [['plant', [[292, 92]], { v: 0 }], ['plant', [[292, 160], [8, 198]], { v: 2 }], ['cooler', [[456, 120]]], ['coffee', [[300, 196], [440, 190]]],
        ['taskboard', [[82, 8]]], ['printer3d', [[330, 92], [-32, 168]]], ['laptop_stand', [[330, 160]]], ['succulents', [[352, 200]]],
        ['rug_runner', [[18, 118]]], ['lamp', [[360, 92]]], ['painting', [[-130, 12]], { v: 0 }], ['clock', [[-60, 14]]],
        ['arcade', [[452, 162]]], ['guitar', [[354, 196]]]] },
  };
  /** Чиста функція: пресет → { layout, added, skipped, styles } (вихідне планування не змінюється). */
  function applyPreset(key, layout, level) {
    const P = PRESETS[key];
    if (!P) return { error: 'невідомий пресет' };
    level = level || 1;
    const next = { v: FORMAT, floor: layout.floor, wall: layout.wall, floor2: layout.floor2 || 'carpet', wall2: layout.wall2 || 'wood',
      floor3: layout.floor3 || 'walnut', wall3: layout.wall3 || 'paper',
      items: layout.items.filter(it => PRESET_KEEP.has(it.type)).map(it => Object.assign({}, it)) };
    let styles = 0;
    for (const k of ['floor', 'wall', 'floor2', 'wall2', 'floor3', 'wall3']) {
      const v = P[k], lv = (k.startsWith('floor') ? FLOOR_LVL : WALL_LVL)[v] || 1;
      if (v && lv <= level) { next[k] = v; styles++; }
    }
    let added = 0, skipped = 0;
    for (const [type, spots, extra] of P.items) {
      if (!unlocked(type, level)) { skipped++; continue; }
      let ok = false;
      for (const [x, y] of spots) {
        const it = Object.assign({ id: nextId(next, type), type, x, y, rot: TYPES[type].rots[0] }, extra || {});
        if (TYPES[type].variants && it.v == null) it.v = 0;
        if (TYPES[type].max && next.items.filter(o => o.type === type).length >= TYPES[type].max) break;
        if (canPlace(next, it).ok) { next.items.push(it); ok = true; break; }
      }
      if (ok) added++; else skipped++;
    }
    return { layout: next, added, skipped, styles, name: P.name };
  }

  const API = {
    T, W, H, GRID_W, GX0, GW, GH, FORMAT, STORAGE_KEY, ROOM, WALL, WALL_RESERVED, DOOR, EXIT, TREES, KITCHEN_X, DOOR_X0, DOOR_X1,
    LOUNGE, LOUNGE_WALL, LOUNGE_DOOR, LOUNGE_BLD, LOUNGE_LEVEL, MAX_DESKS, WING, WING_WALL, WING_DOOR, OUTDOOR,
    PRESETS, PRESET_KEEP, applyPreset, wingStarter, wingDoorOpen, migrateV1, cellX, cellToX, cellIndex, cellCenter,
    FLOORS, WALLS, FLOOR_LVL, WALL_LVL, TYPES, CATEGORIES, CATALOG_ORDER, REQUIRED_SPOTS,
    defaultLayout, loungeStarter, itemRect, footRects, overlaps, cellsOf, blocksPath, isDesk, seatOf, itemSpots, pointOf, variantW,
    buildStructure, buildGrid, reachMap, reachablePoint, usableSpots, catSpots, loungeDoorOpen,
    validate, canPlace, snap, normalize, parse, serialize, load, store, clear, nextId,
    typeLevel, unlocked, setLounge, loungeOpen: () => state.lounge,
  };
  root.AIOfficeLayout = API;
  if (typeof module === 'object' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
