# -*- coding: utf-8 -*-
"""Регресійні тести v2.1.1: кожен тест відповідає знайденому й виправленому багу (див. CHANGELOG.md)."""
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import activity as act  # noqa: E402
import tracker as trk  # noqa: E402

INTERRUPT_TAIL = "\n".join([
    'xx partial line from the middle of a record',
    json.dumps({"type": "user", "message": {"role": "user", "content": "prompt"}}),
    json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "..."}]}}),
    json.dumps({"type": "user", "message": {"content": [{"type": "text", "text": "[Request interrupted by user]"}]}}),
    json.dumps({"type": "attachment"}),
    json.dumps({"type": "last-prompt"}),
])


class Clock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t

    def tick(self, dt):
        self.t += dt


class ModelBase(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.alive, self.mtimes, self.tails = {}, {}, {}
        self.probes = 0

        def probe(path):
            self.probes += 1
            return act.transcript_interrupted(self.tails.get(path, ""))
        self.m = act.ActivityModel(clock=self.clock, pid_alive=lambda p, c: self.alive.get(p),
                                   file_mtime=lambda p: self.mtimes.get(p), transcript_probe=probe)
        self.n = 0

    def ev(self, event, sid="s1", agent="CLAUDE", source="claude-hooks", **kw):
        self.n += 1
        d = {"event": event, "agent": agent, "session_id": sid, "source": source, "event_id": f"e{self.n}",
             "ts": self.clock()}
        d.update(kw)
        return self.m.apply_event(d)

    def snap(self, agent="CLAUDE"):
        return self.m.snapshot()[agent]


class TestInterruptDetection(ModelBase):
    """B1: Esc під час генерації не викликає hooks — персонаж «працював» до наступного запиту / 20 хв."""

    def test_structural_marker(self):
        self.assertTrue(act.transcript_interrupted(INTERRUPT_TAIL))
        tool_int = json.dumps({"type": "user", "message": {"content": [
            {"type": "text", "text": "[Request interrupted by user for tool use]"}]}})
        self.assertTrue(act.transcript_interrupted(tool_int))
        normal = "\n".join([json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "x"}]}}),
                            json.dumps({"type": "system", "subtype": "stop_hook_summary"})])
        self.assertFalse(act.transcript_interrupted(normal))
        new_prompt = INTERRUPT_TAIL + "\n" + json.dumps({"type": "user", "message": {"content": "next prompt"}})
        self.assertFalse(act.transcript_interrupted(new_prompt))
        # користувач сам написав «[Request interrupted…» у промпті, але це не останній запис
        self.assertFalse(act.transcript_interrupted(""))
        self.assertFalse(act.transcript_interrupted("{not json"))

    def test_probe_ends_task_after_esc(self):
        self.ev("task_start", pid=1, transcript="/t")
        self.alive[1] = True
        self.clock.tick(5)
        self.mtimes["/t"] = self.clock()            # Claude дописав маркер переривання
        self.tails["/t"] = INTERRUPT_TAIL
        self.assertTrue(self.snap()["working"])     # ще «відстоюється»
        self.clock.tick(2)
        s = self.snap()
        self.assertFalse(s["working"])
        self.assertIn("перервано", s["detail"])

    def test_probe_not_triggered_by_normal_generation(self):
        self.ev("task_start", pid=1, transcript="/t")
        self.alive[1] = True
        self.tails["/t"] = json.dumps({"type": "assistant", "message": {"content": [{"type": "thinking"}]}})
        for _ in range(10):
            self.clock.tick(3)
            self.mtimes["/t"] = self.clock() - 2
            self.assertTrue(self.snap()["working"])

    def test_probe_reads_only_when_transcript_changed(self):
        self.ev("task_start", pid=1, transcript="/t")
        self.alive[1] = True
        self.mtimes["/t"] = self.clock() + 1
        self.tails["/t"] = "{}"
        self.clock.tick(5)
        for _ in range(5):
            self.snap()
            self.clock.tick(2)
        self.assertEqual(self.probes, 1)

    def test_no_probe_for_gemini(self):
        self.ev("task_start", agent="GEMINI", source="gemini-hooks", transcript="/g")
        self.mtimes["/g"] = self.clock() + 1
        self.tails["/g"] = INTERRUPT_TAIL
        self.clock.tick(5)
        self.assertTrue(self.snap("GEMINI")["working"])


