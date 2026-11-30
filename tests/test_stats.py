# -*- coding: utf-8 -*-
"""Тести історії активності (stats.py) та її зв'язку з моделлю активності (фіктивний годинник)."""
import os
import sqlite3
from contextlib import closing
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import activity as act  # noqa: E402
import stats as st  # noqa: E402

# опорний «зараз» — полудень за локальним часом (межі діб рахуються від нього)
NOON = time.mktime((2026, 11, 25, 12, 0, 0, 0, 0, -1))


class Clock:
    def __init__(self, t=NOON):
        self.t = t

    def __call__(self):
        return self.t

    def tick(self, dt):
        self.t += dt


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "stats.db"
        self.clock = Clock()
        self.store = st.StatsStore(self.db, clock=self.clock)
        self.model = act.ActivityModel(clock=self.clock)
        self.model.observer = self.store

    def tearDown(self):
        self.tmp.cleanup()     # файл не тримається відкритим — прибирання працює й у Windows

    def ev(self, event, sid="s1", agent="CLAUDE", source="claude-hooks", model=None, **kw):
        kw.update(event=event, agent=agent, session_id=sid, source=source, ts=self.clock())
        return (model or self.model).apply_event(kw)

    def period(self, key="today", store=None):
        return (store or self.store).summary()["periods"][key]

    def rows(self):
        with closing(sqlite3.connect(str(self.db))) as c:
            c.row_factory = sqlite3.Row
            out = [dict(r) for r in c.execute("SELECT * FROM tasks ORDER BY id")]
        return out


