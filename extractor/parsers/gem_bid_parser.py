"""Extract structured buyer, schedule, EMD/ePBG, and policy metadata from GeM Bid/RA PDF text."""

from __future__ import annotations

import re
from typing import Dict, Iterable, Optional

BID_NUMBER_RE = re.compile(r"\b(GEM/\d{4}/[BR]/\d+)\b", re.IGNORECASE)


def _clean_value(raw: Optional[str]) -> str:
    if not raw:
        return ""
    cleaned = re.sub(r"\s+", " ", raw).strip(" \t\r\n:-–|")
    return cleaned


def _extract_after_labels(text: str, labels: Iterable[str]) -> str:
    """Return the first non-empty value following any label pattern on the same line or next line."""
    for label in labels:
        pattern = re.compile(
            rf"(?:^|\n)\s*{label}(?:\s*/\s*[^\n:]{{1,60}})?\s*[:\-]\s*([^\n]+)",
            re.IGNORECASE,
        )
        match = pattern.search(text)
        if match:
            val = _clean_value(match.group(1))
            if val:
                return val

        # Fallback: label on its own line, value on the next line
        multiline_pattern = re.compile(
            rf"(?:^|\n)\s*{label}(?:\s*/\s*[^\n]{{1,60}})?\s*\n\s*([^\n]+)",
            re.IGNORECASE,
        )
        m2 = multiline_pattern.search(text)
        if m2:
            val = _clean_value(m2.group(1))
            if val:
                return val
    return ""


def _extract_amount(raw: str) -> str:
    if not raw:
        return ""
    if re.search(r"\b(no|not\s+required|exempt|nil)\b", raw, re.IGNORECASE):
        return "No"
    m = re.search(r"(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.\d{1,2})?)", raw, re.IGNORECASE)
    if m:
        return m.group(1).replace(",", "")
    return _clean_value(raw)


def _extract_percentage(raw: str) -> str:
    if not raw:
        return ""
    if re.search(r"\b(no|not\s+required|nil)\b", raw, re.IGNORECASE):
        return "0"
    m = re.search(r"(\d+(?:\.\d+)?)\s*%?", raw)
    return m.group(1) if m else _clean_value(raw)


def _extract_days(raw: str) -> str:
    if not raw:
        return ""
    m = re.search(r"(\d+)\s*(?:days?)?", raw, re.IGNORECASE)
    return m.group(1) if m else _clean_value(raw)


def _normalize_yes_no(raw: str) -> str:
    if not raw:
        return ""
    lower = raw.lower()
    if "yes" in lower:
        return "Yes"
    if "no" in lower:
        return "No"
    return _clean_value(raw)


def parse_bid_metadata(full_text: str) -> Dict[str, str]:
    """Parse GeM Bid/RA PDF text into normalized metadata fields."""
    text = full_text or ""

    bid_match = BID_NUMBER_RE.search(text)
    bid_number = bid_match.group(1).upper() if bid_match else _extract_after_labels(
        text, [r"Bid\s*(?:Number|No\.?)", r"RA\s*(?:Number|No\.?)"]
    ).upper()

    if "/R/" in bid_number or re.search(r"\bReverse\s+Auction\b", text[:600], re.IGNORECASE):
        bid_type = "RA"
    elif bid_number or re.search(r"\bBid\s+Details\b", text, re.IGNORECASE):
        bid_type = "BID"
    else:
        bid_type = ""

    bid_date = _extract_after_labels(
        text, [r"Bid\s+Date", r"Dated", r"Published\s+Date"]
    )
    end_date = _extract_after_labels(
        text, [r"Bid\s+End\s+Date\s*/?\s*Time", r"RA\s+End\s+Date\s*/?\s*Time", r"End\s+Date"]
    )
    bid_opening_date = _extract_after_labels(
        text, [r"Bid\s+Opening\s+Date\s*/?\s*Time", r"Opening\s+Date"]
    )

    buyer_ministry = _extract_after_labels(
        text, [r"Ministry\s*/\s*State\s+Name", r"Ministry\s+Name"]
    )
    buyer_department = _extract_after_labels(text, [r"Department\s+Name"])
    buyer_organization = _extract_after_labels(
        text, [r"Organi[sz]ation\s+Name"]
    )
    buyer_office = _extract_after_labels(text, [r"Office\s+Name"])
    consignee_location = _extract_after_labels(
        text,
        [
            r"Consignees?\s*/?\s*Reporting\s+Officer",
            r"Consignee\s+Location",
            r"Delivery\s+Location",
        ],
    )

    estimated_value_raw = _extract_after_labels(
        text, [r"Estimated\s+Bid\s+Value", r"Estimated\s+Value"]
    )
    emd_raw = _extract_after_labels(text, [r"EMD\s+Amount", r"EMD\s+Detail"])
    epbg_raw = _extract_after_labels(
        text, [r"ePBG\s+Percentage\s*(?:\(%\))?", r"ePBG\s+Detail"]
    )
    delivery_raw = _extract_after_labels(
        text, [r"Delivery\s+Days", r"Delivery\s+Period"]
    )

    mse_raw = _extract_after_labels(
        text,
        [
            r"MSE\s+Exemption\s+for\s+Years\s+of\s+Experience\s+and\s+Turnover",
            r"MSE\s+Exemption",
        ],
    )
    startup_raw = _extract_after_labels(
        text,
        [
            r"Startup\s+Exemption\s+for\s+Years\s+of\s+Experience\s+and\s+Turnover",
            r"Startup\s+Exemption",
        ],
    )

    has_atc = bool(
        re.search(
            r"(?:Buyer\s+Added\s+Bid\s+Specific\s+Terms|Additional\s+Terms\s+and\s+Conditions|\bATC\b)",
            text,
            re.IGNORECASE,
        )
    )

    return {
        "bid_number": bid_number,
        "bid_type": bid_type,
        "bid_date": bid_date,
        "end_date": end_date,
        "bid_opening_date": bid_opening_date,
        "buyer_ministry": buyer_ministry,
        "buyer_department": buyer_department,
        "buyer_organization": buyer_organization,
        "buyer_office": buyer_office,
        "consignee_location": consignee_location,
        "estimated_value": _extract_amount(estimated_value_raw),
        "emd_amount": _extract_amount(emd_raw),
        "epbg_percentage": _extract_percentage(epbg_raw),
        "delivery_days": _extract_days(delivery_raw),
        "mse_exemption": _normalize_yes_no(mse_raw),
        "startup_exemption": _normalize_yes_no(startup_raw),
        "has_atc_attachment": "Yes" if has_atc else "No",
    }
