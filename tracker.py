#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI OFFICE — локальний трекер активності ШІ-агентів + сервер для симулятора.

Що робить (v2.1, див. activity.py):
  * ТОЧНІ джерела (exact) — явні події життєвого циклу через POST /api/event:
      - Claude Code hooks   (integrations/claude/)
      - Gemini CLI hooks    (integrations/gemini/)
      - браузерне розширення ChatGPT / Gemini / Claude (integrations/browser-extension/)
    Агент працює, доки хоч одна його сесія має активне завдання; живучість
    сесії перевіряється за PID процесу-власника / heartbeat / давністю подій.
  * ПРИБЛИЗНІ джерела (estimated, резерв) — вмикаються лише коли точних немає:
      - CLAUDE: найсвіжіший mtime файлів у ~/.claude/ (10 с);
      - GEMINI / GPT / CLAUDE: Enter/клік у вікні/PWA Gemini, AI Studio, ChatGPT, Claude (20 с);
        вимикається лише поки браузерна вкладка агента ПРЯМО ЗАРАЗ генерує (v2.3);
      - POST/GET /api/activity (старий API).
  * HTTP (лише 127.0.0.1):
      GET  /api/status            — стан усіх агентів (JSON, поле working збережено)
      GET  /api/health            — перевірка живучості
      GET  /api/stats             — статистика агентів: сьогодні / 7 днів / весь час (v2.2, stats.py)
      POST /api/event             — подія сесії (потрібен токен, див. api_token)
      POST /api/activity          — {"agent": "GEMINI", "hold": 20, "detail": "..."}
      GET  /api/activity?agent=X  — те саме для простих клієнтів
      POST /api/pair              — видає токен розширенню браузера (v3.0: лише нашому — див. pair_check)
      POST /api/pair/reset        — v3.0: скинути прив'язані розширення (лише сам симулятор / локальні програми)
      POST /api/heartbeat, /api/bye — життєвий цикл вікна симулятора
      POST /api/reset             — v2.7: «Скинути завислу сесію» агента (лише сам симулятор / локальні програми)
      GET  /                      — сам симулятор (index.html, game.js, sound.js, editor.js, progression.js)
      GET  /dialogues.json        — v2.4: репліки персонажів (спершу файл поруч із .exe / tracker.py)
  * Захист: перевірка Host (DNS rebinding), запити з чужих сайтів (Origin /
    Sec-Fetch-Site) не можуть змінювати стан; /api/event — лише з токеном.
  * Відкриває симулятор у чистому вікні Edge/Chrome (--app) і завершується,
    коли вікно закрито (heartbeat /api/heartbeat кожні 3 с).

Приватність: слухач клавіатури реагує лише на Enter і нічого не записує;
усе працює тільки на 127.0.0.1.

Запуск:  python tracker.py  [--port 8765] [--window auto|app|browser|none]
         --window none (або --headless) — лише фоновий трекер без вікна.
