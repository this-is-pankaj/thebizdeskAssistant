import sys
import tempfile
import tkinter as tk
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT_DIR))

from desktop_app.core import (
    DesktopSettings,
    build_browser_args,
    calculate_next_bid,
    chrome_has_extension,
    evaluate_bid_guardrail,
    filter_tender_rows,
    format_duration,
    format_inr,
    get_bundled_extension_dir,
    load_bids_csv,
    load_settings,
    normalize_portal_url,
    parse_remaining_seconds,
    parse_rupee_amount,
    save_settings,
)
from desktop_app.app import BizDeskDesktopApp


class TestDesktopAppCore(unittest.TestCase):
    def test_format_inr_indian_numbering(self):
        self.assertEqual(format_inr(485000), "₹4,85,000")
        self.assertEqual(format_inr(485500.5), "₹4,85,500.50")
        self.assertEqual(format_inr(12345678), "₹1,23,45,678")
        self.assertEqual(format_inr(999), "₹999")
        self.assertEqual(format_inr(float("nan")), "--")

    def test_guardrail_parity_rules(self):
        state = {
            "is_armed": True,
            "armed_ra_number": "GEM/2026/R/908877",
            "floor_price": 485000,
            "decrement_type": "fixed",
            "decrement_value": 500,
            "trigger_window_sec": 60,
        }
        self.assertEqual(
            evaluate_bid_guardrail(state, {
                "ra_number": "GEM/2026/R/908877", "current_l1": 485000, "is_user_l1": False, "remaining_seconds": 30
            })["reason"],
            "FLOOR_BREACH",
        )
        self.assertEqual(
            evaluate_bid_guardrail(state, {
                "ra_number": "GEM/2026/R/908877", "current_l1": 485300, "is_user_l1": False, "remaining_seconds": 30
            })["reason"],
            "FLOOR_BREACH",
        )
        self.assertEqual(
            evaluate_bid_guardrail(state, {
                "ra_number": "GEM/2026/R/908877", "current_l1": parse_rupee_amount("--"), "is_user_l1": False, "remaining_seconds": 30
            })["reason"],
            "INVALID_L1",
        )
        self.assertEqual(
            evaluate_bid_guardrail(state, {
                "ra_number": "GEM/2026/R/908877", "current_l1": 490000, "is_user_l1": False, "remaining_seconds": 3
            })["reason"],
            "TOO_CLOSE_TO_END",
        )
        self.assertEqual(
            evaluate_bid_guardrail(state, {
                "ra_number": "GEM/2026/R/908877", "current_l1": 490000, "is_user_l1": True, "remaining_seconds": 30
            })["reason"],
            "ALREADY_L1",
        )
        ok = evaluate_bid_guardrail(state, {
            "ra_number": "GEM/2026/R/908877", "current_l1": 485500, "is_user_l1": False, "remaining_seconds": 30
        })
        self.assertTrue(ok["allowed"])
        self.assertEqual(ok["next_bid"], 485000.0)
        self.assertEqual(calculate_next_bid(500000, "percent", 1), 495000.0)

    def test_time_and_url_normalization(self):
        self.assertEqual(parse_remaining_seconds("01:30"), 90.0)
        self.assertEqual(parse_remaining_seconds("00:01:05"), 65.0)
        self.assertEqual(format_duration(90), "01:30")
        self.assertEqual(normalize_portal_url("https://bidplus.gem.gov.in/all-bids"), "https://bidplus.gem.gov.in/all-bids")
        self.assertEqual(normalize_portal_url("https://www.ireps.gov.in"), "https://www.ireps.gov.in")
        self.assertEqual(normalize_portal_url("ireps.gov.in"), "https://ireps.gov.in")
        self.assertEqual(normalize_portal_url("http://localhost:8080"), "http://localhost:8080")
        with self.assertRaises(ValueError):
            normalize_portal_url("")
        with self.assertRaises(ValueError):
            normalize_portal_url("javascript:alert(1)")

    def test_browser_args_and_bundled_extension(self):
        plain = build_browser_args("b.exe", "https://x.in", True)
        self.assertEqual(plain, ["b.exe", "--app=https://x.in"])
        ext = build_browser_args("b.exe", "https://x.in", True, Path("C:/ext"))
        self.assertTrue(any(a.startswith("--load-extension=") for a in ext))
        self.assertFalse(any(a.startswith("--app=") for a in ext))
        self.assertTrue((get_bundled_extension_dir() / "manifest.json").exists())

    def test_chrome_extension_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            ext = Path(tmp) / "ext"
            base = Path(tmp) / "User Data"
            (base / "Default").mkdir(parents=True)
            self.assertFalse(chrome_has_extension(base, ext))
            escaped = str(ext).replace("\\", "\\\\")
            (base / "Default" / "Secure Preferences").write_text('{"path":"%s"}' % escaped, encoding="utf-8")
            self.assertTrue(chrome_has_extension(base, ext))

    def test_settings_and_csv_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cfg_path = tmp_path / "settings.json"
            s = DesktopSettings(input_dir="D:/tenders", watch_interval_sec=7.5, sound_enabled=False)
            save_settings(s, cfg_path)
            loaded = load_settings(cfg_path)
            self.assertEqual(loaded.input_dir, "D:/tenders")
            self.assertEqual(loaded.watch_interval_sec, 7.5)
            self.assertFalse(loaded.sound_enabled)

            csv_path = tmp_path / "gem_bids.csv"
            csv_path.write_text(
                "\ufeffbid_number,bid_type,buyer_department,item_description,parse_status\n"
                "GEM/2026/B/1,BID,Defence,All in One PC,SUCCESS\n"
                "GEM/2026/R/2,RA,Health,Online UPS,NEEDS_OCR\n",
                encoding="utf-8",
            )
            rows = load_bids_csv(csv_path)
            self.assertEqual(len(rows), 2)
            self.assertEqual(len(filter_tender_rows(rows, query="ups", status_filter="ALL")), 1)
            self.assertEqual(len(filter_tender_rows(rows, query="", status_filter="NEEDS_OCR")), 1)

    def test_tkinter_app_smoke_construction(self):
        root = tk.Tk()
        root.withdraw()
        try:
            app = BizDeskDesktopApp(root)
            self.assertEqual(app.notebook.index("end"), 4)
            root.update_idletasks()
        finally:
            root.destroy()


if __name__ == "__main__":
    unittest.main()
