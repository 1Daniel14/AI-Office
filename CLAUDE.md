# AI Office — правила проєкту (v3.0)

Локальний піксель-арт симулятор офісу, де роботи-персонажі відображають реальну активність ШІ
(Claude, Gemini, GPT…). Мова інтерфейсу, коментарів і документації — **українська**.
Візуальний стиль — оригінальний затишний піксель-арт (натхнення: Stardew Valley), без чужих ассетів.

## Архітектура

- `activity.py` — модель активності (сесії, стани, точні/приблизні джерела, живучість). Без HTTP і рендерингу,
  час інжектується → легко тестувати.
- `stats.py` — історія активності в SQLite (`stats.db`) і агрегати для `GET /api/stats` (сьогодні / 7 днів /
  весь час). Отримує переходи від `ActivityModel.observer`; живі завдання — у пам'яті, незакриті після аварії —
  закриваються за останньою подією. Лише метадані часу й кількості.
- `tracker.py` — HTTP-сервер (лише 127.0.0.1), резервні джерела (файли `~/.claude`, Enter/клік у вікнах),
  токен API, запуск вікна Edge/Chrome `--app`. `--headless` = фоновий трекер без вікна.
- `game.js` + `index.html` — рендер офісу й панель. Читає `GET /api/status`, а вікно «Статистика» — `GET /api/stats` (поки відкрите); база XP прогресії — `GET /api/stats` раз на хвилину.
  Ігровий стан робота (`atDesk`, `tasks`, `mode()`) відокремлений від реального стану ШІ (`robot.ai`).
  v2.3: персонажі — `lookFor()` (фірмові образи CLAUDE/GEMINI/GPT, кастомні — з хешу імені), `animOf()` (стан → анімація),
  кліки (`hitTest`/`pokeRobot`/`petCat`, «няв» — Web Audio). Реакції на клік лише візуальні (`r.react`), не чіпають `tasks`/`path`.
  v2.4: репліки — `parseDialogues()`/`linesFor()`/`chatFor()` з `dialogues.json` (вбудований фолбек `BUILTIN_DIALOGUES`);
  події — `startEvent()`/`triggerRandomEvent()`/`updateEvents()` (`officeEv`, `weatherNow()`, `blackoutK()`), лише для
  вільних персонажів, без впливу на `r.ai`/трекінг.
  v2.5: панель — 3 вкладки (`setTab()`, лише CSS-класи `active`/`on`; id/`data-*` не змінювати), один бейдж стану
  (`agentBadge()`); меблі — з планування (`layout`, `syncLayout()`/`applyLayout()`, малювання — `ART` + `drawItem()`
  з трансформацією «рідного» спрайта); освітлення — ключові кадри `AMB_KEYS`, `stepAmbient()`, `pixelGlow()`;
  редактор — `edit`, `editStartPlace()`/`editRotate()`/`editDelete()`/`importLayoutText()`.
  v2.6: камера — `cam`, `updateCamera()`/`panCamera()`/`camShow()` (VX0/OFFX змінюються щокадру; статичний шар `staticCv`
  покриває весь світ [SX0, SX1]); нерухомі меблі — `ART.still` → `drawCached()` (`spriteCache`, скидається в `buildStatic()`);
  взаємодія — пози `play`/`warm`/`read`/`tap`, місця з `pick`/`emote`, кіт — `CAT_SPOTS`/`planCatItems()`;
  прогресія — `Prog`, `gainXP()`/`handleLevelEvent()`/`checkLoungeUnlock()`/`syncProgress()`; сценка «Звільнити» з
  Воєнкоматом — фази `drive→park→unload→inside→escape|talk→brawl→after→meek→home`, `raidRng` (50/50), `settings.voenkomat`.
  v2.7: ліва кімната в плануванні (сітка з `LAY.GX0`; координати клітинок — лише через `LAY.cellX()` / `cellToX()` /
  `cellCenter()`), нові меблі (`ART` + функції `draw…`), `hamster` / `updateHamster()`, `mail` / `deliverMail()` /
  `openMail()`, Kanban — `todo` / `todoAdd()` / `todoToggle()` / `normalizeTodo()` (`ai-office-todo`), клік по меблях —
  `itemAt()` / `useItem()`, `editClearSelection()`, `applyStylePreset()`, камера — `camFollow()` / `camKeys`,
  `mvp` / `updateMVP()`, втома — `updateFatigue()`, `snapshotOffice()`, `resetSession()` (`POST /api/reset`).
  v3.0: режим шпалер — `WP_URL` (`?wallpaper=1`, не зберігається) / `settings.wallpaper` (перемикач `#wpToggle`) /
  `wpEngine.active` (`window.wallpaperPropertyListener`: `applyUserProperties` / `applyGeneralProperties` / `setPaused`),
  `wallpaperOn()` / `applyWallpaper()` / `setWallpaperMode()`; FPS — `perf`, `frameInterval()` (30 FPS у шпалерах і без
  фокусу; у звичайному активному вікні — без обмеження); трекер — `API_BASE` (`let`), `pollDelay()`, `discoverApi()`
  (8765–8775); шпалери з `?wallpaper=1` не надсилають heartbeat; `#pairReset` → `POST /api/pair/reset`.
  Панель у шпалерах: `#wpGear` (⚙️, видно лише з `body.wallpaper`, коли панель схована) і властивість `show_panel`;
  відкрита панель у шпалерах — `PANEL_FPS` (60), інакше 30. H і подвійний клік у Wallpaper Engine не працюють (Windows).
  v3.1: `applyLayout()` — транзакція з відкатом (`applyLayoutRaw` + `diagStage()`/`diagError()`, `ai-office-diag`); малювання ліній — `pxLine()` (`line()` — лише репліки).