"""
from __future__ import annotations

import argparse
import ctypes
import hmac
import json
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

__version__ = "3.1"
IS_WIN = sys.platform == "win32"

try:
    import psutil
except ImportError:
    psutil = None
try:
    import pygetwindow as gw
except Exception:  # на не-Windows pygetwindow може кидати NotImplementedError
    gw = None
try:
    from pynput import keyboard as kb, mouse as ms
except Exception:
    kb = ms = None

import activity as act
import stats as st

FROZEN = getattr(sys, "frozen", False)
# Ресурси (index.html, game.js): усередині .exe — у тимчасовій папці PyInstaller (sys._MEIPASS)
ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
# Папка, де лежить сам застосунок (.exe або tracker.py) — сюди пишемо ai_office.log
APP_DIR = Path(sys.executable).resolve().parent if FROZEN else Path(__file__).resolve().parent
# Постійні дані (профіль вікна Edge/Chrome, налаштування симулятора в localStorage)
DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "AI-Office"
DIALOGUES = "dialogues.json"
MAX_DIALOGUES = 512 * 1024   # байт: більший файл не віддаємо (симулятор візьме вбудовані репліки)


def dialogues_path() -> Path | None:
    """v2.4: файл реплік, який користувач може редагувати: поруч із .exe / tracker.py, інакше — вбудований."""
    for base in (APP_DIR, ROOT):
        f = base / DIALOGUES
        if f.is_file():
            return f
    return None


def ensure_user_dialogues() -> None:
    """У .exe вбудований dialogues.json лежить у тимчасовій папці — копіюємо зразок поруч із .exe (один раз)."""
    if not FROZEN:
        return
    dst, src = APP_DIR / DIALOGUES, ROOT / DIALOGUES
    try:
        if not dst.exists() and src.is_file():
            dst.write_bytes(src.read_bytes())
    except OSError:
        pass    # папка лише для читання — користуємося вбудованим файлом


def setup_log() -> Path | None:
    """У --noconsole збірці stdout/stderr = None: перенаправляємо все в ai_office.log."""
    if sys.stdout is not None and sys.stderr is not None:
        return None
    for folder in (APP_DIR, DATA_DIR):
        try:
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / "ai_office.log"
            if path.exists() and path.stat().st_size > 1_000_000:
                path.replace(path.with_suffix(".log.old"))
            f = open(path, "a", encoding="utf-8", errors="replace", buffering=1)
            sys.stdout = sys.stderr = f
            return path
        except OSError:
            continue
    return None


LOG_PATH = setup_log()
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    except Exception:
        pass
DEFAULT_PORT = 8765
# Таймери нижче стосуються лише РЕЗЕРВНИХ (приблизних) джерел; точні сесії живуть,
# доки не прийде task_end/session_end або не помре процес-власник (див. activity.py).
CLAUDE_HOLD = 10.0      # с: активність файлів ~/.claude (резерв)
APP_HOLD = 20.0         # с: мінімальний WORKING після Enter/кліку (резерв)
LIVENESS_POLL = 2.0     # с: перевірка життєздатності сесій
MAX_BODY = 8192
PORT_FALLBACK = 10      # якщо 8765 зайнятий чужою програмою — пробуємо 8766…8775
APP_ID = "AI Office"
TRANSCRIPT_TAIL = 32 * 1024   # байт з кінця транскрипту для пошуку ознаки переривання
HOOK_MARKER = "ai_office_hook.js"
SETTINGS_SCAN = 15.0    # с: як часто перевіряти, чи встановлені hooks у settings.json
CLAUDE_POLL = 2.0       # с: період сканування ~/.claude
FOCUS_POLL = 0.5        # с: період опитування активного вікна
SKIP_DIRS = {"plugins", "node_modules", ".git", "statsig", "local", "cache", "__pycache__"}
MAX_SCAN_FILES = 60000
STATIC_EXT = {".html", ".js", ".css", ".png", ".ico", ".svg", ".json", ".woff", ".woff2"}

normalize_name = act.normalize_name

# Процеси-власники hook-скриптів: щоб після аварії Claude/Gemini персонаж не працював вічно
OWNER_RULES = {
    "claude-hooks": (re.compile(r"^claude(\.exe)?$", re.I), re.compile(r"claude", re.I)),
    "gemini-hooks": (re.compile(r"^gemini(\.exe)?$", re.I), re.compile(r"gemini", re.I)),
    # v3.1: Antigravity (IDE / App / CLI) і Codex (CLI / застосунок / розширення VS Code); якщо власника не знайдено —
    # сесія без PID (живучість невідома: завдання закриває Stop / Interrupt або watchdog для явних клієнтів)
    "antigravity-hooks": (re.compile(r"^(antigravity|agy)(\.exe)?$", re.I), re.compile(r"antigravity|agy", re.I)),
    "codex-hooks": (re.compile(r"^codex(\.exe)?$", re.I), re.compile(r"codex", re.I)),
}
NODE_NAMES = {"node", "node.exe", "bun", "bun.exe"}

# Правила розпізнавання вікон: (агент, regex заголовка, імена процесів)
# v2.3: десктопні клієнти й PWA (Edge/Chrome «Встановити як застосунок»), заголовки — без регістру.
# «Claude Code» у заголовку термінала — це CLI (його відстежують hooks/файли), не десктопний Claude.
WINDOW_RULES = [
    ("GPT", re.compile(r"chat\s?gpt", re.I), {"chatgpt.exe"}),
    ("GEMINI", re.compile(r"\bgemini\b|\bai\s+studio\b", re.I), {"gemini.exe", "googleaistudio.exe"}),
    ("CLAUDE", re.compile(r"\bclaude\b(?!\s*code)", re.I), {"claude.exe"}),
]
# Процеси, у яких «claude.exe» — це Claude Code CLI в консолі, а не десктопний застосунок
CONSOLE_PROCS = {"windowsterminal.exe", "conhost.exe", "openconsole.exe", "cmd.exe", "powershell.exe",
                 "pwsh.exe", "wezterm-gui.exe", "alacritty.exe", "mintty.exe"}
SELF_TITLE = re.compile(r"AI OFFICE", re.I)
# Редактори, де «gemini.py» у заголовку — це не робота агента
EDITOR_PROCS = {"code.exe", "cursor.exe", "windsurf.exe", "devenv.exe", "notepad++.exe", "sublime_text.exe",
                "pycharm64.exe", "idea64.exe", "webstorm64.exe", "notepad.exe", "explorer.exe"}


def now_str() -> str:
    return time.strftime("%H:%M:%S")


# ---------------------------------------------------------------- Win32 ------
if IS_WIN:
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.WindowFromPoint.argtypes = [wintypes.POINT]
    user32.WindowFromPoint.restype = wintypes.HWND
    user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetAncestor.restype = wintypes.HWND
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    GA_ROOT = 2

    def set_dpi_aware() -> None:
        # Щоб координати pynput і WindowFromPoint були в одних (фізичних) пікселях
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            try:
                user32.SetProcessDPIAware()
            except Exception:
                pass
else:
    def set_dpi_aware() -> None:
        pass


_proc_cache: dict[int, tuple[str, float]] = {}


def process_name(pid: int) -> str:
    if not pid or psutil is None:
        return ""
    hit = _proc_cache.get(pid)
    if hit and time.time() - hit[1] < 30:
        return hit[0]
    try:
        name = psutil.Process(pid).name()
    except Exception:
        name = ""
    _proc_cache[pid] = (name, time.time())
    if len(_proc_cache) > 500:
        _proc_cache.clear()
    return name


def hwnd_info(hwnd) -> dict | None:
    """Заголовок, процес і прямокутник вікна верхнього рівня."""
    if not IS_WIN or not hwnd:
        return None
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    rect = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    return {"hwnd": int(hwnd), "title": buf.value, "process": process_name(pid.value),
            "rect": (rect.left, rect.top, rect.right, rect.bottom)}


def foreground_info() -> dict | None:
    """Активне вікно: через pygetwindow, з запасним шляхом через Win32 API."""
    hwnd = None
    if gw is not None:
        try:
            w = gw.getActiveWindow()
            hwnd = getattr(w, "_hWnd", None) if w is not None else None
        except Exception:
            hwnd = None
    if hwnd is None and IS_WIN:
        hwnd = user32.GetForegroundWindow()
    return hwnd_info(hwnd)


def window_at(x: int, y: int) -> dict | None:
    if not IS_WIN:
        return None
    h = user32.WindowFromPoint(wintypes.POINT(x, y))
    if not h:
        return None
    return hwnd_info(user32.GetAncestor(h, GA_ROOT) or h)


def classify(info: dict | None) -> str | None:
    if not info:
        return None
    title, proc = info.get("title") or "", (info.get("process") or "").lower()
    if SELF_TITLE.search(title):
        return None
    for name, _rx, procs in WINDOW_RULES:
        if proc in procs:
            return name
    if proc in EDITOR_PROCS:
        return None
    for name, rx, _procs in WINDOW_RULES:
        if name == "CLAUDE" and proc in CONSOLE_PROCS:
            continue        # Claude Code CLI у терміналі — для нього є hooks і ~/.claude
        if rx.search(title):
            return name
    return None


def inside(rect, x: int, y: int) -> bool:
    return bool(rect) and rect[0] <= x < rect[2] and rect[1] <= y < rect[3]


def newest_mtime(root: Path) -> tuple[float, str]:
    """Найсвіжіший mtime серед файлів у root (рекурсивно, з обмеженнями)."""
    best, best_path, count = 0.0, "", 0
    stack = [(str(root), 0)]
    while stack and count < MAX_SCAN_FILES:
        path, depth = stack.pop()
        try:
            with os.scandir(path) as it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            if depth < 6 and e.name not in SKIP_DIRS:
                                stack.append((e.path, depth + 1))
                        elif e.is_file(follow_symlinks=False):
                            count += 1
                            m = e.stat(follow_symlinks=False).st_mtime
                            if m > best:
                                best, best_path = m, e.path
                    except OSError:
                        continue
        except OSError:
            continue
    rel = ""
    if best_path:
        try:
            rel = str(Path(best_path).relative_to(root)).replace("\\", "/")
        except ValueError:
            rel = best_path
    return best, rel


# ---------------------------------------------------------------- стан -------
def pid_alive(pid: int, ctime: float | None) -> bool | None:
    """True — процес живий (і це той самий процес), False — помер, None — невідомо."""
    if psutil is None:
        return None
    try:
        p = psutil.Process(pid)
        if ctime is not None and abs(p.create_time() - ctime) > 1.0:
            return False          # PID перевикористано іншим процесом
        return p.is_running() and p.status() != psutil.STATUS_ZOMBIE
    except psutil.NoSuchProcess:
        return False
    except Exception:
        return None


def file_mtime(path: str) -> float | None:
    try:
        return os.stat(path).st_mtime
    except OSError:
        return None


def transcript_probe(path: str) -> bool:
    """Чи закінчується транскрипт Claude Code маркером переривання (Esc).
    Читає лише хвіст файлу в пам'ять і повертає True/False — нічого не зберігає й не передає."""
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - TRANSCRIPT_TAIL))
            tail = f.read().decode("utf-8", errors="ignore")
    except OSError:
        return False
    return act.transcript_interrupted(tail)


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json_atomic(path: Path, obj) -> bool:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
        return True
    except OSError:
        return False


