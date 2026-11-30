#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI OFFICE — локальний трекер активності ШІ-агентів + сервер для симулятора.

Що робить:
  * CLAUDE  — кожні 2 с шукає найсвіжіший mtime файлів у ~/.claude/.
              Якщо щось змінилося за останні 10 с -> WORKING.
  * GEMINI / GPT — стежить за активним вікном Windows (pygetwindow + psutil).
              Якщо у фокусі вікно Gemini / ChatGPT (за заголовком або процесом
              ChatGPT.exe) і користувач натискає Enter або клікає мишкою в межах
              цього вікна (pynput) -> WORKING мінімум на 20 с; кожна нова дія
              оновлює таймер.
  * HTTP:
      GET  /api/status            — стан усіх агентів (JSON)
      POST /api/activity          — {"agent": "GEMINI", "hold": 20, "detail": "..."}
      GET  /api/activity?agent=X  — те саме для простих клієнтів/розширень
      GET  /                      — сам симулятор (index.html, game.js)
  * Відкриває симулятор у чистому вікні Edge/Chrome (--app) і завершується,
    коли вікно закрито (heartbeat /api/heartbeat кожні 3 с).

Приватність: слухач клавіатури реагує лише на Enter і нічого не записує;
усе працює тільки на 127.0.0.1.

Запуск:  python tracker.py  [--port 8765] [--window auto|app|browser|none]
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

__version__ = "2.0"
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

FROZEN = getattr(sys, "frozen", False)
# Ресурси (index.html, game.js): усередині .exe — у тимчасовій папці PyInstaller (sys._MEIPASS)
ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
# Папка, де лежить сам застосунок (.exe або tracker.py) — сюди пишемо ai_office.log
APP_DIR = Path(sys.executable).resolve().parent if FROZEN else Path(__file__).resolve().parent
# Постійні дані (профіль вікна Edge/Chrome, налаштування симулятора в localStorage)
DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "AI-Office"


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
CLAUDE_HOLD = 10.0      # с: активність файлів ~/.claude
APP_HOLD = 20.0         # с: мінімальний WORKING після Enter/кліку
CLAUDE_POLL = 2.0       # с: період сканування ~/.claude
FOCUS_POLL = 0.5        # с: період опитування активного вікна
SKIP_DIRS = {"plugins", "node_modules", ".git", "statsig", "local", "cache", "__pycache__"}
MAX_SCAN_FILES = 60000
STATIC_EXT = {".html", ".js", ".css", ".png", ".ico", ".svg", ".json", ".woff", ".woff2"}

ALIASES = {"CHATGPT": "GPT", "OPENAI": "GPT", "CLAUDE CODE": "CLAUDE", "CLAUDE-CODE": "CLAUDE", "BARD": "GEMINI"}
NAME_RE = re.compile(r"^[A-Z0-9_\- ]{1,16}$")

# Правила розпізнавання вікон: (агент, regex заголовка, імена процесів)
WINDOW_RULES = [
    ("GPT", re.compile(r"chatgpt", re.I), {"chatgpt.exe"}),
    ("GEMINI", re.compile(r"\bgemini\b", re.I), {"gemini.exe"}),
]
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
class Agent:
    def __init__(self, name: str, hold: float, source: str):
        self.name, self.hold, self.source = name, hold, source
        self.last = 0.0
        self.detail = ""
        self.working = False  # для логування переходів

    def touch(self, ts: float | None = None, detail: str = "", hold: float | None = None) -> None:
        ts = time.time() if ts is None else ts
        if ts > self.last:
            self.last = ts
        if hold:
            self.hold = hold
        if detail:
            self.detail = detail

    def snapshot(self, now: float) -> dict:
        age = (now - self.last) if self.last else None
        working = age is not None and age < self.hold
        return {
            "working": working,
            "state": "WORKING" if working else "IDLE",
            "last_activity": self.last or None,
            "seconds_ago": round(max(age, 0.0), 1) if age is not None else None,
            "seconds_left": round(max(0.0, self.hold - age), 1) if working else 0,
            "hold": self.hold,
            "source": self.source,
            "detail": self.detail,
        }


