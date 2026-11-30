# -*- coding: utf-8 -*-
"""Інтеграційні тести GET /api/stats (справжній HTTP-сервер на випадковому порту)."""
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import tracker as trk  # noqa: E402


def serve(tracker):
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), trk.make_handler(tracker, 0))
    port = httpd.server_address[1]
    httpd.RequestHandlerClass = trk.make_handler(tracker, port)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{port}"


class StatsApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.start()

    def start(self):
        self.tracker = trk.Tracker(self.dir / "no-claude", verbose=False, data_dir=self.dir, fallback=False,
                                   settings_files={})
        self.httpd, self.base = serve(self.tracker)
        self.token = self.tracker.token.value

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def tearDown(self):
        self.stop()
        self.tmp.cleanup()

    def req(self, method, path, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        h = {"Content-Type": "application/json"}
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r, timeout=5) as resp:
                return resp.status, json.loads(resp.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def event(self, **kw):
        return self.req("POST", "/api/event", kw, {"X-AI-Office-Token": self.token})

    def stats(self, **headers):
        return self.req("GET", "/api/stats", headers=headers)

    def test_structure_and_compat(self):
        code, j = self.stats()
        self.assertEqual(code, 200)
        self.assertTrue(j["ok"])
        self.assertEqual(j["version"], trk.__version__)
        self.assertEqual(set(j["periods"]), {"today", "week", "all_time"})
        for p in j["periods"].values():
            self.assertTrue({"CLAUDE", "GEMINI", "GPT"} <= set(p["agents"]))
            a = p["agents"]["CLAUDE"]
            for k in ("work_seconds", "work_hms", "tasks_completed", "tool_count", "avg_task_seconds",
                      "avg_task_hms", "peak_hour", "peak_hour_label", "accuracy_pct"):
                self.assertIn(k, a)
            for k in ("total_seconds", "total_hms", "most_active_agent", "peak_hour", "peak_hour_label"):
                self.assertIn(k, p["office"])
        # старі маршрути не змінились
        self.assertEqual(self.req("GET", "/api/health")[0], 200)
        self.assertIn("working", self.req("GET", "/api/status")[1]["agents"]["CLAUDE"])

    def test_live_and_completed_tasks(self):
        self.assertEqual(self.event(event="task_start", agent="CLAUDE", session_id="live-1",
                                    source="claude-hooks")[0], 200)
        self.event(event="tool_start", agent="CLAUDE", session_id="live-1", source="claude-hooks",
                   tool="Bash", tool_id="t1")
        self.event(event="task_start", agent="DEEPSEEK", session_id="c-1", source="event-api")
        time.sleep(1.1)
        self.event(event="task_end", agent="DEEPSEEK", session_id="c-1", source="event-api")
        today = self.stats()[1]["periods"]["today"]
        c = today["agents"]["CLAUDE"]
        self.assertTrue(c["active_now"])
        self.assertGreaterEqual(c["work_seconds"], 1.0)      # живе завдання рахується до поточної секунди
        self.assertEqual(c["tool_count"], 1)
        self.assertEqual(c["accuracy_pct"], 100.0)
        d = today["agents"]["DEEPSEEK"]
        self.assertEqual(d["tasks_completed"], 1)
        self.assertGreaterEqual(d["work_seconds"], 1.0)
        self.assertEqual(today["office"]["active_agents"], 1)
        self.assertEqual(self.stats()[1]["periods"]["all_time"]["office"]["tasks_completed"], 1)

    def test_security_same_as_status(self):
        self.assertEqual(self.stats(Origin="https://evil.example")[0], 403)
        self.assertEqual(self.stats(**{"Sec-Fetch-Site": "cross-site"})[0], 403)
        self.assertEqual(self.stats(Host="evil.example")[0], 421)
        self.assertEqual(self.stats(Origin="chrome-extension://abc")[0], 200)
        self.assertEqual(self.stats(Origin="null")[0], 200)
        self.assertEqual(self.req("POST", "/api/stats", {})[0], 404)   # лише читання

    def test_no_private_text_in_response(self):
        self.event(event="task_start", agent="CLAUDE", session_id="p-1", source="claude-hooks",
                   detail="таємний промпт")
        self.event(event="task_end", agent="CLAUDE", session_id="p-1", source="claude-hooks")
        body = json.dumps(self.stats()[1], ensure_ascii=False)
        self.assertNotIn("таємний", body)
        self.assertNotIn("p-1", body)

    def test_restart_recovers_unclosed_task(self):
        self.event(event="task_start", agent="GEMINI", session_id="g-1", source="gemini-hooks")
        time.sleep(0.3)
        self.event(event="tool_start", agent="GEMINI", session_id="g-1", source="gemini-hooks", tool="x")
        self.tracker.save_state(force=True)
        self.stop()                         # «аварія»: task_end так і не надійшов
        self.start()                        # новий трекер у тій самій папці даних
        # v2.4: процес міг вижити — рядок чекає автопідхоплення (час до останньої події вже враховано)
        self.assertIn("g-1", self.tracker.model.resumable)
        g = self.stats()[1]["periods"]["all_time"]["agents"]["GEMINI"]
        self.assertEqual(g["tasks_error"], 0)
        self.assertFalse(g["active_now"])
        self.assertGreaterEqual(g["work_seconds"], 0.25)
        # подій так і не надійшло — після RESUME_TTL рядок закривається за останньою подією (error)
        with self.tracker.model.lock:
            self.tracker.model._expire_resumable(time.time() + trk.act.RESUME_TTL + 1)
        g = self.stats()[1]["periods"]["all_time"]["agents"]["GEMINI"]
        self.assertEqual(g["tasks_error"], 1)
        self.assertFalse(g["active_now"])
        self.assertGreaterEqual(g["work_seconds"], 0.25)
        self.assertLess(g["work_seconds"], 5)        # закрито за останньою подією, без накрутки
        self.assertTrue((self.dir / "stats.db").is_file())

    def test_restart_mid_task_resumes_same_row(self):
        """v2.4: трекер перезапустився посеред завдання, живий процес надіслав PreToolUse — той самий рядок."""
        self.event(event="task_start", agent="CLAUDE", session_id="c-9", source="claude-hooks")
        time.sleep(0.3)
        self.tracker.save_state(force=True)
        self.stop()
        self.start()
        r = self.event(event="tool_start", agent="CLAUDE", session_id="c-9", source="claude-hooks",
                       tool="Bash", tool_id="t1")
        self.assertEqual(r[1]["state"], "TOOL_USE")
        st = self.req("GET", "/api/status")[1]["agents"]["CLAUDE"]
        self.assertTrue(st["working"])
        self.assertGreaterEqual(st["task_duration"], 0.25, "таймер продовжує початковий старт")
        c = self.stats()[1]["periods"]["all_time"]["agents"]["CLAUDE"]
        self.assertTrue(c["active_now"])
        self.assertEqual(c["tasks_error"], 0)
        self.event(event="tool_end", agent="CLAUDE", session_id="c-9", source="claude-hooks", tool_id="t1")
        self.assertTrue(self.req("GET", "/api/status")[1]["agents"]["CLAUDE"]["working"], "між інструментами — за столом")
        self.event(event="task_end", agent="CLAUDE", session_id="c-9", source="claude-hooks")
        c = self.stats()[1]["periods"]["all_time"]["agents"]["CLAUDE"]
        self.assertEqual((c["tasks_completed"], c["tasks_error"], c["tool_count"]), (1, 0, 1))
        import sqlite3
        from contextlib import closing
        with closing(sqlite3.connect(str(self.dir / "stats.db"))) as db:
            n = db.execute("SELECT COUNT(*) FROM tasks WHERE session_id='c-9'").fetchone()[0]
        self.assertEqual(n, 1, "рядок продовжено, а не продубльовано")


if __name__ == "__main__":
    unittest.main()