def hooks_installed(settings_path: Path) -> dict:
    """Скільки подій у settings.json мають hook AI Office (лише читання)."""
    data = read_json(settings_path, None)
    if not isinstance(data, dict):
        return {"file": settings_path.is_file(), "events": 0}
    hooks = data.get("hooks") if isinstance(data.get("hooks"), dict) else {}
    n = 0
    for groups in hooks.values():
        if isinstance(groups, list) and any(
                isinstance(g, dict) and isinstance(g.get("hooks"), list)
                and any(isinstance(h, dict) and HOOK_MARKER in str(h.get("command", "")) for h in g["hooks"])
                for g in groups):
            n += 1
    return {"file": True, "events": n}


def hooks_installed_agy(path: Path) -> dict:
    """v3.1: hooks.json Antigravity: {ім'я: {Подія: [обробники] | [{matcher, hooks: [...]}]}} — скільки подій мають AI Office."""
    data = read_json(path, None)
    if not isinstance(data, dict):
        return {"file": path.is_file(), "events": 0}
    n = 0
    for entry in data.values():
        if not isinstance(entry, dict):
            continue
        for groups in entry.values():
            if not isinstance(groups, list):
                continue
            hs = []
            for g in groups:
                if isinstance(g, dict):
                    hs += g["hooks"] if isinstance(g.get("hooks"), list) else [g]
            if any(isinstance(h, dict) and HOOK_MARKER in str(h.get("command", "")) for h in hs):
                n += 1
    return {"file": True, "events": n}


def codex_hooks_path() -> Path:
    return Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex")) / "hooks.json"


INTEGRATIONS = {
    # ключ: (джерело подій, людська назва, підказка як підключити)
    "claude": ("claude-hooks", "Claude Code", "setup_integrations.bat → 2, потім перезапустіть Claude Code"),
    "gemini": ("gemini-hooks", "Gemini CLI", "setup_integrations.bat → 3, потім перезапустіть Gemini CLI"),
    "antigravity": ("antigravity-hooks", "Antigravity (→ Gemini)",
                    "node integrations/antigravity/install.js --apply (Antigravity IDE / App / CLI), потім перезапустіть клієнт"),
    "codex": ("codex-hooks", "Codex (→ GPT)",
              "node integrations/codex/install.js --apply, потім у Codex виконайте /hooks і довіртесь hook AI Office"),
    "browser": ("browser", "Розширення браузера", "setup_integrations.bat → 4 (завантажити розширення)"),
}


class IntegrationMonitor:
    """Відрізняє «встановлено» (є налаштування / пейринг) від «реально надходять події»."""

    def __init__(self, data_dir: Path, settings_files: dict[str, Path]):
        self.path = data_dir / "integrations.json"
        self.settings_files = settings_files
        self.state = read_json(self.path, {})
        if not isinstance(self.state, dict):
            self.state = {}
        self.configured: dict[str, dict] = {}
        self.scanned = 0.0
        self.dirty = False
        self.lock = threading.Lock()

    def mark(self, key: str, field: str, value) -> None:
        with self.lock:
            entry = self.state.setdefault(key, {})
            if entry.get(field) != value:
                entry[field] = value
                self.dirty = True

    def pin_extension(self, origin: str | None, marker: str | None) -> tuple[bool, str]:
        """v3.0: перевірка й прив'язка розширення для /api/pair (див. pair_check)."""
        with self.lock:
            entry = self.state.setdefault("browser", {})
            pinned = entry.get("origins")
            if not isinstance(pinned, list):
                pinned = []
            ok, why, pin = pair_check(origin, marker, pinned)
            if ok and pin:
                entry["origins"] = pinned + [origin]
                self.dirty = True
        if pin:
            self.save()
        return ok, why

    def unpin_extensions(self) -> None:
        """v3.0: забути прив'язані розширення (перевстановлення / інший браузер)."""
        with self.lock:
            entry = self.state.setdefault("browser", {})
            entry.pop("origins", None)
            entry.pop("paired_at", None)
            self.dirty = True
        self.save()

    def scan(self, force: bool = False) -> None:
        now = time.time()
        if not force and now - self.scanned < SETTINGS_SCAN:
            return
        self.scanned = now
        res = {k: (hooks_installed_agy(p) if k == "antigravity" else hooks_installed(p))
               for k, p in self.settings_files.items()}
        with self.lock:
            self.configured = res

    def save(self) -> None:
        with self.lock:
            if not self.dirty:
                return
            data = json.loads(json.dumps(self.state))
            self.dirty = False
        write_json_atomic(self.path, data)

    def report(self, stats: dict) -> dict:
        """stats — ActivityModel.source_report(). Повертає стан кожної інтеграції для панелі."""
        self.scan()
        out = {}
        with self.lock:
            for key, (src, label, hint) in INTEGRATIONS.items():
                st = stats.get(src, {})
                now = st.get("now") or time.time()
                saved = self.state.get(key, {})
                last_ok = max(st.get("last_ok") or 0.0, saved.get("last_event") or 0.0)
                if st.get("last_ok"):
                    self.state.setdefault(key, {})
                    if (saved.get("last_event") or 0) + 30 < st["last_ok"]:
                        self.state[key]["last_event"] = st["last_ok"]
                        self.dirty = True
                conf = self.configured.get(key)
                configured = bool(conf and conf.get("events")) if key != "browser" else bool(saved.get("paired_at"))
                if st.get("error_at") and st["error_at"] > (st.get("last_ok") or 0.0):
                    state, note = "error", st.get("error") or "помилка"
                elif st.get("live"):
                    state, note = "connected", f"активних сесій: {st['live']}"
                elif st.get("lost_at") and st["lost_at"] >= (st.get("last_ok") or 0.0):
                    state, note = "no_link", st.get("lost_reason") or "зв'язок втрачено"
                elif last_ok:
                    state, note = "connected", "події надходили" if configured or key == "browser" else                         "події надходять, але hooks не знайдено в settings.json"
                elif configured:
                    state, note = "configured", "очікування першої події"
                else:
                    state, note = "not_connected", "не підключено — немає даних"
                out[key] = {"state": state, "label": label, "note": note, "hint": hint,
                            "configured": configured, "last_event": last_ok or None,
                            "last_event_ago": round(now - last_ok, 1) if last_ok else None,
                            "live": st.get("live", 0),
                            "hook_events": conf.get("events") if conf else None}
        return out


