# -*- coding: utf-8 -*-
"""Тести логіки трекінгу (activity.py) без реальних ШІ і без очікування в реальному часі."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import activity as act  # noqa: E402


class Clock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t

    def tick(self, dt):
        self.t += dt


class Base(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.alive = {}           # pid -> bool
        self.mtimes = {}
        self.m = act.ActivityModel(clock=self.clock,
                                   pid_alive=lambda pid, ct: self.alive.get(pid),
                                   file_mtime=lambda p: self.mtimes.get(p))
        self.m.set_available("CLAUDE", "files", 10.0, True)
        self.n = 0

    def ev(self, event, sid="s1", agent="CLAUDE", source="claude-hooks", **kw):
        self.n += 1
        data = {"event": event, "agent": agent, "session_id": sid, "source": source,
                "event_id": f"e{self.n}", "ts": self.clock()}
        data.update(kw)
        return self.m.apply_event(data)

    def snap(self, agent="CLAUDE"):
        return self.m.snapshot()[agent]


class TestLongTask(Base):
    def test_task_lasts_5_minutes_while_events_flow(self):
        """v2.7: довге завдання живе, поки надходять реальні події (інструменти) — без змін файлів."""
        self.ev("task_start", pid=100)
        self.alive[100] = True
        for i in range(30):              # 5 хв, кроками по 10 с; інструмент кожні 60 с
            self.clock.tick(10)
            if i % 6 == 5:
                self.ev("tool_start", tool="Read", tool_id=f"r{i}")
                self.ev("tool_end", tool="Read", tool_id=f"r{i}")
            s = self.snap()
            self.assertTrue(s["working"])
            self.assertEqual(s["state"], act.WORKING)
        self.assertEqual(s["confidence"], act.EXACT)
        self.assertAlmostEqual(s["task_duration"], 300, delta=0.5)
        self.assertEqual(s["active_sessions"], 1)

    def test_live_but_silent_process_goes_idle_after_watchdog(self):
        """v2.7: живий процес без жодних подій 90+ с — не генерація (раніше: години «роботи»)."""
        self.ev("task_start", pid=100)
        self.alive[100] = True
        self.clock.tick(act.WATCHDOG_SILENCE - 1)
        self.assertTrue(self.snap()["working"])
        self.clock.tick(2)
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertEqual(s["state"], act.IDLE)

    def test_task_end(self):
        self.ev("task_start")
        self.clock.tick(5)
        self.ev("task_end")
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertEqual(s["state"], act.IDLE)
        self.assertEqual(s["task_duration"], 0)

    def test_tool_use_keeps_working(self):
        self.ev("task_start")
        self.ev("tool_start", tool="Bash", tool_id="t1")
        s = self.snap()
        self.assertEqual(s["state"], act.TOOL_USE)
        self.assertTrue(s["working"])
        self.assertEqual(s["tool"], "Bash")
        self.clock.tick(1)
        self.ev("tool_end", tool="Bash", tool_id="t1")
        self.assertEqual(self.snap()["state"], act.WORKING)

    def test_waiting_for_permission_keeps_robot_at_desk(self):
        self.ev("task_start")
        self.ev("waiting")
        s = self.snap()
        self.assertEqual(s["state"], act.WAITING)
        self.assertTrue(s["working"])


class TestMultiSession(Base):
    def test_two_parallel_tasks(self):
        self.ev("task_start", sid="a")
        self.clock.tick(3)
        self.ev("task_start", sid="b")
        s = self.snap()
        self.assertEqual(s["active_sessions"], 2)
        self.assertAlmostEqual(s["task_duration"], 3, delta=0.01)   # таймер від найранішого старту

    def test_ending_one_of_two_keeps_working(self):
        self.ev("task_start", sid="a")
        self.ev("task_start", sid="b")
        self.clock.tick(2)
        self.ev("task_end", sid="a")
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["active_sessions"], 1)
        self.ev("session_end", sid="b")
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertEqual(s["state"], act.IDLE)

    def test_tool_state_has_priority_across_sessions(self):
        self.ev("task_start", sid="a")
        self.ev("task_start", sid="b")
        self.ev("waiting", sid="a")
        self.ev("tool_start", sid="b", tool="Edit", tool_id="x")
        self.assertEqual(self.snap()["state"], act.TOOL_USE)


class TestCancelAndCrash(Base):
    def test_cancel(self):
        self.ev("task_start")
        self.ev("tool_start", tool="Bash", tool_id="t")
        self.ev("task_cancel")
        s = self.snap()
        self.assertEqual(s["state"], act.IDLE)
        self.assertEqual(s["detail"], "перервано")

    def test_crash_detected_by_pid(self):
        self.ev("task_start", pid=4242)
        self.alive[4242] = True
        self.clock.tick(30)
        self.assertTrue(self.snap()["working"])
        self.alive[4242] = False          # процес Claude аварійно завершився
        self.clock.tick(2)
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertEqual(s["state"], act.ERROR)
        self.assertEqual(s["sessions"], 0)
        self.clock.tick(act.ERROR_SHOW + 1)
        self.assertIn(self.snap()["state"], (act.IDLE,))

    def test_stale_task_without_pid_expires(self):
        self.ev("task_start")              # PID невідомий (немає psutil)
        self.clock.tick(act.WATCHDOG_SILENCE - 10)
        self.assertTrue(self.snap()["working"])
        self.clock.tick(20)
        self.assertFalse(self.snap()["working"])

    def test_transcript_activity_extends_liveness(self):
        self.ev("task_start", transcript="/t.jsonl")
        self.clock.tick(act.TASK_STALE - 5)
        self.mtimes["/t.jsonl"] = self.clock()   # транскрипт пишеться — завдання живе
        self.clock.tick(30)
        self.assertTrue(self.snap()["working"])

    def test_lost_tool_end_with_live_pid_no_longer_hangs(self):
        """v2.7: втрачений PostToolUse при живому Claude раніше тримав TOOL_USE вічно (години фантомної роботи)."""
        self.ev("task_start", pid=7)
        self.alive[7] = True
        self.ev("tool_start", tool="Bash", tool_id="build")
        self.clock.tick(act.TOOL_STALE * 2)
        self.assertEqual(self.snap()["state"], act.IDLE)
        # кінець довгої збірки таки прийшов — це знову робота: нове завдання з цього моменту
        self.ev("tool_end", tool="Bash", tool_id="build")
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["task_duration"], 0.0)


class TestDedupAndOrder(Base):
    def test_duplicate_event_ignored(self):
        r1 = self.m.apply_event({"event": "task_start", "agent": "CLAUDE", "session_id": "s", "source": "claude-hooks",
                                 "event_id": "same"})
        self.ev("task_end", sid="s")
        r2 = self.m.apply_event({"event": "task_start", "agent": "CLAUDE", "session_id": "s", "source": "claude-hooks",
                                 "event_id": "same"})
        self.assertFalse(r1.get("duplicate"))
        self.assertTrue(r2.get("duplicate"))
        self.assertFalse(self.snap()["working"])

    def test_late_tool_start_after_task_end_ignored(self):
        t0 = self.clock()
        self.ev("task_start")
        self.clock.tick(5)
        self.ev("task_end")
        r = self.ev("tool_start", tool="Read", tool_id="late", ts=t0 + 1)   # запізніла подія
        self.assertTrue(r["late"])
        self.assertFalse(self.snap()["working"])

    def test_tool_end_before_tool_start(self):
        self.ev("task_start")
        self.ev("tool_end", tool="Read", tool_id="r1")      # асинхронні hooks прийшли не по порядку
        self.ev("tool_start", tool="Read", tool_id="r1")
        self.assertEqual(self.snap()["state"], act.WORKING)

    def test_millisecond_timestamps(self):
        self.ev("task_start", ts=self.clock() * 1000)
        self.assertTrue(self.snap()["working"])


class TestValidation(Base):
    def bad(self, data):
        with self.assertRaises(act.EventError):
            self.m.apply_event(data)

    def test_invalid_payloads(self):
        ok = {"event": "task_start", "agent": "CLAUDE", "session_id": "s", "source": "claude-hooks"}
        self.bad("nope")
        self.bad(dict(ok, event="explode"))
        self.bad(dict(ok, agent="<script>"))
        self.bad(dict(ok, agent=""))
        self.bad(dict(ok, session_id="../../etc"))
        self.bad(dict(ok, session_id=""))
        self.bad(dict(ok, source="files"))       # приблизне джерело не може слати точні події
        self.bad(dict(ok, ts="yesterday"))
        self.bad(dict(ok, pid=-5))
        self.bad(dict(ok, pid=True))
        self.m.apply_event(ok)
        self.bad(dict(ok, agent="GPT"))           # чужа сесія

    def test_detail_is_sanitized(self):
        self.ev("task_start", detail="a\x00b\nc" + "x" * 500)
        d = self.snap()["detail"]
        self.assertLessEqual(len(d), 60)
        self.assertNotIn("\n", d)


class TestExactVsEstimated(Base):
    def test_estimated_used_when_no_hooks(self):
        self.m.touch_estimated("CLAUDE", "files", detail="history.jsonl", default_hold=10)
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["confidence"], act.ESTIMATED)
        self.clock.tick(11)
        self.assertFalse(self.snap()["working"])

    def test_estimated_does_not_override_exact_idle(self):
        self.ev("session_start", pid=1)
        self.alive[1] = True
        self.m.touch_estimated("CLAUDE", "files", detail="x", default_hold=10)   # файли змінились
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertEqual(s["confidence"], act.EXACT)

    def test_estimated_suppressed_shortly_after_session_end(self):
        self.ev("task_start")
        self.ev("session_end")
        self.m.touch_estimated("CLAUDE", "files", detail="x", default_hold=10)
        self.assertFalse(self.snap()["working"])
        self.clock.tick(act.EXACT_SUPPRESS + 1)
        self.m.touch_estimated("CLAUDE", "files", detail="x", default_hold=10)
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["confidence"], act.ESTIMATED)

    def test_exact_task_reports_exact_source_while_files_change(self):
        self.ev("task_start")
        self.m.touch_estimated("CLAUDE", "files", detail="x", default_hold=10)
        s = self.snap()
        self.assertEqual(s["source"], "claude-hooks")
        self.assertEqual(s["confidence"], act.EXACT)


class TestBrowserSessions(Base):
    def test_heartbeat_restores_state_and_tab_close(self):
        # трекер перезапустився: першою приходить heartbeat із busy=true
        self.ev("heartbeat", sid="tab-1", agent="GPT", source="browser", busy=True)
        self.assertTrue(self.snap("GPT")["working"])
        self.clock.tick(10)
        self.ev("heartbeat", sid="tab-1", agent="GPT", source="browser", busy=False)
        self.assertFalse(self.snap("GPT")["working"])

    def test_lost_tab_expires(self):
        self.ev("task_start", sid="tab-2", agent="GEMINI", source="browser")
        self.clock.tick(act.WATCHDOG_SILENCE - 5)
        self.assertTrue(self.snap("GEMINI")["working"])
        self.clock.tick(10)                 # v2.7: генерація не підтверджується heartbeat-ом — watchdog
        s = self.snap("GEMINI")
        self.assertFalse(s["working"])
        self.clock.tick(act.BROWSER_TTL)    # вкладка мовчить — сесію прибрано
        self.assertEqual(self.snap("GEMINI")["sessions"], 0)


class TestOffline(Base):
    def test_offline_without_sources(self):
        self.assertEqual(self.snap("GPT")["state"], act.OFFLINE)
        self.assertEqual(self.snap("CLAUDE")["state"], act.IDLE)   # ~/.claude доступна

    def test_idle_not_offline_after_hook_session_end(self):
        self.ev("session_start", sid="g", agent="GEMINI", source="gemini-hooks")
        self.ev("session_end", sid="g", agent="GEMINI", source="gemini-hooks")
        s = self.snap("GEMINI")
        self.assertEqual(s["state"], act.IDLE)
        self.assertEqual(s["source"], "gemini-hooks")

    def test_error_event(self):
        self.ev("task_start")
        self.ev("error", detail="rate_limit")
        s = self.snap()
        self.assertEqual(s["state"], act.ERROR)
        self.assertFalse(s["working"])


if __name__ == "__main__":
    unittest.main()
