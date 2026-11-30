# Історія змін AI Office

## 2.1 — Activity Tracking Update (2026-11-30)

### Проблема
Персонаж залишав робоче місце, хоча ШІ ще виконував завдання: CLAUDE визначався за зміною
файлів у `~/.claude` (10 с), GPT/GEMINI — за Enter/кліком (20 с).

### Нове
- **Подієвий трекінг сесій** (`activity.py`): стани `IDLE`, `WORKING`, `THINKING`, `TOOL_USE`, `WAITING`,
  `ERROR`, `OFFLINE`; час початку і тривалість завдання, час останньої події, джерело, кількість активних
  сесій, рівень достовірності `exact` / `estimated`, коротка інформація про активність.
- Підтримка кількох одночасних сесій одного ШІ: завершення однієї не переводить агента в IDLE.
- Перевірка живучості сесій: PID процесу-власника (Claude Code / Gemini CLI), heartbeat (браузер),
  давність подій і транскрипту. Після аварії персонаж не працює вічно.
- **Claude Code hooks** (`integrations/claude/`): SessionStart, UserPromptSubmit, Pre/PostToolUse,
  PostToolUseFailure (переривання), PermissionRequest, Notification, Stop, StopFailure, SessionEnd.
  Інсталятор із попереднім переглядом, резервною копією та видаленням.
- **Gemini CLI hooks** (`integrations/gemini/`): SessionStart, BeforeAgent, Before/AfterTool, Notification,
  AfterAgent, SessionEnd.
- **Браузерне розширення MV3** (`integrations/browser-extension/`) для ChatGPT, Gemini, Claude:
  адаптери сайтів, MutationObserver, дебаунс, сесія на вкладку, heartbeat, відновлення після обриву.
- **`POST /api/event`** — події `task_start`, `task_end`, `task_cancel`, `tool_start`, `tool_end`, `heartbeat`,
  `session_end`, `error` (+ `session_start`, `waiting`, `thinking`); валідація, відкидання повторів
  (`event_id`) і запізнілих подій (`ts`), потокобезпечність.
- **Безпека API**: токен `%LOCALAPPDATA%\AI-Office\api_token` для `/api/event`; перевірка `Host`
  (DNS rebinding); чужі сайти (`Origin` / `Sec-Fetch-Site`) не можуть змінювати стан чи читати статус;
  CORS лише для самого симулятора та розширень; `POST /api/pair` видає токен розширенню.
- **Панель**: для кожного агента — фактичний стан ШІ, таймер завдання `HH:MM:SS`, кількість сесій,
  джерело, позначка «Точний» / «Приблизний», стан зв'язку.
- `tracker.py --headless` — фоновий трекер без вікна; `--no-fallback`, `--data-dir`.
- Автотести: `tests/` (Python unittest + Node `node:test`), `run_tests.bat`.
- `CLAUDE.md` — правила проєкту.

### Змінено
- Файли `~/.claude` та Enter/клік у вікнах — тепер лише **резервні приблизні** джерела; вони ігноруються,
  поки є жива точна сесія (і ще 2 хв після неї).
- `game.js`: короткий обрив зв'язку з трекером (< 10 с) не змінює поведінку персонажів; тривалий —
  персонажі відпочивають, панель показує «Немає зв'язку». Ігровий стан робота відокремлено від стану ШІ (`robot.ai`).
- `/api/status` зберігає старі поля (`working`, `state`, `seconds_left`…) і додає нові.
- `/api/activity` без токена приймається лише від локальних програм / симулятора / розширення.
- `build_exe.bat`, `AI-Office.spec`: модуль `activity`.

### Без змін
Зовнішність роботів, планування офісу, меблі, кіт, діалоги, анімації, погода, сценка «Звільнити».

## 2.0
Попередня версія: піксельний офіс, три агенти + власні, трекінг за файлами `~/.claude` та Enter/кліком,
сезони, погода, час доби, кіт, сценка «Звільнити», EXE-збірка.
