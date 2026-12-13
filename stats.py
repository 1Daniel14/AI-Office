# -*- coding: utf-8 -*-
"""
AI OFFICE v2.2 — локальна історія активності агентів (SQLite) і агрегована статистика.

Що зберігається (лише технічні метадані, без текстів промптів/відповідей і вмісту інструментів):
  таблиця tasks — один рядок на «робочий епізод» (завдання) сесії:
    session_id, agent, source, accuracy (exact/estimated), start_ts, end_ts, last_ts,
    duration (с), tool_count, status (active/completed/cancelled/error), recovered.
  Сесія = session_id; одна сесія може мати кілька завдань (рядків).

Як потрапляють дані: ActivityModel (activity.py) викликає спостерігача StatsStore на переходах
«сесія зайнята ↔ вільна» (task_begin / task_end), на кожному інструменті (task_tool) і на кожній
події/heartbeat зайнятої сесії (task_touch). Імпульсні (приблизні) джерела записуються як
серії під ключем «~джерело:АГЕНТ».

Живі завдання тримаються в пам'яті й рахуються в статистиці до поточної секунди.
Відновлення після перезапуску/аварії трекера: рядки зі status='active' з попереднього запуску
  * «підхоплюються», якщо сесію відновлено (процес Claude/Gemini ще живий) — та сама зміна триває;
  * інакше закриваються за часом ОСТАННЬОЇ події/heartbeat (last_ts), status='error', recovered=1 —
    відпрацьований час не губиться, а час простою трекера не накручується.
  * v2.4: рядки, чиї сесії очікують автопідхоплення (ActivityModel.resumable), лишаються «сиротами»
    до першої події від живого процесу (тоді рядок продовжується) або до тайм-ауту (orphan_close).
  * v2.7: живе завдання сесійного джерела в агрегатах — не далі, ніж остання ознака життя + LIVE_CAP (90 с);
    якщо пауза перед підхопленням довша за watchdog — старий рядок закривається, робота йде новим рядком.

Кожна операція відкриває власне з'єднання й закриває його: файл бази не тримається відкритим
(безпечно для кількох потоків, тестів у тимчасових папках і резервного копіювання).
Модуль потокобезпечний (self.lock). Час інжектується (clock).
"""
from __future__ import annotations

import os
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path
from typing import Callable

SCHEMA_VERSION = 1
FLUSH_EVERY = 5.0            # с: як часто зберігати last_ts / tool_count живих завдань
LIVE_CAP = 90.0              # v2.7: живе завдання сесійного джерела рахується не далі, ніж last + 90 с
                             # (друга лінія захисту від фантомних годин — основна: watchdog activity.py)
STATUSES = ("completed", "cancelled", "error")
DAY = 86400.0

LABELS = {"CLAUDE": "Claude", "GEMINI": "Gemini", "GPT": "ChatGPT"}
DEFAULT_AGENTS = ("CLAUDE", "GEMINI", "GPT")
# v3.1: людські назви джерел (клієнтів) для розбивки «за клієнтом»; невідомі джерела показуються як є
SOURCE_LABELS = {"claude-hooks": "Claude Code", "gemini-hooks": "Gemini CLI", "antigravity-hooks": "Antigravity",
                 "codex-hooks": "Codex", "event-api": "API подій", "browser": "Браузер", "files": "Файли ~/.claude",
                 "window": "Вікно", "api": "API активності"}
