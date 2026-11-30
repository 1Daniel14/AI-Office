# Інтеграції AI Office v2.1

| Джерело | Папка | Точність | Перевірено |
|---------|-------|----------|------------|
| Claude Code hooks | `claude/` | **Точний** | так, у реальному Claude Code 2.1 (тимчасовий `--settings`) |
| Gemini CLI hooks | `gemini/` | **Точний** | лише тести на зразках JSON (Gemini CLI не встановлено) |
| Розширення браузера (ChatGPT / Gemini / Claude) | `browser-extension/` | **Точний** (за ознаками UI) | логіка — тести; селектори — потрібна ручна перевірка |
| Файли `~/.claude` | вбудовано в `tracker.py` | Приблизний (резерв) | — |
| Enter/клік у вікні ChatGPT/Gemini | вбудовано в `tracker.py` | Приблизний (резерв) | — |
| `POST /api/activity` | старий API | Приблизний | тести |

Приблизні джерела автоматично ігноруються, поки в агента є жива точна сесія.

## API подій

`POST http://127.0.0.1:8765/api/event` із заголовком `X-AI-Office-Token: <вміст %LOCALAPPDATA%\AI-Office\api_token>`:

```json
{ "event": "task_start", "agent": "CLAUDE", "session_id": "abc-123",
  "source": "event-api", "event_id": "uniq-1", "ts": 1764500000000,
  "tool": "Bash", "tool_id": "t1", "detail": "коротка мітка", "pid": 1234, "busy": true }
```

- `event`: `session_start`, `task_start`, `task_end`, `task_cancel`, `tool_start`, `tool_end`,
  `waiting`, `thinking`, `heartbeat`, `session_end`, `error`.
- `source`: `claude-hooks`, `gemini-hooks`, `browser`, `event-api`.
- Обов'язкові: `event`, `agent`, `session_id`. `event_id` — для відкидання повторів;
  `ts` (с або мс) — для відкидання запізнілих подій; `pid` — для перевірки живучості;
  `busy` у `heartbeat` — авторитетний поточний стан клієнта.

Захист: сервер слухає лише `127.0.0.1`, перевіряє `Host`, відхиляє запити з чужих сайтів
(`Origin` / `Sec-Fetch-Site`), а `/api/event` приймає лише з токеном.
