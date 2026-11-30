# -*- coding: utf-8 -*-
"""v2.7: watchdog активності (90 с без реальних подій), чесна статистика, перезапуск трекера
з простоюючим живим процесом, автопідхоплення після довгої паузи та «Скинути завислу сесію»
(модель + справжній HTTP-сервер). Фіктивний годинник — без реального очікування."""
import json
import os
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import activity as act  # noqa: E402
import stats as st  # noqa: E402
import tracker as trk  # noqa: E402
from test_stats import Base as StatsBase  # noqa: E402
from test_stats_api import serve  # noqa: E402

W = act.WATCHDOG_SILENCE


class WatchdogStatsTest(StatsBase):
    """Модель + справжня StatsStore (SQLite у тимчасовій папці)."""

    def setUp(self):
        super().setUp()
        self.alive = {}
        self.mtimes = {}
        self.model.pid_alive = lambda pid, ct: self.alive.get(pid)
        self.model.file_mtime = lambda p: self.mtimes.get(p)

    def snap(self, agent="CLAUDE"):
        return self.model.snapshot()[agent]

    def test_hours_of_silence_count_only_until_last_real_event(self):
        """Головний баг: Claude «працює» години між запитами. Тепер — лише до останньої події."""
        self.ev("task_start", pid=11)
        self.alive[11] = True
        self.clock.tick(20)
        self.ev("tool_start", tool="Bash", tool_id="b1")   # PostToolUse так і не прийшов
        for _ in range(3 * 60):                             # 3 години «тиші»
            self.clock.tick(60)
            self.model.check_liveness()
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertEqual(s["state"], act.IDLE)
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["status"], "completed")
        self.assertEqual(rows[0]["duration"], 20, "закрито за часом останньої реальної події, не спрацювання")
        self.assertEqual(self.period()["agents"]["CLAUDE"]["work_seconds"], 20)

    def test_watchdog_fires_after_90s_not_before(self):
        self.ev("task_start")
        self.clock.tick(W - 1)
        self.assertTrue(self.snap()["working"])
        self.clock.tick(2)
        self.assertFalse(self.snap()["working"])

    def test_real_events_keep_task_alive(self):
        self.ev("task_start")
        for i in range(10):                     # 10 хв роботи, подія кожну хвилину
            self.clock.tick(60)
            self.ev("thinking" if i % 2 else "tool_end", tool_id=f"x{i}")
            self.assertTrue(self.snap()["working"])
        self.ev("task_end")
        self.assertEqual(self.rows()[0]["duration"], 600)

    def test_transcript_change_is_a_real_sign_of_work(self):
        self.ev("task_start", transcript="/t.jsonl")
        self.clock.tick(70)
        self.mtimes["/t.jsonl"] = self.clock()    # Claude пише відповідь у транскрипт
        self.clock.tick(70)
        self.assertTrue(self.snap()["working"], "140 с, але транскрипт змінився 70 с тому")
        self.clock.tick(30)
        self.assertFalse(self.snap()["working"])
        self.assertEqual(self.rows()[0]["duration"], 70, "кінець — за останньою зміною транскрипту")

    def test_heartbeat_only_with_real_generation_counts(self):
        self.ev("heartbeat", sid="tab", agent="GPT", source="browser", busy=True)
        for _ in range(4):                         # генерація триває 4 хв: heartbeat busy кожні 30 с
            for _ in range(2):
                self.clock.tick(30)
                self.ev("heartbeat", sid="tab", agent="GPT", source="browser", busy=True)
            self.assertTrue(self.snap("GPT")["working"])
        self.ev("heartbeat", sid="tab", agent="GPT", source="browser", busy=False)
        self.assertFalse(self.snap("GPT")["working"])
        self.assertEqual(self.rows()[0]["duration"], 240)

    def test_activity_after_stall_opens_new_task_without_the_gap(self):
        self.ev("task_start", pid=5)
        self.alive[5] = True
        self.clock.tick(10)
        self.ev("tool_start", tool="Bash", tool_id="long")
        self.clock.tick(600)                       # 10 хв тиші: watchdog
        self.model.check_liveness()
        self.assertFalse(self.snap()["working"])
        self.ev("tool_end", tool="Bash", tool_id="long")   # процес живий і знову працює
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["state"], act.WORKING, "явне завдання (між інструментами — за столом)")
        self.clock.tick(15)
        self.ev("task_end")
        rows = self.rows()
        self.assertEqual([r["duration"] for r in rows], [10, 15], "10 хв тиші не враховано")

    def test_new_prompt_after_stall_is_normal_task(self):
        self.ev("task_start")
        self.clock.tick(W + 30)
        self.model.check_liveness()
        self.ev("task_start")
        self.assertEqual(self.snap()["task_duration"], 0.0)

    def test_live_rows_are_capped_in_aggregates(self):
        """Друга лінія захисту: живий рядок у /api/stats — не далі, ніж остання ознака життя + 90 с."""
        self.store.task_begin("sx", "CLAUDE", "claude-hooks", "exact", self.clock())
        self.clock.tick(3600)
        self.assertEqual(self.period()["agents"]["CLAUDE"]["work_seconds"], st.LIVE_CAP)

    def test_manual_reset_closes_hung_session_at_last_event(self):
        self.ev("task_start", pid=9)
        self.alive[9] = True
        self.clock.tick(30)
        self.ev("tool_start", tool="Bash", tool_id="z")
        self.clock.tick(40)
        self.assertTrue(self.snap()["working"])
        res = self.model.reset_agent("claude")
        self.assertEqual((res["agent"], res["closed"]), ("CLAUDE", 1))
        self.assertFalse(self.snap()["working"])
        r = self.rows()[0]
        self.assertEqual((r["status"], r["duration"]), ("cancelled", 30))
        with self.assertRaises(act.EventError):
            self.model.reset_agent("???")

    def test_manual_reset_ignores_old_estimated_pulses(self):
        self.model.set_available("GPT", "window", 20.0, True)
        self.model.touch_estimated("GPT", "window", self.clock(), "Enter")
        self.assertTrue(self.snap("GPT")["working"])
        self.model.reset_agent("GPT")
        self.assertFalse(self.snap("GPT")["working"])
        self.clock.tick(1)
        self.model.touch_estimated("GPT", "window", self.clock(), "Enter")   # нова активність — рахується
        self.assertTrue(self.snap("GPT")["working"])


