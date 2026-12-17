"""Pure, testable core utilities for thebizdeskAssistant Desktop App."""

from __future__ import annotations

import csv
import json
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import webbrowser
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

try:
    import winsound
except ImportError:  # pragma: no cover
    winsound = None  # type: ignore[assignment]


IS_FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
ROOT_DIR = Path(__file__).resolve().parents[1]
USER_DATA_DIR = Path.home() / "Documents" / "thebizdeskAssistant"

DEFAULT_INPUT_DIR = str(Path.home() / "Downloads" / "gem_tenders")
DEFAULT_OUTPUT_CSV = str(
    (USER_DATA_DIR / "gem_bids.csv")
    if IS_FROZEN
    else (ROOT_DIR / "extractor" / "output" / "gem_bids.csv")
)
DEFAULT_SKU_JSON = str(
    (USER_DATA_DIR / "sku_draft.json")
    if IS_FROZEN
    else (ROOT_DIR / "catalogue_prep" / "sku_draft.json")
)
SETTINGS_PATH = Path.home() / ".thebizdeskAssistant" / "desktop_settings.json"


@dataclass
class DesktopSettings:
    input_dir: str = DEFAULT_INPUT_DIR
    output_csv: str = DEFAULT_OUTPUT_CSV
    sku_json: str = DEFAULT_SKU_JSON
    watch_interval_sec: float = 5.0
    sound_enabled: bool = True
    gem_portal_url: str = "https://bidplus.gem.gov.in/all-bids"


def load_settings(path: Path = SETTINGS_PATH) -> DesktopSettings:
    """Load persisted local desktop settings without failing on corrupt/missing files."""
    if not path.exists():
        return DesktopSettings()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        defaults = asdict(DesktopSettings())
        for key in defaults:
            if key in raw and raw[key] is not None:
                defaults[key] = raw[key]
        return DesktopSettings(**defaults)
    except Exception:
        return DesktopSettings()