class LifecycleTest(Base):
    def test_completed_task_with_tools(self):
        self.ev("task_start")
        self.clock.tick(10)
        self.ev("tool_start", tool="Bash", tool_id="t1")
        self.ev("tool_end", tool="Bash", tool_id="t1")
        self.ev("tool_start", tool="Read", tool_id="t2")
        self.ev("tool_end", tool="Read", tool_id="t2")
        self.clock.tick(80)
        self.ev("task_end")
        r = self.rows()
        self.assertEqual(len(r), 1)
        self.assertEqual((r[0]["status"], r[0]["duration"], r[0]["tool_count"]), ("completed", 90, 2))
        self.assertEqual((r[0]["session_id"], r[0]["agent"], r[0]["accuracy"]), ("s1", "CLAUDE", "exact"))
        a = self.period()["agents"]["CLAUDE"]
        self.assertEqual(a["work_seconds"], 90)
        self.assertEqual(a["work_hms"], "00:01:30")
        self.assertEqual((a["tasks_completed"], a["tool_count"], a["avg_task_seconds"]), (1, 2, 90))
        self.assertEqual(a["accuracy_pct"], 100.0)
        self.assertEqual(a["peak_hour"], 12)
        self.assertEqual(a["peak_hour_label"], "12:00–13:00")
        self.assertFalse(a["active_now"])

    def test_cancel_error_session_end_and_restart(self):
        self.ev("task_start", sid="a")
        self.clock.tick(5)
        self.ev("task_cancel", sid="a")
        self.ev("task_start", sid="b")
        self.clock.tick(5)
        self.ev("error", sid="b")
        self.ev("task_start", sid="c")
        self.clock.tick(5)
        self.ev("task_start", sid="c")       # новий запит без task_end (тихе переривання)
        self.clock.tick(5)
        self.ev("session_end", sid="c")      # вихід посеред завдання
        self.assertEqual([r["status"] for r in self.rows()], ["cancelled", "error", "cancelled", "cancelled"])
        a = self.period()["agents"]["CLAUDE"]
        self.assertEqual((a["tasks_completed"], a["tasks_cancelled"], a["tasks_error"]), (0, 3, 1))
        self.assertEqual(a["work_seconds"], 20)

    def test_live_task_counts_until_now(self):
        self.ev("task_start")
        self.clock.tick(30)
        a = self.period()["agents"]["CLAUDE"]
        self.assertEqual(a["work_seconds"], 30)
        self.assertTrue(a["active_now"])
        self.assertEqual(self.period()["office"]["active_agents"], 1)
        self.clock.tick(30)
        self.assertEqual(self.period()["agents"]["CLAUDE"]["work_seconds"], 60)
        self.assertEqual(self.rows()[0]["status"], "active")

    def test_parallel_sessions_union_and_office(self):
        self.ev("task_start", sid="p1")
        self.clock.tick(50)
        self.ev("task_start", sid="p2")
        self.ev("task_start", sid="g1", agent="GEMINI", source="gemini-hooks")
        self.clock.tick(50)
        self.ev("task_end", sid="p1")
        self.ev("task_end", sid="g1", agent="GEMINI", source="gemini-hooks")
        self.clock.tick(50)
        self.ev("task_end", sid="p2")
        p = self.period()
        c = p["agents"]["CLAUDE"]
        self.assertEqual(c["work_seconds"], 150)       # час «за столом» — без подвійного рахунку
        self.assertEqual(c["session_seconds"], 200)    # сума паралельних сесій
        self.assertEqual(c["tasks_completed"], 2)
        self.assertEqual(p["agents"]["GEMINI"]["work_seconds"], 50)
        o = p["office"]
        self.assertEqual(o["total_seconds"], 200)
        self.assertEqual(o["busy_seconds"], 150)
        self.assertEqual(o["most_active_agent"], "CLAUDE")
        self.assertEqual(o["tasks_completed"], 3)

    def test_custom_agent_and_browser_estimated_accuracy(self):
        self.ev("task_start", sid="x", agent="DEEPSEEK", source="event-api")
        self.clock.tick(40)
        self.ev("task_end", sid="x", agent="DEEPSEEK", source="event-api")
        self.ev("heartbeat", sid="b", agent="GPT", source="browser", busy=True)
        self.clock.tick(20)
        self.ev("heartbeat", sid="b", agent="GPT", source="browser", busy=False)
        p = self.period()
        self.assertEqual(p["agents"]["DEEPSEEK"]["work_seconds"], 40)
        self.assertEqual(p["agents"]["DEEPSEEK"]["label"], "DEEPSEEK")
        self.assertEqual(p["agents"]["GPT"]["label"], "ChatGPT")
        self.assertEqual(p["agents"]["GPT"]["accuracy_pct"], 0.0)
        self.assertEqual(list(p["agents"])[:3], ["CLAUDE", "GEMINI", "GPT"])

    def test_stale_task_ends_at_last_sign_of_life(self):
        self.ev("task_start")
        self.clock.tick(50)
        self.ev("thinking")
        self.clock.tick(act.TASK_STALE + 5)
        self.model.check_liveness()
        r = self.rows()[0]
        self.assertEqual((r["status"], r["duration"]), ("completed", 50))   # не 20 хв очікування

    def test_browser_lost_ends_at_last_heartbeat(self):
        self.ev("heartbeat", sid="b", agent="GPT", source="browser", busy=True)
        self.clock.tick(30)
        self.ev("heartbeat", sid="b", agent="GPT", source="browser", busy=True)
        self.clock.tick(act.BROWSER_TTL + 1)
        self.model.check_liveness()
        r = self.rows()[0]
        self.assertEqual((r["status"], r["duration"]), ("cancelled", 30))

    def test_crashed_process_is_error(self):
        alive = {"v": True}
        self.model.pid_alive = lambda pid, ct: alive["v"]
        self.ev("task_start", pid=4242)
        self.clock.tick(15)
        alive["v"] = False
        self.model.check_liveness()
        r = self.rows()[0]
        self.assertEqual((r["status"], r["duration"]), ("error", 15))

    def test_estimated_streak_recorded_with_hold(self):
        self.model.set_available("GPT", "window", 20.0)
        self.model.touch_estimated("GPT", "window")
        self.model.snapshot()
        self.clock.tick(5)
        self.model.touch_estimated("GPT", "window")
        self.model.snapshot()
        self.clock.tick(60)
        self.model.snapshot()
        r = self.rows()
        self.assertEqual(len(r), 1)
        self.assertEqual((r[0]["session_id"], r[0]["accuracy"], r[0]["duration"]), ("~window:GPT", "estimated", 25))
        self.assertEqual(self.period()["agents"]["GPT"]["accuracy_pct"], 0.0)

    def test_estimated_ignored_while_exact_session(self):
        self.model.set_available("CLAUDE", "files", 10.0)
        self.ev("task_start")
        self.model.touch_estimated("CLAUDE", "files")
        self.model.snapshot()
        self.clock.tick(10)
        self.ev("task_end")
        self.assertEqual([r["source"] for r in self.rows()], ["claude-hooks"])

    def test_no_private_text_stored(self):
        self.ev("task_start", detail="СЕКРЕТНИЙ ПРОМПТ")
        self.ev("tool_start", tool="Bash", tool_id="t1", detail="rm -rf секрет")
        self.clock.tick(3)
        self.ev("task_end")
        self.store.flush(force=True)
        cols = set(self.rows()[0])
        self.assertEqual(cols, {"id", "session_id", "agent", "source", "accuracy", "start_ts", "end_ts", "last_ts",
                                "duration", "tool_count", "status", "recovered"})
        raw = self.db.read_bytes()
        for secret in ("СЕКРЕТНИЙ", "секрет", "Bash"):
            self.assertNotIn(secret.encode("utf-8"), raw)

    def test_observer_failure_does_not_break_tracking(self):
        class Broken:
            def __getattr__(self, name):
                def boom(*a):
                    raise RuntimeError("диск повний")
                return boom
        self.model.observer = Broken()
        res = self.ev("task_start")
        self.assertTrue(res["ok"])
        self.assertTrue(self.model.snapshot()["CLAUDE"]["working"])


