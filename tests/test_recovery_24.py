# -*- coding: utf-8 -*-
"""v2.4: автопідхоплення активного завдання після перезапуску трекера + маршрут /dialogues.json.

Логіка — на фіктивному годиннику (без реального очікування); маршрут — справжній HTTP-сервер."""
import json
import os
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import activity as act  # noqa: E402
import tracker as trk  # noqa: E402
from test_activity import Base, Clock  # noqa: E402
from test_stats_api import serve  # noqa: E402


class Recorder:
    """Фіктивний спостерігач статистики: записує виклики."""
    def __init__(self):
        self.calls = []

    def __getattr__(self, name):
        return lambda *a: self.calls.append((name,) + a)


class TestMidTaskRecovery(Base):
    def restarted(self, items=None, alive=None):
        """Новий екземпляр моделі (перезапуск трекера) з тим самим годинником."""
        alive = self.alive if alive is None else alive
        m = act.ActivityModel(clock=self.clock, pid_alive=lambda pid, ct: alive.get(pid),
                              file_mtime=lambda p: self.mtimes.get(p))
        m.observer = self.rec = Recorder()
        if items is not None:
            m.restore(items)
        self.m = m
        return m

    def test_tool_start_resumes_task_started_before_restart(self):
        self.ev("task_start", pid=4242)
        t0 = self.clock()
        self.clock.tick(30)
        items = self.m.dump()
        # перезапуск: живучість процесу невідома (None) — сесію не відновлено, але вона «очікувана»
        self.restarted(items, alive={})
        self.assertIn("s1", self.m.resumable)
        self.assertFalse(self.snap()["working"])
        self.clock.tick(5)
        r = self.ev("tool_start", tool="Bash", tool_id="b1")
        self.assertEqual(r["state"], act.TOOL_USE)
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["state"], act.TOOL_USE)
        self.assertEqual(s["task_started"], t0, "таймер продовжує початковий старт завдання")
        self.assertNotIn("s1", self.m.resumable)
        # між інструментами персонаж лишається за столом (явне, а не неявне завдання)
        self.ev("tool_end", tool="Bash", tool_id="b1")
        self.assertEqual(self.snap()["state"], act.WORKING)
        self.ev("task_end")
        self.assertFalse(self.snap()["working"])
        names = [c[0] for c in self.rec.calls]
        self.assertIn("task_begin", names)
        begin = next(c for c in self.rec.calls if c[0] == "task_begin")
        self.assertEqual(begin[1:3], ("s1", "CLAUDE"))
        self.assertEqual(begin[5], t0, "рядок статистики продовжується з початкового старту")

    def test_resume_from_stats_orphan_without_pid(self):
        """Сесії без PID не потрапляють у sessions.json — сигнал дає незакритий рядок stats.db."""
        self.restarted()
        started = self.clock() - 40
        self.assertTrue(self.m.mark_resumable("sx", "claude", started, last_seen=self.clock() - 10))
        self.ev("tool_start", sid="sx", tool="Read", tool_id="r1")
        s = self.snap()
        self.assertEqual(s["state"], act.TOOL_USE)
        self.assertEqual(s["task_started"], started)

    def test_thinking_and_tool_end_also_resume(self):
        for ev, state in (("tool_end", act.WORKING), ("thinking", act.THINKING), ("waiting", act.WAITING)):
            with self.subTest(ev=ev):
                self.restarted()
                self.m.mark_resumable("sr", "CLAUDE", self.clock() - 5)
                self.ev(ev, sid="sr", tool_id="z")
                self.assertEqual(self.snap()["state"], state)
                self.assertTrue(self.snap()["working"])

    def test_without_pre_restart_signal_tool_start_stays_implicit(self):
        """Регресія v2.1.1: інструмент після Stop (фоновий) без task_start — неявне завдання."""
        self.restarted()
        self.ev("tool_start", tool="Bash", tool_id="bg")
        self.assertTrue(self.snap()["working"])
        self.ev("tool_end", tool="Bash", tool_id="bg")
        self.assertFalse(self.snap()["working"])

    def test_task_start_after_restart_closes_old_row(self):
        self.restarted()
        self.m.mark_resumable("sn", "CLAUDE", self.clock() - 50)
        self.ev("task_start", sid="sn")
        self.assertIn(("orphan_close", "sn"), self.rec.calls)
        self.assertEqual(self.snap()["task_duration"], 0.0, "нове завдання — таймер із нуля")

    def test_session_start_is_not_a_resume(self):
        self.restarted()
        self.m.mark_resumable("ss", "CLAUDE", self.clock() - 50)
        self.ev("session_start", sid="ss")
        self.assertFalse(self.snap()["working"])
        self.assertIn(("orphan_close", "ss"), self.rec.calls)

    def test_resumable_expires_and_closes_row(self):
        self.restarted()
        self.m.mark_resumable("se", "CLAUDE", self.clock() - 5)
        self.clock.tick(act.RESUME_TTL + 1)
        self.snap()
        self.assertNotIn("se", self.m.resumable)
        self.assertIn(("orphan_close", "se"), self.rec.calls)
        self.ev("tool_start", sid="se", tool="Bash", tool_id="late")
        self.ev("tool_end", sid="se", tool="Bash", tool_id="late")
        self.assertFalse(self.snap()["working"], "після тайм-ауту — звичайне неявне завдання")

    def test_dead_or_stale_sessions_not_resumable(self):
        self.ev("task_start", pid=77)
        items = self.m.dump()
        self.restarted(items, alive={77: False})
        self.assertNotIn("s1", self.m.resumable)
        self.assertFalse(self.m.mark_resumable("s1", "CLAUDE", self.clock() - 5), "процес точно завершився")
        self.assertFalse(self.m.mark_resumable("old", "CLAUDE", self.clock() - 9999,
                                               last_seen=self.clock() - act.RESUME_TTL - 5))
        self.assertFalse(self.m.mark_resumable("bad id!", "CLAUDE", self.clock()))

    def test_other_agent_or_browser_does_not_resume(self):
        self.restarted()
        self.m.mark_resumable("sa", "CLAUDE", self.clock() - 5)
        self.ev("tool_start", sid="sa", agent="GEMINI", source="gemini-hooks", tool="x", tool_id="g")
        self.ev("tool_end", sid="sa", agent="GEMINI", source="gemini-hooks", tool="x", tool_id="g")
        self.assertFalse(self.snap("GEMINI")["working"])


