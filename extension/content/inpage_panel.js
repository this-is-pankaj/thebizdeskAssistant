/**
 * In-page auto-bid control panel for sale-auction pages (e.g. IREPS).
 * Bid forms often open in popup windows that have no browser toolbar, so the extension
 * popup is unreachable there. This panel offers the same arm / stop controls directly on the page.
 */
(function initInpagePanel(globalScope) {
  'use strict';

  if (typeof document === 'undefined' || typeof chrome === 'undefined' || !chrome.storage) return;

  let panel = null;
  let els = {};
  let lastData = null;

  function guard() {
    return globalScope.GeMAuctionGuard;
  }

  function fmt(n) {
    return Number.isFinite(n) ? `₹${n.toLocaleString('en-IN')}` : '--';
  }

  function build() {
    panel = document.createElement('div');
    panel.setAttribute('data-bizdesk-panel', 'root');
    panel.style.cssText = 'position:fixed;z-index:2147483645;left:12px;bottom:12px;width:250px;padding:10px;' +
      'background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:8px;font:12px/1.4 sans-serif;' +
      'box-shadow:0 4px 16px rgba(0,0,0,.35);';

    const title = document.createElement('div');
    title.textContent = 'thebizdeskAssistant — Auto-Bid';
    title.style.cssText = 'font-weight:700;margin-bottom:6px;';
    panel.appendChild(title);

    els.status = document.createElement('div');
    els.status.style.cssText = 'margin-bottom:8px;color:#94a3b8;';
    panel.appendChild(els.status);

    const field = (key, label, value, min) => {
      const row = document.createElement('label');
      row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;';
      row.appendChild(document.createTextNode(label));
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(min);
      input.value = value;
      input.style.cssText = 'width:100px;padding:2px 4px;background:#1e293b;color:#fff;border:1px solid #475569;border-radius:4px;';
      row.appendChild(input);
      panel.appendChild(row);
      els[key] = input;
    };
    field('limit', 'Max bid limit (₹)', '', 1);
    field('step', 'Increment (₹)', '', 1);
    field('attempts', 'Max attempts', '10', 1);
    field('cooldown', 'Wait between (s)', '5', 2);

    const modeRow = document.createElement('label');
    modeRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;';
    modeRow.appendChild(document.createTextNode('Mode'));
    els.mode = document.createElement('select');
    els.mode.style.cssText = 'width:140px;padding:2px 4px;background:#1e293b;color:#fff;border:1px solid #475569;border-radius:4px;';
    [['auto_rebid', 'Rapid re-bid'], ['snipe', 'Last-seconds bid']].forEach(([v, t]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      els.mode.appendChild(o);
    });
    els.mode.addEventListener('change', syncModeFields);
    modeRow.appendChild(els.mode);
    panel.appendChild(modeRow);

    els.snipeBox = document.createElement('div');
    panel.appendChild(els.snipeBox);
    const prevPanel = panel;
    panel = els.snipeBox;
    field('snipeSec', 'Bid when secs left', '8', 2);
    const waitRow = document.createElement('label');
    waitRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';
    els.waitFinal = document.createElement('input');
    els.waitFinal.type = 'checkbox';
    els.waitFinal.checked = true;
    waitRow.appendChild(els.waitFinal);
    waitRow.appendChild(document.createTextNode('Wait for last extension'));
    panel.appendChild(waitRow);
    const timerRow = document.createElement('label');
    timerRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;';
    timerRow.appendChild(document.createTextNode('Timer element'));
    els.timerSel = document.createElement('input');
    els.timerSel.placeholder = 'id or CSS selector';
    els.timerSel.style.cssText = 'width:110px;padding:2px 4px;background:#1e293b;color:#fff;border:1px solid #475569;border-radius:4px;';
    els.timerSel.addEventListener('change', saveTimerSelector);
    timerRow.appendChild(els.timerSel);
    panel.appendChild(timerRow);
    panel = prevPanel;

    els.msg = document.createElement('div');
    els.msg.style.cssText = 'min-height:16px;color:#fca5a5;margin:4px 0;';
    panel.appendChild(els.msg);

    els.toggle = document.createElement('button');
    els.toggle.style.cssText = 'width:100%;padding:6px;border:0;border-radius:4px;font-weight:700;cursor:pointer;color:#fff;';
    els.toggle.addEventListener('click', onToggle);
    panel.appendChild(els.toggle);

    document.documentElement.appendChild(panel);
  }

  function syncModeFields() {
    els.snipeBox.style.display = els.mode.value === 'snipe' ? 'block' : 'none';
    els.attempts.value = els.mode.value === 'snipe' && els.attempts.value === '10' ? '1' : els.attempts.value;
  }

  async function saveTimerSelector() {
    let value = els.timerSel.value.trim();
    if (/^[A-Za-z_][\w-]*$/.test(value)) value = `#${value}`;
    els.timerSel.value = value;
    try {
      await globalScope.GeMSelectors.saveProfileSelector(globalScope.GeMSelectors.getCurrentProfileHost(), 'auction', 'timeRemaining', value ? [value] : []);
      els.msg.textContent = '';
    } catch (err) {
      els.msg.textContent = 'Could not save timer selector.';
    }
  }

  async function onToggle() {
    const stored = await chrome.storage.local.get(['auctionArmedState', 'auctionConfigs', 'auctionAuditLog']);
    const armed = stored.auctionArmedState || {};
    const audit = stored.auctionAuditLog || [];
    els.msg.textContent = '';

    if (armed.isArmed) {
      audit.unshift({ timestamp: Date.now(), raNumber: armed.armedRaNumber, type: 'DISARMED', message: 'Stopped from on-page panel.' });
      await chrome.storage.local.set({ auctionArmedState: { isArmed: false }, auctionAuditLog: audit.slice(0, 100) });
      chrome.runtime.sendMessage({ action: 'CLEAR_AUCTION_ALARM' }).catch(() => {});
      return;
    }

    if (!lastData || !lastData.raNumber) {
      els.msg.textContent = 'No live auction detected on this page.';
      return;
    }
    const limit = parseFloat(els.limit.value);
    const step = parseFloat(els.step.value);
    const maxBids = parseInt(els.attempts.value, 10);
    const cooldownSec = Math.max(2, parseInt(els.cooldown.value, 10) || 5);
    if (!Number.isFinite(limit) || limit <= 0) { els.msg.textContent = 'Enter a max bid limit.'; return; }
    if (Number.isFinite(lastData.currentL1) && limit <= lastData.currentL1) {
      els.msg.textContent = `Limit must be above the top bid (${fmt(lastData.currentL1)}).`;
      return;
    }
    if (!Number.isFinite(step) || step <= 0) { els.msg.textContent = 'Enter an increment above 0.'; return; }
    if (!(maxBids >= 1)) { els.msg.textContent = 'Max attempts must be at least 1.'; return; }
    const snipe = els.mode.value === 'snipe';
    const snipeSec = parseInt(els.snipeSec.value, 10);
    if (snipe) {
      if (!(snipeSec >= 2)) { els.msg.textContent = 'Seconds left must be at least 2.'; return; }
      if (!Number.isFinite(lastData.remainingSeconds)) { els.msg.textContent = 'Timer not readable. Enter the timer element first.'; return; }
    }
    const summary = snipe
      ? `Last-seconds bid on ${lastData.raNumber}: one bid when ${snipeSec}s remain${els.waitFinal.checked ? ' (after the final extension)' : ''}, up to ${fmt(limit)}, max ${maxBids} attempts.`
      : `Auto-bid on ${lastData.raNumber}: raise by ${fmt(step)} up to ${fmt(limit)}, max ${maxBids} attempts, ${cooldownSec}s apart.`;
    if (!window.confirm(`${summary} Bids are submitted without further confirmation. Start?`)) {
      return;
    }

    const config = {
      raNumber: lastData.raNumber,
      direction: 'increase',
      floorPrice: limit,
      decrementType: 'fixed',
      decrementValue: step,
      triggerWindowSec: 60,
      assistMode: snipe ? 'snipe' : 'auto_rebid',
      snipeSec,
      waitFinalExtension: els.waitFinal.checked,
      maxBids,
      cooldownSec,
      bidsPlaced: 0
    };
    const configs = stored.auctionConfigs || {};
    configs[config.raNumber] = config;
    audit.unshift({ timestamp: Date.now(), raNumber: config.raNumber, type: 'ARMED', message: `Auto-bid armed from on-page panel (limit ${fmt(limit)}, ${maxBids} attempts).` });
    await chrome.storage.local.set({
      auctionConfigs: configs,
      auctionArmedState: { isArmed: true, armedRaNumber: config.raNumber, armedAt: Date.now(), ...config },
      auctionAuditLog: audit.slice(0, 100)
    });
    chrome.runtime.sendMessage({ action: 'ARM_AUCTION_ALARM' }).catch(() => {});
  }

  async function refresh() {
    const g = guard();
    if (!g || !globalScope.GeMSelectors) return;
    const selectors = await globalScope.GeMSelectors.getEffectiveSelectors();
    const data = g.scrapeAuctionPage(document, selectors);
    lastData = data && data.direction === 'increase' ? data : null;

    if (!lastData) {
      if (panel) panel.style.display = 'none';
      return;
    }
    if (!panel) build();
    panel.style.display = 'block';

    const stored = await chrome.storage.local.get(['auctionArmedState', 'auctionConfigs']);
    const armed = stored.auctionArmedState || {};
    const isArmed = armed.isArmed === true;
    const saved = (stored.auctionConfigs || {})[lastData.raNumber];

    if (!panel.dataset.filled) {
      panel.dataset.filled = '1';
      if (saved) {
        els.limit.value = saved.floorPrice || '';
        els.step.value = saved.decrementValue || '';
        els.attempts.value = saved.maxBids || 10;
        els.cooldown.value = saved.cooldownSec || 5;
        if (saved.assistMode === 'snipe') els.mode.value = 'snipe';
        els.snipeSec.value = saved.snipeSec || 8;
        els.waitFinal.checked = saved.waitFinalExtension !== false;
      }
      const prof = (await chrome.storage.local.get(['selectorProfiles'])).selectorProfiles || {};
      const mine = prof[globalScope.GeMSelectors.getCurrentProfileHost()];
      const timerSaved = mine && mine.auction && mine.auction.timeRemaining;
      if (timerSaved && timerSaved[0]) els.timerSel.value = timerSaved[0];
      syncModeFields();
    }
    if (!els.step.value && lastData.detectedMinDecrement && lastData.detectedMinDecrement.type === 'fixed') {
      els.step.value = lastData.detectedMinDecrement.value;
    }

    const lead = lastData.noBids ? 'No bids yet' : (lastData.isUserL1 === true ? 'You lead' : (lastData.isUserL1 === false ? 'Outbid' : 'Unknown'));
    const attempts = isArmed ? ` | Attempts ${armed.bidsPlaced || 0}/${armed.maxBids}` : '';
    const top = lastData.noBids ? '-' : fmt(lastData.currentL1);
    const timer = Number.isFinite(lastData.remainingSeconds) ? `${lastData.remainingSeconds}s left` : 'timer not set';
    const ext = lastData.autoExtension ? ` | Ext ${lastData.autoExtension.used || 0}/${lastData.autoExtension.max || '?'}` : '';
    let waiting = '';
    if (isArmed && armed.assistMode === 'snipe') {
      const finalExt = armed.waitFinalExtension !== false && Number.isFinite(lastData.extMax) && lastData.extMax > 0 && lastData.extUsed < lastData.extMax;
      waiting = finalExt ? ' | Waiting for final extension' : ` | Armed: bids at ${armed.snipeSec}s`;
    }
    els.status.textContent = `${lastData.raNumber} | Top ${top} | ${lead} | ${timer}${ext}${attempts}${waiting}`;

    for (const key of ['limit', 'step', 'attempts', 'cooldown', 'mode', 'snipeSec', 'waitFinal', 'timerSel']) els[key].disabled = isArmed;
    els.toggle.textContent = isArmed ? 'STOP auto-bid' : (els.mode.value === 'snipe' ? 'START last-seconds bid' : 'START auto-bid');
    els.toggle.style.background = isArmed ? '#dc2626' : '#16a34a';
  }

  setInterval(() => { refresh().catch(() => {}); }, 1500);
  refresh().catch(() => {});
})(typeof window !== 'undefined' ? window : globalThis);
