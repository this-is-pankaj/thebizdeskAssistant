import csv
import json
import logging
import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT_DIR / "extractor"))
sys.path.insert(0, str(ROOT_DIR / "catalogue_prep"))

import pymupdf
from parsers.gem_bid_parser import parse_bid_metadata
from parsers.table_extractor import extract_items_and_specs
from extract_tenders import CSV_COLUMNS, process_pdf, run_batch
from draft_catalogue import build_sku_drafts


SAMPLE_BID_TEXT = """
Bid Details
Bid Number: GEM/2026/B/5544332
Bid Date: 10-12-2026
Bid End Date/Time: 24-12-2026 15:00:00
Bid Opening Date/Time: 24-12-2026 15:30:00
Ministry/State Name: Ministry of Electronics and Information Technology
Department Name: Department of Electronics
Organisation Name: National Informatics Centre
Office Name: New Delhi HQ
Consignee/Reporting Officer: NIC Data Centre, Shastri Park
Item Category: All in One PC (V2)
Total Quantity: 25
Unit of Measure: Pieces
Estimated Bid Value: ₹18,75,000
EMD Amount: ₹37,500
ePBG Percentage(%): 3
Delivery Days: 30
MSE Exemption for Years of Experience and Turnover: Yes
Startup Exemption for Years of Experience and Turnover: Yes
Buyer Added Bid Specific Terms and Conditions (ATC)
"""


class TestGemExtractor(unittest.TestCase):
    def test_parse_bid_metadata(self):
        meta = parse_bid_metadata(SAMPLE_BID_TEXT)
        self.assertEqual(meta["bid_number"], "GEM/2026/B/5544332")
        self.assertEqual(meta["bid_type"], "BID")
        self.assertEqual(meta["buyer_ministry"], "Ministry of Electronics and Information Technology")
        self.assertEqual(meta["buyer_department"], "Department of Electronics")
        self.assertEqual(meta["estimated_value"], "1875000")
        self.assertEqual(meta["emd_amount"], "37500")
        self.assertEqual(meta["epbg_percentage"], "3")
        self.assertEqual(meta["delivery_days"], "30")
        self.assertEqual(meta["mse_exemption"], "Yes")
        self.assertEqual(meta["startup_exemption"], "Yes")
        self.assertEqual(meta["has_atc_attachment"], "Yes")

    def test_extract_items_and_specs_tables(self):
        tables = [
            [
                ["S.No", "Item Category", "Item Description", "Quantity", "UOM"],
                ["1", "All in One PC", "i7 16GB 512GB SSD", "25", "Pieces"],
                ["2", "UPS", "Online UPS 2 KVA", "25", "Nos"],
            ],
            [
                ["Specification Name", "Bid Requirement (Allowed Values)"],
                ["Processor", "Intel Core i7 13th Gen"],
                ["RAM", "16 GB DDR4"],
            ],
        ]
        items = extract_items_and_specs(tables, SAMPLE_BID_TEXT)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["quantity"], "25")
        self.assertIn("Processor: Intel Core i7 13th Gen", items[0]["technical_specs"])
        self.assertIn("RAM: 16 GB DDR4", items[0]["technical_specs"])

    def test_empty_folder_and_resilience(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            in_dir = tmp_path / "empty_in"
            in_dir.mkdir()
            out_csv = tmp_path / "out" / "gem_bids.csv"
            logger = logging.getLogger("test_empty")
            rows, _, count = run_batch(in_dir, out_csv, logger)
            self.assertEqual(count, 0)
            self.assertEqual(rows, [])
            self.assertTrue(out_csv.exists())
            raw_bytes = out_csv.read_bytes()
            self.assertTrue(raw_bytes.startswith(b"\xef\xbb\xbf"))

    def test_corrupt_and_scanned_and_valid_pdfs(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            in_dir = tmp_path / "pdfs"
            in_dir.mkdir()
            out_csv = tmp_path / "out" / "gem_bids.csv"

            # 1. Corrupted PDF
            corrupt_pdf = in_dir / "corrupt.pdf"
            corrupt_pdf.write_bytes(b"NOT_A_REAL_PDF_FILE_12345")

            # 2. Scanned / < 50 chars PDF
            scanned_pdf = in_dir / "scanned.pdf"
            with pymupdf.open() as doc:
                page = doc.new_page()
                page.insert_text((72, 72), "Hi")
                doc.save(str(scanned_pdf))

            # 3. Valid GeM Bid PDF
            valid_pdf = in_dir / "GEM_2026_B_5544332.pdf"
            with pymupdf.open() as doc:
                page = doc.new_page()
                y = 50
                for line in SAMPLE_BID_TEXT.strip().splitlines():
                    page.insert_text((50, y), line)
                    y += 14
                doc.save(str(valid_pdf))

            logger = logging.getLogger("test_batch")
            rows, _, count = run_batch(in_dir, out_csv, logger)
            self.assertEqual(count, 3)
            self.assertTrue(out_csv.exists())

            by_file = {r["source_pdf"]: r for r in rows}
            self.assertEqual(by_file["corrupt.pdf"]["parse_status"], "PARTIAL")
            self.assertEqual(by_file["scanned.pdf"]["parse_status"], "NEEDS_OCR")
            self.assertEqual(by_file["GEM_2026_B_5544332.pdf"]["parse_status"], "SUCCESS")
            self.assertEqual(by_file["GEM_2026_B_5544332.pdf"]["bid_number"], "GEM/2026/B/5544332")

            with out_csv.open("r", encoding="utf-8-sig", newline="") as f:
                reader = csv.DictReader(f)
                self.assertEqual(reader.fieldnames, CSV_COLUMNS)
                csv_rows = list(reader)
                self.assertEqual(len(csv_rows), 3)

            # Verify Phase 2 catalogue draft builder
            draft = build_sku_drafts(out_csv, ROOT_DIR / "catalogue_prep" / "schema_template.json")
            self.assertEqual(draft["item_count"], 3)
            self.assertTrue(any(item["source_bid_number"] == "GEM/2026/B/5544332" for item in draft["items"]))


if __name__ == "__main__":
    unittest.main()
