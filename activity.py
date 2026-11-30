# -*- coding: utf-8 -*-
"""
AI OFFICE v2.1 — модель активності ШІ-агентів (без HTTP, без рендерингу).

Два класи джерел:
  * точні (exact)    — явні події життєвого циклу: hooks Claude Code / Gemini CLI,
                       браузерне розширення. Мають сесії з ідентифікаторами.
  * приблизні (estimated) — резервні евристики: зміна файлів у ~/.claude,
                       Enter/клік у вікні ChatGPT/Gemini, старий POST /api/activity.

Правила:
  * Агент WORKING, доки хоча б одна його точна сесія має активне завдання.
    Завершення однієї сесії не скидає агента в IDLE, якщо інша ще працює.
  * Приблизні джерела ігноруються, поки в агента є жива точна сесія
    (і ще EXACT_SUPPRESS секунд після останньої точної події).
  * Життєздатність сесії: PID процесу-власника (якщо відомий), heartbeat
    (браузер), або давність подій/транскрипту (запасний варіант).

Модуль потокобезпечний: усі публічні методи ActivityModel беруть self.lock.
Час інжектується (clock), тож логіку можна тестувати без реального очікування.
"""
from __future__ import annotations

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
               "waiting", "thinking", "heartbeat", "session_end", "error"}

# --- джерела ---
SOURCES = {
    # назва: (рівень довіри, пріоритет, людська назва)
    "claude-hooks": (EXACT, 3, "Claude Code hooks"),
    "gemini-hooks": (EXACT, 3, "Gemini CLI hooks"),
    "browser": (EXACT, 2, "браузерне розширення"),
    "event-api": (EXACT, 2, "API подій"),
    "files": (ESTIMATED, 1, "~/.claude (файли)"),
    "window": (ESTIMATED, 1, "вікно (Enter/клік)"),
    "api": (ESTIMATED, 1, "API активності"),
}

# --- таймінги (с) ---
EXACT_SUPPRESS = 120.0       # після останньої точної події приблизні джерела ще ігноруються
BROWSER_TTL = 45.0           # браузерна сесія без heartbeat — вкладку закрито/зв'язок втрачено
TASK_STALE = 20 * 60.0       # активне завдання без жодних подій і без відкритих інструментів
TOOL_STALE = 2 * 60 * 60.0   # відкритий інструмент без PID-контролю (напр. довга збірка)
SESSION_IDLE_TTL = 6 * 3600.0  # неактивна сесія без PID — забуваємо
ERROR_SHOW = 20.0            # скільки показувати ERROR після помилки/аварії
DEDUP_SIZE = 4096
MAX_SESSIONS = 64
MAX_AGENTS = 32
LATE_TOLERANCE = 0.0         # подія з ts < останнього ts сесії вважається запізнілою

ALIASES = {"CHATGPT": "GPT", "OPENAI": "GPT", "CLAUDE CODE": "CLAUDE", "CLAUDE-CODE": "CLAUDE", "BARD": "GEMINI"}
NAME_RE = re.compile(r"^[A-Z0-9_\- ]{1,16}$")
SESSION_RE = re.compile(r"^[A-Za-z0-9_\-.:]{1,128}$")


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


class EventError(ValueError):
    pass


class Session:
    __slots__ = ("id", "agent", "source", "pid", "pid_ctime", "transcript", "created", "last_event", "last_ts",
                 "task_active", "task_started", "tools", "waiting", "thinking", "detail", "client", "ended",
                 "error_at", "error_detail", "tool_seq", "closed_tools")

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

    @property
    def priority(self) -> int:
        return SOURCES.get(self.source, (EXACT, 2, ""))[1]

    def state(self) -> str:
        if not self.task_active:
            return IDLE
        if self.tools:
            return TOOL_USE
        if self.waiting:
            return WAITING
        if self.thinking:
            return THINKING
        return WORKING

    def end_task(self) -> None:
        self.task_active = False
        self.task_started = None
        self.tools.clear()
        self.waiting = self.thinking = False


class Estimated:
    """Приблизне джерело одного агента: «активність була о ts, тримати hold секунд»."""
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
        self.last_exact = 0.0            # остання точна подія (для придушення приблизних)
        self.last_source = ""            # точне джерело, яке востаннє надсилало події
        self.last_detail = ""
        self.error_at = 0.0
        self.error_detail = ""
        self.available = False           # чи є хоч одне ввімкнене джерело (для OFFLINE)
        self.reported_state = IDLE       # для логування переходів


