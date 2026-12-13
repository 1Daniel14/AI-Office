# -*- coding: utf-8 -*-
"""
AI OFFICE v2.7 — модель активності ШІ-агентів (без HTTP, без рендерингу).

Два класи джерел:
  * сесійні — явні події життєвого циклу з ідентифікатором сесії:
      - hooks Claude Code / Gemini CLI                 -> рівень довіри exact («Точний»)
      - API подій (event-api)                          -> exact
      - браузерне розширення (DOM-ознаки сайтів)       -> estimated («Приблизний»): ознаки
        інтерфейсу сайтів не перевірені гарантовано, тож не видаємо їх за точні.
  * імпульсні (резерв) — «активність була о ts, тримати hold секунд»:
      файли ~/.claude, Enter/клік у вікнах, старий POST /api/activity  -> estimated.

Правила:
  * Агент зайнятий, доки хоча б одна його сесія має активне завдання або запущених
    субагентів. Завершення однієї сесії не скидає агента в IDLE, якщо інша ще працює.
  * Імпульсні джерела ігноруються, поки в агента є жива сесія
    (і ще EXACT_SUPPRESS секунд після останньої сесійної події).
  * Живучість сесії: PID процесу-власника, heartbeat (браузер), давність подій/транскрипту.
  * Переривання (Esc) у Claude Code не має hook-події: його виявляє зонд транскрипту
    (transcript_probe) за СТРУКТУРНОЮ ознакою — останній запис розмови є службовим
    маркером переривання. Текст розмови не зберігається й нікуди не передається.

Статистика (v2.2): необов'язковий спостерігач ActivityModel.observer (stats.StatsStore) отримує
переходи «сесія зайнята ↔ вільна» (task_begin / task_end зі статусом completed/cancelled/error),
інструменти (task_tool) і події зайнятої сесії (task_touch). Лише метадані часу й кількості.

Автопідхоплення (v2.4): якщо трекер перезапустився посеред завдання (task_start був ДО перезапуску),
сесія потрапляє в «очікувані» (resumable): із sessions.json, коли живучість процесу невідома, або з
незакритого рядка stats.db. Перша ж подія роботи від живого процесу (PreToolUse → tool_start, tool_end,
thinking, waiting) відновлює ЯВНЕ завдання з початковим часом старту — персонаж одразу сідає за стіл,
таймер і рядок статистики продовжуються. Без такого сигналу tool_start без task_start, як і раніше,
вважається неявним фоновим завданням (інструмент після Stop).

Watchdog активності (v2.7): зайнята сесія, від якої понад WATCHDOG_SILENCE (90 с) не надходило жодної
РЕАЛЬНОЇ ознаки роботи (подія завдання / інструмента / субагента, heartbeat із busy=true або зміна файлу
транскрипту), закривається за часом ОСТАННЬОЇ реальної ознаки (а не моменту спрацювання) і стає «призупиненою»
(stalled). Винятку «живий PID + відкритий інструмент = вічно» більше немає: саме він (втрачений PostToolUse)
накручував години фантомної роботи. Наступна подія роботи від живого процесу відкриває НОВЕ завдання з часу
цієї події — проміжок тиші в статистику не потрапляє. Ручне скидання — reset_agent() (POST /api/reset).

Модуль потокобезпечний: усі публічні методи ActivityModel беруть self.lock.
Час інжектується (clock), тож логіку можна тестувати без реального очікування.
"""
from __future__ import annotations

import json
import re
import threading
import time
from collections import OrderedDict
from typing import Callable

# --- стани ---
IDLE, WORKING, THINKING, TOOL_USE, WAITING, ERROR, OFFLINE = (
    "IDLE", "WORKING", "THINKING", "TOOL_USE", "WAITING", "ERROR", "OFFLINE")
BUSY_STATES = {WORKING, THINKING, TOOL_USE, WAITING}   # завдання ще не завершене -> робот за столом
STATE_PRIORITY = {TOOL_USE: 4, WORKING: 3, THINKING: 2, WAITING: 1}

EXACT, ESTIMATED = "exact", "estimated"

# --- події ---
EVENT_TYPES = {"session_start", "task_start", "task_end", "task_cancel", "tool_start", "tool_end",
               "waiting", "thinking", "heartbeat", "session_end", "error",
               "subagent_start", "subagent_end", "idle"}

# --- джерела ---
SOURCES = {
    # назва: (рівень довіри, пріоритет, людська назва)
    "claude-hooks": (EXACT, 3, "Claude Code hooks"),
    "gemini-hooks": (EXACT, 3, "Gemini CLI hooks"),
    "antigravity-hooks": (EXACT, 3, "Antigravity"),   # v3.1: клієнт Antigravity -> агент GEMINI
    "codex-hooks": (EXACT, 3, "Codex"),               # v3.1: клієнт Codex -> агент GPT
    "event-api": (EXACT, 2, "API подій"),
    "browser": (ESTIMATED, 2, "браузерне розширення"),
    "files": (ESTIMATED, 1, "~/.claude (файли)"),
    "window": (ESTIMATED, 1, "вікно (Enter/клік)"),
    "api": (ESTIMATED, 1, "API активності"),
}
SESSION_SOURCES = {"claude-hooks", "gemini-hooks", "antigravity-hooks", "codex-hooks", "event-api", "browser"}
PERSIST_SOURCES = {"claude-hooks", "gemini-hooks", "antigravity-hooks", "codex-hooks"}   # відновлюються після перезапуску
# v3.1: джерело (клієнт) зберігається окремо від ключа агента: клієнт -> агент, чиє ім'я йому належить
SOURCE_AGENT = {"antigravity-hooks": "GEMINI", "codex-hooks": "GPT"}
# v3.1: клієнти з явними сигналами початку / завершення / скасування (Stop + USER_CANCELED, Interrupt): для них скасування
# приходить подією, а аварія — через PID, тож тиша між подіями (довга генерація, довгий інструмент) — не ознака зупинки
EXPLICIT_SOURCES = {"antigravity-hooks", "codex-hooks"}
WATCHDOG_SILENCE_EXPLICIT = 600.0   # v3.1: watchdog для EXPLICIT_SOURCES (замість 90 с); не нескінченність

