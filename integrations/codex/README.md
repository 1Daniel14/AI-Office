# Codex → GPT (AI Office v3.1)

Hook-и Codex (<https://developers.openai.com/codex/hooks>) передають AI Office лише технічні метадані: тип події,
id сесії, id ходу (`turn_id`), назву інструмента й `tool_use_id`, модель (поле `model`, яке надсилає сам Codex).
Текст запитів і відповідей, `tool_input`, `tool_response`, вміст файлів і секрети **не читаються й не надсилаються**.

| Подія Codex | Подія AI Office |
|---|---|
| `SessionStart` / `SessionEnd` | `session_start` / `session_end` (таймер **не** запускається) |
| `UserPromptSubmit` | `task_start` (єдиний початок завдання, `task_id = turn_id`) |
| `PreToolUse` / `PostToolUse` | `tool_start` / `tool_end` |
| `PermissionRequest` | `waiting` |
| `Stop` | `task_end` |
| `Interrupt` | `task_cancel` (Esc / переривання ходу) |
| `SubagentStart` / `SubagentStop` | `subagent_start` / `subagent_end` |

Агент — `GPT`, джерело — `codex-hooks` (підпис «Codex»). Hook завжди завершується з кодом 0 і друкує `{}`; якщо AI Office
вимкнено, Codex працює як зазвичай (запит до трекера ≤ 1,5 с, для `Interrupt`/`SessionEnd` — 0,7 с).

## Увімкнення
1. Запустіть трекер (`start.bat` або `start.bat --headless`) — хоча б раз, щоб з'явився `api_token`.
2. Перегляд змін (нічого не записує): `node integrations/codex/install.js`
3. Запис (з резервною копією `hooks.json.bak-ai-office-…`): `node integrations/codex/install.js --apply`
   (файл — `%USERPROFILE%\.codex\hooks.json` або `$CODEX_HOME\hooks.json`; чужі hook-и не змінюються).
   Те саме робить майстер: `setup_integrations.bat` → `node integrations/setup.js install codex`.
4. Перезапустіть Codex і виконайте **`/hooks`** — перегляньте й **довіртесь** hook AI Office (без довіри Codex його пропускає).
5. Видалення: `node integrations/codex/install.js --uninstall --apply`.

## Обмеження (чесно)
- Hook-и не повідомляють, який саме клієнт їх запустив (CLI, застосунок, розширення VS Code): у деталях видно «Codex · codex».
- Підтримка hook-ів у конкретному клієнті/версії в документації не уточнена — перевіряйте через `/hooks` і панель
  «Інтеграції» (стани «Не підключено» → «Очікує першої події» → «Підключено»). Немає подій — немає даних, час не вигадується.
- Закриття завдання без `Stop`/`Interrupt` (аварія клієнта) відстежується за процесом (якщо знайдено власника) або
  watchdog-ом: для Codex/Antigravity — 10 хв без подій (для Claude/Gemini CLI — 90 с).