def resolve_owner(source: str, hook_pid) -> tuple[int, float] | None:
    """Знаходить серед предків hook-процесу сам Claude Code / Gemini CLI."""
    rule = OWNER_RULES.get(source)
    if rule is None or psutil is None or not isinstance(hook_pid, int) or hook_pid <= 0:
        return None
    name_rx, cmd_rx = rule
    try:
        chain = psutil.Process(hook_pid).parents()
    except Exception:
        return None
    for p in chain[:8]:
        try:
            name = p.name()
            if name_rx.match(name):
                return p.pid, p.create_time()
            if name.lower() in NODE_NAMES and any(cmd_rx.search(c) for c in p.cmdline()[1:3]):
                return p.pid, p.create_time()
        except Exception:
            continue
    return None


class TokenStore:
    """Секрет для endpoint-ів, що змінюють стан. Зберігається у %LOCALAPPDATA%/AI-Office/api_token."""

    def __init__(self, folder: Path):
        self.path = folder / "api_token"
        self.value = ""
        try:
            if self.path.is_file():
                self.value = self.path.read_text(encoding="utf-8").strip()
        except OSError:
            pass
        if len(self.value) < 16:
            self.value = secrets.token_urlsafe(24)
            try:
                folder.mkdir(parents=True, exist_ok=True)
                self.path.write_text(self.value, encoding="utf-8")
            except OSError as exc:
                print(f"[{now_str()}] Не вдалося зберегти токен ({exc}) — він діятиме до перезапуску.")

    def check(self, candidate) -> bool:
        return isinstance(candidate, str) and bool(candidate) and hmac.compare_digest(candidate, self.value)