# --- таймінги (с) ---
EXACT_SUPPRESS = 120.0       # після останньої сесійної події імпульсні джерела ще ігноруються
BROWSER_TTL = 120.0          # браузерна сесія без heartbeat (фонові вкладки Chrome троттлить до 1/хв)
TASK_STALE = 20 * 60.0       # активне завдання без подій, без змін транскрипту і без інструментів
TOOL_STALE = 2 * 60 * 60.0   # відкритий інструмент без PID-контролю (напр. довга збірка)
SUBAGENT_STALE = 15 * 60.0   # субагент без жодних подій сесії
SESSION_IDLE_TTL = 6 * 3600.0  # неактивна сесія без PID — забуваємо
ERROR_SHOW = 20.0            # скільки показувати ERROR після помилки/аварії
PROBE_SETTLE = 1.5           # с: транскрипт має «відстоятися», перш ніж шукати ознаку переривання
DEDUP_SIZE = 4096
MAX_SESSIONS = 64
MAX_AGENTS = 32
MAX_SUBAGENTS = 32
LATE_TOLERANCE = 0.0         # подія з ts < останнього ts сесії вважається запізнілою
RESUME_TTL = TASK_STALE      # v2.4: скільки чекати першої події завдання, перерваного перезапуском трекера
RESUME_EVENTS = {"tool_start", "tool_end", "thinking", "waiting"}   # подія живого процесу = завдання триває
WATCHDOG_SILENCE = 90.0      # v2.7: зайнята сесія без реальних ознак роботи довше — завдання закривається
# v2.7: події, що є РЕАЛЬНОЮ ознакою роботи (heartbeat — лише з busy=true; session_start — ні)
REAL_EVENTS = {"task_start", "tool_start", "tool_end", "thinking", "waiting", "subagent_start", "subagent_end"}
LIFECYCLE_EVENTS = {"task_start", "task_end", "task_cancel", "idle", "error", "session_end"}

ALIASES = {"CHATGPT": "GPT", "OPENAI": "GPT", "CLAUDE CODE": "CLAUDE", "CLAUDE-CODE": "CLAUDE", "BARD": "GEMINI"}
NAME_RE = re.compile(r"^[A-Z0-9_\- ]{1,16}$")
SESSION_RE = re.compile(r"^[A-Za-z0-9_\-.:]{1,128}$")

INTERRUPT_MARKER = "[Request interrupted by user"   # службовий маркер Claude Code (не текст користувача)
CONVERSATION_TYPES = {"user", "assistant", "system"}


def normalize_name(name) -> str | None:
    if not isinstance(name, str):
        return None
    n = " ".join(name.strip().upper().split())
    n = ALIASES.get(n, n)
    return n if NAME_RE.match(n) else None


def clean_text(v, limit: int = 60) -> str:
    """Лише короткі технічні мітки (назва інструмента тощо), без керівних символів."""
    if not isinstance(v, str):
        return ""
    v = "".join(ch for ch in v if ch.isprintable())
    return v.strip()[:limit]


def transcript_interrupted(tail: str) -> bool:
    """Чи завершується транскрипт Claude Code (JSONL) службовим маркером переривання.

    Розглядається лише ОСТАННІЙ запис розмови (user/assistant/system); службові записи
    (attachment, queue-operation …) пропускаються. Повертає тільки True/False — вміст
    не зберігається. Перший рядок хвоста може бути обрізаний — такі рядки ігноруються.
    """
    for line in reversed(tail.splitlines()):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict) or rec.get("type") not in CONVERSATION_TYPES:
            continue
        if rec.get("type") != "user":
            return False
        content = (rec.get("message") or {}).get("content")
        if isinstance(content, list):
            for item in content:
                if isinstance(item, dict) and item.get("type") == "text" \
                        and str(item.get("text", "")).startswith(INTERRUPT_MARKER):
                    return True
        elif isinstance(content, str) and content.startswith(INTERRUPT_MARKER):
            return True
        return False
    return False


class EventError(ValueError):
    pass


class Session:
    __slots__ = ("id", "agent", "source", "pid", "pid_ctime", "transcript", "created", "last_event", "last_ts",
                 "task_active", "task_started", "tools", "waiting", "thinking", "detail", "client", "ended",
                 "error_at", "error_detail", "tool_seq", "closed_tools", "subagents", "implicit", "probed",
                 "last_real", "stalled", "task_id", "model")

    def __init__(self, sid: str, agent: str, source: str, now: float):
        self.id, self.agent, self.source = sid, agent, source
        self.pid: int | None = None
        self.pid_ctime: float | None = None
        self.transcript: str | None = None
        self.created = now
        self.last_event = now
        self.last_ts = 0.0
        self.task_active = False
        self.task_started: float | None = None
        self.tools: "OrderedDict[str, tuple[str, float]]" = OrderedDict()
        self.waiting = False
        self.thinking = False
        self.detail = ""
        self.client = ""
        self.ended = False
        self.error_at = 0.0
        self.error_detail = ""
        self.tool_seq = 0
        self.closed_tools: "OrderedDict[str, None]" = OrderedDict()  # tool_end, що випередив tool_start
        self.subagents: "OrderedDict[str, tuple[str, float]]" = OrderedDict()
        self.implicit = False          # завдання почалося без task_start (фоновий агент після Stop)
        self.probed = 0.0              # mtime транскрипту, який уже перевірено зондом
        self.last_real = 0.0           # v2.7: остання РЕАЛЬНА ознака роботи (час події, не прийому)
        self.stalled = False           # v2.7: завдання закрив watchdog — наступна подія роботи відкриє нове
        self.task_id = ""              # v3.1: ідентифікатор поточного завдання (turn_id), якщо клієнт його надає
        self.model = ""                # v3.1: модель — лише якщо клієнт підтвердив її сам

    @property
    def priority(self) -> int:
        return SOURCES.get(self.source, (EXACT, 2, ""))[1]

    @property
    def confidence(self) -> str:
        return SOURCES.get(self.source, (EXACT,))[0]

    @property
    def busy(self) -> bool:
        return self.task_active or bool(self.subagents)

    def state(self) -> str:
        if not self.busy:
            return IDLE
        if self.waiting:          # дозвіл запитується вже після PreToolUse — очікування важливіше
            return WAITING
        if self.tools:
            return TOOL_USE
        if self.thinking:
            return THINKING
        return WORKING

    def started(self) -> float:
        cands = [v[1] for v in self.subagents.values()]
        if self.task_active and self.task_started:
            cands.append(self.task_started)
        return min(cands) if cands else self.created

    def end_task(self) -> None:
        self.task_active = False
        self.task_started = None
        self.tools.clear()
        self.waiting = self.thinking = False
        self.implicit = False

    def to_dict(self) -> dict:
        return {"id": self.id, "agent": self.agent, "source": self.source, "pid": self.pid,
                "pid_ctime": self.pid_ctime, "transcript": self.transcript, "created": self.created,
                "last_event": self.last_event, "last_ts": self.last_ts, "last_real": self.last_real,
                "task_active": self.task_active,
                "task_started": self.task_started, "detail": self.detail, "client": self.client,
                "task_id": self.task_id, "model": self.model,
                "tools": [[k, v[0], v[1]] for k, v in self.tools.items()],
                "subagents": [[k, v[0], v[1]] for k, v in self.subagents.items()]}


