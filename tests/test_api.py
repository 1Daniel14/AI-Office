# -*- coding: utf-8 -*-
"""Інтеграційні тести локального HTTP API (справжній сервер на випадковому порту)."""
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


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.tracker = trk.Tracker(Path(cls.tmp.name) / "no-claude", verbose=False,
                                  token_dir=Path(cls.tmp.name), fallback=False)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), trk.make_handler(cls.tracker, 0))
        cls.port = cls.httpd.server_address[1]
        # make_handler знає порт лише після bind — перебудовуємо обробник із правильним портом
        cls.httpd.RequestHandlerClass = trk.make_handler(cls.tracker, cls.port)
        cls.httpd.daemon_threads = True
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.token = cls.tracker.token.value

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.tmp.cleanup()

    def req(self, method, path, body=None, headers=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        h = {"Content-Type": "application/json"}
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r, timeout=5) as resp:
                return resp.status, json.loads(resp.read() or b"null"), resp.headers
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null"), e.headers

    def event(self, **kw):
        return self.req("POST", "/api/event", kw, {"X-AI-Office-Token": self.token})

    def agent(self, name):
        return self.req("GET", "/api/status")[1]["agents"][name]

    # --- сумісність ---
    def test_legacy_routes(self):
        self.assertEqual(self.req("GET", "/api/health")[0], 200)
        code, j, _ = self.req("GET", "/api/status")
        self.assertEqual(code, 200)
        for k in ("working", "state", "last_activity", "seconds_ago", "seconds_left", "hold", "source", "detail"):
            self.assertIn(k, j["agents"]["CLAUDE"])
        code, j, _ = self.req("POST", "/api/activity", {"agent": "TESTBOT", "hold": 5, "detail": "x"})
        self.assertEqual(code, 200)
        self.assertTrue(j["status"]["working"])
        self.assertEqual(j["status"]["confidence"], "estimated")
        code, j, _ = self.req("GET", "/api/activity?agent=TESTBOT2")
        self.assertEqual(code, 200)
        self.assertEqual(self.req("POST", "/api/heartbeat", {})[0], 200)
        self.assertEqual(self.req("POST", "/api/bye", {})[0], 200)
        self.tracker.bye_at = 0.0

    # --- події ---
    def test_event_lifecycle_and_multisession(self):
        sid1, sid2 = "api-a", "api-b"
        self.assertEqual(self.event(event="task_start", agent="GEMINI", session_id=sid1, source="gemini-hooks")[0], 200)
        self.event(event="task_start", agent="GEMINI", session_id=sid2, source="gemini-hooks")
        a = self.agent("GEMINI")
        self.assertTrue(a["working"])
        self.assertEqual(a["active_sessions"], 2)
        self.assertEqual(a["confidence"], "exact")
        self.event(event="task_end", agent="GEMINI", session_id=sid1, source="gemini-hooks")
        self.assertTrue(self.agent("GEMINI")["working"])
        self.event(event="session_end", agent="GEMINI", session_id=sid2, source="gemini-hooks")
        self.assertFalse(self.agent("GEMINI")["working"])

    def test_duplicate_event(self):
        body = dict(event="task_start", agent="GPT", session_id="dup-1", source="browser", event_id="E1")
        self.assertFalse(self.event(**body)[1].get("duplicate"))
        self.assertTrue(self.event(**body)[1].get("duplicate"))
        self.event(event="session_end", agent="GPT", session_id="dup-1", source="browser")

    # --- некоректні запити ---
    def test_invalid_requests(self):
        self.assertEqual(self.req("POST", "/api/event", {"event": "task_start"})[0], 401)          # без токена
        self.assertEqual(self.req("POST", "/api/event", {"event": "task_start"},
                                  {"X-AI-Office-Token": "wrong"})[0], 401)
        self.assertEqual(self.event(event="nope", agent="GPT", session_id="x")[0], 400)
        self.assertEqual(self.event(event="task_start", agent="!!", session_id="x")[0], 400)
        self.assertEqual(self.event(event="task_start", agent="GPT", session_id="a b")[0], 400)
        self.assertEqual(self.req("POST", "/api/event", raw=b"{not json",
                                  headers={"X-AI-Office-Token": self.token})[0], 400)
        self.assertEqual(self.req("POST", "/api/event", raw=b"[1,2]",
                                  headers={"X-AI-Office-Token": self.token})[0], 400)
        self.assertEqual(self.req("POST", "/api/event", raw=b"{" + b" " * 9000 + b"}",
                                  headers={"X-AI-Office-Token": self.token})[0], 400)
        self.assertEqual(self.req("POST", "/api/activity", {"agent": "<b>"})[0], 400)
        self.assertEqual(self.req("GET", "/api/nope")[0], 404)
        self.assertEqual(self.req("POST", "/api/nope", {})[0], 404)

    # --- захист від чужих сайтів ---
    def test_foreign_origin_rejected(self):
        evil = {"Origin": "https://evil.example"}
        self.assertEqual(self.req("POST", "/api/activity", {"agent": "CLAUDE"}, evil)[0], 403)
        self.assertEqual(self.req("GET", "/api/activity?agent=CLAUDE", headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        self.assertEqual(self.req("GET", "/api/status", headers=evil)[0], 403)
        self.assertEqual(self.req("POST", "/api/pair", {}, evil)[0], 403)
        self.assertEqual(self.req("POST", "/api/heartbeat", {}, evil)[0], 403)
        self.assertEqual(self.req("POST", "/api/activity", {"agent": "CLAUDE"}, {"Origin": "null"})[0], 403)
        # навіть із правильним токеном подія з чужим Host (DNS rebinding) відхиляється
        self.assertEqual(self.req("POST", "/api/event", {"event": "task_start", "agent": "GPT", "session_id": "r"},
                                  {"X-AI-Office-Token": self.token, "Host": "evil.example"})[0], 421)
        _, _, h = self.req("GET", "/api/health", headers=evil)
        self.assertIsNone(h.get("Access-Control-Allow-Origin"))

    def test_extension_pairing_and_cors(self):
        ext = {"Origin": "chrome-extension://" + "abcdefghijklmnop" * 2, "X-AI-Office-Extension": "ai-office-tracker@local"}
        code, j, h = self.req("POST", "/api/pair", {}, ext)
        self.assertEqual(code, 200)
        self.assertEqual(j["token"], self.token)
        self.assertEqual(h.get("Access-Control-Allow-Origin"), ext["Origin"])
        code, j, _ = self.req("GET", "/api/status", headers=ext)
        self.assertEqual(code, 200)
        self.assertNotIn("sessions", j)              # стороннім клієнтам — без деталей сесій
        self.assertNotIn("title", j["active_window"])

    def test_static_still_served(self):
        with urllib.request.urlopen(self.base + "/", timeout=5) as r:
            self.assertIn(b"AI OFFICE", r.read())
        with urllib.request.urlopen(self.base + "/game.js", timeout=5) as r:
            self.assertEqual(r.status, 200)

    def test_connection_loss_and_recovery_for_browser(self):
        sid = "tab-recover"
        hb = dict(event="heartbeat", agent="CLAUDE", session_id=sid, source="browser", busy=True)
        self.event(**hb)
        self.assertTrue(self.agent("CLAUDE")["working"])
        # «падіння зв'язку»: трекер забув сесію (напр. перезапуск) — наступний heartbeat відновлює
        with self.tracker.model.lock:
            self.tracker.model.sessions.pop(sid)
        self.assertFalse(self.agent("CLAUDE")["working"])
        self.event(**hb)
        self.assertTrue(self.agent("CLAUDE")["working"])
        self.event(event="session_end", agent="CLAUDE", session_id=sid, source="browser")

    def test_hook_pid_resolves_owner_or_ignored(self):
        code, j, _ = self.event(event="session_start", agent="CLAUDE", session_id="pid-test", source="claude-hooks",
                                hook_pid=os.getpid())
        self.assertEqual(code, 200)
        self.event(event="session_end", agent="CLAUDE", session_id="pid-test", source="claude-hooks")

    def test_concurrent_events_thread_safety(self):
        errors = []

        def worker(i):
            try:
                for k in range(20):
                    sid = f"thr-{i}"
                    self.event(event="task_start", agent="GPT", session_id=sid, source="browser", event_id=f"{i}-{k}-s")
                    self.event(event="task_end", agent="GPT", session_id=sid, source="browser", event_id=f"{i}-{k}-e")
            except Exception as e:  # pragma: no cover
                errors.append(e)
        ts = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertFalse(errors)
        a = self.agent("GPT")
        self.assertFalse(a["working"])
        for i in range(8):
            self.event(event="session_end", agent="GPT", session_id=f"thr-{i}", source="browser")


if __name__ == "__main__":
    unittest.main()