- `project.json` (v3.0) — опис шпалер Wallpaper Engine (тип `web`, `index.html?wallpaper=1`, властивості сезон / погода /
  час доби / Воєнкомат / звук / `show_panel`). До EXE не потрапляє.
- `editor.js` (v2.5–2.7) — модель планування без DOM (`AIOfficeLayout`): каталог `TYPES` (49 предметів, `CATEGORIES`, `lvl`), `defaultLayout()` (= офіс v2.4),
  `buildGrid()`/`reachMap()`/`validate()`/`canPlace()` — кожна зміна меблів мусить лишати досяжними крісла, каву,
  диван, двері, вихід і (v2.6) прохід до лаунжу; збереження в `localStorage` (`ai-office-layout`). Завантажується перед `game.js`.
  v2.6: сітка — 800 px (`GRID_W`); лаунж — `setLounge()`/`loungeOpen()` (`LOUNGE`, `LOUNGE_DOOR`), `footRects()` (L-слід), `catSpots()`.
- `progression.js` (v2.6) — прогресія без DOM (`AIOfficeProgression`): `LEVELS` (10), `xpFromStats()`, `levelFor()`,
  `createProgress()` (XP лише зростає; `localStorage` `ai-office-progress`). Рівень 2 відкриває лаунж. Завантажується перед `game.js`.
- `sound.js` — звуковий рушій (Web Audio, процедурний синтез, без аудіофайлів): `AIOfficeSound.createSound()` →
  `Sound.play()`/`tick()`; налаштування в `localStorage` (`ai-office-sound`). Завантажується перед `game.js`.
- `dialogues.json` — репліки персонажів для користувача (`GET /dialogues.json`: спершу файл поруч із `.exe`/`tracker.py`).
- Автопідхоплення (v2.4): `ActivityModel.resumable` — завдання, перервані перезапуском трекера (з `sessions.json` або
  незакритих рядків `stats.db`); `tool_start`/`tool_end`/`thinking`/`waiting` від живого процесу відновлює явне завдання.
  Без такого сигналу `tool_start` без `task_start` — неявне фонове завдання (не змінювати).
- `integrations/` — hooks Claude Code / Gemini CLI, браузерне розширення MV3 (див. `integrations/README.md`),
  майстер `integrations/setup.js` (меню — `setup_integrations.bat`).
- Клієнти v3.1: `antigravity-hooks` → GEMINI ("Antigravity"), `codex-hooks` → GPT ("Codex") — джерело окремо від ключа агента (`SOURCE_AGENT`);
  таймер лише від явного початку завдання; `EXPLICIT_SOURCES` мають watchdog 600 с; статистика — `by_source`, загальний час = об'єднання інтервалів. Hook-и завжди код 0.
- Watchdog (v2.7): зайнята сесія без реальних ознак роботи понад `WATCHDOG_SILENCE` (90 с) закривається за останньою
  ознакою (`_watchdog()`, сесія `stalled` — наступна подія відкриває нове завдання). Не додавати винятків на кшталт
  «живий PID = працює вічно». Ручне скидання — `ActivityModel.reset_agent()` / `POST /api/reset` (лише self / local).
