/**
 * Popup controller for thebizdeskAssistant.
 * Strictly local-first: uses chrome.storage.local, chrome.tabs, and chrome.runtime only.
 */
(function initPopup() {
  'use strict';

  const DEFAULT_SETTINGS = {
    subfolder: 'gem_tenders',
    minDelaySec: 3.5,
    maxDelaySec: 7.0,
    desktopNotifications: true
  };

  let activeTabId = null;
  let activeTabUrl = '';
  let currentAuctionData = null;
  let loadedCatalogueItems = [];
  let statusPollTimer = null;

  const $ = (id) => document.getElementById(id);

  function formatINR(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '--';
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2
    }).format(num);
  }

  function formatDuration(seconds) {
    const s = Number(seconds);
    if (!Number.isFinite(s) || s < 0) return '--';
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = Math.floor(s % 60);
    if (hrs > 0) {
      return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function isGeMUrl(url) {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (_err) {
      return false;
    }
  }

  function syncAutoBidOptions() {
    $('autoBidOptions').classList.toggle('hidden', $('inputAssistMode').value !== 'auto_rebid');
  }

  async function queryActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs && tabs[0]) {
      activeTabId = tabs[0].id;
      activeTabUrl = tabs[0].url || '';
    }
  }

  async function sendToActiveTab(message) {
    if (!activeTabId || !isGeMUrl(activeTabUrl)) {
      return { ok: false, reason: 'NOT_GEM_TAB' };
    }
    try {
      const response = await chrome.tabs.sendMessage(activeTabId, message);
      return response || { ok: false, reason: 'NO_RESPONSE' };
    } catch (_err) {
      return { ok: false, reason: 'CONTENT_UNAVAILABLE' };
    }
  }

  function setupTabs() {
    const buttons = Array.from(document.querySelectorAll('.tab-btn'));
    const panels = Array.from(document.querySelectorAll('.tab-panel'));

    buttons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        buttons.forEach((b) => {
          const isMatch = b === btn;
          b.classList.toggle('active', isMatch);
          b.setAttribute('aria-selected', String(isMatch));
        });
        panels.forEach((panel) => {
          panel.classList.toggle('active', panel.id === `tab-${target}`);
        });
      });
    });
  }

  // ---------------- TAB 1: BID COLLECTOR ----------------

  async function refreshBidTab() {
    const banner = $('bidsConnectionBanner');
    const bannerText = $('bidsConnectionText');

    if (!isGeMUrl(activeTabUrl)) {
      banner.className = 'banner banner-neutral';
      bannerText.textContent = 'Open a GeM Bid/RA list page to begin';
      $('btnStartCollect').disabled = true;
      $('btnExportListCsv').disabled = true;
    } else {
      const res = await sendToActiveTab({ action: 'SCAN_BIDS_PAGE' });
      if (res && res.ok && res.blockedReason) {
        banner.className = 'banner banner-warning';
        bannerText.textContent = `Paused: ${res.blockedReason}`;
        $('btnStartCollect').disabled = true;
        $('btnExportListCsv').disabled = true;
      } else if (res && res.ok && res.count > 0) {
        banner.className = 'banner banner-ready';
        bannerText.textContent = `Ready: GeM Bid/RA Page — ${res.count} tenders found`;
        $('btnStartCollect').disabled = false;
        $('btnExportListCsv').disabled = false;
      } else {
        banner.className = 'banner banner-neutral';
        bannerText.textContent = 'GeM page connected — 0 Bid/RA cards detected here';
        $('btnStartCollect').disabled = true;
        $('btnExportListCsv').disabled = true;
      }
    }

    await refreshQueueStatus();
  }

  async function refreshQueueStatus() {
    const state = await chrome.runtime.sendMessage({ action: 'GET_QUEUE_STATUS' });
    if (!state) return;

    const total = state.totalCount || 0;
    const completed = state.completedCount || 0;
    const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

    $('queueCounterText').textContent = `${completed} / ${total}`;
    $('queueProgressBar').style.width = `${pct}%`;

    const badge = $('globalModeBadge');
    if (state.status === 'RUNNING') {
      const nextSec = ((state.nextDelayMs || 0) / 1000).toFixed(1);
      const currentNum = Math.min(total, completed + 1);
      $('queueCountdownText').textContent = total > 0
        ? `Downloading ${currentNum}/${total} — Next in ${nextSec}s`
        : 'Scanning next page…';
      $('btnStartCollect').disabled = true;
      $('btnPauseResume').disabled = false;
      $('btnPauseResume').textContent = 'Pause';
      $('btnStopCollect').disabled = false;
      badge.className = 'status-pill status-safe';
      badge.textContent = `COLLECTING ${completed}/${total}`;
    } else if (state.status === 'PAUSED') {
      $('queueCountdownText').textContent = state.pauseReason
        ? `Paused: ${state.pauseReason}`
        : `Paused at ${completed}/${total}`;
      $('btnStartCollect').disabled = true;
      $('btnPauseResume').disabled = false;
      $('btnPauseResume').textContent = 'Resume';
      $('btnStopCollect').disabled = false;
      badge.className = 'status-pill status-warning';
      badge.textContent = 'PAUSED';
    } else {
      $('queueCountdownText').textContent = state.lastSummary || 'Idle — Ready to scan current page';
      $('btnPauseResume').disabled = true;
      $('btnPauseResume').textContent = 'Pause';
      $('btnStopCollect').disabled = true;
      if (!badge.dataset.raArmed) {
        badge.className = 'status-pill status-neutral';
        badge.textContent = 'IDLE';
      }
    }
  }

  function wireBidControls() {
    $('btnStartCollect').addEventListener('click', async () => {
      const skipDownloaded = $('optSkipDownloaded').checked;
      const autoPaginate = $('optAutoPaginate').checked;
      let maxPages = parseInt($('optMaxPages').value, 10);
      if (!Number.isFinite(maxPages) || maxPages < 1) maxPages = 1;
      if (maxPages > 10) maxPages = 10;
      $('optMaxPages').value = String(maxPages);

      const scanRes = await sendToActiveTab({ action: 'SCRAPE_BIDS_PAGE' });
      if (!scanRes || !scanRes.ok) {
        $('queueCountdownText').textContent = 'Could not read bids from active GeM tab.';
        return;
      }
      if (scanRes.blockedReason) {
        $('queueCountdownText').textContent = `Blocked: ${scanRes.blockedReason}`;
        return;
      }

      await chrome.runtime.sendMessage({
        action: 'START_DOWNLOAD_QUEUE',
        tabId: activeTabId,
        items: scanRes.items || [],
        options: {
          skipDownloaded,
          autoPaginate,
          maxPages
        }
      });
      await refreshQueueStatus();
    });

    $('btnPauseResume').addEventListener('click', async () => {
      const state = await chrome.runtime.sendMessage({ action: 'GET_QUEUE_STATUS' });
      if (state && state.status === 'PAUSED') {
        await chrome.runtime.sendMessage({ action: 'RESUME_DOWNLOAD_QUEUE' });
      } else {
        await chrome.runtime.sendMessage({ action: 'PAUSE_DOWNLOAD_QUEUE' });
      }
      await refreshQueueStatus();
    });

    $('btnStopCollect').addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ action: 'STOP_DOWNLOAD_QUEUE' });
      await refreshQueueStatus();
    });

    $('btnExportListCsv').addEventListener('click', async () => {
      const res = await sendToActiveTab({ action: 'EXPORT_LIST_CSV' });
      if (!res || !res.ok || !res.csv) {
        $('queueCountdownText').textContent = 'No Bid/RA rows found to export.';
        return;
      }
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'gem_list_index.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  // ---------------- TAB 2: AUCTION GUARD ----------------

  function validateGuardrails(floorPrice, decrementType, decrementValue, triggerWindowSec, currentL1, direction) {
    const increasing = direction === 'increase';
    if (!Number.isFinite(floorPrice) || floorPrice <= 0) {
      return `${increasing ? 'Max Bid Limit' : 'Floor Price'} must be a valid amount greater than ₹0.`;
    }
    if (Number.isFinite(currentL1) && currentL1 > 0) {
      if (increasing && floorPrice <= currentL1) {
        return `Max Bid Limit (${formatINR(floorPrice)}) must be strictly greater than the current top bid (${formatINR(currentL1)}).`;
      }
      if (!increasing && floorPrice >= currentL1) {
        return `Floor Price (${formatINR(floorPrice)}) must be strictly less than Current L1 (${formatINR(currentL1)}).`;
      }
    }
    if (!Number.isFinite(decrementValue) || decrementValue <= 0) {
      return `${increasing ? 'Increment' : 'Decrement'} Step must be greater than 0.`;
    }
    if (decrementType === 'percent' && decrementValue >= 50) {
      return 'Percentage step must be below 50%.';
    }
    if (!Number.isFinite(triggerWindowSec) || triggerWindowSec < 15 || triggerWindowSec > 300) {
      return 'Trigger Window must be between 15 and 300 seconds.';
    }
    return null;
  }

  function applyDirectionLabels(direction) {
    const increasing = direction === 'increase';
    document.querySelector('label[for="inputFloorPrice"]').textContent = increasing ? 'Max Bid Limit (₹)' : 'Floor Price (₹)';
    document.querySelector('label[for="inputDecrementType"]').textContent = increasing ? 'Increment Type' : 'Decrement Type';
    document.querySelector('label[for="inputDecrementValue"]').textContent = increasing ? 'Increment Step' : 'Decrement Step';
  }

  async function refreshAuctionTab() {
    const res = await sendToActiveTab({ action: 'GET_AUCTION_STATUS' });
    const stored = await chrome.storage.local.get(['auctionConfigs', 'auctionArmedState', 'auctionAuditLog']);
    const configs = stored.auctionConfigs || {};
    const armedState = stored.auctionArmedState || {};
    const auditLog = stored.auctionAuditLog || [];

    renderAuditLog(auditLog);

    if (!res || !res.ok || !res.data || !res.data.raNumber) {
      currentAuctionData = null;
      $('raNumberDisplay').textContent = '--';
      $('raCurrentL1Display').textContent = '--';
      $('raTimeRemainingDisplay').textContent = '--';
      $('raSellerStatusPill').className = 'status-pill status-neutral';
      $('raSellerStatusPill').textContent = 'NO AUCTION';
      $('raMinDecrementHint').textContent = 'Open a live GeM Reverse Auction tab to monitor L1 & time.';
      renderArmedBadge(armedState);
      return;
    }

    const d = res.data;
    const isNewRa = !currentAuctionData || currentAuctionData.raNumber !== d.raNumber;
    currentAuctionData = d;

    $('raNumberDisplay').textContent = d.raNumber;
    $('raCurrentL1Display').textContent = Number.isFinite(d.currentL1) ? formatINR(d.currentL1) : '--';
    $('raTimeRemainingDisplay').textContent = formatDuration(d.remainingSeconds);

    const statusPill = $('raSellerStatusPill');
    if (d.isUserL1 === true) {
      statusPill.className = 'status-pill status-safe';
      statusPill.textContent = 'YOU ARE L1';
    } else if (d.isUserL1 === false) {
      statusPill.className = 'status-pill status-warning';
      statusPill.textContent = 'OUTBID';
    } else {
      statusPill.className = 'status-pill status-neutral';
      statusPill.textContent = 'MONITORING';
    }

    $('raMinDecrementHint').textContent = d.minDecrementRuleText
      ? `Portal minimum step: ${d.minDecrementRuleText}`
      : 'No minimum step detected on page.';
    if (d.autoExtension) {
      const ext = d.autoExtension;
      $('raMinDecrementHint').textContent += ` | Auto-extensions: ${ext.used || '?'} of ${ext.max || '?'}${ext.duration ? ` (each ${ext.duration})` : ''}`;
    }
    applyDirectionLabels(d.direction);

    if (d.direction === 'increase') {
      statusPill.textContent = d.isUserL1 === true ? 'MY BID LEADS' : (d.isUserL1 === false ? 'OUTBID' : 'MONITORING');
    }

    if (isNewRa) {
      const saved = configs[d.raNumber];
      if (saved) {
        $('inputFloorPrice').value = saved.floorPrice || '';
        $('inputDecrementType').value = saved.decrementType || 'fixed';
        $('inputDecrementValue').value = saved.decrementValue || '';
        $('inputTriggerWindow').value = saved.triggerWindowSec || 60;
        $('inputAssistMode').value = saved.assistMode || 'stage_alert';
        $('inputMaxBids').value = saved.maxBids || 10;
        $('inputCooldown').value = saved.cooldownSec || 5;
        syncAutoBidOptions();
      } else if (d.detectedMinDecrement && d.detectedMinDecrement.value) {
        $('inputDecrementType').value = d.detectedMinDecrement.type;
        $('inputDecrementValue').value = d.detectedMinDecrement.value;
      }
    }

    renderArmedBadge(armedState, d.raNumber);
  }

  function renderArmedBadge(armedState, currentRaNumber) {
    const isArmed = Boolean(armedState && armedState.isArmed && (!currentRaNumber || armedState.armedRaNumber === currentRaNumber));
    const pill = $('raArmedIndicator');
    const globalBadge = $('globalModeBadge');

    if (isArmed) {
      pill.className = 'status-pill status-safe';
      pill.textContent = `ARMED (${armedState.armedRaNumber})`;
      $('btnArmGuard').classList.add('hidden');
      $('btnDisarmGuard').classList.remove('hidden');
      $('armConfirmBox').classList.add('hidden');
      globalBadge.dataset.raArmed = '1';
      globalBadge.className = 'status-pill status-safe';
      globalBadge.textContent = `RA ARMED`;
    } else {
      pill.className = 'status-pill status-neutral';
      pill.textContent = 'DISARMED';
      $('btnArmGuard').classList.remove('hidden');
      $('btnDisarmGuard').classList.add('hidden');
      delete globalBadge.dataset.raArmed;
    }
  }

  function renderAuditLog(entries) {
    const list = $('auditLogList');
    $('auditCountBadge').textContent = `${entries.length} event${entries.length === 1 ? '' : 's'}`;
    if (!entries || entries.length === 0) {
      list.innerHTML = '<li class="muted-text small-copy">No auction events recorded yet.</li>';
      return;
    }
    list.innerHTML = '';
    for (const item of entries.slice(0, 40)) {
      const li = document.createElement('li');
      const kindClass = item.type === 'BID_STAGED'
        ? 'event-staged'
        : (item.type === 'FLOOR_BREACH_STOP' ? 'event-floor' : 'event-l1');
      li.className = `audit-item ${kindClass}`;
      const ts = item.timestamp ? new Date(item.timestamp).toLocaleTimeString('en-IN') : '';
      li.textContent = `[${ts}] ${item.raNumber || ''} — ${item.message}`;
      list.appendChild(li);
    }
  }

  function wireAuctionControls() {
    $('inputAssistMode').addEventListener('change', syncAutoBidOptions);

    $('btnArmGuard').addEventListener('click', () => {
      const errBox = $('guardrailValidationMsg');
      errBox.classList.add('hidden');

      if (!currentAuctionData || !currentAuctionData.raNumber) {
        errBox.textContent = 'Open a live auction page first.';
        errBox.classList.remove('hidden');
        return;
      }

      const floorPrice = parseFloat($('inputFloorPrice').value);
      const decrementType = $('inputDecrementType').value;
      const decrementValue = parseFloat($('inputDecrementValue').value);
      const triggerWindowSec = parseInt($('inputTriggerWindow').value, 10);
      const autoMode = $('inputAssistMode').value === 'auto_rebid';
      // Auto-bid ignores the trigger window, so don't let its value block arming.
      const err = validateGuardrails(floorPrice, decrementType, decrementValue, autoMode ? 60 : triggerWindowSec, currentAuctionData.currentL1, currentAuctionData.direction)
        || (autoMode && !(parseInt($('inputMaxBids').value, 10) >= 1) ? 'Max Bid Attempts must be at least 1.' : null);

      if (err) {
        errBox.textContent = err;
        errBox.classList.remove('hidden');
        return;
      }

      const stepLabel = decrementType === 'percent' ? `${decrementValue}%` : formatINR(decrementValue);
      const up = currentAuctionData.direction === 'increase';
      const modeText = autoMode
        ? `AUTO-BID up to ${parseInt($('inputMaxBids').value, 10)} attempts, ${$('inputCooldown').value}s apart (submits bids without further confirmation)`
        : `when < ${triggerWindowSec}s remain`;
      $('armConfirmSummary').textContent =
        `Confirm Guardrails for ${currentAuctionData.raNumber}: Counter-bid ${up ? 'up to Max' : 'down to Floor'} ${formatINR(floorPrice)} in ${stepLabel} steps ${modeText}?`;
      $('armConfirmBox').classList.remove('hidden');
    });

    $('btnCancelArm').addEventListener('click', () => {
      $('armConfirmBox').classList.add('hidden');
    });

    $('btnConfirmArm').addEventListener('click', async () => {
      if (!currentAuctionData || !currentAuctionData.raNumber) return;

      const config = {
        raNumber: currentAuctionData.raNumber,
        direction: currentAuctionData.direction === 'increase' ? 'increase' : 'decrease',
        floorPrice: parseFloat($('inputFloorPrice').value),
        decrementType: $('inputDecrementType').value,
        decrementValue: parseFloat($('inputDecrementValue').value),
        triggerWindowSec: parseInt($('inputTriggerWindow').value, 10),
        assistMode: $('inputAssistMode').value,
        maxBids: parseInt($('inputMaxBids').value, 10) || 10,
        cooldownSec: Math.max(2, parseInt($('inputCooldown').value, 10) || 5),
        bidsPlaced: 0
      };

      const stored = await chrome.storage.local.get(['auctionConfigs', 'auctionAuditLog']);
      const auctionConfigs = stored.auctionConfigs || {};
      auctionConfigs[config.raNumber] = config;

      const auctionArmedState = {
        isArmed: true,
        armedRaNumber: config.raNumber,
        tabId: activeTabId,
        armedAt: Date.now(),
        ...config
      };

      const auditLog = stored.auctionAuditLog || [];
      auditLog.unshift({
        timestamp: Date.now(),
        raNumber: config.raNumber,
        type: 'ARMED',
        message: `Armed guardrails (Floor ${formatINR(config.floorPrice)}, window ${config.triggerWindowSec}s)`
      });

      await chrome.storage.local.set({
        auctionConfigs,
        auctionArmedState,
        auctionAuditLog: auditLog.slice(0, 100)
      });

      await chrome.runtime.sendMessage({ action: 'ARM_AUCTION_ALARM', tabId: activeTabId, raNumber: config.raNumber });
      await sendToActiveTab({ action: 'SYNC_AUCTION_STATE' });
      $('armConfirmBox').classList.add('hidden');
      await refreshAuctionTab();
    });

    $('btnDisarmGuard').addEventListener('click', async () => {
      const stored = await chrome.storage.local.get(['auctionArmedState', 'auctionAuditLog']);
      const prev = stored.auctionArmedState || {};
      const auditLog = stored.auctionAuditLog || [];
      if (prev.armedRaNumber) {
        auditLog.unshift({
          timestamp: Date.now(),
          raNumber: prev.armedRaNumber,
          type: 'DISARMED',
          message: 'Manually disarmed by user.'
        });
      }

      await chrome.storage.local.set({
        auctionArmedState: { isArmed: false },
        auctionAuditLog: auditLog.slice(0, 100)
      });
      await chrome.runtime.sendMessage({ action: 'CLEAR_AUCTION_ALARM' });
      await sendToActiveTab({ action: 'SYNC_AUCTION_STATE' });
      await refreshAuctionTab();
    });

    $('btnClearAuditLog').addEventListener('click', async () => {
      await chrome.storage.local.set({ auctionAuditLog: [] });
      renderAuditLog([]);
    });
  }

  // ---------------- TAB 3: CATALOGUE HELPER ----------------

  function parseCsvLine(line) {
    const out = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current);
    return out;
  }

  function parseCsvText(text) {
    const cleaned = text.replace(/^\uFEFF/, '');
    const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cols = parseCsvLine(line);
      const row = {};
      headers.forEach((h, idx) => {
        row[h] = (cols[idx] || '').trim();
      });
      return row;
    });
  }

  function renderSelectedCatalogueItem(idx) {
    const item = loadedCatalogueItems[idx];
    if (!item) return;
    const lines = [
      `Bid / Source: ${item.bid_number || item.source_bid_number || 'N/A'}`,
      `Category: ${item.item_category || item.category || 'N/A'}`,
      `Description: ${item.item_description || item.title || 'N/A'}`,
      `Quantity: ${item.quantity || 'N/A'} ${item.unit_of_measure || item.uom || ''}`.trim(),
      `Specs:\n${(item.technical_specs || item.specs_summary || JSON.stringify(item.attributes || {}, null, 2) || 'None')}`
    ];
    $('catalogueSpecPreview').textContent = lines.join('\n');
    $('btnCopySpecs').disabled = false;
    $('btnPrefillCatalogue').disabled = false;
  }

  function wireCatalogueControls() {
    $('catalogueFileInput').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const text = await file.text();
      try {
        if (file.name.toLowerCase().endsWith('.json')) {
          const parsed = JSON.parse(text);
          loadedCatalogueItems = Array.isArray(parsed) ? parsed : (parsed.items || [parsed]);
        } else {
          loadedCatalogueItems = parseCsvText(text);
        }
      } catch (err) {
        $('catalogueLoadStatus').textContent = `Parse error: ${err.message}`;
        return;
      }

      const select = $('catalogueItemSelect');
      select.innerHTML = '';
      if (loadedCatalogueItems.length === 0) {
        select.disabled = true;
        $('catalogueLoadStatus').textContent = 'Loaded 0 item rows.';
        return;
      }

      loadedCatalogueItems.forEach((item, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        const label = item.item_description || item.title || item.item_category || `Item ${idx + 1}`;
        opt.textContent = `${idx + 1}. ${label.slice(0, 40)}`;
        select.appendChild(opt);
      });
      select.disabled = false;
      $('catalogueLoadStatus').textContent = `Loaded ${loadedCatalogueItems.length} item(s) from ${file.name}.`;
      renderSelectedCatalogueItem(0);
    });

    $('catalogueItemSelect').addEventListener('change', (ev) => {
      renderSelectedCatalogueItem(parseInt(ev.target.value, 10));
    });

    $('btnCopySpecs').addEventListener('click', async () => {
      const text = $('catalogueSpecPreview').textContent;
      await navigator.clipboard.writeText(text);
      $('catalogueLoadStatus').textContent = 'Copied formatted specifications to clipboard.';
    });

    $('btnPrefillCatalogue').addEventListener('click', async () => {
      const idx = parseInt($('catalogueItemSelect').value, 10);
      const item = loadedCatalogueItems[idx];
      if (!item) return;
      const res = await sendToActiveTab({ action: 'PREFILL_CATALOGUE_FORM', item });
      if (res && res.ok) {
        $('catalogueLoadStatus').textContent = `Pre-filled ${res.filledCount} field(s) on active GeM catalogue form.`;
      } else {
        $('catalogueLoadStatus').textContent = 'Open a GeM catalogue entry page to pre-fill fields.';
      }
    });
  }

  // ---------------- TAB 4: SETTINGS & SELECTORS ----------------

  function playTestChime() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [587.33, 880.0];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.26);
    });
  }

  async function loadSettingsTab() {
    const data = await chrome.storage.local.get(['settings', 'downloadedBids']);
    const settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
    $('inputSubfolder').value = settings.subfolder;
    $('inputMinDelay').value = settings.minDelaySec;
    $('inputMaxDelay').value = settings.maxDelaySec;
    $('optDesktopNotifications').checked = settings.desktopNotifications !== false;

    const count = Object.keys(data.downloadedBids || {}).length;
    $('downloadedRegistryCount').textContent = `${count} downloaded Bid IDs tracked`;
  }

  function wireSettingsControls() {
    $('btnSaveSettings').addEventListener('click', async () => {
      const rawFolder = ($('inputSubfolder').value || 'gem_tenders').replace(/[^a-zA-Z0-9_\-/]/g, '').replace(/^\/+|\/+$/g, '') || 'gem_tenders';
      let minDelay = parseFloat($('inputMinDelay').value);
      let maxDelay = parseFloat($('inputMaxDelay').value);
      if (!Number.isFinite(minDelay) || minDelay < 3.5) minDelay = 3.5;
      if (minDelay > 10.0) minDelay = 10.0;
      if (!Number.isFinite(maxDelay) || maxDelay < minDelay) maxDelay = minDelay;
      if (maxDelay > 10.0) maxDelay = 10.0;

      $('inputSubfolder').value = rawFolder;
      $('inputMinDelay').value = minDelay;
      $('inputMaxDelay').value = maxDelay;

      await chrome.storage.local.set({
        settings: {
          subfolder: rawFolder,
          minDelaySec: minDelay,
          maxDelaySec: maxDelay,
          desktopNotifications: $('optDesktopNotifications').checked
        }
      });
      $('selectorStatusMsg').textContent = 'Settings saved locally.';
    });

    $('btnTestChime').addEventListener('click', () => {
      playTestChime();
      $('selectorStatusMsg').textContent = 'Played Web Audio chime.';
    });

    $('btnClearHistory').addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ action: 'CLEAR_DOWNLOADED_REGISTRY' });
      $('downloadedRegistryCount').textContent = '0 downloaded Bid IDs tracked';
    });

    $('btnExportSelectors').addEventListener('click', async () => {
      const effective = await window.GeMSelectors.getEffectiveSelectors(getActiveHost());
      const blob = new Blob([JSON.stringify(effective, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'selectors.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      $('selectorStatusMsg').textContent = 'Exported selectors.json.';
    });

    $('inputImportSelectors').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const check = window.GeMSelectors.validateSelectorsSchema(parsed);
        if (!check.valid) {
          $('selectorStatusMsg').textContent = `Invalid selectors.json: ${check.error}`;
          return;
        }
        await chrome.storage.local.set({ customSelectors: parsed });
        $('selectorStatusMsg').textContent = 'Custom selectors imported and saved.';
      } catch (err) {
        $('selectorStatusMsg').textContent = `Import failed: ${err.message}`;
      }
    });

    $('btnResetSelectors').addEventListener('click', async () => {
      await chrome.storage.local.remove(['customSelectors']);
      $('selectorStatusMsg').textContent = 'Selectors reset to built-in defaults.';
    });
  }

  function getActiveHost() {
    try {
      return window.GeMSelectors.normalizeHost(new URL(activeTabUrl).hostname);
    } catch (_err) {
      return '';
    }
  }

  async function loadProfileSelectorInput() {
    const [sectionKey, fieldKey] = $('profileFieldSelect').value.split('.');
    const effective = await window.GeMSelectors.getEffectiveSelectors(getActiveHost());
    const list = (effective[sectionKey] && effective[sectionKey][fieldKey]) || [];
    $('profileSelectorInput').value = list[0] || '';
  }

  function wireProfileControls() {
    const select = $('profileFieldSelect');
    const defaults = window.GeMSelectors.DEFAULT_SELECTORS;
    for (const sectionKey of ['auction', 'bidsList', 'catalogue']) {
      const group = document.createElement('optgroup');
      group.label = sectionKey;
      for (const fieldKey of Object.keys(defaults[sectionKey])) {
        const opt = document.createElement('option');
        opt.value = `${sectionKey}.${fieldKey}`;
        opt.textContent = fieldKey;
        group.appendChild(opt);
      }
      select.appendChild(group);
    }

    const host = getActiveHost();
    $('profileHostLabel').textContent = host || 'no web page active';
    const setStatus = (text) => { $('profileStatusMsg').textContent = text; };
    select.addEventListener('change', () => loadProfileSelectorInput());
    loadProfileSelectorInput();

    $('btnPickSelector').addEventListener('click', async () => {
      if (!host || !activeTabId) { setStatus('Open the target website tab first.'); return; }
      const [sectionKey, fieldKey] = select.value.split('.');
      try {
        await chrome.tabs.sendMessage(activeTabId, { action: 'START_SELECTOR_PICK', sectionKey, fieldKey, host });
      } catch (_err) {
        // Frames without a reply channel are expected; picker still starts.
      }
      window.close();
    });

    $('btnSaveProfileSelector').addEventListener('click', async () => {
      if (!host) { setStatus('Open the target website tab first.'); return; }
      const [sectionKey, fieldKey] = select.value.split('.');
      const value = $('profileSelectorInput').value.trim();
      try {
        if (value) document.createDocumentFragment().querySelector(value);
        await window.GeMSelectors.saveProfileSelector(host, sectionKey, fieldKey, value ? [value] : []);
        setStatus(value ? `Saved ${fieldKey} for ${host}.` : `Cleared ${fieldKey} for ${host}.`);
      } catch (err) {
        setStatus(`Not saved: ${err.message}`);
      }
    });

    $('btnTestSelector').addEventListener('click', async () => {
      const value = $('profileSelectorInput').value.trim();
      if (!value || !activeTabId) { setStatus('Enter a selector and open the target tab.'); return; }
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: activeTabId, allFrames: true },
          func: (sel) => {
            try {
              const el = document.querySelector(sel);
              if (!el) return null;
              const text = (el.value !== undefined && el.value !== '' ? el.value : el.textContent || '').replace(/\s+/g, ' ').trim();
              return text.slice(0, 80) || '(element found, no text)';
            } catch (_e) {
              return null;
            }
          },
          args: [value]
        });
        const hit = results.find((r) => r.result);
        setStatus(hit ? `Reads: ${hit.result}` : 'No element matches this selector.');
      } catch (err) {
        setStatus(`Test failed: ${err.message}`);
      }
    });

    $('btnResetProfile').addEventListener('click', async () => {
      if (!host) return;
      const data = await chrome.storage.local.get(['selectorProfiles']);
      const profiles = data.selectorProfiles || {};
      delete profiles[host];
      await chrome.storage.local.set({ selectorProfiles: profiles });
      await loadProfileSelectorInput();
      setStatus(`Cleared custom selectors for ${host}.`);
    });
  }

  async function init() {
    setupTabs();
    wireBidControls();
    wireAuctionControls();
    wireCatalogueControls();
    wireSettingsControls();

    await queryActiveTab();
    wireProfileControls();
    await Promise.all([refreshBidTab(), refreshAuctionTab(), loadSettingsTab()]);

    statusPollTimer = setInterval(async () => {
      await refreshQueueStatus();
      await refreshAuctionTab();
    }, 1000);

    window.addEventListener('unload', () => {
      if (statusPollTimer) clearInterval(statusPollTimer);
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
