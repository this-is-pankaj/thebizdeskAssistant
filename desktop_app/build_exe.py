"""Build a standalone single-file Windows executable (dist/thebizdeskAssistant.exe) using PyInstaller."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[1]


def main() -> int:
    icon_path = ROOT_DIR / "desktop_app" / "assets" / "app.ico"
    schema_path = ROOT_DIR / "catalogue_prep" / "schema_template.json"
    entry_script = ROOT_DIR / "desktop_app" / "app.py"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--windowed",
        "--name",
        "thebizdeskAssistant",
        "--icon",
        str(icon_path),
        "--paths",
        str(ROOT_DIR),
        "--paths",
        str(ROOT_DIR / "extractor"),
        "--paths",
        str(ROOT_DIR / "catalogue_prep"),
        "--add-data",
        f"{schema_path};catalogue_prep",
        "--add-data",
        f"{ROOT_DIR / 'extension'};extension",
        "--add-data",
        f"{icon_path};desktop_app/assets",
        "--hidden-import",
        "parsers.gem_bid_parser",
        "--hidden-import",
        "parsers.table_extractor",
        "--hidden-import",
        "draft_catalogue",
        "--collect-all",
        "pymupdf",
        "--collect-all",
        "pdfplumber",
        str(entry_script),
    ]
    print("Running:", " ".join(cmd))
    return subprocess.call(cmd, cwd=str(ROOT_DIR))


if __name__ == "__main__":
    raise SystemExit(main())