class Estimated:
    """Імпульсне джерело одного агента: «активність була о ts, тримати hold секунд»."""
    __slots__ = ("source", "hold", "last", "detail", "streak_start")

    def __init__(self, source: str, hold: float):
        self.source, self.hold = source, hold
        self.last = 0.0
        self.detail = ""
        self.streak_start = 0.0

    def touch(self, ts: float, detail: str = "", hold: float | None = None) -> None:
        if hold:
            self.hold = hold
        if ts > self.last:
            if not self.last or ts - self.last >= self.hold:
                self.streak_start = ts          # нова «серія» активності
            self.last = ts
        if detail:
            self.detail = detail

    def active(self, now: float) -> bool:
        return bool(self.last) and now - self.last < self.hold


class AgentInfo:
    def __init__(self, name: str):
        self.name = name
        self.estimated: dict[str, Estimated] = {}
        self.last_exact = 0.0            # остання сесійна подія будь-якого джерела (для last_event)
        self.last_strict = 0.0           # v2.3: остання подія НЕ браузерної сесії (hooks/API) — придушує імпульсні
        self.browser_busy_at = 0.0       # v2.3: коли браузерна сесія агента востаннє генерувала відповідь
        self.last_source = ""            # сесійне джерело, яке востаннє надсилало події
        self.last_detail = ""
        self.error_at = 0.0
        self.error_detail = ""
        self.available = False           # чи є хоч одне ввімкнене джерело (для OFFLINE)
        self.reported_state = IDLE       # для логування переходів
        self.est_open = None             # v2.2: відкрита серія імпульсного джерела для статистики
        self.reset_at = 0.0              # v2.7: ручне скидання — імпульси до цього моменту ігноруються