class TestTimerAndWaiting(ModelBase):
    def test_new_prompt_resets_timer(self):
        """B2: після «тихого» Esc новий запит успадковував старий таймер."""
        self.ev("task_start")
        self.clock.tick(100)
        self.ev("task_start")
        self.assertAlmostEqual(self.snap()["task_duration"], 0, delta=0.01)

    def test_waiting_priority_over_open_tool(self):
        """B3: PermissionRequest приходить ПІСЛЯ PreToolUse — стан WAITING перекривався TOOL_USE."""
        self.ev("task_start")
        self.ev("tool_start", tool="Write", tool_id="w1")
        self.ev("waiting", detail="дозвіл: Write")
        self.assertEqual(self.snap()["state"], act.WAITING)
        self.ev("tool_end", tool="Write", tool_id="w1")
        self.assertEqual(self.snap()["state"], act.WORKING)


class TestSubagents(ModelBase):
    """B11/B13: фонові субагенти та неявні завдання."""

    def test_background_subagent_keeps_working_after_stop(self):
        self.ev("task_start")
        self.ev("subagent_start", tool="Explore", tool_id="ag1")
        self.ev("task_end")
        s = self.snap()
        self.assertTrue(s["working"])
        self.assertEqual(s["subagents"], 1)
        self.ev("subagent_end", tool_id="ag1")
        self.assertFalse(self.snap()["working"])

    def test_idle_prompt_clears_subagents(self):
        self.ev("subagent_start", tool_id="ag1")
        self.ev("idle")
        self.assertFalse(self.snap()["working"])

    def test_stop_without_background_clears_subagents(self):
        self.ev("task_start")
        self.ev("subagent_start", tool_id="ag1")
        self.ev("task_end", background=0)
        self.assertFalse(self.snap()["working"])

    def test_stale_subagents_dropped(self):
        self.ev("subagent_start", tool_id="ag1", pid=5)
        self.alive[5] = True
        self.clock.tick(act.SUBAGENT_STALE + 5)
        self.assertFalse(self.snap()["working"])

    def test_implicit_task_ends_with_its_tool(self):
        self.ev("tool_start", tool="Bash", tool_id="bg")      # інструмент після Stop (без task_start)
        self.assertTrue(self.snap()["working"])
        self.ev("tool_end", tool="Bash", tool_id="bg")
        self.assertFalse(self.snap()["working"])


class TestBrowserAndPersistence(ModelBase):
    def test_browser_is_estimated_but_session_based(self):
        """B5: DOM-ознаки не перевірені гарантовано — не «Точний»."""
        self.m.set_available("GPT", "window", 20.0, True)
        self.ev("task_start", sid="tab", agent="GPT", source="browser")
        s = self.snap("GPT")
        self.assertEqual(s["confidence"], act.ESTIMATED)
        self.assertEqual(s["source"], "browser")
        self.ev("task_end", sid="tab", agent="GPT", source="browser")
        self.m.touch_estimated("GPT", "window", detail="x", default_hold=20)
        self.assertFalse(self.snap("GPT")["working"], "відкрита вкладка придушує евристику вікон")

    def test_background_tab_survives_throttled_heartbeat(self):
        """B4: Chrome троттлить таймери фонових вкладок до 1/хв — 45 с TTL рвав сесію."""
        self.ev("task_start", sid="tab", agent="GEMINI", source="browser")
        for _ in range(5):
            self.clock.tick(61)
            self.assertTrue(self.snap("GEMINI")["working"])
            self.ev("heartbeat", sid="tab", agent="GEMINI", source="browser", busy=True)

    def test_hook_and_browser_together_exact_wins(self):
        self.ev("task_start", sid="tab", source="browser")
        self.ev("task_start", sid="cli")
        s = self.snap()
        self.assertEqual((s["source"], s["confidence"]), ("claude-hooks", act.EXACT))

    def test_sessions_restored_after_tracker_restart(self):
        """B9: падіння трекера губило сесії — агент «відпочивав», поки Claude працював."""
        self.ev("task_start", pid=42)
        self.ev("task_start", sid="dead", pid=43)
        self.ev("task_start", sid="tab", agent="GPT", source="browser")
        self.alive.update({42: True, 43: True})
        dump = json.loads(json.dumps(self.m.dump()))
        self.assertEqual({d["id"] for d in dump}, {"s1", "dead"})      # браузерні не зберігаються
        self.alive[43] = False
        m2 = act.ActivityModel(clock=self.clock, pid_alive=lambda p, c: self.alive.get(p))
        self.assertEqual(m2.restore(dump), 1)
        s = m2.snapshot()["CLAUDE"]
        self.assertTrue(s["working"])
        self.assertEqual(s["active_sessions"], 1)
        self.assertEqual(m2.restore("garbage"), 0)
        self.assertEqual(m2.restore([{"id": "x"}, {"bad": 1}, None]), 0)

    def test_crash_recorded_for_diagnostics(self):
        self.ev("task_start", pid=7)
        self.alive[7] = False
        self.clock.tick(1)
        self.m.check_liveness()
        st = self.m.source_report()["claude-hooks"]
        self.assertGreater(st["lost_at"], 0)
        self.assertEqual(st["live"], 0)