class TestDialoguesRoute(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.tracker = trk.Tracker(self.dir / "no-claude", verbose=False, data_dir=self.dir, fallback=False,
                                   settings_files={})
        self.httpd, self.base = serve(self.tracker)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def get(self, path):
        try:
            with urllib.request.urlopen(self.base + path, timeout=5) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_bundled_file_is_valid_and_served(self):
        code, headers, body = self.get("/dialogues.json")
        self.assertEqual(code, 200)
        self.assertIn("application/json", headers["Content-Type"])
        self.assertEqual(headers["Cache-Control"], "no-store")
        data = json.loads(body.decode("utf-8"))
        self.assertIn("_help", data)
        for cat in ("working", "thinking", "tool_use", "idle", "coffee", "error", "chat"):
            self.assertIn("default", data[cat], cat)
        for name in ("CLAUDE", "GEMINI", "GPT"):
            self.assertTrue(any(name in data[c] for c in data if not c.startswith("_")), name)
        self.assertTrue(all(isinstance(d, list) and len(d) >= 2 for d in data["chat"]["default"]))

    def test_user_file_next_to_app_has_priority(self):
        app = self.dir / "app"
        app.mkdir()
        (app / "dialogues.json").write_text('{"idle": {"default": ["Моя репліка"]}}', encoding="utf-8")
        with mock.patch.object(trk, "APP_DIR", app):
            code, _, body = self.get("/dialogues.json")
        self.assertEqual(code, 200)
        self.assertIn("Моя репліка", body.decode("utf-8"))

    def test_missing_or_huge_file_is_404(self):
        app = self.dir / "app2"
        app.mkdir()
        (app / "dialogues.json").write_bytes(b" " * (trk.MAX_DIALOGUES + 1))
        with mock.patch.object(trk, "APP_DIR", app), mock.patch.object(trk, "ROOT", self.dir):
            self.assertEqual(self.get("/dialogues.json")[0], 404)
        with mock.patch.object(trk, "APP_DIR", self.dir), mock.patch.object(trk, "ROOT", self.dir):
            self.assertEqual(self.get("/dialogues.json")[0], 404)

    def test_ensure_user_dialogues_copies_sample_once_in_exe(self):
        app, res = self.dir / "exe", self.dir / "meipass"
        app.mkdir(); res.mkdir()
        (res / "dialogues.json").write_text('{"a": 1}', encoding="utf-8")
        with mock.patch.object(trk, "FROZEN", True), mock.patch.object(trk, "APP_DIR", app), \
                mock.patch.object(trk, "ROOT", res):
            trk.ensure_user_dialogues()
            self.assertEqual((app / "dialogues.json").read_text(encoding="utf-8"), '{"a": 1}')
            (app / "dialogues.json").write_text('{"mine": 1}', encoding="utf-8")
            trk.ensure_user_dialogues()             # не перезаписує правки користувача
            self.assertEqual((app / "dialogues.json").read_text(encoding="utf-8"), '{"mine": 1}')


if __name__ == "__main__":
    unittest.main()