class ActivityModel:
    def __init__(self, clock: Callable[[], float] = time.time,
                 pid_alive: Callable[[int, float | None], bool | None] | None = None,
                 file_mtime: Callable[[str], float | None] | None = None,
                 transcript_probe: Callable[[str], bool] | None = None):
        self.clock = clock
        self.pid_alive = pid_alive        # (pid, ctime) -> True/False/None(невідомо)
        self.file_mtime = file_mtime      # шлях транскрипту -> mtime або None
        self.transcript_probe = transcript_probe   # шлях -> True, якщо останній запис = переривання
        self.lock = threading.RLock()
        self.agents: dict[str, AgentInfo] = {}
        self.sessions: dict[str, Session] = {}
        self.seen: "OrderedDict[str, float]" = OrderedDict()
        self.log: list[str] = []          # короткий журнал подій для консолі (споживає tracker)
        # діагностика джерел: {source: {"last_ok", "lost_at", "lost_reason", "error_at", "error"}}
        self.source_stats: dict[str, dict] = {}
        self.dirty = False                # є зміни для збереження сесій на диск
        self.observer = None              # v2.2: stats.StatsStore (історія й статистика)
        # v2.4: завдання, перервані перезапуском трекера: sid -> (agent, task_started, expires_at, last_seen)
        self.resumable: dict[str, tuple[str, float, float, float]] = {}
        self.restore_dead: set[str] = set()   # сесії з sessions.json, чий процес точно завершився
        for n in ("CLAUDE", "GEMINI", "GPT"):
            self._agent(n)

    # ------------------------------------------------------------- службове --
    def _agent(self, name: str) -> AgentInfo | None:
        a = self.agents.get(name)
        if a is None:
            if len(self.agents) >= MAX_AGENTS:
                return None
            a = self.agents[name] = AgentInfo(name)
        return a

    # ---------------------------------------------------- статистика v2.2 --
    def _rec(self, method: str, *args) -> None:
        """Викликає спостерігача статистики; його помилки не впливають на трекінг."""
        obs = self.observer
        if obs is None:
            return
        try:
            getattr(obs, method)(*args)
        except Exception as exc:
            self._note(f"статистика: {exc}")

    def _track(self, s: Session, was_busy: bool, ts: float, status: str = "completed",
               restart: bool = False, restart_status: str = "completed", tool: bool = False) -> None:
        """Фіксує для статистики перехід сесії «зайнята ↔ вільна» (і новий запит без завершення старого)."""
        if self.observer is None:
            return
        if was_busy and (restart or not s.busy):
            self._rec("task_end", s.id, ts, restart_status if restart else status)
        if s.busy and (restart or not was_busy):
            self._rec("task_begin", s.id, s.agent, s.source, s.confidence, ts if restart else s.started())
        if s.busy:
            self._rec("task_touch", s.id, ts)
            if tool:
                self._rec("task_tool", s.id)

    def _track_estimated(self, a: "AgentInfo", e: "Estimated | None", now: float) -> None:
        """Серії імпульсних (приблизних) джерел, коли саме вони визначають стан агента."""
        if self.observer is None:
            return
        op = a.est_open
        cur = (e.source, e.streak_start or e.last) if e is not None else None
        if op and (cur is None or (op[1], op[2]) != cur):
            self._rec("task_end", op[0], min(op[3] + op[4], now), "completed")
            a.est_open = op = None
        if cur:
            key = f"~{e.source}:{a.name}"
            if op is None:
                self._rec("task_begin", key, a.name, e.source, ESTIMATED, cur[1])
            a.est_open = (key, e.source, cur[1], e.last, e.hold)
            self._rec("task_touch", key, e.last)

    def _note(self, text: str) -> None:
        self.log.append(text)
        if len(self.log) > 200:
            del self.log[:100]

    def _stat(self, source: str) -> dict:
        return self.source_stats.setdefault(source, {"last_ok": 0.0, "lost_at": 0.0, "lost_reason": "",
                                                     "error_at": 0.0, "error": ""})

    def note_source_error(self, source, error: str) -> None:
        """Реєструє проблему джерела (невірний токен, некоректні дані) — для діагностики."""
        if source not in SESSION_SOURCES:
            return
        with self.lock:
            st = self._stat(source)
            st["error_at"], st["error"] = self.clock(), clean_text(error, 80)

    # ------------------------------------------------- v2.4: автопідхоплення --
    def mark_resumable(self, sid, agent, started, last_seen=None) -> bool:
        """Позначає сесію, чиє завдання почалося до перезапуску трекера (напр. незакритий рядок stats.db).
        Повертає True, якщо сесію додано в очікувані."""
        name = normalize_name(agent)
        if not name or not isinstance(sid, str) or not SESSION_RE.match(sid):
            return False
        with self.lock:
            now = self.clock()
            if sid in self.sessions or sid in self.restore_dead:
                return False
            try:
                started = min(float(started), now)
                last = min(float(last_seen), now) if last_seen is not None else now
            except (TypeError, ValueError):
                return False
            if now - last > RESUME_TTL:
                return False          # остання ознака життя надто давня — не підхоплюємо
            self.resumable[sid] = (name, started, now + RESUME_TTL, max(last, started))
            return True

    def _expire_resumable(self, now: float) -> None:
        for sid, (agent, _, until, _last) in list(self.resumable.items()):
            if now > until:
                self.resumable.pop(sid, None)
                self._rec("orphan_close", sid)
                self._note(f"{agent}: сесія {sid[:12]} не продовжилась після перезапуску трекера")

    def set_available(self, agent: str, source: str, hold: float, available: bool = True) -> None:
        """Реєструє імпульсне джерело агента (напр. files для CLAUDE)."""
        with self.lock:
            a = self._agent(agent)
            if a is None:
                return
            if source not in a.estimated:
                a.estimated[source] = Estimated(source, hold)
            a.estimated[source].hold = hold
            a.available = available or a.available

    # ----------------------------------------------------- імпульсні джерела --
    def touch_estimated(self, name, source: str, ts: float | None = None, detail: str = "",
                        hold: float | None = None, default_hold: float = 20.0) -> str | None:
        n = normalize_name(name)
        if not n:
            return None
        now = self.clock()
        ts = now if ts is None else min(float(ts), now)
        with self.lock:
            a = self._agent(n)
            if a is None:
                return None
            est = a.estimated.get(source)
            if est is None:
                est = a.estimated[source] = Estimated(source, hold or default_hold)
            est.touch(ts, clean_text(detail), hold if source == "api" else None)
        return n

    # --------------------------------------------------------- сесійні події --
    def apply_event(self, data: dict) -> dict:
        """Застосовує подію життєвого циклу. Кидає EventError на некоректних даних.
        Повертає {"ok": True, "agent": ..., "session": ..., "duplicate"/"late": bool}."""
        if not isinstance(data, dict):
            raise EventError("очікується JSON-об'єкт")
        etype = data.get("event") or data.get("type")
        if etype not in EVENT_TYPES:
            raise EventError(f"event: одне з {sorted(EVENT_TYPES)}")
        agent = normalize_name(data.get("agent") or SOURCE_AGENT.get(data.get("source")))
        if not agent:
            raise EventError("agent: очікується ім'я 1-16 символів [A-Z0-9_- ]")
        sid = data.get("session_id") or data.get("session")
        if not isinstance(sid, str) or not SESSION_RE.match(sid):
            raise EventError("session_id: 1-128 символів [A-Za-z0-9_-.:]")
        source = data.get("source") or "event-api"
        if source not in SESSION_SOURCES:
            raise EventError(f"source: одне з {sorted(SESSION_SOURCES)}")
        if source in SOURCE_AGENT and agent != SOURCE_AGENT[source]:
            raise EventError(f"source {source} належить агенту {SOURCE_AGENT[source]}")
        task_id = data.get("task_id")
        task_id = task_id if isinstance(task_id, str) and SESSION_RE.match(task_id) else ""
        model = clean_text(data.get("model"), 40) if isinstance(data.get("model"), str) else ""
        event_id = data.get("event_id")
        if event_id is not None and (not isinstance(event_id, str) or not SESSION_RE.match(event_id)):
            raise EventError("event_id: 1-128 символів [A-Za-z0-9_-.:]")
        now = self.clock()
        ts = data.get("ts")
        if ts is None:
            ts = now
        else:
            if isinstance(ts, bool) or not isinstance(ts, (int, float)):
                raise EventError("ts: число (секунди або мілісекунди Unix)")
            ts = float(ts)
            if ts > 1e12:          # мілісекунди
                ts /= 1000.0
            if abs(ts - now) > 86400:
                ts = now           # годинник явно не той — довіряємо серверу
            ts = min(ts, now)
        pid = data.get("pid")
        if pid is not None and (isinstance(pid, bool) or not isinstance(pid, int) or not 0 < pid < 2 ** 31):
            raise EventError("pid: додатне ціле")
        pid_ctime = data.get("pid_ctime")
        if pid_ctime is not None and (isinstance(pid_ctime, bool) or not isinstance(pid_ctime, (int, float))):
            pid_ctime = None
        tool = clean_text(data.get("tool"), 40)
        tool_id = data.get("tool_id")
        tool_id = tool_id if isinstance(tool_id, str) and SESSION_RE.match(tool_id) else ""
        detail = clean_text(data.get("detail"), 60)
        transcript = data.get("transcript")
        transcript = transcript if isinstance(transcript, str) and 0 < len(transcript) < 1024 else None
        busy = data.get("busy")     # для heartbeat: авторитетний поточний стан клієнта (браузер)
        background = data.get("background")   # Stop: кількість фонових задач (якщо відома)
        background = background if isinstance(background, int) and not isinstance(background, bool) else None

        with self.lock:
            if event_id:
                key = f"{sid}/{event_id}"
                if key in self.seen:
                    return {"ok": True, "duplicate": True, "agent": agent, "session": sid}
                self.seen[key] = now
                while len(self.seen) > DEDUP_SIZE:
                    self.seen.popitem(last=False)

            a = self._agent(agent)
            if a is None:
                raise EventError("забагато агентів")
            s = self.sessions.get(sid)
            if s is not None and s.agent != agent:
                raise EventError("session_id уже належить іншому агенту")
            if s is None or s.ended:
                if etype == "session_end":
                    return {"ok": True, "agent": agent, "session": sid, "ignored": "unknown session"}
                if len(self.sessions) >= MAX_SESSIONS:
                    self._gc(now, force=True)
                    if len(self.sessions) >= MAX_SESSIONS:
                        raise EventError("забагато сесій")
                s = self.sessions[sid] = Session(sid, agent, source, now)
                self._note(f"{agent}: нова сесія {sid[:12]} ({SOURCES[source][2]})")
                pend = self.resumable.pop(sid, None)
            else:
                pend = None
            was_busy, was_task = s.busy, s.task_active and not s.implicit
            ets = min(float(ts), now)
            if pend is not None:
                if pend[0] == agent and etype in RESUME_EVENTS and source != "browser":
                    if ets - pend[3] <= WATCHDOG_SILENCE:
                        # v2.4: завдання почалося до перезапуску трекера, живий процес працює далі:
                        # явне завдання з початковим стартом (_track продовжить незакритий рядок статистики)
                        s.task_active, s.task_started, s.implicit = True, pend[1], False
                        self._note(f"{agent}: сесію {sid[:12]} підхоплено посеред завдання (після перезапуску)")
                    else:
                        # v2.7: між останньою ознакою життя й цією подією — тиша, довша за watchdog:
                        # старий рядок закривається за останньою подією, робота триває новим завданням
                        self._rec("orphan_close", sid)
                        s.task_active, s.task_started, s.implicit = True, ets, False
                        self._note(f"{agent}: сесія {sid[:12]} продовжує роботу після паузи — нове завдання")
                    s.detail = "продовжує завдання"
                else:
                    self._rec("orphan_close", sid)   # нове завдання / нова сесія — старий рядок закриваємо
            restart, tool_added, end_status = False, False, "completed"
            if pid and (s.pid != pid):
                s.pid, s.pid_ctime = pid, (float(pid_ctime) if pid_ctime is not None else None)
            if transcript:
                s.transcript = transcript
            if isinstance(data.get("client"), str):
                s.client = clean_text(data.get("client"), 24)
            if model:
                s.model = model

            late = ts < s.last_ts - LATE_TOLERANCE
            if (etype in ("task_end", "task_cancel") and task_id and s.task_id and task_id != s.task_id
                    and s.task_active):
                late = True        # v3.1: кінець ІНШОГО (старого) завдання не закриває поточне
            real = etype in REAL_EVENTS or (etype == "heartbeat" and busy is True)
            if etype in LIFECYCLE_EVENTS:
                s.stalled = False
            elif s.stalled and not late and not s.busy and real and etype != "subagent_end":
                # v2.7: watchdog закрив завдання, але живий процес знову працює — нове явне завдання з цієї події
                s.task_active, s.task_started, s.implicit, s.stalled = True, ets, False, False
                s.detail = "продовжує завдання"
                self._note(f"{agent}: сесія {sid[:12]} знову працює (після watchdog) — нове завдання")
            if real and not late:
                s.last_real = max(s.last_real, ets)
            s.last_event = now
            a.last_exact = now
            if source != "browser":
                a.last_strict = now
            a.last_source = source
            st = self._stat(source)
            st["last_ok"] = now
            self.dirty = True
            if not late:
                s.last_ts = ts

            if etype == "session_start":
                pass
            elif etype == "task_start":
                if late:
                    if s.task_active and s.task_started and ts < s.task_started:
                        s.task_started = ts           # запізнілий початок того ж завдання
                else:
                    # новий запит = нове завдання: таймер із нуля (навіть якщо попереднє
                    # було перерване без жодної події — напр. Esc під час генерації)
                    restart = was_busy
                    s.task_active, s.task_started, s.implicit = True, ts, False
                    s.task_id = task_id
                    s.tools.clear()
                    s.waiting = s.thinking = False
                    s.error_at = 0.0
                    s.detail = detail or "виконує завдання"
            elif etype in ("task_end", "task_cancel", "idle"):
                if not late:
                    s.end_task()
                    if etype == "idle" or background == 0:
                        s.subagents.clear()           # idle_prompt: фонових агентів уже немає
                    s.detail = detail or ("перервано" if etype == "task_cancel" else "завершено")
                    if etype == "task_cancel":
                        end_status = "cancelled"
            elif etype == "tool_start":
                if tool_id and tool_id in s.closed_tools:
                    s.closed_tools.pop(tool_id)       # асинхронні hooks: кінець прийшов раніше за початок
                elif not late:
                    if not s.task_active:             # інструмент поза запитом (напр. фоновий субагент)
                        s.task_active, s.task_started, s.implicit = True, ts, True
                    s.tool_seq += 1
                    s.tools[tool_id or f"{tool or 'tool'}#{s.tool_seq}"] = (tool or "інструмент", ts)
                    tool_added = True
                    s.waiting = False
                    s.detail = tool or "інструмент"
            elif etype == "tool_end":
                # навіть запізнілий tool_end безпечний: лише закриває інструмент
                if tool_id and tool_id in s.tools:
                    s.tools.pop(tool_id)
                elif tool_id:
                    s.closed_tools[tool_id] = None
                    while len(s.closed_tools) > 64:
                        s.closed_tools.popitem(last=False)
                elif s.tools:
                    match = next((k for k, v in s.tools.items() if tool and v[0] == tool), None)
                    s.tools.pop(match if match else next(iter(s.tools)))
                s.waiting = False
                if s.implicit and not s.tools:
                    s.end_task()                      # неявне завдання (фоновий інструмент) завершилось
                    s.detail = "завершено"
                elif not late and s.task_active and not s.tools:
                    s.detail = "обробляє результат"
            elif etype == "subagent_start":
                if not late:
                    key = tool_id or f"agent#{s.tool_seq + 1}"
                    s.tool_seq += 1
                    if len(s.subagents) < MAX_SUBAGENTS:
                        s.subagents[key] = (tool or "субагент", ts)
                    s.detail = f"субагент: {tool}" if tool else "субагент"
            elif etype == "subagent_end":
                if tool_id and tool_id in s.subagents:
                    s.subagents.pop(tool_id)
                elif s.subagents and not tool_id:
                    s.subagents.popitem(last=False)
            elif etype == "waiting":
                if not late:
                    if not s.task_active:
                        s.task_active, s.task_started = True, ts
                    s.waiting = True
                    s.detail = detail or "чекає дозволу"
            elif etype == "thinking":
                if not late:
                    if not s.task_active:
                        s.task_active, s.task_started = True, ts
                    s.thinking = True
            elif etype == "heartbeat":
                if not late and isinstance(busy, bool):
                    if busy and not s.task_active:
                        s.task_active, s.task_started = True, ts
                        s.detail = detail or "генерує відповідь"
                    elif not busy and s.task_active:
                        s.end_task()
                        s.detail = "завершено"
            elif etype == "session_end":
                s.end_task()
                s.subagents.clear()
                s.ended = True
                end_status = "cancelled"          # вихід посеред завдання
                s.detail = detail or "сесію завершено"
                self.sessions.pop(sid, None)
                a.last_detail = s.detail
                self._note(f"{agent}: сесія {sid[:12]} завершена")
            elif etype == "error":
                if not late:
                    s.end_task()
                    s.error_at = now
                    s.error_detail = detail or "помилка"
                    a.error_at, a.error_detail = now, s.error_detail
                    s.detail = s.error_detail
                    end_status = "error"
            if source == "browser" and (was_busy or s.busy):
                a.browser_busy_at = now        # v2.3: межа «поглинання» імпульсів вікна (див. _snapshot)
            self._track(s, was_busy, ts, end_status, restart,
                        "cancelled" if was_task else "completed", tool_added)
            return {"ok": True, "agent": agent, "session": sid, "late": late,
                    "state": s.state() if not s.ended else IDLE}

    # ------------------------------------------------------- життєздатність --
    def _probe_interrupt(self, s: Session, now: float, mtime: float | None) -> None:
        """Esc у Claude Code не викликає hooks: шукаємо структурну ознаку в транскрипті."""
        if (self.transcript_probe is None or not s.transcript or not s.task_active
                or s.source != "claude-hooks" or not mtime):
            return
        # транскрипт змінився ПІСЛЯ останньої hook-події і вже «відстоявся»
        if mtime <= s.last_event + 0.2 or now - mtime < PROBE_SETTLE or mtime == s.probed:
            return
        s.probed = mtime
        try:
            hit = self.transcript_probe(s.transcript)
        except Exception:
            hit = False
        if hit:
            was_busy = s.busy
            s.end_task()
            self._track(s, was_busy, mtime, "cancelled")
            s.detail = "перервано (Esc)"
            self.dirty = True
            self._note(f"{s.agent}: сесія {s.id[:12]} — завдання перервано користувачем")

    def _gc(self, now: float, force: bool = False) -> None:
        """Перевіряє життєздатність сесій. Викликається під lock."""
        if self.resumable:
            self._expire_resumable(now)
        for sid, s in list(self.sessions.items()):
            dead_reason = None
            alive = None
            if s.pid and self.pid_alive is not None:
                alive = self.pid_alive(s.pid, s.pid_ctime)
                if alive is False:
                    dead_reason = "процес завершився"
            if dead_reason is None and s.source == "browser":
                if now - s.last_event > BROWSER_TTL:
                    dead_reason = "немає зв'язку з вкладкою"
                else:
                    self._watchdog(s, now, None)   # v2.7: вкладка жива, але генерація не підтверджується
            elif dead_reason is None:
                fresh = s.last_event
                mtime = None
                if s.transcript and self.file_mtime is not None:
                    mtime = self.file_mtime(s.transcript)
                    if mtime:
                        fresh = max(fresh, min(mtime, now))
                self._probe_interrupt(s, now, mtime)
                idle_for = now - fresh
                self._watchdog(s, now, mtime)   # v2.7: 90 с без реальних ознак роботи — завдання закривається
                if s.subagents and idle_for > SUBAGENT_STALE:
                    was_busy = s.busy
                    s.subagents.clear()
                    self._track(s, was_busy, fresh, "completed")
                    self._note(f"{s.agent}: сесія {sid[:12]} — субагенти без подій, вважаються завершеними")
                if s.task_active:
                    # v2.7: виняток «живий PID + відкритий інструмент = вічно» прибрано (див. _watchdog)
                    limit = TOOL_STALE if s.tools else TASK_STALE
                    if idle_for > limit:
                        was_busy = s.busy
                        s.end_task()
                        # час роботи — лише до останньої ознаки життя, не до моменту виявлення
                        self._track(s, was_busy, fresh, "completed")
                        s.detail = "немає подій — завдання вважається завершеним"
                        self.dirty = True
                        self._note(f"{s.agent}: сесія {sid[:12]} — завдання застаріло")
                elif not s.subagents and alive is not True and idle_for > SESSION_IDLE_TTL:
                    dead_reason = "давно неактивна"
            if force and dead_reason is None and not s.busy and alive is not True:
                dead_reason = "очищення"
            if dead_reason:
                a = self.agents.get(s.agent)
                if s.busy and dead_reason == "процес завершився" and a is not None:
                    a.error_at, a.error_detail = now, "аварійне завершення сесії"
                if s.busy:
                    crashed = dead_reason == "процес завершився"
                    self._rec("task_end", s.id, now if crashed else s.last_event, "error" if crashed else "cancelled")
                if dead_reason in ("процес завершився", "немає зв'язку з вкладкою"):
                    st = self._stat(s.source)
                    st["lost_at"], st["lost_reason"] = now, dead_reason
                self.sessions.pop(sid, None)
                self.dirty = True
                self._note(f"{s.agent}: сесія {sid[:12]} закрита ({dead_reason})")

    def _last_real(self, s: Session, now: float, mtime: float | None) -> float:
        """v2.7: остання реальна ознака роботи зайнятої сесії (подія або зміна транскрипту)."""
        last = s.last_real or s.last_event
        if s.task_active and s.task_started:
            last = max(last, min(s.task_started, now))
        for _name, t0 in list(s.tools.values()) + list(s.subagents.values()):
            last = max(last, min(t0, now))
        if mtime:
            m = min(mtime, now)
            if m > last:
                last = m
                self._rec("task_touch", s.id, m)   # статистика бачить ту саму ознаку життя
        return last

    def _watchdog(self, s: Session, now: float, mtime: float | None) -> bool:
        """v2.7: зайнята сесія без реальних ознак роботи понад WATCHDOG_SILENCE — завдання закривається
        за часом ОСТАННЬОЇ ознаки (не моменту виявлення), сесія стає «призупиненою». True — спрацював."""
        if not s.busy:
            return False
        last = self._last_real(s, now, mtime)
        if now - last <= (WATCHDOG_SILENCE_EXPLICIT if s.source in EXPLICIT_SOURCES else WATCHDOG_SILENCE):
            return False
        was_busy = s.busy
        s.end_task()
        s.subagents.clear()
        s.stalled = True
        self._track(s, was_busy, last, "completed")
        s.detail = f"немає подій {int(WATCHDOG_SILENCE)} с — завдання закрито"
        self.dirty = True
        self._note(f"{s.agent}: сесія {s.id[:12]} — watchdog: {int(now - last)} с без подій, завдання закрито")
        return True

    def reset_agent(self, name) -> dict:
        """v2.7: ручне скидання завислого стану агента (кнопка «Скинути завислу сесію»).
        Зайняті сесії закриваються за останньою реальною ознакою роботи (status cancelled), завдання,
        що очікували підхоплення після перезапуску, — закриваються, імпульси до цього моменту ігноруються."""
        n = normalize_name(name)
        if not n:
            raise EventError("agent: очікується ім'я 1-16 символів [A-Z0-9_- ]")
        with self.lock:
            now = self.clock()
            a = self.agents.get(n)
            if a is None:
                raise EventError("невідомий агент")
            closed = 0
            for s in self.sessions.values():
                if s.agent != n:
                    continue
                s.error_at = 0.0
                if not s.busy:
                    continue
                was_busy = s.busy
                last = min(s.last_real or s.last_event, now)
                if s.task_active and s.task_started:
                    last = max(last, min(s.task_started, now))
                s.end_task()
                s.subagents.clear()
                s.stalled = True
                self._track(s, was_busy, last, "cancelled")
                s.detail = "скинуто вручну"
                closed += 1
            for sid, item in list(self.resumable.items()):
                if item[0] == n:
                    self.resumable.pop(sid, None)
                    self._rec("orphan_close", sid)
                    closed += 1
            a.reset_at = now
            a.error_at = 0.0
            self.dirty = True
            self._note(f"{n}: стан скинуто вручну (закрито завдань: {closed})")
            return {"ok": True, "agent": n, "closed": closed}

    def check_liveness(self) -> None:
        with self.lock:
            self._gc(self.clock())

    # --------------------------------------------------------- збереження --
    def dump(self) -> list[dict]:
        """Сесії, які варто відновити після перезапуску трекера (hooks із відомим PID)."""
        with self.lock:
            self.dirty = False
            return [s.to_dict() for s in self.sessions.values() if s.source in PERSIST_SOURCES and (s.pid or s.source in EXPLICIT_SOURCES)]

    def restore(self, items) -> int:
        """Відновлює сесії, чиї процеси-власники досі живі. Повертає кількість відновлених."""
        if not isinstance(items, list):
            return 0
        n = 0
        with self.lock:
            now = self.clock()
            for d in items[:MAX_SESSIONS]:
                try:
                    sid, agent, source, pid = d["id"], normalize_name(d["agent"]), d["source"], d.get("pid")
                    if (not isinstance(sid, str) or not SESSION_RE.match(sid) or not agent
                            or source not in PERSIST_SOURCES or sid in self.sessions
                            or (not isinstance(pid, int) and source not in EXPLICIT_SOURCES)):
                        continue
                    # v3.1: клієнти без відомого PID (застосунок / IDE) — живучість невідома, завдання чекає першої події
                    alive = (self.pid_alive(pid, d.get("pid_ctime"))
                             if self.pid_alive is not None and isinstance(pid, int) else None)
                    if alive is not True:
                        if alive is False:
                            self.restore_dead.add(sid)
                        elif d.get("task_active") and d.get("task_started") is not None:
                            # v2.4: живучість невідома — чекаємо першої події завдання від процесу
                            started = min(float(d["task_started"]), now)
                            seen = min(float(d.get("last_real") or d.get("last_event") or started), now)
                            self.resumable[sid] = (agent, started, now + RESUME_TTL, max(seen, started))
                        continue
                    a = self._agent(agent)
                    if a is None:
                        continue
                    s = Session(sid, agent, source, float(d.get("created") or now))
                    s.pid, s.pid_ctime = pid, d.get("pid_ctime")
                    s.transcript = d.get("transcript") if isinstance(d.get("transcript"), str) else None
                    s.last_event = min(float(d.get("last_event") or now), now)
                    s.last_ts = float(d.get("last_ts") or 0.0)
                    s.last_real = min(float(d.get("last_real") or s.last_event), now)
                    s.task_active = bool(d.get("task_active"))
                    s.task_started = d.get("task_started") if s.task_active else None
                    s.detail = clean_text(d.get("detail"), 60)
                    s.client = clean_text(d.get("client"), 24)
                    s.task_id, s.model = clean_text(d.get("task_id"), 128), clean_text(d.get("model"), 40)
                    for k, name, t in (d.get("tools") or [])[:MAX_SUBAGENTS]:
                        s.tools[str(k)] = (clean_text(name, 40), float(t))
                    for k, name, t in (d.get("subagents") or [])[:MAX_SUBAGENTS]:
                        s.subagents[str(k)] = (clean_text(name, 40), float(t))
                    if s.busy and now - max(s.last_real, s.last_event) > (
                            WATCHDOG_SILENCE_EXPLICIT if source in EXPLICIT_SOURCES else WATCHDOG_SILENCE):
                        # v2.7: живий, але простоюючий процес (термінал / VS Code) — не генерація: без свіжої
                        # події завдання не відновлюємо (незакритий рядок stats.db закриється за останньою подією)
                        s.end_task()
                        s.subagents.clear()
                        s.stalled = True
                        s.detail = "простоює (після перезапуску трекера)"
                    self.sessions[sid] = s
                    if s.busy:          # статистика підхоплює незакритий рядок попереднього запуску
                        self._rec("task_begin", sid, agent, source, s.confidence, s.started())
                    a.last_exact, a.last_source = now, source
                    if source != "browser":
                        a.last_strict = now
                    n += 1
                    self._note(f"{agent}: сесію {sid[:12]} відновлено після перезапуску трекера")
                except (KeyError, TypeError, ValueError):
                    continue
        return n

    # --------------------------------------------------------------- знімок --
    def _snapshot(self, a: AgentInfo, now: float) -> dict:
        sessions = [s for s in self.sessions.values() if s.agent == a.name]
        active = [s for s in sessions if s.busy]
        # v2.3 — гібридний трекінг. Hooks/API-сесії (навіть вільні) придушують імпульсні джерела, як і раніше.
        # Браузерна вкладка — лише поки в ній ПРЯМО ЗАРАЗ іде генерація: відкрита порожня вкладка
        # (сесій 0/1) не вимикає резервне відстеження десктопного додатка (Enter/клік у вікні).
        strict = [s for s in sessions if s.source != "browser"]
        suppress = bool(strict) or bool(a.last_strict and now - a.last_strict < EXACT_SUPPRESS)
        if any(s.busy for s in sessions if s.source == "browser"):
            a.browser_busy_at = now

        state, started, detail, source, conf, tool = IDLE, None, "", None, None, ""
        client = model = ""
        est_driver = None
        last_event = max([s.last_event for s in sessions] + [a.last_exact or 0.0]) or None
        background = sum(len(s.subagents) for s in sessions)
        if active:
            best = max(active, key=lambda s: (STATE_PRIORITY.get(s.state(), 0), s.priority))
            state = best.state()
            started = min(s.started() for s in active)
            detail = best.detail
            client, model = best.client, best.model
            if best.tools:
                tool = next(reversed(best.tools.values()))[0]
            top = max(active, key=lambda s: s.priority)
            source, conf = top.source, top.confidence
        else:
            err_at = max([a.error_at] + [s.error_at for s in sessions])
            if err_at and now - err_at < ERROR_SHOW:
                state, detail = ERROR, a.error_detail or "помилка"
                src = sessions[0].source if sessions else (a.last_source or None)
                source, conf = src, SOURCES.get(src, (EXACT,))[0] if src else EXACT
            elif sessions:
                top = max(sessions, key=lambda s: s.priority)
                source, conf, detail = top.source, top.confidence, top.detail
            elif a.last_source:
                # сесій зараз немає, але сесійне джерело підключене (уже надсилало події)
                source, conf, detail = a.last_source, SOURCES[a.last_source][0], a.last_detail
            if state == IDLE and not suppress:
                # імпульси, що сталися до/під час браузерної генерації, вже «поглинуті» точним джерелом
                # (Enter, що надіслав запит у вкладці, не має тримати агента після task_end)
                live = [e for e in a.estimated.values()
                        if e.active(now) and e.last > a.browser_busy_at and e.last > a.reset_at]
                if live:
                    e = max(live, key=lambda e: e.last)
                    state, started, detail, source, conf = WORKING, e.streak_start or e.last, e.detail, e.source, ESTIMATED
                    est_driver = e
            if source is None:
                # нічого не відбувається: показуємо, яким джерелом агент відстежується
                if a.estimated:
                    e = max(a.estimated.values(), key=lambda e: e.last)
                    source, conf = e.source, ESTIMATED
                    if not detail:
                        detail = e.detail
        available = (a.available or bool(sessions) or bool(a.last_source)
                     or any(e.last for e in a.estimated.values()))
        if state == IDLE and not available:
            state = OFFLINE
        self._track_estimated(a, est_driver, now)

        est_last = max([e.last for e in a.estimated.values()] + [0.0])
        last_any = max(last_event or 0.0, est_last) or None
        working = state in BUSY_STATES
        est_hold = 0.0
        seconds_left = 0.0
        if working and source in a.estimated and not active:
            e = a.estimated[source]
            est_hold = e.hold
            seconds_left = max(0.0, e.hold - (now - e.last))
        return {
            # --- сумісність v2.0 ---
            "working": working,
            "state": state,
            "last_activity": last_any,
            "seconds_ago": round(max(now - last_any, 0.0), 1) if last_any else None,
            "seconds_left": round(seconds_left, 1),
            "hold": est_hold,
            "source": source or "none",
            "detail": detail,
            # --- v2.1 ---
            "confidence": conf or ESTIMATED,
            "source_label": SOURCES.get(source, (None, None, "немає"))[2] if source else "немає джерела",
            "task_started": started,
            "task_duration": round(max(0.0, now - started), 1) if started else 0.0,
            "last_event": last_event,
            "active_sessions": len(active),
            "sessions": len(sessions),
            "tool": tool,
            # --- v2.1.1 ---
            "subagents": background,
            # --- v3.1: клієнт (джерело) окремо від агента; модель — лише підтверджена самим клієнтом ---
            "client": client,
            "model": model,
            "active_sources": sorted({SOURCES[s.source][2] for s in active}),
            "agent_sources": sorted({SOURCES[s.source][2] for s in sessions if s.source != "browser"}),
        }

    def snapshot(self) -> dict:
        with self.lock:
            now = self.clock()
            self._gc(now)
            out = {}
            for name, a in self.agents.items():
                snap = self._snapshot(a, now)
                if snap["state"] != a.reported_state:
                    self._note(f"{name} -> {snap['state']}" + (f" ({snap['detail']})" if snap["detail"] else "")
                               + f" [{snap['confidence']}]")
                    a.reported_state = snap["state"]
                out[name] = snap
            return out

    def source_report(self) -> dict:
        """Для діагностики інтеграцій: живі сесії та статистика кожного сесійного джерела."""
        with self.lock:
            now = self.clock()
            out = {}
            for src in SESSION_SOURCES:
                st = dict(self._stat(src))
                st["live"] = sum(1 for s in self.sessions.values() if s.source == src)
                st["busy"] = sum(1 for s in self.sessions.values() if s.source == src and s.busy)
                st["now"] = now
                out[src] = st
            return out

    def session_list(self) -> list[dict]:
        with self.lock:
            now = self.clock()
            return [{"session_id": s.id, "agent": s.agent, "source": s.source, "state": s.state(),
                     "task_started": s.task_started, "last_event": s.last_event,
                     "idle_for": round(now - s.last_event, 1), "tools": len(s.tools),
                     "subagents": len(s.subagents), "pid": s.pid, "client": s.client}
                    for s in self.sessions.values()]

    def drain_log(self) -> list[str]:
        with self.lock:
            out, self.log = self.log, []
            return out
