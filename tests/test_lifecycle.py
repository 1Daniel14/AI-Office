# -*- coding: utf-8 -*-
"""Життєвий цикл вікна симулятора (watch_window) без справжнього браузера."""
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import tracker as trk  # noqa: E402


class FakeTracker:
    def __init__(self):
        self.stop = threading.Event()
        self.started = time.time()
        self.last_beat = 0.0
        self.bye_at = 0.0


class TestWatchWindow(unittest.TestCase):
    def setUp(self):
        self.saved = (trk.FIRST_BEAT_TIMEOUT, trk.BYE_GRACE)
        trk.FIRST_BEAT_TIMEOUT, trk.BYE_GRACE = 2.0, 1.0

    def tearDown(self):
        trk.FIRST_BEAT_TIMEOUT, trk.BYE_GRACE = self.saved

    def test_window_never_connected(self):
        t = FakeTracker()
        self.assertIn("не підключилося", trk.watch_window(t, 5.0))

    def test_window_closed_by_bye(self):
        t = FakeTracker()
        t.last_beat = time.time()
        t.bye_at = time.time() + 0.01
        self.assertEqual(trk.watch_window(t, 30.0), "вікно закрито")

    def test_page_reload_survives_bye(self):
        """Оновлення сторінки: pagehide (bye), але одразу новий heartbeat — трекер не завершується."""
        t = FakeTracker()
        t.last_beat = time.time()
        t.bye_at = time.time()

        def beats():
            for _ in range(8):
                time.sleep(0.4)
                t.last_beat = time.time()
                t.bye_at = 0.0
            t.stop.set()
        threading.Thread(target=beats, daemon=True).start()
        self.assertEqual(trk.watch_window(t, 30.0), "stop")

    def test_heartbeat_timeout(self):
        t = FakeTracker()
        t.last_beat = time.time() - 10
        self.assertIn("heartbeat", trk.watch_window(t, 2.0))


class TestTokenAndState(unittest.TestCase):
    def test_token_persists_between_runs(self):
        with tempfile.TemporaryDirectory() as d:
            a = trk.TokenStore(Path(d)).value
            b = trk.TokenStore(Path(d)).value
            self.assertEqual(a, b)
            self.assertGreaterEqual(len(a), 16)

    def test_corrupted_state_files_do_not_crash(self):
        with tempfile.TemporaryDirectory() as d:
            for name in ("sessions.json", "integrations.json"):
                (Path(d) / name).write_text("{broken", encoding="utf-8")
            t = trk.Tracker(Path(d) / "nope", verbose=False, data_dir=Path(d), fallback=False,
                            settings_files={"claude": Path(d) / "x.json", "gemini": Path(d) / "y.json"})
            st = t.status()
            self.assertIn("integrations", st)
            self.assertEqual(st["integrations"]["claude"]["state"], "not_connected")


if __name__ == "__main__":
    unittest.main()