class RestartTest(unittest.TestCase):
    """Перезапуск трекера: живий, але простоюючий процес (термінал / VS Code) — не генерація."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.clock = [1_800_000_000.0]
        self.alive = {}

    def tearDown(self):
        self.tmp.cleanup()

    def model(self, items=None):
        m = act.ActivityModel(clock=lambda: self.clock[0], pid_alive=lambda pid, ct: self.alive.get(pid))
        m.observer = st.StatsStore(self.dir / "stats.db", clock=lambda: self.clock[0])
        if items is not None:
            m.restore(items)
        return m

    def ev(self, m, event, **kw):
        kw.update(event=event, agent="CLAUDE", session_id="s1", source="claude-hooks", ts=self.clock[0])
        return m.apply_event(kw)

    def test_idle_live_process_is_not_restored_as_busy(self):
        m = self.model()
        self.alive[42] = True
        self.ev(m, "task_start", pid=42)
        self.clock[0] += 25
        self.ev(m, "tool_start", tool="Read", tool_id="r")
        m.observer.flush(force=True)
        items = m.dump()
        self.clock[0] += 3600                       # трекер стояв годину; Claude у терміналі живий, але простоює
        m2 = self.model(items)
        self.assertFalse(m2.snapshot()["CLAUDE"]["working"])
        closed = m2.observer.close_orphans()
        self.assertEqual(closed, 1)
        self.assertEqual(m2.observer.summary()["periods"]["all_time"]["agents"]["CLAUDE"]["work_seconds"], 25,
                         "старий рядок закрито за останньою подією, година простою не накручена")

    def test_recent_live_session_still_restored(self):
        m = self.model()
        self.alive[43] = True
        self.ev(m, "task_start", pid=43)
        items = m.dump()
        self.clock[0] += 20
        m2 = self.model(items)
        self.assertTrue(m2.snapshot()["CLAUDE"]["working"])

    def test_resume_after_long_gap_starts_new_row(self):
        m = act.ActivityModel(clock=lambda: self.clock[0])
        calls = []
        m.observer = type("R", (), {"__getattr__": lambda s, n: (lambda *a: calls.append((n,) + a))})()
        started = self.clock[0] - 600
        self.assertTrue(m.mark_resumable("sg", "CLAUDE", started, last_seen=self.clock[0] - 300))
        r = m.apply_event({"event": "tool_start", "agent": "CLAUDE", "session_id": "sg", "source": "claude-hooks",
                           "tool": "Bash", "tool_id": "t", "ts": self.clock[0]})
        self.assertEqual(r["state"], act.TOOL_USE)
        self.assertIn(("orphan_close", "sg"), calls)
        self.assertEqual(m.snapshot()["CLAUDE"]["task_started"], self.clock[0], "пауза 5 хв — не робота")


class ResetApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = Path(self.tmp.name)
        self.tracker = trk.Tracker(d / "no-claude", verbose=False, data_dir=d, fallback=False, settings_files={})
        self.httpd, self.base = serve(self.tracker)
        self.port = self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def req(self, path, body, headers=None):
        h = {"Content-Type": "application/json"}
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=json.dumps(body).encode(), method="POST", headers=h)
        try:
            with urllib.request.urlopen(r, timeout=5) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def test_reset_from_simulator_window(self):
        tok = {"X-AI-Office-Token": self.tracker.token.value}
        code, _ = self.req("/api/event", {"event": "task_start", "agent": "CLAUDE", "session_id": "h1",
                                          "source": "claude-hooks"}, tok)
        self.assertEqual(code, 200)
        self.assertTrue(self.tracker.status()["agents"]["CLAUDE"]["working"])
        code, j = self.req("/api/reset", {"agent": "CLAUDE"}, {"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertEqual((code, j["ok"], j["closed"]), (200, True, 1))
        self.assertFalse(self.tracker.status()["agents"]["CLAUDE"]["working"])
        self.assertEqual(self.req("/api/reset", {"agent": "?!"})[0], 400)

    def test_reset_denied_for_foreign_pages_extensions_and_null_origin(self):
        for origin in ("https://evil.example", "chrome-extension://abc", "null"):
            with self.subTest(origin=origin):
                code, j = self.req("/api/reset", {"agent": "CLAUDE"}, {"Origin": origin})
                self.assertEqual(code, 403)
        code, _ = self.req("/api/reset", {"agent": "CLAUDE"}, {"Host": "evil.example"})
        self.assertEqual(code, 421)


if __name__ == "__main__":
    unittest.main()