class Tracker:
    def __init__(self, claude_dir: Path, verbose: bool = True, token_dir: Path | None = None,
                 fallback: bool = True, data_dir: Path | None = None, settings_files: dict | None = None):
        self.claude_dir = claude_dir
        self.verbose = verbose
        self.fallback = fallback      # резервні (приблизні) джерела: файли ~/.claude, вікна
        self.data_dir = data_dir or token_dir or DATA_DIR
        self.lock = threading.Lock()  # захищає active; моделлю керує її власний lock
        self.model = act.ActivityModel(pid_alive=pid_alive, file_mtime=file_mtime, transcript_probe=transcript_probe)
        self.sessions_path = self.data_dir / "sessions.json"
        # v2.2: історія активності (SQLite). Без неї трекер працює як раніше.
        self.stats: st.StatsStore | None = None
        self.stats_error = ""
        try:
            self.stats = st.StatsStore(self.data_dir / "stats.db")
            self.model.observer = self.stats
        except Exception as exc:
            self.stats_error = str(exc)[:200]
            print(f"[{now_str()}] Статистика недоступна ({exc}) — трекінг працює без історії.")
        restored = self.model.restore(read_json(self.sessions_path, []))
        if restored and verbose:
            print(f"[{now_str()}] Відновлено живих сесій після перезапуску: {restored}")
        if self.stats is not None:
            # v2.4: незакриті завдання точних джерел, чия сесія ще може продовжитись (процес живий, просто
            # трекер перезапустився) — чекаємо першої події завдання (tool_start …) і продовжуємо той самий рядок
            keep = [o["key"] for o in self.stats.orphan_info()
                    if o["source"] in act.SESSION_SOURCES and o["source"] != "browser"
                    and self.model.mark_resumable(o["key"], o["agent"], o["start"], o["last"])]
            keep += [k for k in self.model.resumable if k not in keep]
            # решта незакритих завдань попереднього запуску — закриваються за часом останньої події
            closed = self.stats.close_orphans(keep)
            if closed and verbose:
                print(f"[{now_str()}] Статистика: закрито незавершених записів попереднього запуску: {closed}")
        if settings_files is None:
            settings_files = {"claude": claude_dir / "settings.json",
                              "gemini": Path.home() / ".gemini" / "settings.json",
                              "antigravity": Path.home() / ".gemini" / "config" / "hooks.json",
                              "codex": codex_hooks_path()}
        self.integrations = IntegrationMonitor(self.data_dir, settings_files)
        self.model.set_available("CLAUDE", "files", CLAUDE_HOLD, fallback and claude_dir.is_dir())
        for n in ("GEMINI", "GPT", "CLAUDE"):
            self.model.set_available(n, "window", APP_HOLD, fallback and IS_WIN and kb is not None)
        self.token = TokenStore(token_dir or self.data_dir)
        self.active: dict = {"title": "", "process": "", "agent": None}
        self.events: queue.Queue = queue.Queue(maxsize=256)
        self.stop = threading.Event()
        self.started = time.time()
        self.last_beat = 0.0   # останній heartbeat від вікна симулятора
        self.bye_at = 0.0      # коли вікно повідомило про закриття
        self.features = {
            "claude_files": claude_dir.is_dir(),
            "window_tracking": IS_WIN,
            "pygetwindow": gw is not None,
            "psutil": psutil is not None,
            "input_hooks": kb is not None and ms is not None and IS_WIN,
        }

    # --- API ---
    def touch(self, name, ts: float | None = None, detail: str = "", hold=None, source: str = "api") -> str | None:
        """Приблизна активність (старий /api/activity, вікна, файли)."""
        try:
            hold = float(hold) if hold is not None else None
            if hold is not None:
                hold = min(max(hold, 1.0), 600.0)
        except (TypeError, ValueError):
            hold = None
        return self.model.touch_estimated(name, source, ts, detail, hold, default_hold=APP_HOLD)

    def event(self, data: dict) -> dict:
        """Точна подія життєвого циклу (POST /api/event). Кидає act.EventError."""
        if not isinstance(data, dict):
            raise act.EventError("очікується JSON-об'єкт")
        data = dict(data)
        source = data.get("source")
        hook_pid = data.pop("hook_pid", None)
        if data.get("pid") is None and source in OWNER_RULES and hook_pid is not None:
            owner = resolve_owner(source, hook_pid)   # поза lock: psutil може бути повільним
            if owner:
                data["pid"], data["pid_ctime"] = owner
        try:
            return self.model.apply_event(data)
        except act.EventError as exc:
            self.model.note_source_error(source, f"некоректна подія: {exc}")
            raise

    def reset_agent(self, name) -> dict:
        """v2.7: «Скинути завислу сесію»: закрити зайняті сесії агента за останньою реальною подією."""
        res = self.model.reset_agent(name)
        if self.verbose:
            print(f"[{now_str()}] {res['agent']}: ручне скидання сесії (закрито: {res['closed']})")
        self.save_state(force=True)
        return res

    def save_state(self, force: bool = False) -> None:
        """Зберігає живі hook-сесії (для відновлення після падіння трекера), стан інтеграцій
        і контрольну точку живих завдань статистики."""
        if self.model.dirty:
            write_json_atomic(self.sessions_path, self.model.dump())
        self.integrations.save()
        if self.stats is not None:
            try:
                self.stats.flush(force)
            except Exception as exc:
                if self.verbose:
                    print(f"[{now_str()}] помилка збереження статистики: {exc}")

    def stats_report(self) -> dict:
        """GET /api/stats: агрегати за сьогодні / 7 днів / весь час (живі завдання — до поточної секунди)."""
        if self.stats is None:
            return {"ok": False, "error": "статистика недоступна: " + (self.stats_error or "немає бази")}
        self.model.snapshot()          # перевірка живучості + серії приблизних джерел
        with self.model.lock:
            names = list(self.model.agents)
        out = self.stats.summary(extra_agents=names)
        out.update({"version": __version__, "app": APP_ID})
        return out

    def status(self, private: bool = True) -> dict:
        now = time.time()
        agents = self.model.snapshot()
        if not private:
            # стороннім клієнтам (розширення, file://) — без заголовків вікон і шляхів файлів
            for a in agents.values():
                if a.get("source") in ("window", "files", "api") or a.get("confidence") == act.ESTIMATED:
                    a["detail"] = ""
        with self.lock:
            active = dict(self.active) if private else {"agent": self.active.get("agent")}
        out = {"version": __version__, "app": APP_ID, "agents": agents, "active_window": active,
               "features": self.features, "integrations": self.integrations.report(self.model.source_report()),
               "server_time": now, "uptime": round(now - self.started, 1)}
        if private:
            out["sessions"] = self.model.session_list()
        return out

    # --- потоки ---
    def start(self) -> None:
        set_dpi_aware()
        threading.Thread(target=self._liveness_loop, name="liveness", daemon=True).start()
        if self.fallback:
            threading.Thread(target=self._claude_loop, name="claude-watch", daemon=True).start()
        if IS_WIN and self.fallback:
            threading.Thread(target=self._focus_loop, name="focus-watch", daemon=True).start()
            threading.Thread(target=self._event_loop, name="input-events", daemon=True).start()
            if kb is not None and ms is not None:
                kb.Listener(on_press=self._on_press, daemon=True).start()
                ms.Listener(on_click=self._on_click, daemon=True).start()
        threading.Thread(target=self._log_loop, name="log", daemon=True).start()

    def _liveness_loop(self) -> None:
        while not self.stop.wait(LIVENESS_POLL):
            try:
                self.model.check_liveness()
                self.save_state()
            except Exception as exc:
                if self.verbose:
                    print(f"[{now_str()}] помилка перевірки сесій: {exc}")

    def _claude_loop(self) -> None:
        """Резервний приблизний метод: зміни файлів у ~/.claude (ігнорується, коли працюють hooks)."""
        last_seen = 0.0
        while not self.stop.is_set():
            if self.claude_dir.is_dir():
                if not self.features["claude_files"]:
                    self.features["claude_files"] = True
                    self.model.set_available("CLAUDE", "files", CLAUDE_HOLD, True)
                ts, rel = newest_mtime(self.claude_dir)
                if ts and ts > last_seen:
                    last_seen = ts
                    self.touch("CLAUDE", ts, rel, source="files")
            self.stop.wait(CLAUDE_POLL)

    def _focus_loop(self) -> None:
        while not self.stop.is_set():
            try:
                info = foreground_info() or {}
                agent = classify(info)
                with self.lock:
                    self.active = {"title": info.get("title", ""), "process": info.get("process", ""), "agent": agent}
            except Exception:
                pass
            self.stop.wait(FOCUS_POLL)

    # Колбеки pynput мають бути миттєвими (інакше Windows знімає хук) —
    # тож лише кладемо подію в чергу, а аналіз робить окремий потік.
    def _on_press(self, key) -> None:
        try:
            if key == kb.Key.enter:
                self.events.put_nowait((time.time(), "enter", None))
        except Exception:
            pass

    def _on_click(self, x, y, button, pressed) -> None:
        if pressed:
            try:
                self.events.put_nowait((time.time(), "click", (int(x), int(y))))
            except Exception:
                pass

    def _event_loop(self) -> None:
        while not self.stop.is_set():
            try:
                ts, kind, pt = self.events.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                if kind == "enter":
                    info = foreground_info()
                else:
                    x, y = pt
                    info = foreground_info()
                    if not (info and inside(info.get("rect"), x, y)):
                        # клік по неактивному вікну робить його активним — беремо вікно під курсором
                        info = window_at(x, y)
                agent = classify(info)
                if agent:
                    title = (info.get("title") or "")[:40]
                    self.touch(agent, ts, detail=f"{'Enter' if kind == 'enter' else 'клік'} · {title}", source="window")
            except Exception as exc:
                if self.verbose:
                    print(f"[{now_str()}] помилка обробки події: {exc}")

    def _log_loop(self) -> None:
        while not self.stop.is_set():
            self.model.snapshot()          # фіксує переходи станів навіть без відкритого вікна
            lines = self.model.drain_log()
            if self.verbose:
                for line in lines:
                    print(f"[{now_str()}] {line}")
            self.stop.wait(1.0)