def normalize_name(name) -> str | None:
    if not isinstance(name, str):
        return None
    n = " ".join(name.strip().upper().split())
    n = ALIASES.get(n, n)
    return n if NAME_RE.match(n) else None


class Tracker:
    def __init__(self, claude_dir: Path, verbose: bool = True):
        self.claude_dir = claude_dir
        self.verbose = verbose
        self.lock = threading.Lock()
        self.agents: dict[str, Agent] = {
            "CLAUDE": Agent("CLAUDE", CLAUDE_HOLD, "files"),
            "GEMINI": Agent("GEMINI", APP_HOLD, "window"),
            "GPT": Agent("GPT", APP_HOLD, "window"),
        }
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
    def touch(self, name, ts: float | None = None, detail: str = "", hold=None) -> str | None:
        n = normalize_name(name)
        if not n:
            return None
        try:
            hold = float(hold) if hold is not None else None
            if hold is not None:
                hold = min(max(hold, 1.0), 600.0)
        except (TypeError, ValueError):
            hold = None
        with self.lock:
            a = self.agents.get(n)
            if a is None:
                if len(self.agents) >= 32:
                    return None
                a = self.agents[n] = Agent(n, hold or APP_HOLD, "api")
            a.touch(ts, detail, hold if a.source == "api" else None)
        return n

    def status(self) -> dict:
        now = time.time()
        with self.lock:
            agents = {k: a.snapshot(now) for k, a in self.agents.items()}
            active = dict(self.active)
        return {"agents": agents, "active_window": active, "features": self.features,
                "server_time": now, "uptime": round(now - self.started, 1)}

    # --- потоки ---
    def start(self) -> None:
        set_dpi_aware()
        threading.Thread(target=self._claude_loop, name="claude-watch", daemon=True).start()
        if IS_WIN:
            threading.Thread(target=self._focus_loop, name="focus-watch", daemon=True).start()
            threading.Thread(target=self._event_loop, name="input-events", daemon=True).start()
            if kb is not None and ms is not None:
                kb.Listener(on_press=self._on_press, daemon=True).start()
                ms.Listener(on_click=self._on_click, daemon=True).start()
        threading.Thread(target=self._log_loop, name="log", daemon=True).start()

    def _claude_loop(self) -> None:
        while not self.stop.is_set():
            if self.claude_dir.is_dir():
                self.features["claude_files"] = True
                ts, rel = newest_mtime(self.claude_dir)
                if ts:
                    with self.lock:
                        a = self.agents["CLAUDE"]
                        if ts > a.last:
                            a.last, a.detail = ts, rel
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
                    self.touch(agent, ts, detail=f"{'Enter' if kind == 'enter' else 'клік'} · {title}")
            except Exception as exc:
                if self.verbose:
                    print(f"[{now_str()}] помилка обробки події: {exc}")

    def _log_loop(self) -> None:
        while not self.stop.is_set():
            now = time.time()
            with self.lock:
                changes = []
                for a in self.agents.values():
                    w = a.snapshot(now)["working"]
                    if w != a.working:
                        a.working = w
                        changes.append((a.name, w, a.detail))
            if self.verbose:
                for name, w, detail in changes:
                    state = "WORKING" if w else "IDLE"
                    print(f"[{now_str()}] {name:<7} -> {state}" + (f"   ({detail})" if w and detail else ""))
            self.stop.wait(1.0)


