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

    els.msg = document.createElement('div');
    els.msg.style.cssText = 'min-height:16px;color:#fca5a5;margin:4px 0;';
    panel.appendChild(els.msg);

    els.toggle = document.createElement('button');
    els.toggle.style.cssText = 'width:100%;padding:6px;border:0;border-radius:4px;font-weight:700;cursor:pointer;color:#fff;';
    els.toggle.addEventListener('click', onToggle);
    panel.appendChild(els.toggle);

    document.documentElement.appendChild(panel);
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
    if (!window.confirm(`Auto-bid on ${lastData.raNumber}: raise by ${fmt(step)} up to ${fmt(limit)}, max ${maxBids} attempts, ${cooldownSec}s apart. Bids are submitted without further confirmation. Start?`)) {
      return;
    }

    const config = {
      raNumber: lastData.raNumber,
      direction: 'increase',
      floorPrice: limit,
      decrementType: 'fixed',
      decrementValue: step,
      triggerWindowSec: 60,
      assistMode: 'auto_rebid',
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
      }
    }
    if (!els.step.value && lastData.detectedMinDecrement && lastData.detectedMinDecrement.type === 'fixed') {
      els.step.value = lastData.detectedMinDecrement.value;
    }

    const lead = lastData.noBids ? 'No bids yet' : (lastData.isUserL1 === true ? 'You lead' : (lastData.isUserL1 === false ? 'Outbid' : 'Unknown'));
    const attempts = isArmed ? ` | Attempts ${armed.bidsPlaced || 0}/${armed.maxBids}` : '';
    const top = lastData.noBids ? '-' : fmt(lastData.currentL1);
    els.status.textContent = `${lastData.raNumber} | Top ${top} | ${lead}${attempts}`;

    for (const key of ['limit', 'step', 'attempts', 'cooldown']) els[key].disabled = isArmed;
    els.toggle.textContent = isArmed ? 'STOP auto-bid' : 'START auto-bid';
    els.toggle.style.background = isArmed ? '#dc2626' : '#16a34a';
  }

  setInterval(() => { refresh().catch(() => {}); }, 1500);
  refresh().catch(() => {});
})(typeof window !== 'undefined' ? window : globalThis);
