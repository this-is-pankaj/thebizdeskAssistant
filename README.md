# thebizdeskAssistant

A local-first, privacy-preserving **Manifest V3 Chrome Extension** paired with a **local Python PDF-to-CSV pipeline** for sellers operating on India's **Government e-Marketplace (GeM)** (`gem.gov.in`).

> **Human-in-the-Loop Guarantee:** thebizdeskAssistant runs strictly inside your existing logged-in Chrome session. It never reads or stores passwords, OTPs, CAPTCHAs, or DSC PINs, makes zero external network requests, and always leaves final OTP/DSC confirmation to you.

---

## 1. Quick Start for Sellers (Chrome Extension)

1. Open Google Chrome and go to `chrome://extensions`.
2. Turn **ON** the **Developer mode** toggle in the top-right corner.
3. Click **Load unpacked**.
4. Select the `extension/` folder inside this repository (`thebizdeskAssistant/extension`).
5. Pin **thebizdeskAssistant** from the Chrome puzzle-piece menu so it stays visible near your address bar.

---

## 2. Using the Extension on `gem.gov.in`

### Tab 1: Bid Collector
1. Log in to GeM (`gem.gov.in` / `bidplus.gem.gov.in`) and open any Bid or Reverse Auction search/list page.
2. Click the **thebizdeskAssistant** icon. You should see: `Ready: GeM Bid/RA Page — N tenders found`.
3. Choose your options:
   - **Skip already downloaded Bid Numbers** (recommended `ON`)
   - **Auto-advance pagination** (optional, up to `10` pages per run)
4. Click **Start Collecting**. Downloads are paced automatically (`3.5s`–`7.0s` random delay) into `Downloads/gem_tenders/`.
5. Use **Export CSV** anytime to save `gem_list_index.csv` directly from the visible list.

### Tab 2: Auction Guard (Reverse Auction Assist)
1. Open your live Reverse Auction page on GeM.
2. In the **Auction Guard** tab, enter:
   - **Floor Price (₹):** Your strict minimum acceptable price.
   - **Decrement Step:** `Fixed (₹)` or `Percentage (%)`.
   - **Trigger Window (s):** Act only when remaining time is `<= X` seconds (range `15s–300s`, default `60s`).
   - **Assist Mode:**
     - *Stage Bid + Chime Alert (Recommended)*: Fills the counter-bid box, focuses Submit, plays a chime, and shows an alert banner.
     - *Stage + Click Submit*: Also clicks the initial Submit button after `600ms`, stopping at OTP/DSC confirmation.
3. Click **Arm Auction Guard**, review the confirmation summary, and click **Confirm & Arm**.
4. As soon as one counter-bid is staged—or if beating L1 would cross your Floor Price—the guard **disarms automatically** so a refresh can never trigger a duplicate bid.

### Tab 3: Catalogue Helper (Phase 2)
1. Load your local `gem_bids.csv` or `sku_draft.json` file.
2. Preview normalized technical specs, copy them in one click, or click **Pre-fill Active Form** on a GeM catalogue form.

### Tab 4: Settings & Selectors
- Customize the Chrome Downloads subfolder (default `gem_tenders`) and pacing delays (`3.5s–10.0s`).
- Click **Test Chime (Web Audio)** to verify audio alerts work on your system.
- Use **Export JSON / Import JSON / Reset Defaults** to maintain `selectors.json` if GeM updates its page layout.

---

## 3. Running the Local Python PDF-to-CSV Extractor

### One-Time Setup
Make sure Python 3.10+ is installed, then install the local dependencies:

```bash
cd extractor
pip install -r requirements.txt
```

### Batch Mode (Process All Downloaded PDFs)
```bash
python extract_tenders.py --input ~/Downloads/gem_tenders --output ./output/gem_bids.csv
```

### Watch Mode (Auto-Process New PDFs Every 5 Seconds)
```bash
python extract_tenders.py --input ~/Downloads/gem_tenders --output ./output/gem_bids.csv --watch
```

- Output is saved with `utf-8-sig` encoding so Microsoft Excel displays `₹` and special characters cleanly.
- Scanned image-only PDFs (`< 50` text characters) are flagged as `NEEDS_OCR` without stopping the rest of your batch.
- Errors are logged locally to `extractor/output/parse_errors.log`.

### Generating Phase 2 Catalogue Drafts
```bash
python catalogue_prep/draft_catalogue.py --input ./extractor/output/gem_bids.csv --output ./catalogue_prep/sku_draft.json
```

---

## 4. Customizing `selectors.json` (If GeM Updates Its UI)

Every DOM selector is isolated in `extension/config/selectors.js` using multi-strategy fallbacks (`data-*` attributes → semantic classes → label anchors).

If a GeM portal update breaks a field:
1. Open **Settings → Selector Maintenance** and click **Export JSON** to download `selectors.json`.
2. Right-click the element on `gem.gov.in` → **Inspect** to copy its updated CSS selector.
3. Add the new selector at the top of the relevant array in `selectors.json` (keep existing selectors as fallbacks).
4. Click **Import JSON** in **Settings** and select your updated `selectors.json`.

---

## 5. Development & Verification Tests

- **Extension Unit & Security Tests (Node):**
  ```bash
  node --test tests/test_extension.mjs
  ```
- **Python Extractor & Catalogue Tests:**
  ```bash
  python -m unittest discover -s tests -p "test_*.py" -v
  ```

---

## 6. Standalone Lightweight Desktop App (`desktop_app/`)

**thebizdeskAssistant** also includes an independent **Python Tkinter Desktop Workbench** (`desktop_app/app.py`) with zero extra dependencies beyond the `extractor/` environment:

- **Single-file Windows `.exe` (Non-technical users):** Run `dist\thebizdeskAssistant.exe` directly (no Python installation required; outputs default to `Documents\thebizdeskAssistant\`). To rebuild the `.exe` from source:
  ```bash
  pip install pyinstaller
  python desktop_app/build_exe.py
  ```
- **From source on Windows:** Double-click `desktop_app/launch_desktop.bat` (or run `python desktop_app/app.py`).
- **Tab 1 — PDF Extractor & Tenders:** Browse your PDF folder, run batch extraction or live 5-second watch mode, search/filter extracted tenders, inspect BOQ/technical specs, and open source PDFs or `gem_bids.csv` in Excel.
- **Tab 2 — Auction Guard (Standalone):** Independent countdown timer, compliant counter-bid calculator (`Fixed ₹` / `%`), Floor Price protection, Windows chime alerts, and one-click clipboard copy.
- **Tab 3 — Catalogue Drafts:** One-click `sku_draft.json` generation and specification inspector.
- **Tab 4 — Portal & Settings:** Launches any procurement portal (GeM, IREPS, eProcure, or custom URL) in a dedicated Edge/Chrome `--app` window without requiring any browser extension.