class ApiBase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        d = Path(cls.tmp.name)
        cls.claude_settings = d / "claude-settings.json"
        cls.gemini_settings = d / "gemini-settings.json"
        cls.claude_settings.write_text(json.dumps({"hooks": {"Stop": [{"hooks": [
            {"type": "command", "command": 'node "X/ai_office_hook.js"'}]}]}}), encoding="utf-8")
        cls.tracker = trk.Tracker(d / "no-claude", verbose=False, data_dir=d, fallback=False,
                                  settings_files={"claude": cls.claude_settings, "gemini": cls.gemini_settings})
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), None)
        cls.port = cls.httpd.server_address[1]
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


class TestApiRegressions(ApiBase):
    def test_window_titles_not_leaked_to_third_parties(self):
        """B6: заголовки вікон / шляхи файлів були видні розширенням і file://-сторінкам."""
        self.tracker.touch("GPT", detail="Enter · Мій приватний документ", source="window")
        _, pub = self.req("GET", "/api/status", headers={"Origin": "chrome-extension://abc"})
        self.assertEqual(pub["agents"]["GPT"]["detail"], "")
        _, priv = self.req("GET", "/api/status")
        self.assertIn("приватний", priv["agents"]["GPT"]["detail"])

    def test_socket_timeout_set(self):
        """B7: без тайм-ауту «завислі» з'єднання тримали потоки сервера."""
        self.assertTrue(0 < trk.make_handler(self.tracker, 1).timeout <= 30)

    def test_health_identifies_app(self):
        _, j = self.req("GET", "/api/health")
        self.assertEqual(j.get("app"), "AI Office")

    def test_integration_states(self):
        """Розділ «Інтеграції»: встановлено ≠ отримано події."""
        _, j = self.req("GET", "/api/status")
        integ = j["integrations"]
        self.assertEqual(integ["claude"]["state"], "configured")       # hooks у settings.json, подій ще не було
        self.assertEqual(integ["gemini"]["state"], "not_connected")
        self.assertEqual(integ["browser"]["state"], "not_connected")
        # невірний токен від джерела -> «Помилка»
        code, _ = self.req("POST", "/api/event", {"event": "task_start", "agent": "GEMINI", "session_id": "g",
                                                  "source": "gemini-hooks"}, {"X-AI-Office-Token": "bad"})
        self.assertEqual(code, 401)
        _, j = self.req("GET", "/api/status")
        self.assertEqual(j["integrations"]["gemini"]["state"], "error")
        # перша справжня подія -> «Підключено»
        self.event(event="session_start", agent="GEMINI", session_id="g", source="gemini-hooks")
        _, j = self.req("GET", "/api/status")
        self.assertEqual(j["integrations"]["gemini"]["state"], "connected")
        self.assertIsNotNone(j["integrations"]["gemini"]["last_event"])
        self.event(event="session_end", agent="GEMINI", session_id="g", source="gemini-hooks")
        # пейринг розширення -> «очікування першої події»
        self.req("POST", "/api/pair", {}, {"Origin": "chrome-extension://" + "a" * 32,
                                         "X-AI-Office-Extension": "ai-office-tracker@local"})
        _, j = self.req("GET", "/api/status")
        self.assertEqual(j["integrations"]["browser"]["state"], "configured")

    def test_no_link_after_crash(self):
        self.event(event="task_start", agent="CLAUDE", session_id="crash", source="claude-hooks", pid=2 ** 31 - 2)
        self.tracker.model.check_liveness()          # такого PID немає -> процес «помер»
        _, j = self.req("GET", "/api/status")
        self.assertEqual(j["integrations"]["claude"]["state"], "no_link")
        self.assertEqual(j["agents"]["CLAUDE"]["state"], act.ERROR)

    def test_state_files_written(self):
        self.req("POST", "/api/pair", {}, {"Origin": "chrome-extension://" + "a" * 32,
                                         "X-AI-Office-Extension": "ai-office-tracker@local"})
        self.event(event="task_start", agent="CLAUDE", session_id="persist", source="claude-hooks", pid=os.getpid())
        self.tracker.save_state()
        saved = json.loads((Path(self.tmp.name) / "sessions.json").read_text(encoding="utf-8"))
        self.assertIn("persist", [d["id"] for d in saved])
        integ = json.loads((Path(self.tmp.name) / "integrations.json").read_text(encoding="utf-8"))
        self.assertIn("paired_at", integ["browser"])
        self.event(event="session_end", agent="CLAUDE", session_id="persist", source="claude-hooks")


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class TestProcess(unittest.TestCase):
    """Запуск справжнього процесу tracker.py: headless, зайнятий порт, повторний запуск, server.json."""

    def run_tracker(self, port, data):
        return subprocess.Popen([sys.executable, os.path.join(ROOT, "tracker.py"), "--headless", "--quiet",
                                 "--port", str(port), "--data-dir", data, "--no-fallback"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=ROOT,
                                env=dict(os.environ, PYTHONIOENCODING="utf-8"))

    def wait_health(self, port, secs=20):
        end = time.time() + secs
        while time.time() < end:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1) as r:
                    return json.loads(r.read())
            except Exception:
                time.sleep(0.3)
        return None

    def test_busy_port_fallback_and_second_instance(self):
        """B8: зайнятий порт чужою програмою -> раніше трекер просто не запускався."""
        with tempfile.TemporaryDirectory() as data:
            blocker = socket.socket()
            blocker.bind(("127.0.0.1", 0))
            blocker.listen(1)
            port = blocker.getsockname()[1]
            p = self.run_tracker(port, data)
            try:
                server = None
                end = time.time() + 25
                while time.time() < end and server is None:
                    try:
                        server = json.loads((Path(data) / "server.json").read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        time.sleep(0.3)
                self.assertIsNotNone(server, "server.json не створено")
                self.assertNotEqual(server["port"], port)
                # під uv sys.executable — лаунчер, тож справжній сервер може бути його дочірнім процесом
                import psutil
                self.assertIn(server["pid"], [p.pid] + [c.pid for c in psutil.Process(p.pid).children(recursive=True)])
                self.assertEqual(self.wait_health(server["port"])["app"], "AI Office")
                # headless не завершується через відсутність вікна (FIRST_BEAT_TIMEOUT не діє)
                self.assertIsNone(p.poll())
                # повторний запуск: бачить уже запущений AI Office і завершується з кодом 0
                p2 = self.run_tracker(port, data)
                out = p2.communicate(timeout=40)[0].decode("utf-8", "replace")
                self.assertEqual(p2.returncode, 0, out)
                self.assertIn("уже працює", out)
                self.assertIsNone(p.poll(), "перший екземпляр має працювати далі")
            finally:
                import psutil
                for c in psutil.Process(p.pid).children(recursive=True):
                    c.kill()
                p.kill()
                p.wait(timeout=10)
                p.stdout.close()
                blocker.close()

    def test_strict_port_fails_cleanly(self):
        with tempfile.TemporaryDirectory() as data:
            blocker = socket.socket()
            blocker.bind(("127.0.0.1", 0))
            blocker.listen(1)
            port = blocker.getsockname()[1]
            try:
                p = subprocess.run([sys.executable, os.path.join(ROOT, "tracker.py"), "--headless", "--quiet",
                                    "--port", str(port), "--strict-port", "--data-dir", data],
                                   capture_output=True, timeout=40, cwd=ROOT,
                                   env=dict(os.environ, PYTHONIOENCODING="utf-8"))
                self.assertEqual(p.returncode, 1)
            finally:
                blocker.close()


if __name__ == "__main__":
    unittest.main()
