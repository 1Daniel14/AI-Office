# -*- coding: utf-8 -*-
"""v3.1: клієнти Antigravity -> GEMINI і Codex -> GPT: джерело окремо від ключа агента, таймер лише від явного
початку завдання, ідемпотентність, запізнілі події, скасування, паралельні завдання, об'єднання інтервалів,
watchdog для явних клієнтів, перезапуск трекера. Фіктивний годинник."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import activity as act  # noqa: E402
import stats as st  # noqa: E402
from test_stats import Base  # noqa: E402

CX = dict(agent="GPT", source="codex-hooks")
AG = dict(agent="GEMINI", source="antigravity-hooks")


class ClientsTest(Base):
    def e(self, event, sid="codex:s1", spec=CX, **kw):
        return self.ev(event, sid=sid, **spec, **kw)

    def snap(self, agent):
        return self.model.snapshot()[agent]

    def test_sources_map_to_existing_agent_keys_with_labels(self):
        self.model.apply_event(dict(event="task_start", session_id="codex:s1", ts=self.clock(), client="codex", model="gpt-x", **CX))
        self.e("task_start", sid="agy:c1", spec=AG, client="antigravity-cli")
        g, c = self.snap("GPT"), self.snap("GEMINI")
        self.assertTrue(g["working"] and c["working"])
        self.assertEqual((g["source"], g["source_label"], g["confidence"]), ("codex-hooks", "Codex", "exact"))
        self.assertEqual((c["source"], c["source_label"]), ("antigravity-hooks", "Antigravity"))
        self.assertEqual((g["client"], g["model"]), ("codex", "gpt-x"))
        self.assertEqual(c["model"], "", "модель — лише з підтвердженого сигналу")
        self.assertEqual(g["active_sources"], ["Codex"])

    def test_source_agent_mismatch_rejected_and_agent_defaults_from_source(self):
        with self.assertRaises(act.EventError):
            self.ev("task_start", sid="x1", agent="CLAUDE", source="codex-hooks")
        r = self.model.apply_event({"event": "task_start", "session_id": "agy:z", "source": "antigravity-hooks"})
        self.assertEqual(r["agent"], "GEMINI")

    def test_open_idle_client_adds_no_time(self):
        self.e("session_start")
        self.e("heartbeat")
        self.clock.tick(3600)
        self.model.check_liveness()
        self.assertFalse(self.snap("GPT")["working"])
        self.assertEqual(self.rows(), [])
        self.assertEqual(self.period()["agents"]["GPT"]["work_seconds"], 0)

    def test_task_duration_lands_in_right_agent_history_with_source(self):
        self.e("task_start", task_id="t1")
        self.clock.tick(30)
        self.e("tool_start", tool="shell", tool_id="p1")
        self.clock.tick(30)
        self.e("tool_end", tool="shell", tool_id="p1")
        self.e("task_end", task_id="t1")
        r = self.rows()
        self.assertEqual((len(r), r[0]["agent"], r[0]["source"], r[0]["duration"], r[0]["tool_count"]),
                         (1, "GPT", "codex-hooks", 60, 1))
        p = self.period()["agents"]
        self.assertEqual(p["GPT"]["work_seconds"], 60)
        self.assertEqual(p["GEMINI"]["work_seconds"], 0)
        self.assertEqual(p["GPT"]["by_source"]["codex-hooks"]["label"], "Codex")
        self.assertEqual(p["GPT"]["by_source"]["codex-hooks"]["work_seconds"], 60)
        self.assertFalse(self.snap("GPT")["working"])      # персонаж повертається до відпочинку

    def test_duplicates_are_idempotent(self):
        self.e("task_start", task_id="t1", event_id="ups-t1")
        r = self.e("task_start", task_id="t1", event_id="ups-t1")
        self.assertTrue(r.get("duplicate"))
        self.clock.tick(10)
        self.e("task_end", task_id="t1", event_id="stop-t1")
        self.e("task_end", task_id="t1", event_id="stop-t1")
        self.assertEqual(len(self.rows()), 1)

    def test_late_end_of_old_turn_does_not_close_new_turn(self):
        self.e("task_start", task_id="t1")
        self.clock.tick(5)
        self.e("task_start", task_id="t2")
        self.clock.tick(5)
        self.e("task_end", task_id="t1")       # запізніле завершення старого ходу
        self.assertTrue(self.snap("GPT")["working"])
        self.e("task_end", task_id="t2")
        self.assertFalse(self.snap("GPT")["working"])

    def test_late_event_with_old_ts_ignored(self):
        self.clock.tick(100)
        self.e("task_start", task_id="t1")
        self.clock.tick(10)
        self.e("tool_start", tool_id="a", tool="x")
        old = self.clock() - 50
        self.model.apply_event(dict(event="task_end", session_id="codex:s1", ts=old, **CX))
        self.assertTrue(self.snap("GPT")["working"], "запізніле завершення (ts у минулому) ігнорується")

    def test_cancel_is_recorded_as_cancelled(self):
        self.e("task_start", task_id="t1")
        self.clock.tick(12)
        self.e("task_cancel", task_id="t1")
        r = self.rows()
        self.assertEqual((r[0]["status"], r[0]["duration"]), ("cancelled", 12))
        self.assertFalse(self.snap("GPT")["working"])

    def test_parallel_tasks_one_finish_keeps_character_working(self):
        self.e("task_start", sid="codex:a", task_id="t1")
        self.clock.tick(5)
        self.e("task_start", sid="codex:b", task_id="t9")
        self.clock.tick(5)
        self.e("task_end", sid="codex:a", task_id="t1")
        self.assertTrue(self.snap("GPT")["working"], "інше завдання ще триває")
        self.clock.tick(5)
        self.e("task_end", sid="codex:b", task_id="t9")
        self.assertFalse(self.snap("GPT")["working"])
        self.assertEqual(self.period()["agents"]["GPT"]["work_seconds"], 15, "перекриття враховано один раз")

    def test_union_of_codex_and_chatgpt_intervals_counts_overlap_once(self):
        t0 = self.clock()
        self.ev("task_start", sid="codex:a", **CX)
        self.clock.tick(300)                                              # 10:05 — стартує браузерний ChatGPT
        self.ev("task_start", sid="web1", agent="GPT", source="browser")
        self.clock.tick(300)
        self.ev("task_end", sid="codex:a", **CX)                          # 10:10
        self.clock.tick(300)
        self.ev("task_end", sid="web1", agent="GPT", source="browser")    # 10:15
        a = self.period()["agents"]["GPT"]
        self.assertEqual(a["work_seconds"], 900)
        self.assertEqual(a["session_seconds"], 1200)
        self.assertEqual(a["by_source"]["codex-hooks"]["work_seconds"], 600)
        self.assertEqual(a["by_source"]["browser"]["work_seconds"], 600)
        self.assertEqual(t0 + 900, self.clock())

    def test_explicit_client_survives_pause_but_not_forever(self):
        self.e("task_start", task_id="t1")
        self.e("tool_start", tool="build", tool_id="b1")
        self.clock.tick(act.WATCHDOG_SILENCE + 30)          # 2 хв довгий інструмент без подій
        self.model.check_liveness()
        self.assertTrue(self.snap("GPT")["working"], "пауза між подіями не обриває завдання")
        self.clock.tick(act.WATCHDOG_SILENCE_EXPLICIT)
        self.model.check_liveness()
        self.assertFalse(self.snap("GPT")["working"], "втрата сигналу: завдання закривається за останньою ознакою")
        r = self.rows()
        self.assertEqual(r[0]["status"], "completed")
        self.assertLess(r[0]["duration"], act.WATCHDOG_SILENCE_EXPLICIT + 1)

    def test_legacy_sources_keep_90s_watchdog(self):
        self.ev("task_start")
        self.clock.tick(act.WATCHDOG_SILENCE + 5)
        self.model.check_liveness()
        self.assertFalse(self.snap("CLAUDE")["working"])

    def test_tracker_restart_without_pid_resumes_on_next_signal(self):
        self.e("task_start", task_id="t1")
        self.clock.tick(20)
        self.e("tool_start", tool="x", tool_id="a")
        dump = self.model.dump()
        self.assertEqual(len(dump), 1, "клієнти без PID теж зберігаються")
        self.store.flush(True)
        self.clock.tick(5)
        store2 = st.StatsStore(self.db, clock=self.clock)
        m2 = act.ActivityModel(clock=self.clock)
        m2.observer = store2
        for o in store2.orphan_info():
            m2.mark_resumable(o["key"], o["agent"], o["start"], o["last"])
        m2.restore(dump)
        self.clock.tick(5)
        m2.apply_event(dict(event="tool_end", session_id="codex:s1", tool_id="a", ts=self.clock(), **CX))
        self.assertTrue(m2.snapshot()["GPT"]["working"], "завдання підхоплено після перезапуску")
        self.clock.tick(10)
        m2.apply_event(dict(event="task_end", session_id="codex:s1", ts=self.clock(), **CX))
        r = self.rows()
        self.assertEqual(len(r), 1)
        self.assertEqual(r[0]["duration"], 40)


class HookScriptTest(unittest.TestCase):
    def test_hooks_never_send_private_text(self):
        import json
        import subprocess
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        code = ("const c=require('./integrations/codex/ai_office_hook.js'),a=require('./integrations/antigravity/ai_office_hook.js');"
                "const o=[c.buildPayload({hook_event_name:'PreToolUse',session_id:'s',turn_id:'t',tool_use_id:'u',tool_name:'Bash',"
                "tool_input:{command:'SECRET'},prompt:'SECRET',last_assistant_message:'SECRET'}),"
                "...a.buildPayloads({hook_event_name:'PostToolUse',conversationId:'c',lastUserInput:'SECRET',"
                "toolCall:{id:'i',name:'run_command',args:{x:'SECRET'}}})];console.log(JSON.stringify(o))")
        out = subprocess.run(["node", "-e", code], cwd=root, capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn("SECRET", out.stdout)
        self.assertEqual(len(json.loads(out.stdout)), 3)


if __name__ == "__main__":
    unittest.main()


import test_stats_api as _tsa  # noqa: E402


class ClientsApiTest(_tsa.StatsApiTest):
    """Той самий локальний шлях приймання: POST /api/event з токеном → /api/status, /api/stats, інтеграції."""

    def test_codex_and_antigravity_events_over_http(self):
        c, _ = self.req("POST", "/api/event", dict(event="task_start", session_id="codex:a", **CX))
        self.assertEqual(c, 401, "без токена події не приймаються (наявна авторизація)")
        self.assertEqual(self.event(event="session_start", session_id="codex:a", **CX)[0], 200)
        c, st = self.req("GET", "/api/status")
        self.assertFalse(st["agents"]["GPT"]["working"], "відкриття клієнта таймер не запускає")
        self.assertEqual(self.event(event="task_start", session_id="codex:a", task_id="t1", model="gpt-5", **CX)[0], 200)
        self.assertEqual(self.event(event="task_start", session_id="agy:1", client="antigravity-ide", **AG)[0], 200)
        c, st = self.req("GET", "/api/status")
        self.assertTrue(st["agents"]["GPT"]["working"] and st["agents"]["GEMINI"]["working"])
        self.assertEqual(st["agents"]["GPT"]["source_label"], "Codex")
        self.assertEqual(st["agents"]["GEMINI"]["client"], "antigravity-ide")
        self.assertEqual(self.event(event="task_end", session_id="codex:a", task_id="t1", **CX)[0], 200)
        self.assertEqual(self.event(event="task_end", session_id="agy:1", **AG)[0], 200)
        c, js = self.stats()
        self.assertEqual(c, 200)
        a = js["periods"]["all_time"]["agents"]
        self.assertIn("codex-hooks", a["GPT"]["by_source"])
        self.assertIn("antigravity-hooks", a["GEMINI"]["by_source"])
        self.assertEqual(a["CLAUDE"]["by_source"], {})
        c, st = self.req("GET", "/api/status")
        self.assertIn("codex", st["integrations"])
        self.assertIn("antigravity", st["integrations"])
        self.assertEqual(st["integrations"]["codex"]["state"], "connected")
        self.assertEqual(self.event(event="task_start", session_id="x", agent="CLAUDE", source="codex-hooks")[0], 400)

    def test_integrations_not_connected_without_data(self):
        c, st = self.req("GET", "/api/status")
        for k in ("codex", "antigravity"):
            self.assertEqual(st["integrations"][k]["state"], "not_connected")
            self.assertIn("немає даних", st["integrations"][k]["note"])
            self.assertTrue(st["integrations"][k]["hint"])
