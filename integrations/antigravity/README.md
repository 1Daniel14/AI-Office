# Antigravity → Gemini (AI Office v3.1)

Hook-и Antigravity (<https://antigravity.google/docs/hooks/>): IDE, App і CLI. До AI Office йдуть лише технічні метадані:
тип події, `conversationId`, назва й id інструмента, `modelName` (її надсилає сам Antigravity), клієнт (за назвою каталогу
даних у `transcriptPath` — сам файл не читається). `lastUserInput`, `toolCall.args` і вміст файлів **не читаються**.

| Подія Antigravity | Подія AI Office |
|---|---|
| `SessionStart` | `session_start` (таймер **не** запускається) |
| `PreInvocation` (`invocationNum` 0) | `task_start`; далі — `thinking` (ознака життя) |
| `PostToolUse` | `tool_start` + `tool_end` (рахується інструмент) |
| `Stop` | `task_end`; `USER_CANCELED` → `task_cancel`; `ERROR` → `error`; `fullyIdle=false` → лише ознака життя |

Агент — `GEMINI`, джерело — `antigravity-hooks` (підпис «Antigravity»; клієнт: `antigravity-ide` / `-app` / `-cli`).
`PreToolUse` **не** підключається: він вимагає рішення щодо дозволу інструмента, а AI Office дозволів не приймає.
Hook завжди завершується з кодом 0 (`Stop` повертає `{"decision":"allow"}`), тож клієнт працює й за вимкненого AI Office.

## Увімкнення
1. Запустіть трекер хоча б раз (з'явиться `api_token`).
2. Перегляд: `node integrations/antigravity/install.js`
3. Запис (з резервною копією): `node integrations/antigravity/install.js --apply` → `%USERPROFILE%\.gemini\config\hooks.json`
   (для одного проєкту: `--workspace <папка>` → `<папка>\.agents\hooks.json`).
4. Перезапустіть Antigravity; у CLI перевірка — `/hooks`, в IDE — «Customizations → Hooks».
5. Видалення: `node integrations/antigravity/install.js --uninstall --apply`.

## Обмеження (чесно)
- У документації немає події «початок запиту користувача»: початок завдання — перший `PreInvocation`. Окремої події
  скасування немає — скасування приходить у `Stop` з `USER_CANCELED`.
- Формат кодів виходу й поведінка при помилках hook-а в документації не описані; hook завжди друкує валідний JSON.
- Версія Antigravity для hook-ів у документації не вказана — перевіряйте панель «Інтеграції» (без подій — «Не підключено»).
