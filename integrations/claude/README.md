# Інтеграція Claude Code → AI Office (v2.1)

Точний трекінг Claude Code через офіційні [hooks](https://code.claude.com/docs/en/hooks).
Персонаж CLAUDE сидить за комп'ютером **увесь час, поки виконується запит**, а не
10 секунд після останньої зміни файлу.

## Що потрібно

- Node.js 18+ у `PATH` (`node --version`).
- Запущений AI Office (`start.bat` або `AI-Office.exe`) — хоча б один раз,
  щоб створився токен `%LOCALAPPDATA%\AI-Office\api_token`.

## Встановлення

```bat
cd integrations\claude
node install.js            :: 1) ПОКАЗУЄ, що буде додано в %USERPROFILE%\.claude\settings.json
node install.js --apply    :: 2) записує (спершу робить резервну копію settings.json)
```

- Наявні налаштування та ваші власні hooks не змінюються; повторний запуск нічого не дублює.
- Лише для одного проєкту: `node install.js --settings D:\project\.claude\settings.local.json --apply`.
- Вручну: `node install.js --print` виводить блок `"hooks"` для копіювання.
- Видалення: `node install.js --uninstall` (перегляд) → `node install.js --uninstall --apply`.

Після встановлення **перезапустіть сесії Claude Code** (hooks читаються на старті).
Перевірити: у Claude Code команда `/hooks` показує записи з `ai_office_hook.js`.

## Які події використовуються

| Hook Claude Code      | Подія AI Office | Примітка |
|-----------------------|-----------------|----------|
| `SessionStart`        | `session_start` | реєструє сесію |
| `UserPromptSubmit`    | `task_start`    | текст промпту **не** надсилається |
| `PreToolUse`          | `tool_start`    | лише назва інструмента та `tool_use_id` |
| `PostToolUse`         | `tool_end`      | |
| `PostToolUseFailure`  | `tool_end` / `task_cancel` | `is_interrupt: true` → перервано (Esc) |
| `PermissionRequest`, `Notification(permission_prompt)` | `waiting` | чекає дозволу |
| `Notification(idle_prompt)` | `task_end` | Claude чекає на вас (страховка після Esc) |
| `Stop`                | `task_end`      | |
| `StopFailure`         | `error`         | лише код (`rate_limit`, `server_error`…) |
| `SessionEnd`          | `session_end`   | синхронний hook (async може не встигнути) |

Усі hooks, крім `SessionEnd`, запускаються з `"async": true` — вони не сповільнюють Claude Code.
Скрипт нічого не пише у stdout і завжди повертає код 0; якщо AI Office не запущено, подія тихо губиться.

## Надійність

- **Кілька сесій**: кожна сесія Claude Code має свій `session_id`; агент працює, доки працює хоча б одна.
- **Аварійне завершення**: трекер знаходить процес `claude.exe` серед предків hook-процесу й
  стежить за його PID. Помер процес → сесія закривається, персонаж показує «Помилка» ~20 с і йде відпочивати.
- **Переривання (Esc)**: Claude Code не викликає `Stop` при перериванні. Його ловлять
  `PostToolUseFailure(is_interrupt)` (якщо перервано інструмент), `idle_prompt` (~60 с бездіяльності)
  або наступний запит. Інакше активне завдання без жодних подій і без змін транскрипту
  вважається завершеним через 20 хв (`TASK_STALE` у `activity.py`).
- Резервне відстеження файлів `~/.claude` залишилося, але **ігнорується**, поки є жива hook-сесія
  (і ще 2 хв після неї).

## Діагностика

```bat
set AI_OFFICE_HOOK_DEBUG=1
```
— скрипт пише короткий журнал у `%LOCALAPPDATA%\AI-Office\hooks-debug.log`.
Інші змінні: `AI_OFFICE_URL` (типово `http://127.0.0.1:8765`), `AI_OFFICE_TOKEN`, `AI_OFFICE_DATA_DIR`.