PERIODS = (("today", "Сьогодні"), ("week", "За 7 днів"), ("all_time", "За весь час"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT    NOT NULL,
    agent       TEXT    NOT NULL,
    source      TEXT    NOT NULL,
    accuracy    TEXT    NOT NULL,
    start_ts    REAL    NOT NULL,
    end_ts      REAL,
    last_ts     REAL    NOT NULL,
    duration    REAL    NOT NULL DEFAULT 0,
    tool_count  INTEGER NOT NULL DEFAULT 0,
    status      TEXT    NOT NULL DEFAULT 'active',
    recovered   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tasks_end ON tasks(end_ts);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"""


def fmt_hms(sec) -> str:
    """Секунди -> «HH:MM:SS» (години можуть перевищувати 99)."""
    if sec is None:
        return "--:--:--"
    sec = max(0, int(sec))
    return f"{sec // 3600:02d}:{sec // 60 % 60:02d}:{sec % 60:02d}"


def agent_label(name: str) -> str:
    return LABELS.get(name, name)


def local_midnight(ts: float, days_back: int = 0) -> float:
    """Початок локальної доби (00:00) для ts, мінус days_back діб (з урахуванням переходу на літній час)."""
    t = time.localtime(ts)
    return time.mktime((t.tm_year, t.tm_mon, t.tm_mday - days_back, 0, 0, 0, 0, 0, -1))


def merge_intervals(items: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out: list[list[float]] = []
    for s, e in sorted(items):
        if e <= s:
            continue
        if out and s <= out[-1][1]:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [(s, e) for s, e in out]


def hour_histogram(intervals: list[tuple[float, float]], hist: list[float] | None = None) -> list[float]:
    """Розкладає інтервали по годинах доби (локальний час): 24 значення в секундах."""
    hist = hist if hist is not None else [0.0] * 24
    for s, e in intervals:
        t = s
        while t < e:
            lt = time.localtime(t)
            into = lt.tm_min * 60 + lt.tm_sec + (t - int(t))
            nxt = min(e, t - into + 3600.0)
            if nxt <= t:              # захист від нескінченного циклу на межі переходу часу
                nxt = min(e, t + 3600.0)
            hist[lt.tm_hour] += nxt - t
            t = nxt
    return hist


def peak_hour(hist: list[float]):
    best = max(range(24), key=lambda h: hist[h])
    return best if hist[best] > 0 else None


def hour_label(h) -> str:
    return f"{h:02d}:00–{(h + 1) % 24:02d}:00" if h is not None else "—"


class StatsStore:
    def __init__(self, path: Path | str, clock: Callable[[], float] = time.time):
        self.path = Path(path)
        self.clock = clock
        self.lock = threading.Lock()
        self.open: dict[str, dict] = {}       # key (session_id) -> живе завдання
        self.orphans: dict[str, dict] = {}    # незакриті рядки попереднього запуску
        self.last_flush = 0.0
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            self._init_db()
        except sqlite3.DatabaseError:
            # пошкоджений файл: відкладаємо вбік (не видаляємо) і починаємо нову історію
            bad = self.path.with_name(f"{self.path.name}.corrupt-{int(time.time())}")
            os.replace(self.path, bad)
            self._init_db()

    # ------------------------------------------------------------ база --
    def _connect(self) -> sqlite3.Connection:
        c = sqlite3.connect(str(self.path), timeout=5.0)
        try:
            c.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.Error:
            c.close()          # інакше файл лишається заблокованим (Windows)
            raise
        return c

    def _init_db(self) -> None:
        with closing(self._connect()) as c, c:
            c.executescript(SCHEMA)
            c.execute("INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)", (str(SCHEMA_VERSION),))
            rows = c.execute("SELECT id, session_id, agent, source, accuracy, start_ts, last_ts, tool_count "
                             "FROM tasks WHERE status='active'").fetchall()
        for rid, sid, agent, source, acc, start, last, tools in rows:
            self.orphans[sid] = {"id": rid, "agent": agent, "source": source, "accuracy": acc,
                                 "start": start, "last": max(last, start), "tools": tools, "dirty": False}

    # ------------------------------------------------- спостерігач моделі --
    def task_begin(self, key: str, agent: str, source: str, accuracy: str, start: float) -> None:
        now = self.clock()
        start = min(float(start), now)
        with self.lock:
            if key in self.open:
                return
            orphan = self.orphans.pop(key, None)
            if orphan is not None and orphan["agent"] == agent:
                # сесію відновлено після перезапуску трекера: продовжуємо той самий рядок
                orphan["dirty"] = True
                self.open[key] = orphan
                return
            if orphan is not None:
                self.orphans[key] = orphan
            with closing(self._connect()) as c, c:
                cur = c.execute("INSERT INTO tasks(session_id, agent, source, accuracy, start_ts, last_ts) "
                                "VALUES(?, ?, ?, ?, ?, ?)", (key, agent, source, accuracy, start, start))
                rid = cur.lastrowid
            self.open[key] = {"id": rid, "agent": agent, "source": source, "accuracy": accuracy,
                              "start": start, "last": start, "tools": 0, "dirty": False}

    def task_touch(self, key: str, ts: float) -> None:
        with self.lock:
            t = self.open.get(key)
            if t is not None and ts > t["last"]:
                t["last"] = min(float(ts), self.clock())
                t["dirty"] = True

    def task_tool(self, key: str) -> None:
        with self.lock:
            t = self.open.get(key)
            if t is not None:
                t["tools"] += 1
                t["dirty"] = True

    def task_end(self, key: str, end: float, status: str = "completed") -> None:
        if status not in STATUSES:
            status = "completed"
        with self.lock:
            t = self.open.pop(key, None)
            if t is None:
                return
            end = max(min(float(end), self.clock()), t["start"])
            with closing(self._connect()) as c, c:
                c.execute("UPDATE tasks SET end_ts=?, last_ts=?, duration=?, tool_count=?, status=? WHERE id=?",
                          (end, max(t["last"], end), end - t["start"], t["tools"], status, t["id"]))

    # --------------------------------------------------------- службове --
    def orphan_info(self) -> list[dict]:
        """v2.4: незакриті рядки попереднього запуску: [{key, agent, source, start, last}]."""
        with self.lock:
            return [{"key": k, "agent": t["agent"], "source": t["source"], "start": t["start"], "last": t["last"]}
                    for k, t in self.orphans.items()]

    def orphan_close(self, key: str) -> bool:
        """v2.4: закриває один незакритий рядок (сесія так і не продовжилась після перезапуску)."""
        with self.lock:
            t = self.orphans.pop(key, None)
            if t is None:
                return False
            with closing(self._connect()) as c, c:
                c.execute("UPDATE tasks SET end_ts=?, duration=?, status='error', recovered=1 WHERE id=?",
                          (t["last"], t["last"] - t["start"], t["id"]))
            return True

    def close_orphans(self, keep=()) -> int:
        """Закриває незакриті рядки попереднього запуску за часом останньої події (крім keep). Повертає кількість."""
        with self.lock:
            keep = set(keep)
            items = [t for k, t in self.orphans.items() if k not in keep]
            self.orphans = {k: t for k, t in self.orphans.items() if k in keep}
            if not items:
                return 0
            with closing(self._connect()) as c, c:
                for t in items:
                    c.execute("UPDATE tasks SET end_ts=?, duration=?, status='error', recovered=1 WHERE id=?",
                              (t["last"], t["last"] - t["start"], t["id"]))
            return len(items)

    def flush(self, force: bool = False) -> None:
        """Зберігає last_ts / tool_count живих завдань (щоб після аварії не губити відпрацьований час)."""
        now = self.clock()
        with self.lock:
            if not force and now - self.last_flush < FLUSH_EVERY:
                return
            self.last_flush = now
            dirty = [t for t in self.open.values() if t["dirty"]]
            if not dirty:
                return
            with closing(self._connect()) as c, c:
                for t in dirty:
                    c.execute("UPDATE tasks SET last_ts=?, tool_count=?, duration=? WHERE id=?",
                              (t["last"], t["tools"], t["last"] - t["start"], t["id"]))
                    t["dirty"] = False

    def active_keys(self) -> list[str]:
        with self.lock:
            return list(self.open)

    # ------------------------------------------------------- агрегація --
    def _rows(self, now: float) -> list[tuple]:
        """(agent, accuracy, start, end, tool_count, status, open, source) — закриті з бази + живі з пам'яті."""
        with closing(self._connect()) as c:
            q = c.execute("SELECT agent, accuracy, start_ts, end_ts, tool_count, status, source FROM tasks "
                          "WHERE status != 'active'")
            rows = [r[:6] + (False, r[6]) for r in q.fetchall()]
        for k, t in self.open.items():
            # v2.7: сесійні завдання (не «~імпульсні» серії) — лише до останньої ознаки життя + LIVE_CAP
            end = now if k.startswith("~") else max(t["start"], min(now, t["last"] + LIVE_CAP))
            rows.append((t["agent"], t["accuracy"], t["start"], end, t["tools"], "active", True, t["source"]))
        for t in self.orphans.values():     # v2.4: очікують підхоплення — час до останньої події вже відпрацьовано
            rows.append((t["agent"], t["accuracy"], t["start"], t["last"], t["tools"], "active", False, t["source"]))
        return rows

    @staticmethod
    def _aggregate(rows: list[tuple], since: float, now: float, agents: set[str]) -> dict:
        by_agent: dict[str, dict] = {}
        order = sorted(agents, key=lambda n: (DEFAULT_AGENTS.index(n) if n in DEFAULT_AGENTS else 9, n))
        for name in order:
            by_agent[name] = {"iv": [], "session": 0.0, "exact": 0.0, "tools": 0, "durations": [],
                              "completed": 0, "cancelled": 0, "error": 0, "active": False, "src": {}}
        for agent, acc, start, end, tools, status, is_open, source in rows:
            d = by_agent.get(agent)
            if d is None:
                continue
            s, e = max(start, since), min(end, now)
            sd = d["src"].setdefault(source or "?", {"iv": [], "completed": 0, "active": False})
            if e > s:
                d["iv"].append((s, e))
                sd["iv"].append((s, e))
                d["session"] += e - s
                if acc == "exact":
                    d["exact"] += e - s
            if end >= since:
                d["tools"] += tools or 0
            if is_open:
                d["active"] = True
                sd["active"] = True
            elif end >= since and status in STATUSES:
                d[status] += 1
                if status == "completed":
                    sd["completed"] += 1
                if status == "completed":
                    d["durations"].append(max(0.0, end - start))

        out_agents, office_hist, all_iv = {}, [0.0] * 24, []
        for name, d in by_agent.items():
            union = merge_intervals(d["iv"])
            all_iv += union
            work = sum(e - s for s, e in union)
            hist = hour_histogram(union)
            for h in range(24):
                office_hist[h] += hist[h]
            ph = peak_hour(hist)
            avg = sum(d["durations"]) / len(d["durations"]) if d["durations"] else 0.0
            out_agents[name] = {
                "agent": name, "label": agent_label(name),
                "work_seconds": round(work, 1), "work_hms": fmt_hms(work),
                "session_seconds": round(d["session"], 1),     # сума паралельних сесій
                "tasks_completed": d["completed"], "tasks_cancelled": d["cancelled"], "tasks_error": d["error"],
                "tool_count": d["tools"],
                "avg_task_seconds": round(avg, 1), "avg_task_hms": fmt_hms(avg),
                "peak_hour": ph, "peak_hour_label": hour_label(ph),
                "accuracy_pct": round(100.0 * d["exact"] / d["session"], 1) if d["session"] > 0 else None,
                "exact_seconds": round(d["exact"], 1),
                "active_now": d["active"],
                "hourly": [round(v, 1) for v in hist],
                # v3.1: розбивка за клієнтом (джерелом). work_seconds агента — ОБ'ЄДНАННЯ інтервалів усіх клієнтів
                # (Codex 10:00–10:10 + ChatGPT 10:05–10:15 = 15 хв), тож сума клієнтів може бути більшою за нього.
                "by_source": {src: {"label": SOURCE_LABELS.get(src.lstrip("~"), src),
                                    "work_seconds": round(sum(e - s for s, e in merge_intervals(v["iv"])), 1),
                                    "work_hms": fmt_hms(sum(e - s for s, e in merge_intervals(v["iv"]))),
                                    "tasks_completed": v["completed"], "active_now": v["active"]}
                              for src, v in sorted(d["src"].items())},
            }
        total = sum(a["work_seconds"] for a in out_agents.values())
        busy = sum(e - s for s, e in merge_intervals(all_iv))
        top = max(out_agents.values(), key=lambda a: a["work_seconds"], default=None)
        top = top if top and top["work_seconds"] > 0 else None
        ph = peak_hour(office_hist)
        office = {
            "total_seconds": round(total, 1), "total_hms": fmt_hms(total),
            "busy_seconds": round(busy, 1), "busy_hms": fmt_hms(busy),   # хоч один агент працював
            "tasks_completed": sum(a["tasks_completed"] for a in out_agents.values()),
            "tool_count": sum(a["tool_count"] for a in out_agents.values()),
            "most_active_agent": top["agent"] if top else None,
            "most_active_label": top["label"] if top else "—",
            "peak_hour": ph, "peak_hour_label": hour_label(ph),
            "active_agents": sum(1 for a in out_agents.values() if a["active_now"]),
            "hourly": [round(v, 1) for v in office_hist],
        }
        return {"agents": out_agents, "office": office}

    def summary(self, now: float | None = None, extra_agents=()) -> dict:
        """Агрегати за «Сьогодні» (з 00:00), «За 7 днів» (з 00:00 шість діб тому) і «За весь час»."""
        now = self.clock() if now is None else now
        starts = {"today": local_midnight(now), "week": local_midnight(now, 6), "all_time": None}
        with self.lock:
            rows = self._rows(now)
        agents = set(DEFAULT_AGENTS) | {r[0] for r in rows} | set(extra_agents)
        periods = {}
        for key, label in PERIODS:
            since = starts[key]
            res = self._aggregate(rows, since if since is not None else float("-inf"), now, agents)
            res.update({"label": label, "from": since, "to": now})
            periods[key] = res
        return {"ok": True, "generated_at": now, "periods": periods}