class ActivityModel:
    def __init__(self, clock: Callable[[], float] = time.time,
                 pid_alive: Callable[[int, float | None], bool | None] | None = None,
                 file_mtime: Callable[[str], float | None] | None = None):
        self.clock = clock
        self.pid_alive = pid_alive        # (pid, ctime) -> True/False/None(невідомо)
        self.file_mtime = file_mtime      # шлях транскрипту -> mtime або None
        self.lock = threading.RLock()
        self.agents: dict[str, AgentInfo] = {}
        self.sessions: dict[str, Session] = {}
        self.seen: "OrderedDict[str, float]" = OrderedDict()
        self.log: list[str] = []          # короткий журнал подій для консолі (споживає tracker)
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

    def _note(self, text: str) -> None:
        self.log.append(text)
        if len(self.log) > 200:
            del self.log[:100]

    def set_available(self, agent: str, source: str, hold: float, available: bool = True) -> None:
        """Реєструє приблизне джерело агента (напр. files для CLAUDE)."""
        with self.lock:
            a = self._agent(agent)
            if a is None:
                return
            if source not in a.estimated:
                a.estimated[source] = Estimated(source, hold)
            a.estimated[source].hold = hold
            a.available = available or a.available

    # ----------------------------------------------------- приблизні джерела --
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

    # --------------------------------------------------------- точні події --
    def apply_event(self, data: dict) -> dict:
        """Застосовує подію життєвого циклу. Кидає EventError на некоректних даних.
        Повертає {"ok": True, "agent": ..., "session": ..., "duplicate"/"late": bool}."""
        if not isinstance(data, dict):
            raise EventError("очікується JSON-об'єкт")
        etype = data.get("event") or data.get("type")
        if etype not in EVENT_TYPES:
            raise EventError(f"event: одне з {sorted(EVENT_TYPES)}")
        agent = normalize_name(data.get("agent"))
        if not agent:
            raise EventError("agent: очікується ім'я 1-16 символів [A-Z0-9_- ]")
        sid = data.get("session_id") or data.get("session")
        if not isinstance(sid, str) or not SESSION_RE.match(sid):
            raise EventError("session_id: 1-128 символів [A-Za-z0-9_-.:]")
        source = data.get("source") or "event-api"
        if source not in SOURCES or SOURCES[source][0] != EXACT:
            raise EventError(f"source: одне з {[k for k, v in SOURCES.items() if v[0] == EXACT]}")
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
        busy = data.get("busy")     # для heartbeat: авторитетний стан клієнта (браузер)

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
            if pid and (s.pid != pid):
                s.pid, s.pid_ctime = pid, (float(pid_ctime) if pid_ctime is not None else None)
            if transcript:
                s.transcript = transcript
            if isinstance(data.get("client"), str):
                s.client = clean_text(data.get("client"), 24)

            late = ts < s.last_ts - LATE_TOLERANCE
            s.last_event = now
            a.last_exact = now
            a.last_source = source
            if not late:
                s.last_ts = ts

            if etype == "session_start":
                pass
            elif etype == "task_start":
                if late and s.task_active and s.task_started and ts < s.task_started:
                    s.task_started = ts               # запізнілий початок того ж завдання
                if not late:
                    if not s.task_active:
                        s.task_started = ts
                    s.task_active = True
                    s.tools.clear()
                    s.waiting = s.thinking = False
                    s.error_at = 0.0
                    s.detail = detail or "виконує завдання"
            elif etype in ("task_end", "task_cancel"):
                if not late:
                    s.end_task()
                    s.detail = detail or ("перервано" if etype == "task_cancel" else "завершено")
            elif etype == "tool_start":
                if tool_id and tool_id in s.closed_tools:
                    s.closed_tools.pop(tool_id)       # асинхронні hooks: кінець прийшов раніше за початок
                elif not late:
                    if not s.task_active:          # інструмент поза запитом (напр. фоновий субагент)
                        s.task_active, s.task_started = True, ts
                    s.tool_seq += 1
                    s.tools[tool_id or f"{tool or 'tool'}#{s.tool_seq}"] = (tool or "інструмент", ts)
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
                if not late and s.task_active and not s.tools:
                    s.detail = "обробляє результат"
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
                s.ended = True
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
            return {"ok": True, "agent": agent, "session": sid, "late": late,
                    "state": s.state() if not s.ended else IDLE}

    # ------------------------------------------------------- життєздатність --
    def _gc(self, now: float, force: bool = False) -> None:
        """Перевіряє життєздатність сесій. Викликається під lock."""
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
            elif dead_reason is None:
                fresh = s.last_event
                if s.transcript and self.file_mtime is not None:
                    m = self.file_mtime(s.transcript)
                    if m:
                        fresh = max(fresh, min(m, now))
                idle_for = now - fresh
                if s.task_active:
                    limit = TOOL_STALE if s.tools else TASK_STALE
                    if alive is True and s.tools:
                        limit = float("inf")     # процес живий і інструмент ще працює
                    if idle_for > limit:
                        s.end_task()
                        s.detail = "немає подій — завдання вважається завершеним"
                        self._note(f"{s.agent}: сесія {sid[:12]} — завдання застаріло")
                elif alive is not True and idle_for > SESSION_IDLE_TTL:
                    dead_reason = "давно неактивна"
            if force and dead_reason is None and not s.task_active and alive is not True:
                dead_reason = "очищення"
            if dead_reason:
                a = self.agents.get(s.agent)
                if s.task_active and dead_reason == "процес завершився" and a is not None:
                    a.error_at, a.error_detail = now, "аварійне завершення сесії"
                self.sessions.pop(sid, None)
                self._note(f"{s.agent}: сесія {sid[:12]} закрита ({dead_reason})")

    def check_liveness(self) -> None:
        with self.lock:
            self._gc(self.clock())

    # --------------------------------------------------------------- знімок --
    def _snapshot(self, a: AgentInfo, now: float) -> dict:
        sessions = [s for s in self.sessions.values() if s.agent == a.name]
        exact = [s for s in sessions if SOURCES.get(s.source, (EXACT,))[0] == EXACT]
        active = [s for s in exact if s.task_active]
        suppress = bool(exact) or (a.last_exact and now - a.last_exact < EXACT_SUPPRESS)

        state, started, detail, source, conf, tool = IDLE, None, "", None, None, ""
        last_event = max([s.last_event for s in exact] + [a.last_exact or 0.0]) or None
        if active:
            best = max(active, key=lambda s: (STATE_PRIORITY.get(s.state(), 0), s.priority))
            state = best.state()
            started = min(s.task_started or s.created for s in active)
            detail = best.detail
            if best.tools:
                tool = next(reversed(best.tools.values()))[0]
            top = max(active, key=lambda s: s.priority)
            source, conf = top.source, EXACT
        else:
            err_at = max([a.error_at] + [s.error_at for s in exact])
            if err_at and now - err_at < ERROR_SHOW:
                state, detail, conf = ERROR, a.error_detail or "помилка", EXACT
                source = exact[0].source if exact else None
            elif exact:
                top = max(exact, key=lambda s: s.priority)
                source, conf, detail = top.source, EXACT, top.detail
            elif a.last_source:
                # сесій зараз немає, але точне джерело підключене (hooks уже надсилали події)
                source, conf, detail = a.last_source, EXACT, a.last_detail
            if state == IDLE and not suppress:
                live = [e for e in a.estimated.values() if e.active(now)]
                if live:
                    e = max(live, key=lambda e: e.last)
                    state, started, detail, source, conf = WORKING, e.streak_start or e.last, e.detail, e.source, ESTIMATED
            if source is None:
                # нічого не відбувається: показуємо, яким джерелом агент відстежується
                if a.estimated:
                    e = max(a.estimated.values(), key=lambda e: e.last)
                    source, conf = e.source, ESTIMATED
                    if not detail:
                        detail = e.detail
        available = (a.available or bool(exact) or bool(a.last_source)
                     or any(e.last for e in a.estimated.values()))
        if state == IDLE and not available:
            state = OFFLINE

        est_last = max([e.last for e in a.estimated.values()] + [0.0])
        last_any = max(last_event or 0.0, est_last) or None
        working = state in BUSY_STATES
        est_hold = 0.0
        seconds_left = 0.0
        if working and conf == ESTIMATED:
            e = a.estimated.get(source)
            if e:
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
            "sessions": len(exact),
            "tool": tool,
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

    def session_list(self) -> list[dict]:
        with self.lock:
            now = self.clock()
            return [{"session_id": s.id, "agent": s.agent, "source": s.source, "state": s.state(),
                     "task_started": s.task_started, "last_event": s.last_event,
                     "idle_for": round(now - s.last_event, 1), "tools": len(s.tools),
                     "pid": s.pid, "client": s.client} for s in self.sessions.values()]

    def drain_log(self) -> list[str]:
        with self.lock:
            out, self.log = self.log, []
            return out
