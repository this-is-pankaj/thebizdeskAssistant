"""
thebizdeskAssistant — Lightweight Tkinter Desktop Workbench.

Runs independently of the Chrome extension for:
  1. Offline Batch & Live-Watch PDF-to-CSV Extraction + Tender Table Inspector
  2. Standalone Reverse Auction Guardrail Calculator, Countdown & Chime Alerts
  3. Phase 2 Catalogue SKU Draft Generator
  4. Dedicated GeM Portal App-Window Launcher & Local Settings
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(ROOT_DIR / "extractor") not in sys.path:
    sys.path.insert(0, str(ROOT_DIR / "extractor"))
if str(ROOT_DIR / "catalogue_prep") not in sys.path:
    sys.path.insert(0, str(ROOT_DIR / "catalogue_prep"))

from desktop_app.core import (  # noqa: E402
    BUNDLE_DIR,
    DesktopSettings,
    calculate_next_bid,
    evaluate_bid_guardrail,
    filter_tender_rows,
    format_duration,
    format_inr,
    launch_portal_window,
    load_bids_csv,
    load_settings,
    parse_remaining_seconds,
    parse_rupee_amount,
    play_chime,
    save_settings,
)
from extractor.extract_tenders import run_batch  # noqa: E402
from catalogue_prep.draft_catalogue import build_sku_drafts  # noqa: E402


PALETTE = {
    "surface": "#F8FAFC",
    "card": "#FFFFFF",
    "border": "#E2E8F0",
    "text": "#0F172A",
    "muted": "#475569",
    "primary": "#1D4ED8",
    "safe": "#059669",
    "warning": "#D97706",
    "danger": "#DC2626",
}


class BizDeskDesktopApp:
    """Main Tkinter controller for thebizdeskAssistant Desktop Workbench."""

    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.root.title("thebizdeskAssistant — Desktop Workbench")
        self.root.geometry("1040x700")
        self.root.minsize(900, 600)
        self.root.configure(bg=PALETTE["surface"])

        ico_path = BUNDLE_DIR / "desktop_app" / "assets" / "app.ico"
        if ico_path.exists():
            try:
                self.root.iconbitmap(str(ico_path))
            except Exception:
                pass

        self.settings: DesktopSettings = load_settings()
        self.all_rows: List[Dict[str, str]] = []
        self.filtered_rows: List[Dict[str, str]] = []
        self.sku_items: List[Dict[str, Any]] = []

        self.watch_stop_event: Optional[threading.Event] = None
        self.watch_thread: Optional[threading.Thread] = None
        self._watch_seen: Dict[str, Tuple[int, int]] = {}

        # Standalone Auction Guard state
        self.ra_is_armed = False
        self.ra_timer_running = False
        self.ra_remaining_sec = 60
        self.ra_timer_after_id: Optional[str] = None
        self.ra_audit_events: List[str] = []

        self._configure_styles()
        self._build_layout()
        self._load_initial_data()

        self.root.protocol("WM_DELETE_WINDOW", self._on_close)

    def _configure_styles(self) -> None:
        style = ttk.Style(self.root)
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass

        base_font = ("Segoe UI", 10)
        bold_font = ("Segoe UI", 10, "bold")
        style.configure(".", background=PALETTE["surface"], foreground=PALETTE["text"], font=base_font)
        style.configure("Card.TFrame", background=PALETTE["card"], relief="solid", borderwidth=1)
        style.configure("Header.TFrame", background=PALETTE["card"])
        style.configure("TNotebook", background=PALETTE["surface"], borderwidth=0)
        style.configure("TNotebook.Tab", padding=(14, 8), font=bold_font)
        style.configure("Primary.TButton", background=PALETTE["primary"], foreground="#FFFFFF", font=bold_font, padding=(10, 6))
        style.map("Primary.TButton", background=[("active", "#1E40AF")])
        style.configure("Danger.TButton", background=PALETTE["danger"], foreground="#FFFFFF", font=bold_font, padding=(10, 6))
        style.configure("Treeview", rowheight=26, font=("Segoe UI", 9))
        style.configure("Treeview.Heading", font=("Segoe UI", 9, "bold"))

    def _build_layout(self) -> None:
        # Top Header
        header = ttk.Frame(self.root, style="Header.TFrame", padding=(16, 10))
        header.pack(fill="x")

        title_col = ttk.Frame(header, style="Header.TFrame")
        title_col.pack(side="left")
        tk.Label(
            title_col,
            text="thebizdeskAssistant",
            font=("Segoe UI", 14, "bold"),
            bg=PALETTE["card"],
            fg=PALETTE["text"],
        ).pack(anchor="w")
        tk.Label(
            title_col,
            text="Standalone Local-First Procurement Workbench (PDF Extractor • Auction Guard • Catalogue)",
            font=("Segoe UI", 9),
            bg=PALETTE["card"],
            fg=PALETTE["muted"],
        ).pack(anchor="w")

        header_actions = ttk.Frame(header, style="Header.TFrame")
        header_actions.pack(side="right")
        self.header_status_var = tk.StringVar(value="IDLE")
        self.header_status_lbl = tk.Label(
            header_actions,
            textvariable=self.header_status_var,
            font=("Segoe UI", 9, "bold"),
            bg="#E2E8F0",
            fg=PALETTE["muted"],
            padx=10,
            pady=4,
        )
        self.header_status_lbl.pack(side="left", padx=(0, 10))
        ttk.Button(
            header_actions,
            text="Open Portal Window",
            style="Primary.TButton",
            command=self._quick_open_portal,
        ).pack(side="left")

        # Main Notebook
        self.notebook = ttk.Notebook(self.root)
        self.notebook.pack(fill="both", expand=True, padx=12, pady=(8, 12))

        self.tab_extractor = ttk.Frame(self.notebook, padding=10)
        self.tab_auction = ttk.Frame(self.notebook, padding=10)
        self.tab_catalogue = ttk.Frame(self.notebook, padding=10)
        self.tab_settings = ttk.Frame(self.notebook, padding=10)

        self.notebook.add(self.tab_extractor, text="PDF Extractor & Tenders")
        self.notebook.add(self.tab_auction, text="Auction Guard")
        self.notebook.add(self.tab_catalogue, text="Catalogue Drafts")
        self.notebook.add(self.tab_settings, text="Portal & Settings")

        self._build_extractor_tab()
        self._build_auction_tab()
        self._build_catalogue_tab()
        self._build_settings_tab()

    # ---------------- TAB 1: PDF EXTRACTOR & TENDER WORKBENCH ----------------

    def _build_extractor_tab(self) -> None:
        controls = ttk.Frame(self.tab_extractor, style="Card.TFrame", padding=12)
        controls.pack(fill="x", pady=(0, 8))

        self.input_dir_var = tk.StringVar(value=self.settings.input_dir)
        self.output_csv_var = tk.StringVar(value=self.settings.output_csv)

        row1 = ttk.Frame(controls, style="Header.TFrame")
        row1.pack(fill="x", pady=(0, 6))
        tk.Label(row1, text="Tender PDF Folder:", width=16, anchor="w", bg=PALETTE["card"], font=("Segoe UI", 9, "bold")).pack(side="left")
        ttk.Entry(row1, textvariable=self.input_dir_var).pack(side="left", fill="x", expand=True, padx=6)
        ttk.Button(row1, text="Browse…", command=self._browse_input_dir).pack(side="left")

        row2 = ttk.Frame(controls, style="Header.TFrame")
        row2.pack(fill="x", pady=(0, 8))
        tk.Label(row2, text="Output CSV File:", width=16, anchor="w", bg=PALETTE["card"], font=("Segoe UI", 9, "bold")).pack(side="left")
        ttk.Entry(row2, textvariable=self.output_csv_var).pack(side="left", fill="x", expand=True, padx=6)
        ttk.Button(row2, text="Browse…", command=self._browse_output_csv).pack(side="left")

        btn_bar = ttk.Frame(controls, style="Header.TFrame")
        btn_bar.pack(fill="x")
        self.btn_extract_now = ttk.Button(btn_bar, text="Extract All PDFs", style="Primary.TButton", command=self._run_extract_once)
        self.btn_extract_now.pack(side="left", padx=(0, 6))
        self.btn_watch_toggle = ttk.Button(btn_bar, text="Start Live Watch (5s)", command=self._toggle_watch_mode)
        self.btn_watch_toggle.pack(side="left", padx=(0, 6))
        ttk.Button(btn_bar, text="Open CSV", command=self._open_output_csv).pack(side="left", padx=(0, 6))
        ttk.Button(btn_bar, text="Open PDF Folder", command=self._open_pdf_folder).pack(side="left")

        self.extractor_status_var = tk.StringVar(value="Ready.")
        tk.Label(btn_bar, textvariable=self.extractor_status_var, bg=PALETTE["card"], fg=PALETTE["muted"], font=("Segoe UI", 9)).pack(side="right")

        # Filter bar
        filter_bar = ttk.Frame(self.tab_extractor, padding=(0, 4))
        filter_bar.pack(fill="x")
        tk.Label(filter_bar, text="Search:", font=("Segoe UI", 9, "bold")).pack(side="left")
        self.search_var = tk.StringVar()
        self.search_var.trace_add("write", lambda *_: self._refresh_tender_table())
        ttk.Entry(filter_bar, textvariable=self.search_var, width=36).pack(side="left", padx=(6, 12))

        tk.Label(filter_bar, text="Status:", font=("Segoe UI", 9, "bold")).pack(side="left")
        self.status_filter_var = tk.StringVar(value="ALL")
        status_cb = ttk.Combobox(filter_bar, textvariable=self.status_filter_var, values=["ALL", "SUCCESS", "PARTIAL", "NEEDS_OCR"], state="readonly", width=12)
        status_cb.pack(side="left", padx=6)
        status_cb.bind("<<ComboboxSelected>>", lambda _e: self._refresh_tender_table())

        self.row_count_var = tk.StringVar(value="0 tender item(s)")
        tk.Label(filter_bar, textvariable=self.row_count_var, fg=PALETTE["muted"], font=("Segoe UI", 9)).pack(side="right")

        # Split pane: Table + Inspector
        paned = ttk.PanedWindow(self.tab_extractor, orient="vertical")
        paned.pack(fill="both", expand=True)

        table_frame = ttk.Frame(paned)
        columns = ("bid_number", "bid_type", "end_date", "buyer_department", "item_description", "quantity", "estimated_value", "emd_amount", "parse_status")
        self.tender_tree = ttk.Treeview(table_frame, columns=columns, show="headings", selectmode="browse")
        headings = {
            "bid_number": ("Bid / RA Number", 145),
            "bid_type": ("Type", 55),
            "end_date": ("End Date", 120),
            "buyer_department": ("Department", 180),
            "item_description": ("Item", 190),
            "quantity": ("Qty", 55),
            "estimated_value": ("Est. Value", 95),
            "emd_amount": ("EMD", 80),
            "parse_status": ("Status", 80),
        }
        for col, (label, width) in headings.items():
            self.tender_tree.heading(col, text=label)
            self.tender_tree.column(col, width=width, anchor="w")

        yscroll = ttk.Scrollbar(table_frame, orient="vertical", command=self.tender_tree.yview)
        self.tender_tree.configure(yscrollcommand=yscroll.set)
        self.tender_tree.pack(side="left", fill="both", expand=True)
        yscroll.pack(side="right", fill="y")
        self.tender_tree.bind("<<TreeviewSelect>>", self._on_select_tender_row)
        paned.add(table_frame, weight=3)

        inspector_frame = ttk.Frame(paned, style="Card.TFrame", padding=10)
        insp_top = ttk.Frame(inspector_frame, style="Header.TFrame")
        insp_top.pack(fill="x", pady=(0, 4))
        tk.Label(insp_top, text="Selected Tender Inspector", font=("Segoe UI", 9, "bold"), bg=PALETTE["card"]).pack(side="left")
        ttk.Button(insp_top, text="Copy Specs", command=self._copy_selected_specs).pack(side="right", padx=(6, 0))
        ttk.Button(insp_top, text="Open Source PDF", command=self._open_selected_pdf).pack(side="right")

        self.inspector_text = tk.Text(inspector_frame, height=6, wrap="word", font=("Consolas", 9), bg=PALETTE["surface"], relief="flat", state="disabled")
        self.inspector_text.pack(fill="both", expand=True)
        paned.add(inspector_frame, weight=1)

    # ---------------- TAB 2: STANDALONE AUCTION GUARD ----------------

    def _build_auction_tab(self) -> None:
        top_grid = ttk.Frame(self.tab_auction)
        top_grid.pack(fill="x", pady=(0, 10))
        top_grid.columnconfigure(0, weight=1)
        top_grid.columnconfigure(1, weight=1)

        # Left Card: Guardrail Inputs
        form_card = ttk.Frame(top_grid, style="Card.TFrame", padding=12)
        form_card.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        tk.Label(form_card, text="Reverse Auction Guardrails (Independent Mode)", font=("Segoe UI", 10, "bold"), bg=PALETTE["card"]).grid(row=0, column=0, columnspan=2, sticky="w", pady=(0, 8))

        self.ra_number_var = tk.StringVar(value="GEM/2026/R/000000")
        self.ra_l1_var = tk.StringVar(value="485500")
        self.ra_floor_var = tk.StringVar(value="480000")
        self.ra_dec_type_var = tk.StringVar(value="fixed")
        self.ra_dec_val_var = tk.StringVar(value="500")
        self.ra_window_var = tk.StringVar(value="60")
        self.ra_status_var = tk.StringVar(value="OUTBID")
        self.ra_timer_input_var = tk.StringVar(value="01:15")

        fields = [
            ("RA Number:", self.ra_number_var),
            ("Current L1 Price (₹):", self.ra_l1_var),
            ("Floor Price (₹):", self.ra_floor_var),
            ("Decrement Step:", self.ra_dec_val_var),
            ("Trigger Window (15–300s):", self.ra_window_var),
            ("Countdown (MM:SS):", self.ra_timer_input_var),
        ]
        for idx, (label, var) in enumerate(fields, start=1):
            tk.Label(form_card, text=label, bg=PALETTE["card"], fg=PALETTE["muted"], font=("Segoe UI", 9, "bold")).grid(row=idx, column=0, sticky="w", pady=3)
            ttk.Entry(form_card, textvariable=var, width=22).grid(row=idx, column=1, sticky="ew", pady=3, padx=(8, 0))

        tk.Label(form_card, text="Decrement Type:", bg=PALETTE["card"], fg=PALETTE["muted"], font=("Segoe UI", 9, "bold")).grid(row=7, column=0, sticky="w", pady=3)
        ttk.Combobox(form_card, textvariable=self.ra_dec_type_var, values=["fixed", "percent"], state="readonly", width=19).grid(row=7, column=1, sticky="ew", pady=3, padx=(8, 0))

        tk.Label(form_card, text="Your Seller Status:", bg=PALETTE["card"], fg=PALETTE["muted"], font=("Segoe UI", 9, "bold")).grid(row=8, column=0, sticky="w", pady=3)
        ttk.Combobox(form_card, textvariable=self.ra_status_var, values=["OUTBID", "YOU ARE L1"], state="readonly", width=19).grid(row=8, column=1, sticky="ew", pady=3, padx=(8, 0))

        btn_row = ttk.Frame(form_card, style="Header.TFrame")
        btn_row.grid(row=9, column=0, columnspan=2, sticky="ew", pady=(10, 0))
        self.btn_arm_ra = ttk.Button(btn_row, text="Arm Auction Guard", style="Primary.TButton", command=self._arm_ra_guard)
        self.btn_arm_ra.pack(side="left", padx=(0, 6))
        self.btn_disarm_ra = ttk.Button(btn_row, text="Disarm", style="Danger.TButton", command=self._disarm_ra_guard, state="disabled")
        self.btn_disarm_ra.pack(side="left", padx=(0, 6))
        ttk.Button(btn_row, text="Evaluate Now", command=self._evaluate_ra_tick).pack(side="left")

        # Right Card: Live Telemetry & Countdown
        tele_card = ttk.Frame(top_grid, style="Card.TFrame", padding=12)
        tele_card.grid(row=0, column=1, sticky="nsew", padx=(6, 0))
        tk.Label(tele_card, text="Live Auction Assist Readout", font=("Segoe UI", 10, "bold"), bg=PALETTE["card"]).pack(anchor="w", pady=(0, 8))

        self.ra_armed_banner_var = tk.StringVar(value="DISARMED")
        self.ra_armed_banner = tk.Label(tele_card, textvariable=self.ra_armed_banner_var, font=("Segoe UI", 10, "bold"), bg="#E2E8F0", fg=PALETTE["muted"], padx=10, pady=6)
        self.ra_armed_banner.pack(fill="x", pady=(0, 10))

        self.ra_clock_var = tk.StringVar(value="01:15")
        tk.Label(tele_card, text="Time Remaining", bg=PALETTE["card"], fg=PALETTE["muted"], font=("Segoe UI", 9)).pack(anchor="w")
        tk.Label(tele_card, textvariable=self.ra_clock_var, bg=PALETTE["card"], fg=PALETTE["text"], font=("Consolas", 24, "bold")).pack(anchor="w", pady=(0, 8))

        self.ra_next_bid_var = tk.StringVar(value="Next Counter-Bid: --")
        tk.Label(tele_card, textvariable=self.ra_next_bid_var, bg=PALETTE["card"], fg=PALETTE["primary"], font=("Segoe UI", 13, "bold")).pack(anchor="w", pady=(0, 4))

        self.ra_decision_var = tk.StringVar(value="Enter L1 & Floor Price, then Arm Guard or click Evaluate Now.")
        tk.Label(tele_card, textvariable=self.ra_decision_var, bg=PALETTE["card"], fg=PALETTE["muted"], wraplength=420, justify="left").pack(anchor="w", pady=(0, 10))

        timer_btns = ttk.Frame(tele_card, style="Header.TFrame")
        timer_btns.pack(fill="x")
        self.btn_timer_toggle = ttk.Button(timer_btns, text="Start Countdown", command=self._toggle_ra_timer)
        self.btn_timer_toggle.pack(side="left", padx=(0, 6))
        ttk.Button(timer_btns, text="Reset Clock", command=self._reset_ra_timer).pack(side="left", padx=(0, 6))
        ttk.Button(timer_btns, text="Copy Counter-Bid", command=self._copy_counter_bid).pack(side="left")

        # Audit Log Card
        log_card = ttk.Frame(self.tab_auction, style="Card.TFrame", padding=10)
        log_card.pack(fill="both", expand=True)
        log_hdr = ttk.Frame(log_card, style="Header.TFrame")
        log_hdr.pack(fill="x", pady=(0, 4))
        tk.Label(log_hdr, text="Local Auction Audit Log", font=("Segoe UI", 9, "bold"), bg=PALETTE["card"]).pack(side="left")
        ttk.Button(log_hdr, text="Clear Log", command=self._clear_ra_log).pack(side="right")

        self.ra_log_list = tk.Listbox(log_card, font=("Consolas", 9), bg=PALETTE["surface"], relief="flat")
        self.ra_log_list.pack(fill="both", expand=True)

    # ---------------- TAB 3: CATALOGUE DRAFTS ----------------

    def _build_catalogue_tab(self) -> None:
        top = ttk.Frame(self.tab_catalogue, style="Card.TFrame", padding=12)
        top.pack(fill="x", pady=(0, 8))

        self.sku_json_var = tk.StringVar(value=self.settings.sku_json)
        tk.Label(top, text="Output SKU Draft JSON:", bg=PALETTE["card"], font=("Segoe UI", 9, "bold")).pack(side="left")
        ttk.Entry(top, textvariable=self.sku_json_var).pack(side="left", fill="x", expand=True, padx=8)
        ttk.Button(top, text="Generate from CSV", style="Primary.TButton", command=self._generate_sku_drafts).pack(side="left", padx=(0, 6))
        ttk.Button(top, text="Copy Selected Specs", command=self._copy_sku_specs).pack(side="left")

        split = ttk.PanedWindow(self.tab_catalogue, orient="horizontal")
        split.pack(fill="both", expand=True)

        left = ttk.Frame(split, style="Card.TFrame", padding=8)
        tk.Label(left, text="Draft SKU Items", bg=PALETTE["card"], font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 4))
        self.sku_listbox = tk.Listbox(left, font=("Segoe UI", 9), bg=PALETTE["surface"], relief="flat")
        self.sku_listbox.pack(fill="both", expand=True)
        self.sku_listbox.bind("<<ListboxSelect>>", self._on_select_sku)
        split.add(left, weight=1)

        right = ttk.Frame(split, style="Card.TFrame", padding=8)
        tk.Label(right, text="Normalized Attributes & Compliance Preview", bg=PALETTE["card"], font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 4))
        self.sku_preview = tk.Text(right, wrap="word", font=("Consolas", 9), bg=PALETTE["surface"], relief="flat", state="disabled")
        self.sku_preview.pack(fill="both", expand=True)
        split.add(right, weight=2)

    # ---------------- TAB 4: PORTAL & SETTINGS ----------------

    def _build_settings_tab(self) -> None:
        portal_card = ttk.Frame(self.tab_settings, style="Card.TFrame", padding=12)
        portal_card.pack(fill="x", pady=(0, 10))
        tk.Label(portal_card, text="Independent Portal Launcher", font=("Segoe UI", 10, "bold"), bg=PALETTE["card"]).pack(anchor="w", pady=(0, 6))
        tk.Label(
            portal_card,
            text="Launches any procurement portal (GeM, IREPS, eProcure, or custom URL) in a dedicated desktop app window (Edge/Chrome --app mode). Tick the option below to open a regular window with the built-in assistant extension (selector mapping, bid collector, auction guard).",
            bg=PALETTE["card"],
            fg=PALETTE["muted"],
            wraplength=900,
            justify="left",
        ).pack(anchor="w", pady=(0, 8))

        self.use_extension_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(portal_card, text="Load assistant extension (Chrome with your profile; Edge fallback)", variable=self.use_extension_var).pack(anchor="w", pady=(0, 8))
        ttk.Button(portal_card, text="How do I map selectors?", command=self._show_selector_guide).pack(anchor="w", pady=(0, 8))

        self.portal_url_var = tk.StringVar(value=self.settings.gem_portal_url)
        url_row = ttk.Frame(portal_card, style="Header.TFrame")
        url_row.pack(fill="x", pady=(0, 8))
        ttk.Entry(url_row, textvariable=self.portal_url_var).pack(side="left", fill="x", expand=True, padx=(0, 8))
        ttk.Button(url_row, text="Launch App Window", style="Primary.TButton", command=self._launch_portal_from_settings).pack(side="left")

        preset_row = ttk.Frame(portal_card, style="Header.TFrame")
        preset_row.pack(fill="x")
        ttk.Button(preset_row, text="GeM Ongoing Bids", command=lambda: self.portal_url_var.set("https://bidplus.gem.gov.in/all-bids")).pack(side="left", padx=(0, 6))
        ttk.Button(preset_row, text="GeM Home", command=lambda: self.portal_url_var.set("https://gem.gov.in")).pack(side="left", padx=(0, 6))
        ttk.Button(preset_row, text="IREPS", command=lambda: self.portal_url_var.set("https://www.ireps.gov.in")).pack(side="left", padx=(0, 6))
        ttk.Button(preset_row, text="eProcure", command=lambda: self.portal_url_var.set("https://eprocure.gov.in")).pack(side="left")

        pref_card = ttk.Frame(self.tab_settings, style="Card.TFrame", padding=12)
        pref_card.pack(fill="x")
        tk.Label(pref_card, text="Local Preferences & Alerts", font=("Segoe UI", 10, "bold"), bg=PALETTE["card"]).pack(anchor="w", pady=(0, 8))

        self.watch_interval_var = tk.StringVar(value=str(self.settings.watch_interval_sec))
        self.sound_enabled_var = tk.BooleanVar(value=self.settings.sound_enabled)

        pref_row = ttk.Frame(pref_card, style="Header.TFrame")
        pref_row.pack(fill="x", pady=(0, 8))
        tk.Label(pref_row, text="Watch Poll Interval (sec):", bg=PALETTE["card"]).pack(side="left")
        ttk.Entry(pref_row, textvariable=self.watch_interval_var, width=8).pack(side="left", padx=(6, 16))
        ttk.Checkbutton(pref_row, text="Enable Windows Chime Alerts", variable=self.sound_enabled_var).pack(side="left")

        pref_btns = ttk.Frame(pref_card, style="Header.TFrame")
        pref_btns.pack(fill="x")
        ttk.Button(pref_btns, text="Save Settings", style="Primary.TButton", command=self._save_preferences).pack(side="left", padx=(0, 6))
        ttk.Button(pref_btns, text="Test Chime", command=lambda: play_chime("alert")).pack(side="left", padx=(0, 6))
        ttk.Button(pref_btns, text="Open Parse Error Log", command=self._open_error_log).pack(side="left")

        self.settings_msg_var = tk.StringVar(value="")
        tk.Label(pref_card, textvariable=self.settings_msg_var, bg=PALETTE["card"], fg=PALETTE["safe"], font=("Segoe UI", 9)).pack(anchor="w", pady=(6, 0))

    # ---------------- DATA & EVENT HANDLERS ----------------

    def _load_initial_data(self) -> None:
        csv_path = Path(self.output_csv_var.get())
        if csv_path.exists():
            self.all_rows = load_bids_csv(csv_path)
            self._refresh_tender_table()
        sku_path = Path(self.sku_json_var.get())
        if sku_path.exists():
            try:
                payload = json.loads(sku_path.read_text(encoding="utf-8"))
                self.sku_items = payload.get("items", [])
                self._refresh_sku_list()
            except Exception:
                pass

    def _browse_input_dir(self) -> None:
        chosen = filedialog.askdirectory(initialdir=self.input_dir_var.get() or str(Path.home()))
        if chosen:
            self.input_dir_var.set(chosen)

    def _browse_output_csv(self) -> None:
        chosen = filedialog.asksaveasfilename(defaultextension=".csv", filetypes=[("CSV files", "*.csv")], initialfile="gem_bids.csv")
        if chosen:
            self.output_csv_var.set(chosen)

    def _make_logger(self, output_csv: Path) -> logging.Logger:
        log_path = output_csv.parent / "parse_errors.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        logger = logging.getLogger("bizdesk_desktop_extractor")
        logger.setLevel(logging.INFO)
        logger.handlers.clear()
        fh = logging.FileHandler(log_path, encoding="utf-8")
        fh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
        logger.addHandler(fh)
        return logger

    def _run_extract_once(self) -> None:
        in_dir = Path(self.input_dir_var.get()).expanduser()
        out_csv = Path(self.output_csv_var.get()).expanduser()
        self.extractor_status_var.set("Extracting PDFs…")
        self.header_status_var.set("EXTRACTING")
        self.btn_extract_now.configure(state="disabled")

        def _worker() -> None:
            try:
                logger = self._make_logger(out_csv)
                rows, _, count = run_batch(in_dir, out_csv, logger)
                self.root.after(0, lambda: self._on_extract_complete(rows, count))
            except Exception as exc:
                self.root.after(0, lambda: self._on_extract_error(str(exc)))

        threading.Thread(target=_worker, daemon=True).start()

    def _on_extract_complete(self, rows: List[Dict[str, str]], processed_count: int) -> None:
        self.all_rows = rows
        self._refresh_tender_table()
        self.extractor_status_var.set(f"Processed {processed_count} PDF(s) — {len(rows)} row(s) loaded.")
        self.header_status_var.set("IDLE")
        self.btn_extract_now.configure(state="normal")

    def _on_extract_error(self, message: str) -> None:
        self.extractor_status_var.set(f"Error: {message}")
        self.header_status_var.set("ERROR")
        self.btn_extract_now.configure(state="normal")
        messagebox.showerror("Extraction Error", message)

    def _toggle_watch_mode(self) -> None:
        if self.watch_stop_event is not None:
            self.watch_stop_event.set()
            self.watch_stop_event = None
            self.btn_watch_toggle.configure(text="Start Live Watch (5s)")
            self.extractor_status_var.set("Watch stopped.")
            self.header_status_var.set("IDLE")
            return

        in_dir = Path(self.input_dir_var.get()).expanduser()
        out_csv = Path(self.output_csv_var.get()).expanduser()
        try:
            interval = max(2.0, float(self.watch_interval_var.get()))
        except ValueError:
            interval = 5.0

        self.watch_stop_event = threading.Event()
        stop_ev = self.watch_stop_event
        self._watch_seen = {}
        self.btn_watch_toggle.configure(text="Stop Live Watch")
        self.header_status_var.set("WATCHING")
        self.extractor_status_var.set(f"Watching {in_dir} every {interval:.0f}s…")

        def _watch_loop() -> None:
            logger = self._make_logger(out_csv)
            current_rows: List[Dict[str, str]] = list(self.all_rows)
            while not stop_ev.is_set():
                try:
                    current_rows, self._watch_seen, new_count = run_batch(
                        in_dir, out_csv, logger, current_rows, self._watch_seen
                    )
                    if new_count > 0:
                        snapshot = list(current_rows)
                        self.root.after(0, lambda r=snapshot, c=new_count: self._on_watch_update(r, c))
                except Exception:
                    pass
                stop_ev.wait(interval)

        self.watch_thread = threading.Thread(target=_watch_loop, daemon=True)
        self.watch_thread.start()

    def _on_watch_update(self, rows: List[Dict[str, str]], new_count: int) -> None:
        self.all_rows = rows
        self._refresh_tender_table()
        self.extractor_status_var.set(f"Watch update: +{new_count} PDF(s), {len(rows)} row(s) total.")

    def _refresh_tender_table(self) -> None:
        self.filtered_rows = filter_tender_rows(
            self.all_rows, self.search_var.get(), self.status_filter_var.get()
        )
        for item in self.tender_tree.get_children():
            self.tender_tree.delete(item)

        for idx, row in enumerate(self.filtered_rows):
            est = format_inr(row.get("estimated_value")) if row.get("estimated_value", "").replace(".", "", 1).isdigit() else row.get("estimated_value", "")
            emd = format_inr(row.get("emd_amount")) if row.get("emd_amount", "").replace(".", "", 1).isdigit() else row.get("emd_amount", "")
            self.tender_tree.insert(
                "",
                "end",
                iid=str(idx),
                values=(
                    row.get("bid_number", ""),
                    row.get("bid_type", ""),
                    row.get("end_date", ""),
                    row.get("buyer_department", ""),
                    row.get("item_description", ""),
                    row.get("quantity", ""),
                    est,
                    emd,
                    row.get("parse_status", ""),
                ),
            )
        self.row_count_var.set(f"{len(self.filtered_rows)} tender item(s)")

    def _get_selected_row(self) -> Optional[Dict[str, str]]:
        sel = self.tender_tree.selection()
        if not sel:
            return None
        idx = int(sel[0])
        if 0 <= idx < len(self.filtered_rows):
            return self.filtered_rows[idx]
        return None

    def _on_select_tender_row(self, _event: Any) -> None:
        row = self._get_selected_row()
        if not row:
            return
        details = [
            f"Bid Number: {row.get('bid_number', '')} ({row.get('bid_type', '')})  |  Status: {row.get('parse_status', '')}",
            f"Ministry / Dept: {row.get('buyer_ministry', '')} / {row.get('buyer_department', '')}",
            f"Org / Consignee: {row.get('buyer_organization', '')} | {row.get('consignee_location', '')}",
            f"MSE Exempt: {row.get('mse_exemption', '')} | Startup Exempt: {row.get('startup_exemption', '')} | Delivery: {row.get('delivery_days', '')} days | ePBG: {row.get('epbg_percentage', '')}%",
            f"Technical Specs: {row.get('technical_specs', '') or 'None extracted'}",
            f"Notes: {row.get('parse_notes', '')}",
        ]
        self.inspector_text.configure(state="normal")
        self.inspector_text.delete("1.0", "end")
        self.inspector_text.insert("1.0", "\n".join(details))
        self.inspector_text.configure(state="disabled")

    def _copy_selected_specs(self) -> None:
        row = self._get_selected_row()
        if not row:
            return
        text = row.get("technical_specs") or row.get("item_description") or ""
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        self.extractor_status_var.set("Copied specifications to clipboard.")

    def _open_selected_pdf(self) -> None:
        row = self._get_selected_row()
        if not row or not row.get("source_pdf"):
            return
        pdf_path = Path(self.input_dir_var.get()).expanduser() / row["source_pdf"]
        if pdf_path.exists():
            os.startfile(str(pdf_path))
        else:
            messagebox.showwarning("File Not Found", f"Could not find {pdf_path}")

    def _open_output_csv(self) -> None:
        csv_path = Path(self.output_csv_var.get()).expanduser()
        if csv_path.exists():
            os.startfile(str(csv_path))
        else:
            messagebox.showinfo("No CSV Yet", "Run 'Extract All PDFs' first to generate gem_bids.csv.")

    def _open_pdf_folder(self) -> None:
        in_dir = Path(self.input_dir_var.get()).expanduser()
        in_dir.mkdir(parents=True, exist_ok=True)
        os.startfile(str(in_dir))

    # ---------------- AUCTION GUARD HANDLERS ----------------

    def _build_ra_state_and_page(self) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        ra_no = self.ra_number_var.get().strip().upper()
        l1 = parse_rupee_amount(self.ra_l1_var.get())
        floor = parse_rupee_amount(self.ra_floor_var.get())
        dec_type = self.ra_dec_type_var.get()
        try:
            dec_val = float(self.ra_dec_val_var.get())
        except ValueError:
            dec_val = float("nan")
        try:
            win_sec = int(float(self.ra_window_var.get()))
        except ValueError:
            win_sec = 60

        rem_sec = float(self.ra_remaining_sec) if self.ra_timer_running else parse_remaining_seconds(self.ra_timer_input_var.get())
        state = {
            "is_armed": self.ra_is_armed,
            "armed_ra_number": ra_no,
            "floor_price": floor,
            "decrement_type": dec_type,
            "decrement_value": dec_val,
            "trigger_window_sec": win_sec,
        }
        page = {
            "ra_number": ra_no,
            "current_l1": l1,
            "is_user_l1": self.ra_status_var.get() == "YOU ARE L1",
            "remaining_seconds": rem_sec,
        }
        return state, page

    def _append_ra_log(self, text: str) -> None:
        ts = time.strftime("%H:%M:%S")
        entry = f"[{ts}] {text}"
        self.ra_audit_events.insert(0, entry)
        self.ra_log_list.insert(0, entry)

    def _arm_ra_guard(self) -> None:
        state, page = self._build_ra_state_and_page()
        floor = state["floor_price"]
        l1 = page["current_l1"]
        dec_val = state["decrement_value"]
        win = state["trigger_window_sec"]

        if not (floor > 0):
            messagebox.showerror("Invalid Floor Price", "Floor Price must be greater than ₹0.")
            return
        if l1 > 0 and floor >= l1:
            messagebox.showerror("Invalid Floor Price", f"Floor Price ({format_inr(floor)}) must be strictly less than Current L1 ({format_inr(l1)}).")
            return
        if not (dec_val > 0):
            messagebox.showerror("Invalid Decrement", "Decrement Step must be greater than 0.")
            return
        if win < 15 or win > 300:
            messagebox.showerror("Invalid Trigger Window", "Trigger Window must be between 15 and 300 seconds.")
            return

        step_label = f"{dec_val}%" if state["decrement_type"] == "percent" else format_inr(dec_val)
        confirmed = messagebox.askyesno(
            "Confirm Auction Guardrails",
            f"Confirm Guardrails for {state['armed_ra_number']}:\n\n"
            f"Alert & stage counter-bid down to Floor {format_inr(floor)} in {step_label} steps when < {win}s remain?",
        )
        if not confirmed:
            return

        self.ra_is_armed = True
        self.ra_armed_banner_var.set(f"ARMED — Floor {format_inr(floor)}")
        self.ra_armed_banner.configure(bg="#ECFDF5", fg=PALETTE["safe"])
        self.btn_arm_ra.configure(state="disabled")
        self.btn_disarm_ra.configure(state="normal")
        self.header_status_var.set("RA ARMED")
        self._append_ra_log(f"Armed {state['armed_ra_number']} (Floor {format_inr(floor)}, window {win}s).")
        self._evaluate_ra_tick()

    def _disarm_ra_guard(self, reason: str = "Manually disarmed by user.") -> None:
        self.ra_is_armed = False
        self.ra_armed_banner_var.set("DISARMED")
        self.ra_armed_banner.configure(bg="#E2E8F0", fg=PALETTE["muted"])
        self.btn_arm_ra.configure(state="normal")
        self.btn_disarm_ra.configure(state="disabled")
        self.header_status_var.set("IDLE")
        self._append_ra_log(reason)

    def _evaluate_ra_tick(self) -> None:
        state, page = self._build_ra_state_and_page()
        preview_bid = calculate_next_bid(page["current_l1"], state["decrement_type"], state["decrement_value"])
        self.ra_next_bid_var.set(f"Next Counter-Bid: {format_inr(preview_bid)}")

        # Dry-run preview even if disarmed
        eval_state = dict(state)
        if not self.ra_is_armed:
            eval_state["is_armed"] = True
        decision = evaluate_bid_guardrail(eval_state, page)

        if decision["is_floor_breach"]:
            msg = f"FLOOR BREACH STOP: Next bid {format_inr(decision['next_bid'])} is below Floor {format_inr(state['floor_price'])}."
            self.ra_decision_var.set(msg)
            if self.ra_is_armed:
                self._disarm_ra_guard(msg)
                if self.sound_enabled_var.get():
                    play_chime("danger")
                messagebox.showwarning("Floor Price Reached", msg)
            return

        if decision["allowed"]:
            bid_str = format_inr(decision["next_bid"])
            self.ra_decision_var.set(f"READY: Compliant counter-bid {bid_str} calculated (inside trigger window).")
            if self.ra_is_armed:
                self.root.clipboard_clear()
                self.root.clipboard_append(str(decision["next_bid"]))
                self._disarm_ra_guard(f"TRIGGERED & COPIED: Counter-bid {bid_str} copied to clipboard; Guard auto-disarmed.")
                if self.sound_enabled_var.get():
                    play_chime("alert")
                messagebox.showinfo(
                    "Counter-Bid Ready!",
                    f"OUTBID WINDOW REACHED!\n\nCompliant counter-bid {bid_str} has been copied to your clipboard.\nPaste and complete OTP/DSC in your browser.",
                )
        else:
            self.ra_decision_var.set(f"Waiting ({decision['reason']}).")

    def _toggle_ra_timer(self) -> None:
        if self.ra_timer_running:
            self.ra_timer_running = False
            if self.ra_timer_after_id:
                self.root.after_cancel(self.ra_timer_after_id)
                self.ra_timer_after_id = None
            self.btn_timer_toggle.configure(text="Start Countdown")
            return

        parsed = parse_remaining_seconds(self.ra_timer_input_var.get())
        self.ra_remaining_sec = int(parsed) if parsed == parsed and parsed >= 0 else 60
        self.ra_timer_running = True
        self.btn_timer_toggle.configure(text="Pause Countdown")
        self._tick_ra_clock()

    def _tick_ra_clock(self) -> None:
        if not self.ra_timer_running:
            return
        self.ra_clock_var.set(format_duration(self.ra_remaining_sec))
        self.ra_timer_input_var.set(format_duration(self.ra_remaining_sec))
        if self.ra_is_armed:
            self._evaluate_ra_tick()
        if self.ra_remaining_sec <= 0:
            self.ra_timer_running = False
            self.btn_timer_toggle.configure(text="Start Countdown")
            return
        self.ra_remaining_sec -= 1
        self.ra_timer_after_id = self.root.after(1000, self._tick_ra_clock)

    def _reset_ra_timer(self) -> None:
        if self.ra_timer_running:
            self._toggle_ra_timer()
        parsed = parse_remaining_seconds(self.ra_timer_input_var.get())
        sec = int(parsed) if parsed == parsed and parsed >= 0 else 60
        self.ra_remaining_sec = sec
        self.ra_clock_var.set(format_duration(sec))

    def _copy_counter_bid(self) -> None:
        state, page = self._build_ra_state_and_page()
        nxt = calculate_next_bid(page["current_l1"], state["decrement_type"], state["decrement_value"])
        if nxt != nxt:
            messagebox.showwarning("Invalid Price", "Enter a valid Current L1 and Decrement Step first.")
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(str(nxt))
        self.ra_decision_var.set(f"Copied {format_inr(nxt)} ({nxt}) to clipboard.")

    def _clear_ra_log(self) -> None:
        self.ra_audit_events.clear()
        self.ra_log_list.delete(0, "end")

    # ---------------- CATALOGUE HANDLERS ----------------

    def _generate_sku_drafts(self) -> None:
        csv_path = Path(self.output_csv_var.get()).expanduser()
        out_json = Path(self.sku_json_var.get()).expanduser()
        if not csv_path.exists():
            messagebox.showinfo("Missing CSV", "Run 'Extract All PDFs' first to create gem_bids.csv.")
            return
        payload = build_sku_drafts(csv_path, BUNDLE_DIR / "catalogue_prep" / "schema_template.json")
        out_json.parent.mkdir(parents=True, exist_ok=True)
        out_json.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        self.sku_items = payload.get("items", [])
        self._refresh_sku_list()
        messagebox.showinfo("SKU Drafts Ready", f"Generated {len(self.sku_items)} SKU draft(s) -> {out_json}")

    def _refresh_sku_list(self) -> None:
        self.sku_listbox.delete(0, "end")
        for idx, item in enumerate(self.sku_items, start=1):
            label = f"{idx}. {item.get('source_bid_number') or item.get('sku_id')} — {item.get('title') or item.get('category')}"
            self.sku_listbox.insert("end", label[:85])
        if self.sku_items:
            self.sku_listbox.selection_set(0)
            self._on_select_sku(None)

    def _on_select_sku(self, _event: Any) -> None:
        sel = self.sku_listbox.curselection()
        if not sel:
            return
        item = self.sku_items[sel[0]]
        self.sku_preview.configure(state="normal")
        self.sku_preview.delete("1.0", "end")
        self.sku_preview.insert("1.0", json.dumps(item, indent=2, ensure_ascii=False))
        self.sku_preview.configure(state="disabled")

    def _copy_sku_specs(self) -> None:
        sel = self.sku_listbox.curselection()
        if not sel:
            return
        item = self.sku_items[sel[0]]
        self.root.clipboard_clear()
        self.root.clipboard_append(item.get("specs_summary") or json.dumps(item.get("attributes", {}), indent=2))

    # ---------------- PORTAL & SETTINGS HANDLERS ----------------

    def _show_selector_guide(self) -> None:
        messagebox.showinfo(
            "Mapping selectors for a portal",
            "Selectors tell the assistant where to find things (price, timer, bid box...) on a portal's pages.\n\n"
            "1. Tick 'Load assistant extension', enter the portal URL (e.g. ireps.gov.in) and click Launch App Window.\n"
            "   Chrome (your own profile): first time only, turn on Developer mode on chrome://extensions, click 'Load unpacked' and pick the folder shown. "
            "Edge is used instead (separate profile) only if Chrome isn't installed.\n"
            "2. Log in to the portal and go to the auction page.\n"
            "3. The 'Auto-Bid' panel appears on the page itself (bottom-left); no toolbar needed. "
            "For selector mapping, click the puzzle-piece icon, pin 'thebizdeskAssistant', and open its popup.\n"
            "4. In the popup open Settings > 'Selectors for This Site'.\n"
            "5. Pick a field (e.g. currentL1Price), click 'Pick on page', then click that element on the page.\n"
            "6. Reopen the popup and press 'Test' to confirm it reads the right value. Repeat for each field.\n\n"
            "Selectors are saved per website, so GeM and IREPS keep separate mappings.",
        )

    def _quick_open_portal(self) -> None:
        self._launch_url(self.portal_url_var.get())

    def _launch_portal_from_settings(self) -> None:
        self._launch_url(self.portal_url_var.get())

    def _launch_url(self, url: str) -> None:
        try:
            msg = launch_portal_window(url, app_mode=True, with_extension=bool(self.use_extension_var.get()))
            self.settings_msg_var.set(msg)
        except Exception as exc:
            messagebox.showerror("Portal Launch Error", str(exc))

    def _save_preferences(self) -> None:
        try:
            interval = max(2.0, float(self.watch_interval_var.get()))
        except ValueError:
            interval = 5.0
        self.settings = DesktopSettings(
            input_dir=self.input_dir_var.get(),
            output_csv=self.output_csv_var.get(),
            sku_json=self.sku_json_var.get(),
            watch_interval_sec=interval,
            sound_enabled=bool(self.sound_enabled_var.get()),
            gem_portal_url=self.portal_url_var.get().strip(),
        )
        save_settings(self.settings)
        self.settings_msg_var.set("Desktop settings saved locally.")

    def _open_error_log(self) -> None:
        log_path = Path(self.output_csv_var.get()).expanduser().parent / "parse_errors.log"
        if log_path.exists():
            os.startfile(str(log_path))
        else:
            messagebox.showinfo("No Error Log", "No parse_errors.log file has been generated yet.")

    def _on_close(self) -> None:
        if self.watch_stop_event is not None:
            self.watch_stop_event.set()
        if self.ra_timer_after_id:
            self.root.after_cancel(self.ra_timer_after_id)
        self.root.destroy()


def run_self_test() -> int:
    """Verify bundled imports, schema resource, and Tkinter initialization (for frozen .exe testing)."""
    import pandas  # noqa: F401
    import pdfplumber  # noqa: F401
    import pymupdf  # noqa: F401

    schema_path = BUNDLE_DIR / "catalogue_prep" / "schema_template.json"
    if not schema_path.exists():
        raise FileNotFoundError(f"Missing bundled schema_template.json at {schema_path}")

    root = tk.Tk()
    root.withdraw()
    try:
        BizDeskDesktopApp(root)
        root.update_idletasks()
    finally:
        root.destroy()
    print("SELF_TEST_OK")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--self-test" in args:
        return run_self_test()
    root = tk.Tk()
    BizDeskDesktopApp(root)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