class PeriodsTest(Base):
    def span(self, key, start, end, agent="CLAUDE", acc="exact", status="completed"):
        self.store.task_begin(key, agent, "event-api", acc, start)
        self.store.task_end(key, end, status)

    def test_today_week_all_time_filtering(self):
        midnight = st.local_midnight(NOON)
        self.span("today", NOON - 3600, NOON - 3000)                    # 10 хв сьогодні
        self.span("cross", midnight - 1800, midnight + 1800)            # через північ: 30 хв учора + 30 сьогодні
        self.span("d3", st.local_midnight(NOON, 3) + 36000, st.local_midnight(NOON, 3) + 39600)   # 1 год 3 дні тому
        self.span("d10", st.local_midnight(NOON, 10) + 36000, st.local_midnight(NOON, 10) + 43200)  # 2 год
        s = self.store.summary()["periods"]
        self.assertEqual(s["today"]["agents"]["CLAUDE"]["work_seconds"], 600 + 1800)
        self.assertEqual(s["week"]["agents"]["CLAUDE"]["work_seconds"], 600 + 3600 + 3600)
        self.assertEqual(s["all_time"]["agents"]["CLAUDE"]["work_seconds"], 600 + 3600 + 3600 + 7200)
        self.assertEqual([s[k]["agents"]["CLAUDE"]["tasks_completed"] for k in ("today", "week", "all_time")], [2, 3, 4])
        self.assertEqual(s["today"]["from"], midnight)
        self.assertEqual(s["week"]["from"], st.local_midnight(NOON, 6))
        self.assertIsNone(s["all_time"]["from"])
        self.assertEqual(s["all_time"]["agents"]["CLAUDE"]["work_hms"], "04:10:00")
        # середня тривалість — повні завдання, що завершились у періоді
        self.assertEqual(s["today"]["agents"]["CLAUDE"]["avg_task_seconds"], (600 + 3600) / 2)

    def test_peak_hour_and_accuracy_mix(self):
        h14 = st.local_midnight(NOON) + 14 * 3600
        self.clock.t = h14 + 3600 * 2
        self.span("a", h14 + 600, h14 + 3000)                          # 40 хв о 14-й, точне
        self.span("b", h14 - 3600, h14 - 3000, acc="estimated")         # 10 хв о 13-й, приблизне
        a = self.period()["agents"]["CLAUDE"]
        self.assertEqual(a["peak_hour"], 14)
        self.assertEqual(a["accuracy_pct"], 80.0)
        self.assertEqual(self.period()["office"]["peak_hour"], 14)
        self.assertEqual(a["hourly"][13], 600)

    def test_empty_and_formatting(self):
        p = self.period("all_time")
        self.assertEqual(p["agents"]["CLAUDE"]["work_hms"], "00:00:00")
        self.assertIsNone(p["agents"]["CLAUDE"]["accuracy_pct"])
        self.assertIsNone(p["office"]["most_active_agent"])
        self.assertIsNone(p["office"]["peak_hour"])
        self.assertEqual(st.fmt_hms(123 * 3600 + 61), "123:01:01")


