"""Extract BOQ line items and technical specification tables from GeM Bid/RA PDFs."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Sequence

from .gem_bid_parser import _extract_after_labels


def _clean_cell(val: Any) -> str:
    if val is None:
        return ""
    return re.sub(r"\s+", " ", str(val)).strip()


def _looks_like_boq_header(row: Sequence[str]) -> bool:
    joined = " ".join(c.lower() for c in row)
    return (
        ("item" in joined or "category" in joined or "description" in joined)
        and ("qty" in joined or "quantity" in joined)
    )


def _looks_like_spec_header(row: Sequence[str]) -> bool:
    joined = " ".join(c.lower() for c in row)
    return (
        ("specification" in joined or "parameter" in joined or "spec name" in joined)
        and ("allowed" in joined or "bid requirement" in joined or "value" in joined or "specification" in joined)
    )


def _extract_boq_rows_from_table(table: List[List[Any]]) -> List[Dict[str, str]]:
    if not table or len(table) < 2:
        return []
    cleaned = [[_clean_cell(c) for c in row] for row in table if row]
    if not cleaned:
        return []

    header_idx = -1
    for i, row in enumerate(cleaned[:3]):
        if _looks_like_boq_header(row):
            header_idx = i
            break
    if header_idx < 0:
        return []

    headers = [h.lower() for h in cleaned[header_idx]]
    col_map: Dict[str, int] = {}
    for idx, h in enumerate(headers):
        if ("s.no" in h or "sl" in h or "index" in h) and "index" not in col_map:
            col_map["index"] = idx
        elif "category" in h and "category" not in col_map:
            col_map["category"] = idx
        elif ("description" in h or "item name" in h or h == "item") and "description" not in col_map:
            col_map["description"] = idx
        elif ("qty" in h or "quantity" in h) and "quantity" not in col_map:
            col_map["quantity"] = idx
        elif ("uom" in h or "unit" in h) and "uom" not in col_map:
            col_map["uom"] = idx

    items: List[Dict[str, str]] = []
    for row_num, row in enumerate(cleaned[header_idx + 1 :], start=1):
        if not any(row):
            continue
        desc = row[col_map["description"]] if "description" in col_map and col_map["description"] < len(row) else ""
        cat = row[col_map["category"]] if "category" in col_map and col_map["category"] < len(row) else ""
        qty = row[col_map["quantity"]] if "quantity" in col_map and col_map["quantity"] < len(row) else ""
        uom = row[col_map["uom"]] if "uom" in col_map and col_map["uom"] < len(row) else ""
        idx_val = row[col_map["index"]] if "index" in col_map and col_map["index"] < len(row) else str(row_num)

        if not (desc or cat or qty):
            continue

        qty_match = re.search(r"(\d+(?:\.\d+)?)", qty)
        clean_qty = qty_match.group(1) if qty_match else qty

        items.append(
            {
                "item_index": idx_val or str(len(items) + 1),
                "item_category": cat or desc,
                "item_description": desc or cat,
                "quantity": clean_qty,
                "unit_of_measure": uom,
            }
        )
    return items


def _extract_specs_from_table(table: List[List[Any]]) -> List[str]:
    if not table or len(table) < 2:
        return []
    cleaned = [[_clean_cell(c) for c in row] for row in table if row]
    if not cleaned:
        return []

    header_idx = -1
    for i, row in enumerate(cleaned[:3]):
        if _looks_like_spec_header(row):
            header_idx = i
            break
    if header_idx < 0:
        return []

    headers = [h.lower() for h in cleaned[header_idx]]
    key_col = 0
    val_col = len(headers) - 1
    for idx, h in enumerate(headers):
        if "specification name" in h or "parameter" in h or h == "specification":
            key_col = idx
        elif "bid requirement" in h or "allowed values" in h or "value" in h:
            val_col = idx
    if val_col == key_col and len(headers) > 1:
        val_col = len(headers) - 1

    pairs: List[str] = []
    for row in cleaned[header_idx + 1 :]:
        if len(row) <= max(key_col, val_col):
            continue
        k = row[key_col]
        v = row[val_col]
        if k and v and k.lower() not in {"specification", "specification name", "category"}:
            pairs.append(f"{k}: {v}")
    return pairs


def extract_items_and_specs(tables: List[List[List[Any]]], full_text: str) -> List[Dict[str, str]]:
    """
    Combine extracted PDF tables and fallback text into normalized line items.
    Always returns at least one summary item row when metadata text is present.
    """
    boq_items: List[Dict[str, str]] = []
    spec_pairs: List[str] = []

    for table in tables or []:
        boq_rows = _extract_boq_rows_from_table(table)
        if boq_rows:
            boq_items.extend(boq_rows)
            continue
        specs = _extract_specs_from_table(table)
        if specs:
            spec_pairs.extend(specs)

    specs_summary = " | ".join(dict.fromkeys(spec_pairs))

    if boq_items:
        for item in boq_items:
            item["technical_specs"] = specs_summary
        return boq_items

    # Fallback: single-item tender header extraction from text
    category = _extract_after_labels(full_text, [r"Item\s+Category", r"Category"])
    description = _extract_after_labels(
        full_text, [r"Item\s+Description", r"Product\s+Description", r"Item\s+Name"]
    ) or category
    qty_raw = _extract_after_labels(full_text, [r"Total\s+Quantity", r"Quantity"])
    qty_match = re.search(r"(\d+(?:\.\d+)?)", qty_raw)
    qty = qty_match.group(1) if qty_match else qty_raw
    uom = _extract_after_labels(full_text, [r"Unit\s+of\s+Measure", r"UOM"])

    return [
        {
            "item_index": "1",
            "item_category": category,
            "item_description": description,
            "quantity": qty,
            "unit_of_measure": uom,
            "technical_specs": specs_summary,
        }
    ]
