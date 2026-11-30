# -*- coding: utf-8 -*-
"""v3.0: посилений пейринг /api/pair — токен отримує лише розширення AI Office (суворий формат Origin,
маркер X-AI-Office-Extension, прив'язка «довіра з першого разу» для кожного браузерного рушія)
і скидання прив'язки POST /api/pair/reset (лише сам симулятор / локальні програми)."""
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tracker as trk  # noqa: E402
from test_api import ApiTest  # noqa: E402

MARK = {"X-AI-Office-Extension": "ai-office-tracker@local"}
CHROME = "chrome-extension://" + "abcdefghijklmnop" * 2
CHROME2 = "chrome-extension://" + "p" * 32
FIREFOX = "moz-extension://0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b"
FIREFOX2 = "moz-extension://11111111-2222-3333-4444-555555555555"


class PairCheckTest(unittest.TestCase):
    """Чиста функція рішення — без HTTP."""

    def test_origin_format(self):
        for bad in ("chrome-extension://abc", "chrome-extension://" + "z" * 32, "chrome-extension://" + "a" * 33,
                    "moz-extension://not-a-uuid", "safari-web-extension://x", "https://evil.example", "", None,
                    CHROME + "/", CHROME.upper()):
            self.assertFalse(trk.pair_check(bad, "ai-office-tracker@local", [])[0], bad)
        self.assertEqual(trk.pair_check(CHROME, "ai-office-tracker@local", []), (True, "", True))
        self.assertEqual(trk.pair_check(FIREFOX, "ai-office-tracker@local", []), (True, "", True))

    def test_marker_required(self):
        self.assertFalse(trk.pair_check(CHROME, None, [])[0])
        self.assertFalse(trk.pair_check(CHROME, "other@ext", [])[0])

    def test_trust_on_first_use_per_engine(self):
        self.assertEqual(trk.pair_check(CHROME, "ai-office-tracker@local", [CHROME]), (True, "", False))
        self.assertFalse(trk.pair_check(CHROME2, "ai-office-tracker@local", [CHROME])[0])
        # Firefox прив'язується окремо від Chrome/Edge
        self.assertEqual(trk.pair_check(FIREFOX, "ai-office-tracker@local", [CHROME]), (True, "", True))
        self.assertFalse(trk.pair_check(FIREFOX2, "ai-office-tracker@local", [CHROME, FIREFOX])[0])


class PairApiTest(unittest.TestCase):
    """Справжній HTTP-сервер (сервер і req — як в ApiTest; тести ApiTest тут не повторюються)."""
    setUpClass = classmethod(ApiTest.setUpClass.__func__)
    tearDownClass = classmethod(ApiTest.tearDownClass.__func__)
    req = ApiTest.req

    def setUp(self):
        self.req("POST", "/api/pair/reset", {})

    def pair(self, origin, marker=True):
        h = {"Origin": origin}
        if marker:
            h.update(MARK)
        return self.req("POST", "/api/pair", {}, h)

    def test_only_our_extension_gets_token(self):
        self.assertEqual(self.pair(CHROME, marker=False)[0], 403)
        self.assertEqual(self.pair("chrome-extension://abc")[0], 403)
        code, j, h = self.pair(CHROME)
        self.assertEqual(code, 200)
        self.assertEqual(j["token"], self.token)
        self.assertEqual(h.get("Access-Control-Allow-Origin"), CHROME)
        self.assertEqual(self.pair(CHROME)[0], 200, "прив'язане розширення пейриться повторно")
        code, j, _ = self.pair(CHROME2)
        self.assertEqual(code, 403, "чуже розширення того ж браузера — без токена")
        self.assertNotIn("token", j)
        self.assertEqual(self.pair(FIREFOX)[0], 200, "Firefox — окрема прив'язка")
        saved = json.loads((Path(self.tmp.name) / "integrations.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["browser"]["origins"], [CHROME, FIREFOX])

    def test_reset_only_from_simulator_or_local(self):
        self.assertEqual(self.pair(CHROME)[0], 200)
        own = f"http://127.0.0.1:{self.port}"
        for origin in (CHROME, "https://evil.example", "null"):
            self.assertEqual(self.req("POST", "/api/pair/reset", {}, {"Origin": origin})[0], 403, origin)
        self.assertEqual(self.pair(CHROME2)[0], 403)
        self.assertEqual(self.req("POST", "/api/pair/reset", {}, {"Origin": own})[0], 200)
        self.assertEqual(self.pair(CHROME2)[0], 200, "після скидання — нове розширення")

    def test_preflight_allows_marker_header(self):
        _, _, h = self.req("OPTIONS", "/api/pair", None, {"Origin": CHROME})
        self.assertIn("X-AI-Office-Extension", h.get("Access-Control-Allow-Headers") or "")

    def test_local_programs_still_pair(self):
        code, j, _ = self.req("POST", "/api/pair", {})
        self.assertEqual(code, 200)
        self.assertEqual(j["token"], self.token)


# ApiTest імпортовано лише як базу — не запускати його тести вдруге в цьому модулі
del ApiTest

if __name__ == "__main__":
    unittest.main()
