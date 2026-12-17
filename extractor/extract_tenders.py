"""
Local Python PDF-to-CSV Pipeline for thebizdeskAssistant.

Supports:
  - Batch extraction:
      python extract_tenders.py --input ~/Downloads/gem_tenders --output ./output/gem_bids.csv
  - Watch mode (polls every 5s):
      python extract_tenders.py --input ~/Downloads/gem_tenders --output ./output/gem_bids.csv --watch
"""

from __future__ import annotations

import argparse
import logging
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pymupdf
import pandas as pd
import pdfplumber

from parsers.gem_bid_parser import parse_bid_metadata
from parsers.table_extractor import extract_items_and_specs

CSV_COLUMNS = [
    "bid_number",
    "bid_type",
    "bid_date",
    "end_date",
    "bid_opening_date",
    "buyer_ministry",
    "buyer_department",
    "buyer_organization",
    "buyer_office",
    "consignee_location",
    "item_index",
    "item_category",
    "item_description",
    "quantity",
    "unit_of_measure",
    "technical_specs",
    "estimated_value",
    "emd_amount",
    "epbg_percentage",
    "delivery_days",
    "mse_exemption",
    "startup_exemption",
    "has_atc_attachment",
    "source_pdf",
    "parse_status",
    "parse_notes",
]


def _setup_logger(log_path: Path) -> logging.Logger:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("gem_extractor")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()

    file_handler = logging.FileHandler(log_path, encoding="utf-8")
    file_handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
    logger.addHandler(file_handler)

    stream_handler = logging.StreamHandler(sys.stdout)
    stream_handler.setFormatter(logging.Formatter("[%(levelname)s] %(message)s"))
    logger.addHandler(stream_handler)
    return logger


def _empty_row(source_pdf: str, status: str, notes: str) -> Dict[str, str]:
    row = {col: "" for col in CSV_COLUMNS}
    row["source_pdf"] = source_pdf
    row["parse_status"] = status
    row["parse_notes"] = notes
    return row


def process_pdf(pdf_path: Path, logger: Optional[logging.Logger] = None) -> List[Dict[str, str]]:
    """Extract metadata and BOQ/spec rows from a single GeM PDF without crashing on malformed inputs."""
    pdf_name = pdf_path.name
    pages_text: List[str] = []
    tables: List[List[List[Any]]] = []

    try:
        with pymupdf.open(str(pdf_path)) as doc:
            for page in doc:
                pages_text.append(page.get_text("text") or "")
    except Exception as exc:
        msg = f"Failed to open/read PDF '{pdf_name}': {exc}"
        if logger:
            logger.error(msg)
        return [_empty_row(pdf_name, "PARTIAL", msg)]

    full_text = "\n".join(pages_text).strip()
    if len(full_text) < 50:
        note = "Extracted fewer than 50 text characters; scanned image PDF requires OCR."
        if logger:
            logger.warning("%s (%s)", pdf_name, note)
        return [_empty_row(pdf_name, "NEEDS_OCR", note)]

    try:
        with pdfplumber.open(str(pdf_path)) as plumbed:
            for page in plumbed.pages:
                extracted = page.extract_tables() or []
                for tbl in extracted:
                    if tbl:
                        tables.append(tbl)
    except Exception as exc:
        if logger:
            logger.warning("Table extraction warning for '%s': %s", pdf_name, exc)

    metadata = parse_bid_metadata(full_text)
    items = extract_items_and_specs(tables, full_text)

    critical_missing = [k for k in ("bid_number", "buyer_department", "end_date") if not metadata.get(k)]
    parse_status = "SUCCESS" if not critical_missing else "PARTIAL"
    parse_notes = (
        f"Missing fields: {', '.join(critical_missing)}"
        if critical_missing
        else "Extracted cleanly"
    )

    rows: List[Dict[str, str]] = []
    for item in items:
        row = {col: "" for col in CSV_COLUMNS}
        row.update(metadata)
        row.update(item)
        row["source_pdf"] = pdf_name
        row["parse_status"] = parse_status
        row["parse_notes"] = parse_notes
        rows.append(row)

    return rows


def write_rows_to_csv(rows: List[Dict[str, str]], output_path: Path) -> None:
    """Write normalized rows to an Excel-friendly UTF-8-SIG CSV."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    df = pd.DataFrame(rows, columns=CSV_COLUMNS)
    df.to_csv(output_path, index=False, encoding="utf-8-sig")


def run_batch(
    input_dir: Path,
    output_path: Path,
    logger: logging.Logger,
    existing_rows: Optional[List[Dict[str, str]]] = None,
    processed_sig: Optional[Dict[str, Tuple[int, int]]] = None,
) -> Tuple[List[Dict[str, str]], Dict[str, Tuple[int, int]], int]:
    """Process all new or updated PDFs inside input_dir and update output_path."""
    input_dir.mkdir(parents=True, exist_ok=True)
    rows = list(existing_rows or [])
    seen = dict(processed_sig or {})
    newly_processed = 0

    pdf_files = sorted(input_dir.glob("*.pdf"), key=lambda p: p.name.lower())
    for pdf_path in pdf_files:
        try:
            stat = pdf_path.stat()
            sig = (stat.st_mtime_ns, stat.st_size)
        except OSError:
            continue

        key = str(pdf_path.resolve())
        if seen.get(key) == sig:
            continue

        # Remove prior rows for this filename if file was updated
        rows = [r for r in rows if r.get("source_pdf") != pdf_path.name]
        extracted = process_pdf(pdf_path, logger=logger)
        rows.extend(extracted)
        seen[key] = sig
        newly_processed += 1
        logger.info("Processed %s -> %d row(s)", pdf_path.name, len(extracted))

    write_rows_to_csv(rows, output_path)
    return rows, seen, newly_processed


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Extract downloaded GeM Bid/RA PDFs into a normalized Excel-ready CSV."
    )
    parser.add_argument("--input", required=True, help="Directory containing downloaded GeM PDF files")
    parser.add_argument("--output", default="./output/gem_bids.csv", help="Output CSV path")
    parser.add_argument("--watch", action="store_true", help="Continuously watch input folder for new PDFs")
    parser.add_argument("--interval", type=float, default=5.0, help="Polling interval in seconds for --watch")
    parser.add_argument("--log-file", default=None, help="Path for parse_errors.log")
    args = parser.parse_args(argv)

    input_dir = Path(args.input).expanduser().resolve()
    output_path = Path(args.output).expanduser().resolve()
    log_path = (
        Path(args.log_file).expanduser().resolve()
        if args.log_file
        else output_path.parent / "parse_errors.log"
    )
    logger = _setup_logger(log_path)

    rows: List[Dict[str, str]] = []
    seen: Dict[str, Tuple[int, int]] = {}

    rows, seen, count = run_batch(input_dir, output_path, logger, rows, seen)
    logger.info("Initial scan complete: %d PDF(s) processed, %d total row(s) in %s", count, len(rows), output_path)

    if not args.watch:
        return 0

    logger.info("Watching %s every %.1fs (Press Ctrl+C to stop)...", input_dir, args.interval)
    try:
        while True:
            time.sleep(max(1.0, args.interval))
            rows, seen, new_count = run_batch(input_dir, output_path, logger, rows, seen)
            if new_count > 0:
                logger.info("Watch update: +%d PDF(s), %d total row(s) saved.", new_count, len(rows))
    except KeyboardInterrupt:
        logger.info("Watch mode stopped by user.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