def save_settings(settings: DesktopSettings, path: Path = SETTINGS_PATH) -> None:
    """Persist desktop settings strictly locally."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(asdict(settings), indent=2), encoding="utf-8")


def format_inr(value: Any) -> str:
    """Format a numeric amount using Indian numbering (e.g., ₹4,85,000)."""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return "--"
    if not math.isfinite(num):
        return "--"

    sign = "-" if num < 0 else ""
    num = abs(num)
    rounded = round(num, 2)
    whole = int(rounded)
    frac = round((rounded - whole) * 100)
    if frac == 100:
        whole += 1
        frac = 0

    s = str(whole)
    if len(s) <= 3:
        grouped = s
    else:
        last3 = s[-3:]
        rest = s[:-3]
        parts = []
        while len(rest) > 2:
            parts.append(rest[-2:])
            rest = rest[:-2]
        if rest:
            parts.append(rest)
        grouped = ",".join(reversed(parts)) + "," + last3

    if frac > 0:
        return f"{sign}₹{grouped}.{frac:02d}"
    return f"{sign}₹{grouped}"


def parse_rupee_amount(raw: Any) -> float:
    """Parse rupee strings like '₹4,85,500.00' into float, returning NaN on invalid input."""
    if raw is None:
        return float("nan")
    text = str(raw).strip()
    if not text or re.fullmatch(r"[-–—]+", text) or re.search(r"n/?a", text, re.IGNORECASE):
        return float("nan")
    cleaned = re.sub(r"[₹,\s]", "", text)
    cleaned = re.sub(r"^(rs\.?|inr)", "", cleaned, flags=re.IGNORECASE)
    match = re.search(r"(\d+(?:\.\d+)?)", cleaned)
    if not match:
        return float("nan")
    val = float(match.group(1))
    return val if math.isfinite(val) and val > 0 else float("nan")


def parse_remaining_seconds(raw: Any) -> float:
    """Parse 'HH:MM:SS', 'MM:SS', '1h 2m 5s', or plain seconds."""
    if raw is None:
        return float("nan")
    text = str(raw).strip()
    if not text:
        return float("nan")

    colon = re.search(r"(\d+)\s*:\s*(\d{1,2})(?:\s*:\s*(\d{1,2}))?", text)
    if colon:
        if colon.group(3) is not None:
            return float(int(colon.group(1)) * 3600 + int(colon.group(2)) * 60 + int(colon.group(3)))
        return float(int(colon.group(1)) * 60 + int(colon.group(2)))

    total = 0
    matched = False
    for unit, mult in ((r"(\d+)\s*d", 86400), (r"(\d+)\s*h", 3600), (r"(\d+)\s*m(?!s)", 60), (r"(\d+)\s*s", 1)):
        m = re.search(unit, text, re.IGNORECASE)
        if m:
            total += int(m.group(1)) * mult
            matched = True
    if matched:
        return float(total)

    if re.fullmatch(r"\d+", text):
        return float(int(text))
    return float("nan")


def format_duration(seconds: Any) -> str:
    """Format seconds as HH:MM:SS or MM:SS."""
    try:
        s = int(float(seconds))
    except (TypeError, ValueError):
        return "--"
    if s < 0:
        return "--"
    hrs, rem = divmod(s, 3600)
    mins, secs = divmod(rem, 60)
    if hrs > 0:
        return f"{hrs:02d}:{mins:02d}:{secs:02d}"
    return f"{mins:02d}:{secs:02d}"


def calculate_next_bid(current_l1: float, decrement_type: str, decrement_value: float) -> float:
    """Compute compliant next counter-bid (parity with extension/content/content_auction.js)."""
    if (
        not math.isfinite(current_l1)
        or current_l1 <= 0
        or not math.isfinite(decrement_value)
        or decrement_value <= 0
    ):
        return float("nan")

    if decrement_type == "percent":
        if decrement_value >= 100:
            return float("nan")
        raw = current_l1 * (1.0 - decrement_value / 100.0)
    else:
        raw = current_l1 - decrement_value
    return round(raw, 2)


def evaluate_bid_guardrail(state: Dict[str, Any], page_data: Dict[str, Any]) -> Dict[str, Any]:
    """
    Strict Safety Assertion Function (exact parity with extension guardrail engine).
    """
    if not state or state.get("is_armed") is not True:
        return {"allowed": False, "next_bid": None, "reason": "NOT_ARMED", "is_floor_breach": False}

    armed_ra = state.get("armed_ra_number")
    page_ra = (page_data or {}).get("ra_number")
    if not armed_ra or armed_ra != page_ra:
        return {"allowed": False, "next_bid": None, "reason": "RA_NUMBER_MISMATCH", "is_floor_breach": False}

    current_l1 = float(page_data.get("current_l1", float("nan")))
    if not math.isfinite(current_l1) or current_l1 <= 0:
        return {"allowed": False, "next_bid": None, "reason": "INVALID_L1", "is_floor_breach": False}

    is_user_l1 = page_data.get("is_user_l1")
    if is_user_l1 is True:
        return {"allowed": False, "next_bid": None, "reason": "ALREADY_L1", "is_floor_breach": False}
    if is_user_l1 is not False:
        return {"allowed": False, "next_bid": None, "reason": "UNKNOWN_SELLER_STATUS", "is_floor_breach": False}

    rem_sec = float(page_data.get("remaining_seconds", float("nan")))
    if not math.isfinite(rem_sec) or rem_sec <= 3:
        return {"allowed": False, "next_bid": None, "reason": "TOO_CLOSE_TO_END", "is_floor_breach": False}

    trigger_win = float(state.get("trigger_window_sec", float("nan")))
    if not math.isfinite(trigger_win) or rem_sec > trigger_win:
        return {"allowed": False, "next_bid": None, "reason": "OUTSIDE_TRIGGER_WINDOW", "is_floor_breach": False}

    floor_price = float(state.get("floor_price", float("nan")))
    if not math.isfinite(floor_price) or floor_price <= 0:
        return {"allowed": False, "next_bid": None, "reason": "INVALID_FLOOR_PRICE", "is_floor_breach": False}

    next_bid = calculate_next_bid(
        current_l1,
        str(state.get("decrement_type", "fixed")),
        float(state.get("decrement_value", float("nan"))),
    )
    if not math.isfinite(next_bid) or next_bid <= 0 or next_bid >= current_l1:
        return {"allowed": False, "next_bid": None, "reason": "INVALID_NEXT_BID", "is_floor_breach": False}

    if next_bid < floor_price:
        return {"allowed": False, "next_bid": next_bid, "reason": "FLOOR_BREACH", "is_floor_breach": True}

    return {"allowed": True, "next_bid": next_bid, "reason": "OK", "is_floor_breach": False}


def load_bids_csv(csv_path: Path) -> List[Dict[str, str]]:
    """Load extracted tender rows from a UTF-8-SIG CSV file."""
    if not csv_path.exists():
        return []
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        return [{k: (v or "").strip() for k, v in row.items() if k is not None} for row in reader]


def filter_tender_rows(
    rows: List[Dict[str, str]], query: str = "", status_filter: str = "ALL"
) -> List[Dict[str, str]]:
    """Filter tender rows by search text and parse_status."""
    q = query.strip().lower()
    st = status_filter.strip().upper()
    out: List[Dict[str, str]] = []
    for row in rows:
        if st != "ALL" and row.get("parse_status", "").upper() != st:
            continue
        if q:
            haystack = " ".join(
                [
                    row.get("bid_number", ""),
                    row.get("bid_type", ""),
                    row.get("buyer_department", ""),
                    row.get("buyer_organization", ""),
                    row.get("item_category", ""),
                    row.get("item_description", ""),
                    row.get("technical_specs", ""),
                ]
            ).lower()
            if q not in haystack:
                continue
        out.append(row)
    return out


def is_allowed_gem_url(url: str) -> bool:
    """Ensure portal launcher only opens official https://*.gem.gov.in URLs."""
    try:
        parsed = urlparse(url.strip())
        return parsed.scheme == "https" and (
            parsed.hostname == "gem.gov.in" or (parsed.hostname or "").endswith(".gem.gov.in")
        )
    except Exception:
        return False


def find_browser_executable() -> Optional[str]:
    """Locate Edge or Chrome on Windows for standalone --app window mode."""
    candidates = [
        shutil.which("msedge"),
        shutil.which("chrome"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ]
    for cand in candidates:
        if cand and Path(cand).exists():
            return str(cand)
    return None


def launch_gem_portal(url: str, app_mode: bool = True) -> str:
    """
    Launch GeM portal independently in a dedicated browser app window (no extension required).
    Returns human-readable launch status.
    """
    if not is_allowed_gem_url(url):
        raise ValueError("Only official https://*.gem.gov.in URLs are allowed.")

    exe = find_browser_executable() if app_mode else None
    if exe:
        subprocess.Popen([exe, f"--app={url}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return f"Opened dedicated GeM window via {Path(exe).name}."

    webbrowser.open(url, new=2)
    return "Opened GeM portal in default browser."


def play_chime(kind: str = "alert") -> None:
    """Play a non-blocking Windows tone using built-in winsound (zero external audio assets)."""
    if winsound is None:
        return

    def _worker() -> None:
        try:
            notes = [(440, 140), (349, 140), (294, 220)] if kind == "danger" else [(587, 110), (880, 160), (1046, 180)]
            for freq, dur in notes:
                winsound.Beep(freq, dur)
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True).start()