# ---------------------------------------------------------------- HTTP -------
ALLOW_ANY_HOST = False   # True вимикає перевірку Host (захист від DNS rebinding) — не рекомендовано

# v3.0: пейринг лише нашого розширення. Origin розширення ставить сам браузер (підробити його інше розширення
# не може), тож: 1) суворий формат Origin (Chrome/Edge — 32 літери a–p, Firefox — UUID інсталяції);
# 2) заголовок-маркер X-AI-Office-Extension = gecko id з manifest.json; 3) прив'язка «довіра з першого разу»:
# перше розширення кожного браузерного рушія запам'ятовується в integrations.json, інші — 403, доки
# користувач не скине прив'язку (кнопка в симуляторі / POST /api/pair/reset) або не введе токен вручну.
EXTENSION_ID = "ai-office-tracker@local"
EXTENSION_HEADER = "X-AI-Office-Extension"
EXT_ORIGIN_RE = re.compile(
    r"^(chrome-extension)://[a-p]{32}$|^(moz-extension)://[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def pair_check(origin: str | None, marker: str | None, pinned: list) -> tuple[bool, str, bool]:
    """Чи можна видати токен розширенню з цим Origin. Повертає (дозволено, причина, треба_прив'язати)."""
    m = EXT_ORIGIN_RE.match(origin or "")
    if not m:
        return False, "невідомий формат Origin розширення", False
    if (marker or "").strip() != EXTENSION_ID:
        return False, "це не розширення AI Office", False
    if origin in pinned:
        return True, "", False
    scheme = m.group(1) or m.group(2)
    if any(str(o).startswith(scheme + "://") for o in pinned):
        return False, ("до AI Office уже прив'язане інше розширення цього браузера — скиньте прив'язку в "
                       "симуляторі (⚙️ Світ і Звук → Інтеграції) або введіть токен вручну"), False
    return True, "", True


def make_handler(tracker: Tracker, port: int = DEFAULT_PORT):
    own_hosts = {f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"}
    own_origins = {f"http://{h}" for h in own_hosts}
    ext_prefixes = ("chrome-extension://", "moz-extension://", "safari-web-extension://")

    class Handler(SimpleHTTPRequestHandler):
        server_version = f"AIOffice/{__version__}"
        timeout = 15          # с: завислі з'єднання не тримають потоки вічно

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(ROOT), **kwargs)

        def log_message(self, fmt, *args):  # тихо
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        # --- хто питає ---
        def _origin_kind(self) -> str:
            """self | extension | null | local (без Origin: curl, hook-скрипти) | foreign (чужий сайт)."""
            origin = self.headers.get("Origin")
            if origin:
                if origin in own_origins:
                    return "self"
                if origin.startswith(ext_prefixes):
                    return "extension"
                if origin == "null":
                    return "null"
                return "foreign"
            if (self.headers.get("Sec-Fetch-Site") or "").lower() in ("cross-site", "same-site"):
                return "foreign"
            return "local"

        def _host_ok(self) -> bool:
            # захист від DNS rebinding: приймаємо лише власне ім'я хоста
            host = (self.headers.get("Host") or "").lower()
            return host in own_hosts or (ALLOW_ANY_HOST and bool(host))

        def _token_ok(self, data: dict | None = None) -> bool:
            cand = self.headers.get("X-AI-Office-Token")
            auth = self.headers.get("Authorization") or ""
            if not cand and auth.lower().startswith("bearer "):
                cand = auth[7:].strip()
            if not cand and isinstance(data, dict):
                cand = data.get("token")
            return tracker.token.check(cand)

        def _cors(self):
            origin = self.headers.get("Origin")
            if origin and self._origin_kind() in ("self", "extension", "null"):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers",
                                 f"Content-Type, X-AI-Office-Token, Authorization, {EXTENSION_HEADER}")

        def _json(self, code: int, obj) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self._cors()
            self.end_headers()
            self.wfile.write(body)

        def _dialogues(self) -> None:
            """v2.4: репліки віддаються як є (перевіряє й нормалізує симулятор; є вбудований фолбек)."""
            f = dialogues_path()
            try:
                body = f.read_bytes() if f is not None and f.stat().st_size <= MAX_DIALOGUES else None
            except OSError:
                body = None
            if body is None:
                return self._json(404, {"ok": False, "error": "dialogues.json не знайдено"})
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self._cors()   # v3.0: шпалери Wallpaper Engine (file://, Origin: null) теж читають репліки
            self.end_headers()
            self.wfile.write(body)

        def _deny(self, code: int = 403, msg: str = "заборонено") -> None:
            return self._json(code, {"ok": False, "error": msg})

        def do_OPTIONS(self):
            if not self._host_ok():
                return self._deny(421, "невідомий Host")
            self.send_response(204)
            self._cors()
            self.end_headers()

        def _activity(self, data: dict) -> None:
            # старий API: без токена — лише локальні програми / сам симулятор / розширення
            if not (self._token_ok(data) or self._origin_kind() in ("self", "local", "extension")):
                return self._deny(403, "запити з веб-сторінок без токена заборонені")
            detail = str(data.get("detail") or "розширення")[:60]
            name = tracker.touch(data.get("agent"), detail=detail, hold=data.get("hold"), source="api")
            if not name:
                return self._json(400, {"ok": False, "error": "agent: очікується ім'я 1-16 символів [A-Z0-9_- ]"})
            return self._json(200, {"ok": True, "agent": name, "status": tracker.status(False)["agents"][name]})

        def do_GET(self):
            url = urlparse(self.path)
            if url.path.startswith("/api/"):
                if not self._host_ok():
                    return self._deny(421, "невідомий Host")
                kind = self._origin_kind()
                if url.path == "/api/health":
                    return self._json(200, {"ok": True, "app": APP_ID, "version": __version__})
                if kind == "foreign":
                    return self._deny()
                if url.path == "/api/status":
                    return self._json(200, tracker.status(private=kind in ("self", "local")))
                if url.path == "/api/stats":
                    try:
                        res = tracker.stats_report()
                    except Exception as exc:
                        return self._json(500, {"ok": False, "error": f"помилка статистики: {exc}"})
                    return self._json(200 if res.get("ok") else 503, res)
                if url.path == "/api/activity":
                    q = parse_qs(url.query)
                    return self._activity({k: v[0] for k, v in q.items()})
                return self._json(404, {"ok": False, "error": "not found"})
            p = url.path
            if p == "/" + DIALOGUES:
                return self._dialogues()
            if p != "/" and (Path(p).suffix.lower() not in STATIC_EXT or "/." in p):
                self.send_error(404)
                return
            return super().do_GET()

        def _drain(self) -> None:
            try:
                length = min(int(self.headers.get("Content-Length") or 0), MAX_BODY)
                if length:
                    self.rfile.read(length)
            except Exception:
                pass

        def _read_json(self) -> dict | None:
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_BODY or length < 0:
                    return None
                raw = self.rfile.read(length) if length else b"{}"
                data = json.loads(raw.decode("utf-8") or "{}")
                return data if isinstance(data, dict) else None
            except Exception:
                return None

        def do_POST(self):
            url = urlparse(self.path)
            if not self._host_ok():
                self._drain()
                return self._deny(421, "невідомий Host")
            kind = self._origin_kind()
            if url.path in ("/api/heartbeat", "/api/bye"):
                self._drain()
                if kind not in ("self", "local"):
                    return self._deny()
                if url.path == "/api/heartbeat":
                    tracker.last_beat = time.time()
                    tracker.bye_at = 0.0
                else:
                    tracker.bye_at = time.time()
                return self._json(200, {"ok": True})
            if url.path == "/api/reset":
                # v2.7: ручне скидання завислої сесії — лише вікно симулятора (Origin = сам сервер) або локальні
                # програми без Origin; чужі сайти, розширення й null-origin (sandbox/file://) — ні
                if kind not in ("self", "local"):
                    self._drain()
                    return self._deny(403, "скидання доступне лише з вікна симулятора")
                data = self._read_json()
                if data is None:
                    self.close_connection = True
                    return self._json(400, {"ok": False, "error": f"очікується JSON-об'єкт до {MAX_BODY} байт"})
                try:
                    res = tracker.reset_agent(data.get("agent"))
                except act.EventError as exc:
                    return self._json(400, {"ok": False, "error": str(exc)})
                return self._json(200, res)
            if url.path == "/api/pair/reset":
                self._drain()
                if kind not in ("self", "local"):
                    return self._deny(403, "скидання прив'язки доступне лише з вікна симулятора")
                tracker.integrations.unpin_extensions()
                return self._json(200, {"ok": True})
            if url.path == "/api/pair":
                self._drain()
                if kind not in ("extension", "local"):
                    return self._deny(403, "пейринг доступний лише браузерному розширенню")
                if kind == "extension":
                    # local (без Origin) — програми цього ПК, що й так можуть прочитати файл api_token
                    ok, why = tracker.integrations.pin_extension(self.headers.get("Origin"),
                                                                 self.headers.get(EXTENSION_HEADER))
                    if not ok:
                        return self._deny(403, why)
                    tracker.integrations.mark("browser", "paired_at", time.time())
                return self._json(200, {"ok": True, "app": APP_ID, "token": tracker.token.value,
                                        "version": __version__})
            if url.path not in ("/api/activity", "/api/event"):
                self._drain()
                return self._json(404, {"ok": False, "error": "not found"})
            data = self._read_json()
            if data is None:
                self.close_connection = True
                return self._json(400, {"ok": False, "error": f"очікується JSON-об'єкт до {MAX_BODY} байт"})
            if url.path == "/api/activity":
                return self._activity(data)
            # /api/event — лише з токеном
            if not self._token_ok(data):
                tracker.model.note_source_error(data.get("source"), "невірний або відсутній токен")
                return self._deny(401, "потрібен токен (заголовок X-AI-Office-Token)")
            data.pop("token", None)
            try:
                res = tracker.event(data)
            except act.EventError as exc:
                return self._json(400, {"ok": False, "error": str(exc)})
            return self._json(200, res)

    return Handler


