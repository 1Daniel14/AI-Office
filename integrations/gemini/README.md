# Інтеграція Gemini CLI → AI Office (v2.1.1)

Точний трекінг Gemini CLI через [hooks](https://geminicli.com/docs/hooks/reference/).

> ⚠ Не перевірено в реальному Gemini CLI (на машині розробки його не встановлено).
> Відображення подій зроблене за офіційною документацією й покрите тестами
> на зразках JSON. Див. «Ручне тестування» нижче.

## Що потрібно

- Gemini CLI з підтримкою hooks, Node.js 18+ у `PATH`.
- Запущений хоча б раз AI Office (створює `%LOCALAPPDATA%\AI-Office\api_token`).
- Hooks мають бути ввімкнені: `hooksConfig.enabled` (типово `true`).

## Встановлення

Рекомендовано: **`setup_integrations.bat`** → пункт **3** (перевірка, перегляд змін, підтвердження, резервна копія).
Відключення — пункт **6**. Вручну:

```bat
cd integrations\gemini
node install.js            :: ПОКАЗУЄ зміни в %USERPROFILE%\.gemini\settings.json
node install.js --apply    :: записує (з резервною копією)
```
Інший файл: `--settings <шлях>`; видалення: `--uninstall [--apply]`; блок для ручного копіювання: `--print`.
Після встановлення перезапустіть Gemini CLI; перевірка — `/hooks panel`.

## Події

| Hook Gemini CLI | Подія AI Office |
|-----------------|-----------------|
| `SessionStart`  | `session_start` |
| `BeforeAgent`   | `task_start` (промпт не надсилається) |
| `BeforeTool` / `AfterTool` | `tool_start` / `tool_end` (лише назва інструмента) |
| `Notification` (`ToolPermission`) | `waiting` |
| `AfterAgent`    | `task_end` |
| `SessionEnd`    | `session_end` |

Gemini CLI вимагає, щоб stdout hook-а був лише JSON, тому скрипт друкує `{}` (жодних рішень)
і завершується з кодом 0. Hooks Gemini синхронні; запит до трекера обмежено 1.5 с, тайм-аут hook-а — 5 с.

## Надійність

- Активність визначається **лише** за подіями, а не за наявністю процесу `gemini`.
- Аварійне завершення: трекер шукає процес Gemini CLI (`node … gemini …`) серед предків hook-процесу
  і стежить за його PID.
- Документація не описує, чи спрацьовує `AfterAgent` при перериванні; тоді діє той самий
  запобіжник, що й для Claude (PID процесу / 20 хв без подій).

## Gemini у браузері

Для gemini.google.com використовуйте браузерне розширення (`integrations/browser-extension/`).
Без нього працює лише резервний режим «Enter/клік у вікні Gemini» — у панелі він позначений як **Приблизний**.

## Ручне тестування

1. Запустіть AI Office, встановіть hooks, перезапустіть `gemini`.
2. Дайте завдання з виконанням команди (напр. «запусти `ping -n 30 127.0.0.1`»).
3. Персонаж GEMINI має сісти за стіл; у панелі — «ШІ: Інструменти», «джерело: Gemini CLI hooks · Точний», таймер іде.
4. Після відповіді — «Відпочиває». Закрийте термінал посеред завдання — за ~2 с сесія зникне.
5. Якщо щось не так: `set AI_OFFICE_HOOK_DEBUG=1` і журнал `%LOCALAPPDATA%\AI-Office\hooks-debug.log`.