- Стан у `%LOCALAPPDATA%/AI-Office/`: `api_token`, `server.json` (фактичний порт), `sessions.json`, `integrations.json`, `stats.db`.
- Збірка EXE: `build_exe.bat` / `AI-Office.spec` (PyInstaller). Нові файли, потрібні EXE, додавати туди.
- Релізний пакет (v3.0): `build_release.bat` [`rebuild`] → `release\AI-Office-v3.0\` + `.zip` (у `.gitignore`).
  Скрипти й інструкція для друзів — джерела в `packaging\` (`.bat` — CRLF без BOM, `.txt` — CRLF з BOM).
  Нові файли релізу — і в список копіювання, і в перевірку архіву в `build_release.bat`.

## Правила

- Отримання активності відокремлене від рендерингу: трекер має працювати без відкритого вікна
  (майбутній Wallpaper Engine).
- Точні джерела (hooks, розширення) завжди мають пріоритет над приблизними. Не «лікувати» проблеми трекінгу
  простим збільшенням таймерів. Гібрид (v2.3): hooks/API-сесії (навіть вільні) придушують резервні джерела;
  браузерна вкладка — лише поки генерує (`active > 0`); імпульси вікна до/під час генерації вкладки «поглинаються».
- Не зчитувати й не зберігати приватні дані: тексти промптів/відповідей, вміст інструментів, cookies, токени сайтів.
  Лише технічні метадані (тип події, id сесії, назва інструмента).
- Сервер — тільки `127.0.0.1`; endpoint-и, що змінюють стан, захищені (токен / перевірка Origin і Host).
- Пейринг (v3.0): `/api/pair` дає токен лише розширенню з Origin суворого формату + заголовком
  `X-AI-Office-Extension: ai-office-tracker@local` + прив'язкою «довіра з першого разу» на рушій (`pair_check()`,
  `IntegrationMonitor.pin_extension()`, `integrations.json` → `browser.origins`); скидання — `/api/pair/reset` (self / local).
  Не послаблювати.
- Зберігати сумісність API: `/api/status` (поле `working`), `/api/health`, `/api/activity`, `/api/heartbeat`, `/api/bye`, `/api/stats`, `/api/reset` (v2.7), `/api/pair/reset` (v3.0).
- Не змінювати без окремого запиту: зовнішність персонажів (з v2.3 — у стилі Stardew Valley), планування офісу, меблі, кота, діалоги, анімації,
  погоду, події (v2.4), звуки, стандартне планування (`defaultLayout()`), сценку «Звільнити» (ТЦК, з v2.6 — з Воєнкоматом), рівні й пороги XP. Нові звуки — лише процедурні (Web Audio), без аудіофайлів. Без платних API нейромереж. Не погіршувати продуктивність.
- Не переписувати `game.js` / `tracker.py` повністю без технічної необхідності — точкові зміни.
- Глобальні конфіги користувача (`~/.claude/settings.json`, `~/.gemini/settings.json`) змінювати лише через
  інсталятори з попереднім переглядом і резервною копією.
- Не заявляти, що інтеграція працює в реальному середовищі, якщо це не перевірено. DOM-ознаки сайтів —
  завжди «Приблизний» (estimated), доки не перевірені.
- Транскрипт Claude Code читається лише для структурної ознаки переривання (Esc); текст не зберігається.
- Тести, що запускають процеси/браузер, мають завершувати лише власні процеси (за унікальною тимчасовою
  папкою), ніколи не `taskkill /IM msedge.exe` тощо.
- Кожну зміну версії фіксувати в `CHANGELOG.md`; версія — у `tracker.py`, `game.js`, `index.html`,
  `integrations/browser-extension/manifest.json`.

## Тести

```bat
run_tests.bat        :: Python + JS
run_tests.bat e2e    :: + розширення у справжньому Edge/Chrome (локальна заглушка сайтів)
```
або вручну:
```bat
uv run --no-project --python 3.12 --with-requirements requirements.txt python -m unittest discover -s tests -v
node --test tests/js/
```
Python-тести: `tests/test_activity.py` (логіка, фіктивний годинник), `tests/test_api.py` (справжній HTTP-сервер),
`tests/test_stats.py` (історія/агрегати/відновлення, фіктивний годинник), `tests/test_stats_api.py` (`/api/stats`),
`tests/test_hybrid_23.py` (гібрид розширення + вікна, правила заголовків), `tests/test_recovery_24.py` (автопідхоплення,
`/dialogues.json`). JS: `tests/js/v23.test.js` — стрімінг-детектор, зовнішність, анімації, кліки по коту/персонажах;
`tests/js/v24.test.js` — репліки, події, звук; `tests/js/v25.test.js` — вкладки, планування, маршрути, освітлення;
`tests/js/v26.test.js` — каталог, «Перемістити», лаунж, взаємодія з меблями й кота, прогресія, Воєнкомат (обидві гілки), камера, кеш;
`tests/js/v27.test.js` — ліва кімната, скасування вибору, пресети, 15 меблів, хом'як, пошта, Kanban, вініл, камера, корона, втома;
`tests/test_watchdog_27.py` — watchdog, перезапуск із простоюючим процесом, автопідхоплення після паузи, `/api/reset`.
`tests/test_pair_30.py` — посилений пейринг і скидання прив'язки; `tests/js/v30.test.js` — режим шпалер, FPS, пауза,
властивості Wallpaper Engine, очікування / пошук трекера, без heartbeat, файли релізу, версія 3.0.
`game_harness.js` завантажує `sound.js` + `editor.js` + `progression.js` + `game.js` (`loadGame({ location, fetch })`).
JS-тести: `tests/js/` — hooks, інсталятор, розширення, поведінка роботів (game.js у Node VM із заглушками canvas).

## Запуск

- `start.bat` — трекер + вікно симулятора; `start.bat --headless` — лише фоновий трекер (для Wallpaper Engine).
- `build_exe.bat` → `dist/AI-Office.exe`.
- `setup_integrations.bat` — підключення Claude Code / Gemini CLI / розширення.