# ---------------------------------------------------------------- вікно ------
HEARTBEAT_TIMEOUT = 15.0     # с без пінгу -> вікно закрите (Edge/Chrome --app, троттлінг вимкнено)
BROWSER_TIMEOUT = 90.0       # с для звичайного браузера (фонові вкладки пінгують ~раз на хвилину)
BYE_GRACE = 5.0              # с після pagehide: якщо це було оновлення сторінки — пінг повернеться
FIRST_BEAT_TIMEOUT = 90.0    # с: вікно так і не відкрилося/не підключилося -> вихід


def find_browser() -> str | None:
    cands: list[str | None] = []
    if IS_WIN:
        for env in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
            base = os.environ.get(env)
            if base:
                cands.append(str(Path(base) / "Microsoft/Edge/Application/msedge.exe"))
        for env in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            base = os.environ.get(env)
            if base:
                cands.append(str(Path(base) / "Google/Chrome/Application/chrome.exe"))
    cands += [shutil.which(n) for n in ("msedge", "chrome", "google-chrome", "chromium", "chromium-browser")]
    for c in cands:
        if c and Path(c).is_file():
            return c
    return None


def open_app_window(url: str, w: int, h: int) -> bool:
    """Відкриває симулятор чистим вікном Edge/Chrome (--app: без адресного рядка й вкладок).
    Повертає True, якщо це app-вікно, False — якщо довелося відкрити звичайний браузер."""
    exe = find_browser()
    if exe:
        profile = DATA_DIR / "browser-profile"
        try:
            profile.mkdir(parents=True, exist_ok=True)
            flags = 0x08000000 if IS_WIN else 0  # CREATE_NO_WINDOW
            subprocess.Popen(
                [exe, f"--app={url}", "--start-maximized", f"--window-size={w},{h}", f"--user-data-dir={profile}",
                 "--no-first-run", "--no-default-browser-check", "--disable-features=Translate",
                 "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
                 "--disable-backgrounding-occluded-windows", "--disable-background-mode"],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=flags, close_fds=True)
            print(f"[{now_str()}] Вікно: {Path(exe).name} --app --start-maximized")
            return True
        except OSError as exc:
            print(f"[{now_str()}] Не вдалося запустити {exe}: {exc}")
    print(f"[{now_str()}] Edge/Chrome не знайдено — відкриваю у браузері за замовчуванням.")
    webbrowser.open(url)
    return False


def server_alive(url: str) -> bool:
    import urllib.request
    try:
        with urllib.request.urlopen(url + "api/health", timeout=2) as r:
            body = r.read()
            return b'"ok": true' in body and (b'"version"' in body or b"AIOffice" in r.headers.get("Server", "").encode())
    except Exception:
        return False