# ---------------------------------------------------------------- HTTP -------
def make_handler(tracker: Tracker):
    class Handler(SimpleHTTPRequestHandler):
        server_version = f"AIOffice/{__version__}"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(ROOT), **kwargs)

        def log_message(self, fmt, *args):  # тихо
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def _cors(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def _json(self, code: int, obj) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._cors()
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def _activity(self, data: dict) -> None:
            detail = str(data.get("detail") or "розширення")[:60]
            name = tracker.touch(data.get("agent"), detail=detail, hold=data.get("hold"))
            if not name:
                return self._json(400, {"ok": False, "error": "agent: очікується ім'я 1-16 символів [A-Z0-9_- ]"})
            return self._json(200, {"ok": True, "agent": name, "status": tracker.status()["agents"][name]})

        def do_GET(self):
            url = urlparse(self.path)
            if url.path == "/api/status":
                return self._json(200, tracker.status())
            if url.path == "/api/health":
                return self._json(200, {"ok": True})
            if url.path == "/api/activity":
                q = parse_qs(url.query)
                return self._activity({k: v[0] for k, v in q.items()})
            if url.path.startswith("/api/"):
                return self._json(404, {"ok": False, "error": "not found"})
            p = url.path
            if p != "/" and (Path(p).suffix.lower() not in STATIC_EXT or "/." in p):
                self.send_error(404)
                return
            return super().do_GET()

        def _drain(self) -> None:
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 4096)
                if length:
                    self.rfile.read(length)
            except Exception:
                pass

        def do_POST(self):
            url = urlparse(self.path)
            if url.path == "/api/heartbeat":
                self._drain()
                tracker.last_beat = time.time()
                tracker.bye_at = 0.0
                return self._json(200, {"ok": True})
            if url.path == "/api/bye":
                self._drain()
                tracker.bye_at = time.time()
                return self._json(200, {"ok": True})
            if url.path != "/api/activity":
                return self._json(404, {"ok": False, "error": "not found"})
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 4096)
                raw = self.rfile.read(length) if length else b"{}"
                data = json.loads(raw.decode("utf-8") or "{}")
                if not isinstance(data, dict):
                    raise ValueError
            except Exception:
                return self._json(400, {"ok": False, "error": "очікується JSON-об'єкт"})
            return self._activity(data)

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
            return b'"ok"' in r.read()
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
    args = ap.parse_args()

    try:
        ww, wh = (int(v) for v in args.size.lower().split("x"))
    except ValueError:
        ww, wh = 1280, 720
    url = f"http://{args.host}:{args.port}/"
    print(f"[{now_str()}] AI OFFICE v{__version__} старт (frozen={FROZEN}, ресурси={ROOT})")

    tracker = Tracker(Path(args.claude_dir).expanduser(), verbose=not args.quiet)
    try:
        httpd = ThreadingHTTPServer((args.host, args.port), make_handler(tracker))
    except OSError:
        if server_alive(url):
            print(f"Порт {args.port} зайнятий — трекер уже запущено. Відкриваю вікно до нього.")
            if args.window != "none":
                open_app_window(url, ww, wh)
            return 0
        print(f"Порт {args.port} зайнятий іншою програмою. Спробуйте --port 8766.")
        if FROZEN and IS_WIN and LOG_PATH is not None:  # без консолі — показати повідомлення
            try:
                ctypes.windll.user32.MessageBoxW(None, f"Порт {args.port} зайнятий іншою програмою.",
                                                 "AI OFFICE", 0x10)
            except Exception:
                pass
        return 1
    httpd.daemon_threads = True
    tracker.start()
    threading.Thread(target=httpd.serve_forever, name="http", daemon=True).start()

    f = tracker.features
    ok = lambda v: "так" if v else "НІ"
    print("=" * 60)
    print(f" AI OFFICE tracker v{__version__}")
    print(f"   Симулятор:        {url}")
    print(f"   API:              {url}api/status")
    print(f"   ~/.claude:        {ok(f['claude_files'])}  ({tracker.claude_dir})")
    print(f"   pygetwindow:      {ok(f['pygetwindow'])}")
    print(f"   psutil:           {ok(f['psutil'])}")
    print(f"   Enter/клік хуки:  {ok(f['input_hooks'])}")
    if not f["input_hooks"]:
        print("   ! Без pynput GEMINI/GPT визначаються лише через /api/activity.")
    if LOG_PATH:
        print(f"   Лог:              {LOG_PATH}")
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
