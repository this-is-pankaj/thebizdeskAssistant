"""
Phase 2 Extensible Scaffold: Convert parsed gem_bids.csv into reusable GeM SKU drafts (sku_draft.json).
"""

from __future__ import annotations

import argparse
import csv
import json
import re
from pathlib import Path
from typing import Any, Dict, List


def parse_technical_specs(specs_text: str) -> Dict[str, str]:
    """Convert 'Key: Value | Key: Value' string into a normalized dictionary."""
    attrs: Dict[str, str] = {}
    if not specs_text:
        return attrs
    for part in specs_text.split("|"):
        segment = part.strip()
        if ":" not in segment:
            continue
        key, val = segment.split(":", 1)
        clean_key = re.sub(r"\s+", " ", key).strip()
        clean_val = re.sub(r"\s+", " ", val).strip()
        if clean_key and clean_val:
            attrs[clean_key] = clean_val
    return attrs


def build_sku_drafts(csv_path: Path, schema_path: Path | None = None) -> Dict[str, Any]:
    """Read gem_bids.csv and return structured SKU draft payload."""
    schema_version = "1.0.0"
    if schema_path and schema_path.exists():
        schema_data = json.loads(schema_path.read_text(encoding="utf-8"))
        schema_version = schema_data.get("schema_version", schema_version)

    items: List[Dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for idx, row in enumerate(reader, start=1):
            bid_no = (row.get("bid_number") or "").strip()
            item_idx = (row.get("item_index") or str(idx)).strip()
            slug = re.sub(r"[^A-Za-z0-9]+", "-", f"{bid_no}-{item_idx}").strip("-") or f"SKU-{idx}"
            specs_raw = (row.get("technical_specs") or "").strip()
            attrs = parse_technical_specs(specs_raw)

            items.append(
                {
                    "sku_id": slug,
                    "source_bid_number": bid_no,
                    "category": (row.get("item_category") or "").strip(),
                    "title": (row.get("item_description") or row.get("item_category") or "").strip(),
                    "uom": (row.get("unit_of_measure") or "").strip(),
                    "reference_quantity": (row.get("quantity") or "").strip(),
                    "specs_summary": specs_raw,
                    "attributes": attrs,
                    "compliance_notes": {
                        "mse_exemption": (row.get("mse_exemption") or "").strip(),
                        "startup_exemption": (row.get("startup_exemption") or "").strip(),
                        "delivery_days": (row.get("delivery_days") or "").strip(),
                    },
                }
            )

    return {
        "schema_version": schema_version,
        "item_count": len(items),
        "items": items,
    }


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Convert gem_bids.csv into GeM SKU drafts JSON.")
    parser.add_argument("--input", required=True, help="Path to gem_bids.csv")
    parser.add_argument("--output", default="./sku_draft.json", help="Output JSON path")
    parser.add_argument(
        "--schema",
        default=str(Path(__file__).with_name("schema_template.json")),
        help="Path to schema_template.json",
    )
    args = parser.parse_args(argv)

    csv_path = Path(args.input).expanduser().resolve()
    out_path = Path(args.output).expanduser().resolve()
    schema_path = Path(args.schema).expanduser().resolve()

    payload = build_sku_drafts(csv_path, schema_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Generated {payload['item_count']} SKU draft(s) -> {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
