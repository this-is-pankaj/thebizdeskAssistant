/**
 * Reverse Auction (RA) Speed Assist & Financial Guardrail Engine (content_auction.js)
 *
 * Strictly human-in-the-loop:
 *  - Requires two-step explicit arming per RA Number from the popup
 *  - Enforces Floor Price, Decrement Step, and Trigger Window (3s < rem <= window)
 *  - Immediately disarms (isArmed = false) upon staging or floor breach
 *  - Never touches OTP, CAPTCHA, or DSC PIN inputs
 */
(function initContentAuction(globalScope) {
  'use strict';

  let armedState = { isArmed: false };
  let lastLoggedL1 = null;
  let observer = null;
  let pollIntervalId = null;
  let isProcessingTick = false;

  function getSelectorsLib() {
    if (typeof globalScope !== 'undefined' && globalScope.GeMSelectors) {
      return globalScope.GeMSelectors;
    }
    if (typeof require !== 'undefined') {
      return require('../config/selectors.js');
    }
    return null;
  }

  function getSharedUI() {
    if (typeof globalScope !== 'undefined' && globalScope.GeMSharedUI) {
      return globalScope.GeMSharedUI;
    }
    return null;
  }

  function parseRupeeAmount(raw) {
    if (raw == null) return NaN;
    const text = String(raw).trim();
    if (!text || /^[-–—]+$/.test(text) || /n\/?a/i.test(text)) return NaN;
    const cleaned = text.replace(/[₹,\s]/g, '').replace(/^(rs\.?|inr)/i, '');
    const match = cleaned.match(/^(\d+(?:\.\d+)?)$/);
    if (!match) {
      const inner = cleaned.match(/(\d+(?:\.\d+)?)/);
      if (!inner) return NaN;
      const val = Number(inner[1]);
      return Number.isFinite(val) && val > 0 ? val : NaN;
    }
    const val = Number(match[1]);
    return Number.isFinite(val) && val > 0 ? val : NaN;
  }

  function parseRemainingSeconds(raw) {
    if (raw == null) return NaN;
    const text = String(raw).trim();
    if (!text) return NaN;

    // HH:MM:SS or MM:SS
    const colonParts = text.match(/(\d+)\s*:\s*(\d{1,2})(?:\s*:\s*(\d{1,2}))?/);
    if (colonParts) {
      if (colonParts[3] !== undefined) {
        return Number(colonParts[1]) * 3600 + Number(colonParts[2]) * 60 + Number(colonParts[3]);
      }
      return Number(colonParts[1]) * 60 + Number(colonParts[2]);
    }

    // Natural units: 1h 2m 5s or 45 sec
    let total = 0;
    let matched = false;
    const d = text.match(/(\d+)\s*d/i);
    const h = text.match(/(\d+)\s*h/i);
    const m = text.match(/(\d+)\s*m(?!s)/i);
    const s = text.match(/(\d+)\s*s/i);
    if (d) { total += Number(d[1]) * 86400; matched = true; }
    if (h) { total += Number(h[1]) * 3600; matched = true; }
    if (m) { total += Number(m[1]) * 60; matched = true; }
    if (s) { total += Number(s[1]); matched = true; }
    if (matched) return total;

    const plain = text.match(/^\d+$/);
    return plain ? Number(plain[0]) : NaN;
  }

  function parseMinDecrementRule(text) {
    if (!text) return null;
    const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      return { type: 'percent', value: Number(pctMatch[1]) };
    }
    const amtMatch = text.match(/(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.\d+)?)/i);
    if (amtMatch) {
      const val = Number(amtMatch[1].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0) {
        return { type: 'fixed', value: val };
      }
    }
    return null;
  }

  function calculateNextBid(currentL1, decrementType, decrementValue) {
    const l1 = Number(currentL1);
    const step = Number(decrementValue);
    if (!Number.isFinite(l1) || l1 <= 0 || !Number.isFinite(step) || step <= 0) {
      return NaN;
    }
    let raw;
    if (decrementType === 'percent') {
      if (step >= 100) return NaN;
      raw = l1 * (1 - step / 100);
    } else {
      raw = l1 - step;
    }
    return Math.round(raw * 100) / 100;
  }

  /**
   * Strict Safety Assertion Function before touching any DOM input.
   */
  function evaluateBidGuardrail(state, pageData) {
    if (!state || state.isArmed !== true) {
      return { allowed: false, nextBid: null, reason: 'NOT_ARMED' };
    }
    if (!pageData || !state.armedRaNumber || state.armedRaNumber !== pageData.raNumber) {
      return { allowed: false, nextBid: null, reason: 'RA_NUMBER_MISMATCH' };
    }
    if (!Number.isFinite(pageData.currentL1) || pageData.currentL1 <= 0) {
      return { allowed: false, nextBid: null, reason: 'INVALID_L1' };
    }
    if (pageData.isUserL1 === true) {
      return { allowed: false, nextBid: null, reason: 'ALREADY_L1' };
    }
    if (pageData.isUserL1 !== false) {
      return { allowed: false, nextBid: null, reason: 'UNKNOWN_SELLER_STATUS' };
    }
    if (!Number.isFinite(pageData.remainingSeconds) || pageData.remainingSeconds <= 3) {
      return { allowed: false, nextBid: null, reason: 'TOO_CLOSE_TO_END' };
    }
    if (!Number.isFinite(state.triggerWindowSec) || pageData.remainingSeconds > state.triggerWindowSec) {
      return { allowed: false, nextBid: null, reason: 'OUTSIDE_TRIGGER_WINDOW' };
    }
    if (!Number.isFinite(state.floorPrice) || state.floorPrice <= 0) {
      return { allowed: false, nextBid: null, reason: 'INVALID_FLOOR_PRICE' };
    }

    const nextBid = calculateNextBid(pageData.currentL1, state.decrementType, state.decrementValue);
    if (!Number.isFinite(nextBid) || nextBid <= 0 || nextBid >= pageData.currentL1) {
      return { allowed: false, nextBid: null, reason: 'INVALID_NEXT_BID' };
    }
    if (nextBid < state.floorPrice) {
      return { allowed: false, nextBid, reason: 'FLOOR_BREACH', isFloorBreach: true };
    }

    return { allowed: true, nextBid, reason: 'OK' };
  }

  function scrapeAuctionPage(doc, selectors) {
    const selLib = getSelectorsLib();
    const sel = selectors || selLib.DEFAULT_SELECTORS;
    const container = selLib.queryFirst(doc, sel.auction.container) || doc;

    let raNumber = selLib.extractText(container, sel.auction.raNumber)
      || selLib.findTextValueByLabel(container, ['RA Number', 'RA No', 'Bid/RA Number']);
    const raMatch = raNumber.match(/GEM\/\d{4}\/[BR]\/\d+/i);
    if (raMatch) {
      raNumber = raMatch[0].toUpperCase();
    } else if (!raNumber) {
      const bodyMatch = (container.textContent || '').match(/GEM\/\d{4}\/R\/\d+/i);
      if (bodyMatch) raNumber = bodyMatch[0].toUpperCase();
    }

    if (!raNumber) return null;

    const l1Text = selLib.extractText(container, sel.auction.currentL1Price)
      || selLib.findTextValueByLabel(container, ['Current L1 Price', 'Current L1', 'L1 Price']);
    const currentL1 = parseRupeeAmount(l1Text);

    const statusText = (
      selLib.extractText(container, sel.auction.userStatus)
      || selLib.findTextValueByLabel(container, ['Your Status', 'Seller Status', 'Rank'])
    ).toLowerCase();

    let isUserL1 = null;
    if (statusText) {
      if (statusText.includes('you are l1') || /\brank\s*[:\-]?\s*l1\b/.test(statusText) || statusText === 'l1') {
        isUserL1 = true;
      } else if (statusText.includes('outbid') || /\bl[2-9]\b/.test(statusText) || statusText.includes('not l1')) {
        isUserL1 = false;
      }
    }

    const timerText = selLib.extractText(container, sel.auction.timeRemaining)
      || selLib.findTextValueByLabel(container, ['Time Remaining', 'Remaining Time']);
    const remainingSeconds = parseRemainingSeconds(timerText);

    const minDecrementRuleText = selLib.extractText(container, sel.auction.minDecrementRule)
      || selLib.findTextValueByLabel(container, ['Minimum Decrement', 'Min Decrement']);
    const detectedMinDecrement = parseMinDecrementRule(minDecrementRuleText);

    const otpOrDscOpen = Boolean(selLib.queryFirst(doc, sel.auction.otpOrDscIndicator));

    return {
      raNumber,
      currentL1,
      isUserL1,
      remainingSeconds,
      minDecrementRuleText,
      detectedMinDecrement,
      otpOrDscOpen
    };
  }

  function injectBidValue(inputEl, nextBid) {
    inputEl.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(
      typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : Object.getPrototypeOf(inputEl),
      'value'
    );
    if (nativeSetter && typeof nativeSetter.set === 'function') {
      nativeSetter.set.call(inputEl, String(nextBid));
    } else {
      inputEl.value = String(nextBid);
    }
    const EventCtor = typeof Event !== 'undefined' ? Event : null;
    if (EventCtor) {
      inputEl.dispatchEvent(new EventCtor('focus', { bubbles: true }));
      inputEl.dispatchEvent(new EventCtor('input', { bubbles: true }));
      inputEl.dispatchEvent(new EventCtor('change', { bubbles: true }));
      inputEl.dispatchEvent(new EventCtor('blur', { bubbles: true }));
    }
  }

  async function appendAuditEvent(raNumber, type, message) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    const stored = await chrome.storage.local.get(['auctionAuditLog']);
    const log = (stored && stored.auctionAuditLog) || [];
    log.unshift({ timestamp: Date.now(), raNumber, type, message });
    await chrome.storage.local.set({ auctionAuditLog: log.slice(0, 100) });
  }

  async function disarmLocalAndStorage() {
    armedState = { isArmed: false };
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ auctionArmedState: { isArmed: false } });
      if (chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ action: 'CLEAR_AUCTION_ALARM' }).catch(() => {});
      }
    }
    const ui = getSharedUI();
    if (ui) ui.updateHud({ mode: 'IDLE' });
  }

  async function evaluateLiveAuctionTick() {
    if (isProcessingTick) return;
    isProcessingTick = true;
    try {
      const selLib = getSelectorsLib();
      const selectors = await selLib.getEffectiveSelectors();
      const pageData = scrapeAuctionPage(document, selectors);
      if (!pageData) return;

      if (Number.isFinite(pageData.currentL1) && pageData.currentL1 !== lastLoggedL1) {
        if (lastLoggedL1 !== null && armedState.isArmed) {
          await appendAuditEvent(
            pageData.raNumber,
            'L1_CHANGE',
            `L1 updated to ${getSharedUI() ? getSharedUI().formatINR(pageData.currentL1) : pageData.currentL1}`
          );
        }
        lastLoggedL1 = pageData.currentL1;
      }

      if (!armedState.isArmed || pageData.otpOrDscOpen) return;

      const decision = evaluateBidGuardrail(armedState, pageData);
      const ui = getSharedUI();

      if (decision.isFloorBreach) {
        await disarmLocalAndStorage();
        const floorFmt = ui ? ui.formatINR(armedState.floorPrice) : String(armedState.floorPrice);
        const l1Fmt = ui ? ui.formatINR(pageData.currentL1) : String(pageData.currentL1);
        const msg = `FLOOR BREACH STOP: Current L1 (${l1Fmt}) cannot be beaten without crossing Floor (${floorFmt}). Guard disarmed.`;
        await appendAuditEvent(pageData.raNumber, 'FLOOR_BREACH_STOP', msg);
        if (ui) {
          ui.playChime('danger');
          ui.showBanner(msg, 'danger');
        }
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
          chrome.runtime.sendMessage({
            action: 'NOTIFY_USER',
            title: 'Auction Guard Stopped — Floor Reached',
            message: msg
          }).catch(() => {});
        }
        return;
      }

      if (!decision.allowed) return;

      const inputEl = selLib.queryFirst(document, selectors.auction.bidInput)
        || selLib.findByLabelText(document, ['Counter Bid', 'Bid Amount', 'Price'], 'input');
      if (!inputEl) return;

      const submitMode = armedState.assistMode === 'stage_submit';
      const nextBid = decision.nextBid;

      // Disarm immediately BEFORE staging/clicking so a refresh or mutation cannot duplicate-fire.
      await disarmLocalAndStorage();
      injectBidValue(inputEl, nextBid);

      const submitBtn = selLib.queryFirst(document, selectors.auction.submitButton);
      if (submitBtn) {
        submitBtn.focus();
        if (submitMode) {
          setTimeout(() => {
            try {
              submitBtn.click();
            } catch (_err) {
              // Ignore click error if page changed
            }
          }, 600);
        }
      }

      const bidFmt = ui ? ui.formatINR(nextBid) : String(nextBid);
      const bannerMsg = `OUTBID! Counter-bid ${bidFmt} staged. Complete OTP / Confirm now.`;
      await appendAuditEvent(pageData.raNumber, 'BID_STAGED', `Staged counter-bid ${bidFmt} (mode: ${submitMode ? 'stage+submit' : 'stage+alert'}).`);

      if (ui) {
        ui.playChime('alert');
        ui.showBanner(bannerMsg);
      }
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
          action: 'NOTIFY_USER',
          title: `GeM RA ${pageData.raNumber} — Counter-Bid Staged`,
          message: bannerMsg
        }).catch(() => {});
      }
    } finally {
      isProcessingTick = false;
    }
  }

  async function syncArmedStateFromStorage() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    const data = await chrome.storage.local.get(['auctionArmedState']);
    armedState = (data && data.auctionArmedState) || { isArmed: false };
    const ui = getSharedUI();
    if (ui) {
      if (armedState.isArmed) {
        ui.updateHud({ mode: 'RA_ARMED', floorPrice: armedState.floorPrice });
      } else {
        ui.updateHud({ mode: 'IDLE' });
      }
    }
  }

  async function startObservers() {
    await syncArmedStateFromStorage();
    const selLib = getSelectorsLib();
    const selectors = await selLib.getEffectiveSelectors();
    const container = selLib.queryFirst(document, selectors.auction.container);
    if (!container) return;

    if (observer) observer.disconnect();
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        evaluateLiveAuctionTick().catch(() => {});
      });
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    }

    if (pollIntervalId) clearInterval(pollIntervalId);
    pollIntervalId = setInterval(() => {
      evaluateLiveAuctionTick().catch(() => {});
    }, 2000);
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      (async () => {
        if (!message || !message.action) return;
        const selLib = getSelectorsLib();
        const selectors = await selLib.getEffectiveSelectors();

        if (message.action === 'GET_AUCTION_STATUS') {
          const data = scrapeAuctionPage(document, selectors);
          sendResponse({ ok: Boolean(data), data });
        } else if (message.action === 'SYNC_AUCTION_STATE') {
          await syncArmedStateFromStorage();
          await evaluateLiveAuctionTick();
          sendResponse({ ok: true });
        } else if (message.action === 'AUCTION_KEEPALIVE_PING') {
          await evaluateLiveAuctionTick();
          sendResponse({ ok: true });
        }
      })();
      if (message && ['GET_AUCTION_STATUS', 'SYNC_AUCTION_STATE', 'AUCTION_KEEPALIVE_PING'].includes(message.action)) {
        return true;
      }
      return false;
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => { startObservers().catch(() => {}); });
    } else {
      startObservers().catch(() => {});
    }
  }

  const api = {
    parseRupeeAmount,
    parseRemainingSeconds,
    parseMinDecrementRule,
    calculateNextBid,
    evaluateBidGuardrail,
    scrapeAuctionPage,
    injectBidValue
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.GeMAuctionGuard = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
