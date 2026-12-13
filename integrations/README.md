# Інтеграції AI Office v2.1.1

Найпростіше підключення — **`setup_integrations.bat`** у корені проєкту (меню українською).

| Джерело | Папка | Позначка | Перевірено |
|---------|-------|----------|------------|
| Claude Code hooks | `claude/` | **Точний** | так, у реальному Claude Code 2.1.332 (постійна сесія `stream-json`, тимчасовий `--settings`): довгий інструмент, Stop без закриття, Esc під час генерації та інструмента, дозвіл, 2 сесії, аварія |
| Gemini CLI hooks | `gemini/` | **Точний** | лише тести на зразках JSON (Gemini CLI не встановлено) |
| Розширення браузера (ChatGPT / Gemini / Claude) | `browser-extension/` | **Приблизний** | механіка — у справжньому Edge 158 на локальній заглушці; селектори справжніх сайтів — потрібна ручна перевірка |
| Файли `~/.claude` | вбудовано в `tracker.py` | Приблизний (резерв) | — |
| Enter/клік у вікні ChatGPT/Gemini | вбудовано в `tracker.py` | Приблизний (резерв) | — |
| `POST /api/activity` | старий API | Приблизний | тести |

Імпульсні резервні джерела (файли, вікна, `/api/activity`) автоматично ігноруються, поки в агента
є жива сесія (hooks або вкладка з розширенням).

## Діагностика

- Панель AI Office → розділ **«Інтеграції»** (Не підключено / Налаштовано, очікування першої події /
  Підключено / Немає зв'язку / Помилка + час останньої події). «Налаштовано» означає, що hooks знайдено
  в `settings.json`; «Підключено» — що події справді надходять.
- `GET /api/status` → поле `integrations`.
- `node integrations/setup.js status` — те саме, що пункт 1 майстра.

## Файли стану (`%LOCALAPPDATA%\AI-Office\`)

| Файл | Призначення |
|------|-------------|
| `api_token` | токен для `/api/event` (hooks читають його самі; розширення отримує через `/api/pair`) |
| `server.json` | фактичний порт запущеного трекера (якщо 8765 був зайнятий) |
| `sessions.json` | живі hook-сесії для відновлення після падіння трекера (без тексту розмов) |
| `integrations.json` | час останньої події кожної інтеграції, факт пейрингу й прив'язані розширення (v3.0, `browser.origins`) |

## API подій

`POST http://127.0.0.1:8765/api/event` із заголовком `X-AI-Office-Token: <вміст api_token>`:

```json
{ "event": "task_start", "agent": "CLAUDE", "session_id": "abc-123",
  "source": "event-api", "event_id": "uniq-1", "ts": 1764500000000,
  "tool": "Bash", "tool_id": "t1", "detail": "коротка мітка", "pid": 1234, "busy": true }
```

- `event`: `session_start`, `task_start`, `task_end`, `task_cancel`, `tool_start`, `tool_end`,
  `waiting`, `thinking`, `heartbeat`, `session_end`, `error`, `subagent_start`, `subagent_end`, `idle`.
- `source`: `claude-hooks`, `gemini-hooks`, `event-api` (точні), `browser` (приблизне).
- Обов'язкові: `event`, `agent`, `session_id`. `event_id` — для відкидання повторів;
  `ts` (с або мс) — для відкидання запізнілих подій; `pid` — для перевірки живучості;
  `busy` у `heartbeat` — авторитетний поточний стан клієнта; `background` у `task_end` — кількість фонових задач.

Захист: сервер слухає лише `127.0.0.1`, перевіряє `Host`, відхиляє запити з чужих сайтів
(`Origin` / `Sec-Fetch-Site`), `/api/event` приймає лише з токеном; стороннім клієнтам (розширення,
`file://`) статус віддається без заголовків вікон, шляхів файлів і списку сесій; завислі з'єднання
закриваються через 15 с.

## v3.1: Codex → GPT і Antigravity → Gemini
Окремі інструкції: [`codex/README.md`](codex/README.md), [`antigravity/README.md`](antigravity/README.md).
Джерело (клієнт) зберігається окремо від агента: `codex-hooks` → GPT («Codex»), `antigravity-hooks` → GEMINI («Antigravity»).