def watch_window(tracker: Tracker, timeout: float) -> str:
    """Блокує, доки вікно живе. Повертає причину завершення."""
    while not tracker.stop.wait(1.0):
        now = time.time()
        if tracker.last_beat == 0.0:
            if now - tracker.started > FIRST_BEAT_TIMEOUT:
                return "вікно так і не підключилося"
            continue
        if tracker.bye_at and now - tracker.bye_at > BYE_GRACE and tracker.last_beat < tracker.bye_at:
            return "вікно закрито"
        if now - tracker.last_beat > timeout:
            return f"немає heartbeat {timeout:.0f} с"
    return "stop"


# ---------------------------------------------------------------- main -------
def main() -> int:
    ap = argparse.ArgumentParser(description=f"AI OFFICE v{__version__} tracker + server")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--window", choices=["auto", "app", "browser", "none"], default="auto",
                    help="auto/app: вікно Edge/Chrome --app; browser: браузер за замовчуванням; "
                         "none: лише сервер (працює до Ctrl+C)")
    ap.add_argument("--size", default="1280x720", help="розмір вікна, напр. 1440x900")
    ap.add_argument("--claude-dir", default=str(Path.home() / ".claude"))
    ap.add_argument("--quiet", action="store_true", help="не друкувати зміни станів")
    ap.add_argument("--headless", action="store_true",
                    help="фоновий трекер без вікна (те саме, що --window none)")
    ap.add_argument("--no-fallback", action="store_true",
                    help="вимкнути приблизні джерела (файли ~/.claude, Enter/клік у вікнах)")
    ap.add_argument("--data-dir", default=None,
                    help="папка для api_token, server.json, sessions.json, stats.db (типово %%LOCALAPPDATA%%/AI-Office)")
    ap.add_argument("--strict-port", action="store_true", help="не шукати вільний порт, якщо --port зайнятий")
    args = ap.parse_args()
    if args.headless:
        args.window = "none"

    try:
        ww, wh = (int(v) for v in args.size.lower().split("x"))
    except ValueError:
        ww, wh = 1280, 720
    url = f"http://{args.host}:{args.port}/"
    print(f"[{now_str()}] AI OFFICE v{__version__} старт (frozen={FROZEN}, ресурси={ROOT})")

    data_dir = Path(args.data_dir) if args.data_dir else DATA_DIR
    ensure_user_dialogues()
    # Порт: спершу запитаний; якщо він зайнятий іншим AI Office — під'єднуємося до нього;
    # якщо чужою програмою — пробуємо наступні (крім --strict-port), а hooks і
    # розширення знайдуть фактичний порт через server.json / пошук.
    ports = [args.port] + ([] if args.strict_port else [args.port + i for i in range(1, PORT_FALLBACK + 1)])
    httpd = None
    for port in ports:
        purl = f"http://{args.host}:{port}/"
        if server_alive(purl):
            print(f"[{now_str()}] AI OFFICE уже працює на порту {port}.")
            if args.window != "none":
                print("Відкриваю вікно до запущеного трекера.")
                open_app_window(purl, ww, wh)
            else:
                print("Фоновий трекер уже запущено — другий екземпляр не потрібен.")
            return 0
        try:
            httpd = ThreadingHTTPServer((args.host, port), None)
            break
        except OSError:
            print(f"[{now_str()}] Порт {port} зайнятий іншою програмою.")
    if httpd is None:
        msg = f"Порти {ports[0]}–{ports[-1]} зайняті іншими програмами. Спробуйте --port 9765."
        print(msg)
        if FROZEN and IS_WIN and LOG_PATH is not None:  # без консолі — показати повідомлення
            try:
                ctypes.windll.user32.MessageBoxW(None, msg, "AI OFFICE", 0x10)
            except Exception:
                pass
        return 1
    if port != args.port:
        print(f"[{now_str()}] ! Використовую резервний порт {port}. Hooks знайдуть його через server.json;"
              f" розширення — автоматичним пошуком.")
    args.port = port
    url = f"http://{args.host}:{port}/"

    tracker = Tracker(Path(args.claude_dir).expanduser(), verbose=not args.quiet,
                      data_dir=data_dir, fallback=not args.no_fallback)
    httpd.RequestHandlerClass = make_handler(tracker, port)
    httpd.daemon_threads = True
    server_file = data_dir / "server.json"
    write_json_atomic(server_file, {"app": APP_ID, "version": __version__, "port": port, "pid": os.getpid(),
                                    "url": url.rstrip("/"), "started": time.time()})
    tracker.start()
    threading.Thread(target=httpd.serve_forever, name="http", daemon=True).start()

    f = tracker.features
    ok = lambda v: "так" if v else "НІ"
    print("=" * 60)
    print(f" AI OFFICE tracker v{__version__}")
    print(f"   Симулятор:        {url}")
    print(f"   API:              {url}api/status")
    print(f"   Токен API:        {tracker.token.path}")
    print(f"   Події (hooks):    POST {url}api/event")
    print(f"   ~/.claude:        {ok(f['claude_files'])}  ({tracker.claude_dir})")
    print(f"   pygetwindow:      {ok(f['pygetwindow'])}")
    print(f"   psutil:           {ok(f['psutil'])}")
    print(f"   Enter/клік хуки:  {ok(f['input_hooks'])}")
    if not f["input_hooks"]:
        print("   ! Без pynput резервний трекінг GEMINI/GPT за вікнами недоступний.")
    if not tracker.fallback:
        print("   Резервні (приблизні) джерела вимкнено (--no-fallback).")
    if LOG_PATH:
        print(f"   Лог:              {LOG_PATH}")
    if args.window == "none":
        print(" Фоновий режим: трекер працює до Ctrl+C (вікно не потрібне).")
    else:
        print(" Закрийте вікно симулятора (або Ctrl+C) — трекер завершиться сам.")
    print("=" * 60)

    reason = "Ctrl+C"
    try:
        if args.window == "none":
            while True:
                time.sleep(1)
        app = open_app_window(url, ww, wh) if args.window in ("auto", "app") else (webbrowser.open(url) and False)
        reason = watch_window(tracker, HEARTBEAT_TIMEOUT if app else BROWSER_TIMEOUT)
    except KeyboardInterrupt:
        pass
    finally:
        print(f"[{now_str()}] Завершення: {reason}")
        tracker.stop.set()
        try:
            tracker.save_state(force=True)
            if read_json(server_file, {}).get("pid") == os.getpid():
                server_file.unlink()
        except Exception:
            pass
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    code = main()
    try:
        sys.stdout.flush()
    except Exception:
        pass
    # Хуки pynput — нативні потоки; os._exit гарантує, що процес не зависне у фоні.
    os._exit(code)
