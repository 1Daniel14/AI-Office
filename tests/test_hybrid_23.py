# -*- coding: utf-8 -*-
"""v2.3: гібридний трекінг — розширення браузера + резервне відстеження десктопних вікон.

Без реальних вікон і без очікування в реальному часі (фіктивний годинник)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import activity as act  # noqa: E402
import tracker  # noqa: E402
from test_activity import Base  # noqa: E402


class TestHybridSuppression(Base):
    def setUp(self):
        super().setUp()
        self.m.set_available("GEMINI", "window", 20.0, True)

    def window(self, agent="GEMINI"):
        self.m.touch_estimated(agent, "window", detail="Enter · Gemini", default_hold=20.0)

    def test_idle_tab_does_not_disable_window_fallback(self):
        # відкрита порожня вкладка Gemini (сесій 0/1) + робота в десктопному застосунку
        self.ev("session_start", sid="tab-1", agent="GEMINI", source="browser")
        self.clock.tick(5)
        self.window()
        s = self.snap("GEMINI")
        self.assertTrue(s["working"])
        self.assertEqual(s["source"], "window")
        self.assertEqual(s["confidence"], act.ESTIMATED)
        self.assertEqual(s["sessions"], 1)
        self.assertEqual(s["active_sessions"], 0)

    def test_idle_tab_heartbeats_do_not_disable_window_fallback(self):
        self.ev("session_start", sid="tab-1", agent="GEMINI", source="browser")
        self.clock.tick(15)
        self.ev("heartbeat", sid="tab-1", agent="GEMINI", source="browser", busy=False)
        self.clock.tick(1)
        self.window()
        self.assertTrue(self.snap("GEMINI")["working"])

    def test_active_generation_takes_priority(self):
        self.ev("session_start", sid="tab-1", agent="GEMINI", source="browser")
        self.ev("task_start", sid="tab-1", agent="GEMINI", source="browser")
        self.clock.tick(1)
        self.window()
        s = self.snap("GEMINI")
        self.assertTrue(s["working"])
        self.assertEqual(s["source"], "browser")
        self.assertEqual(s["active_sessions"], 1)

    def test_enter_that_sent_prompt_is_absorbed_by_browser_task(self):
        # Enter у вкладці (вікно браузера з заголовком «Gemini») → генерація → task_end:
        # агент не має «працювати» ще 20 с за імпульсом вікна
        self.ev("session_start", sid="tab-1", agent="GEMINI", source="browser")
        self.window()
        self.clock.tick(0.3)
        self.ev("task_start", sid="tab-1", agent="GEMINI", source="browser")
        self.clock.tick(4)
        self.window()                       # клік у вікні під час генерації
        self.clock.tick(4)
        self.ev("task_end", sid="tab-1", agent="GEMINI", source="browser")
        s = self.snap("GEMINI")
        self.assertFalse(s["working"])
        self.assertEqual(s["state"], act.IDLE)
        # нова активність у десктопному застосунку після завершення — знову рахується
        self.clock.tick(3)
        self.window()
        s = self.snap("GEMINI")
        self.assertTrue(s["working"])
        self.assertEqual(s["source"], "window")

    def test_hook_sessions_still_suppress_estimated(self):
        # точні hooks (навіть вільна сесія) і далі мають пріоритет над імпульсами
        self.ev("session_start", sid="g1", agent="GEMINI", source="gemini-hooks")
        self.window()
        self.assertFalse(self.snap("GEMINI")["working"])
        self.ev("session_end", sid="g1", agent="GEMINI", source="gemini-hooks")
        self.clock.tick(5)
        self.window()
        self.assertFalse(self.snap("GEMINI")["working"], "EXACT_SUPPRESS після hooks збережено")

    def test_closed_tab_does_not_suppress(self):
        self.ev("session_start", sid="tab-1", agent="GPT", source="browser")
        self.ev("session_end", sid="tab-1", agent="GPT", source="browser")
        self.clock.tick(2)
        self.m.touch_estimated("GPT", "window", detail="клік · ChatGPT", default_hold=20.0)
        self.assertTrue(self.snap("GPT")["working"])


class TestWindowRules(unittest.TestCase):
    def c(self, title, proc="msedge.exe"):
        return tracker.classify({"title": title, "process": proc})

    def test_desktop_and_pwa_titles_case_insensitive(self):
        self.assertEqual(self.c("ChatGPT"), "GPT")
        self.assertEqual(self.c("chatgpt - Microsoft Edge"), "GPT")
        self.assertEqual(self.c("CHAT GPT"), "GPT")
        self.assertEqual(self.c("Gemini"), "GEMINI")
        self.assertEqual(self.c("GEMINI — Google"), "GEMINI")
        self.assertEqual(self.c("Google AI Studio"), "GEMINI")
        self.assertEqual(self.c("My prompt | google ai studio"), "GEMINI")
        self.assertEqual(self.c("Claude"), "CLAUDE")
        self.assertEqual(self.c("Новий чат - claude"), "CLAUDE")

    def test_desktop_processes(self):
        self.assertEqual(self.c("", "ChatGPT.exe"), "GPT")
        self.assertEqual(self.c("Anything", "Claude.exe"), "CLAUDE")
        self.assertEqual(self.c("x", "gemini.exe"), "GEMINI")

    def test_not_agents(self):
        self.assertIsNone(self.c("AI OFFICE v2.3 — Gemini"))           # власне вікно
        self.assertIsNone(self.c("gemini.py - Visual Studio Code", "Code.exe"))
        self.assertIsNone(self.c("Claude Code", "msedge.exe"))           # документація/CLI, не застосунок
        self.assertIsNone(self.c("✳ claude", "WindowsTerminal.exe"))     # Claude Code CLI у терміналі
        self.assertIsNone(self.c("Claudette's recipes"))
        self.assertIsNone(self.c("Notepad"))


if __name__ == "__main__":
    unittest.main()