class RecoveryTest(Base):
    def test_orphan_closed_at_last_event_after_crash(self):
        self.ev("task_start")
        self.clock.tick(40)
        self.ev("tool_start", tool="Bash", tool_id="t1")
        self.store.flush(force=True)
        # аварія трекера: стан у пам'яті втрачено; через годину — новий запуск
        self.clock.tick(3600)
        store2 = st.StatsStore(self.db, clock=self.clock)
        self.assertEqual(store2.close_orphans(), 1)
        r = self.rows()[0]
        self.assertEqual((r["status"], r["duration"], r["recovered"], r["tool_count"]), ("error", 40, 1, 1))
        a = store2.summary()["periods"]["all_time"]["agents"]["CLAUDE"]
        self.assertEqual(a["work_seconds"], 40)          # година простою не накручена
        self.assertEqual(a["tasks_error"], 1)

    def test_restored_session_continues_same_row(self):
        self.model.pid_alive = lambda pid, ct: True
        self.ev("task_start", pid=777)
        self.clock.tick(20)
        self.ev("tool_start", tool="Read", tool_id="t1")
        self.store.flush(force=True)
        dump = self.model.dump()
        # перезапуск трекера: нове сховище + нова модель, сесію відновлено (процес живий)
        self.clock.tick(5)
        store2 = st.StatsStore(self.db, clock=self.clock)
        model2 = act.ActivityModel(clock=self.clock, pid_alive=lambda pid, ct: True)
        model2.observer = store2
        self.assertEqual(model2.restore(dump), 1)
        self.assertEqual(store2.close_orphans(), 0)
        self.assertTrue(store2.summary()["periods"]["today"]["agents"]["CLAUDE"]["active_now"])
        self.clock.tick(35)
        self.ev("task_end", model=model2)
        r = self.rows()
        self.assertEqual(len(r), 1)
        self.assertEqual((r[0]["status"], r[0]["duration"], r[0]["tool_count"]), ("completed", 60, 1))

    def test_corrupt_database_is_set_aside(self):
        self.db.write_bytes(b"not a sqlite database" * 100)
        store = st.StatsStore(self.db, clock=self.clock)
        self.assertTrue(store.summary()["ok"])
        self.assertTrue(any(p.name.startswith("stats.db.corrupt-") for p in self.db.parent.iterdir()))

    def test_thread_safety(self):
        def worker(n):
            for i in range(40):
                k = f"w{n}-{i}"
                self.store.task_begin(k, "CLAUDE", "event-api", "exact", self.clock() - 10)
                self.store.task_tool(k)
                self.store.task_touch(k, self.clock())
                self.store.task_end(k, self.clock())
                self.store.summary()
        ts = [threading.Thread(target=worker, args=(n,)) for n in range(6)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        rows = self.rows()
        self.assertEqual(len(rows), 240)
        self.assertTrue(all(r["status"] == "completed" and r["tool_count"] == 1 for r in rows))


if __name__ == "__main__":
    unittest.main()
