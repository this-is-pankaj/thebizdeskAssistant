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

  function calculateNextBid(currentL1, stepType, stepValue, direction) {
    const l1 = Number(currentL1);
    const step = Number(stepValue);
    if (!Number.isFinite(l1) || l1 <= 0 || !Number.isFinite(step) || step <= 0) {
      return NaN;
    }
    const sign = direction === 'increase' ? 1 : -1;
    let raw;
    if (stepType === 'percent') {
      if (step >= 100) return NaN;
      raw = l1 * (1 + sign * step / 100);
    } else {
      raw = l1 + sign * step;
    }
    return Math.round(raw * 100) / 100;
  }

  /**
   * Strict Safety Assertion Function before touching any DOM input.
   * direction 'decrease' (reverse auction): bid down, state.floorPrice is the lowest allowed bid.
   * direction 'increase' (IREPS sale auction): bid up, state.floorPrice is the highest allowed bid.
   */
  function evaluateBidGuardrail(state, pageData) {
    if (!state || state.isArmed !== true) {
      return { allowed: false, nextBid: null, reason: 'NOT_ARMED' };
    }
    if (!pageData || !state.armedRaNumber || state.armedRaNumber !== pageData.raNumber) {
      return { allowed: false, nextBid: null, reason: 'RA_NUMBER_MISMATCH' };
    }
    const openingRound = state.direction === 'increase' && pageData.noBids === true;
    if (openingRound) {
      if (!Number.isFinite(pageData.openingBid) || pageData.openingBid <= 0) {
        return { allowed: false, nextBid: null, reason: 'NO_OPENING_BID' };
      }
    } else {
      if (!Number.isFinite(pageData.currentL1) || pageData.currentL1 <= 0) {
        return { allowed: false, nextBid: null, reason: 'INVALID_L1' };
      }
      if (pageData.isUserL1 === true) {
        return { allowed: false, nextBid: null, reason: 'ALREADY_L1' };
      }
      if (pageData.isUserL1 !== false) {
        return { allowed: false, nextBid: null, reason: 'UNKNOWN_SELLER_STATUS' };
      }
    }
    // Auto-bid mode ignores the trigger window and only enforces the end-of-auction cutoff when a timer is readable.
    const snipeMode = state.assistMode === 'snipe';
    const autoMode = state.assistMode === 'auto_rebid' || snipeMode;
    const timerKnown = Number.isFinite(pageData.remainingSeconds);
    if (snipeMode) {
      if (!timerKnown) {
        return { allowed: false, nextBid: null, reason: 'NO_TIMER' };
      }
      const extKnown = Number.isFinite(pageData.extUsed) && Number.isFinite(pageData.extMax) && pageData.extMax > 0;
      if (state.waitFinalExtension !== false && extKnown && pageData.extUsed < pageData.extMax) {
        return { allowed: false, nextBid: null, reason: 'WAITING_FINAL_EXTENSION' };
      }
      if (!Number.isFinite(state.snipeSec) || pageData.remainingSeconds > state.snipeSec) {
        return { allowed: false, nextBid: null, reason: 'WAITING_SNIPE_WINDOW' };
      }
      if (pageData.remainingSeconds <= 1) {
        return { allowed: false, nextBid: null, reason: 'TOO_CLOSE_TO_END' };
      }
    } else if (autoMode) {
      if (timerKnown && pageData.remainingSeconds <= 3) {
        return { allowed: false, nextBid: null, reason: 'TOO_CLOSE_TO_END' };
      }
    } else {
      if (!timerKnown || pageData.remainingSeconds <= 3) {
        return { allowed: false, nextBid: null, reason: 'TOO_CLOSE_TO_END' };
      }
      if (!Number.isFinite(state.triggerWindowSec) || pageData.remainingSeconds > state.triggerWindowSec) {
        return { allowed: false, nextBid: null, reason: 'OUTSIDE_TRIGGER_WINDOW' };
      }
    }
    if (!Number.isFinite(state.floorPrice) || state.floorPrice <= 0) {
      return { allowed: false, nextBid: null, reason: 'INVALID_FLOOR_PRICE' };
    }

    const increasing = state.direction === 'increase';
    const nextBid = openingRound
      ? pageData.openingBid
      : calculateNextBid(pageData.currentL1, state.decrementType, state.decrementValue, state.direction);
    const movesRightWay = openingRound || (increasing ? nextBid > pageData.currentL1 : nextBid < pageData.currentL1);
    if (!Number.isFinite(nextBid) || nextBid <= 0 || !movesRightWay) {
      return { allowed: false, nextBid: null, reason: 'INVALID_NEXT_BID' };
    }
    const breach = increasing ? nextBid > state.floorPrice : nextBid < state.floorPrice;
    if (breach) {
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

    const isSaleAuction = Boolean(selLib.queryFirst(doc, sel.auction.saleMarker));
    if (!raNumber && isSaleAuction) {
      const lotNo = selLib.extractText(doc, sel.auction.lotNumber);
      raNumber = lotNo ? `IREPS-LOT-${lotNo}` : 'IREPS-ACTIVE';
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
      if (statusText.includes('you are l1') || /\brank\s*[:\-]?\s*l1\b/.test(statusText) || statusText === 'l1' || statusText.includes('my bid')) {
        isUserL1 = true;
      } else if (statusText.includes('outbid') || /\bl[2-9]\b/.test(statusText) || statusText.includes('not l1') || statusText.includes('other bid')) {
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

    const noBids = isSaleAuction && !Number.isFinite(currentL1) && !statusText;
    let openingBid = NaN;
    if (noBids) {
      const inputEl = selLib.queryFirst(doc, sel.auction.bidInput);
      openingBid = parseRupeeAmount(inputEl ? inputEl.value : '');
      if (!Number.isFinite(openingBid) && detectedMinDecrement && detectedMinDecrement.type === 'fixed') {
        openingBid = detectedMinDecrement.value;
      }
    }

    const extnUsed = selLib.extractText(doc, sel.auction.autoExtnUsed);
    const extnMax = selLib.extractText(doc, sel.auction.maxAutoExtn);
    const extnDuration = selLib.extractText(doc, sel.auction.autoExtnDuration);

    return {
      raNumber,
      direction: isSaleAuction ? 'increase' : 'decrease',
      currentL1,
      noBids,
      openingBid,
      isUserL1,
      remainingSeconds,
      minDecrementRuleText,
      detectedMinDecrement,
      autoExtension: extnUsed || extnMax ? { used: extnUsed, max: extnMax, duration: extnDuration } : null,
      extUsed: parseInt(extnUsed, 10),
      extMax: parseInt(extnMax, 10),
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

  function checkAutoRetry(state, now) {
    const maxBids = Number(state.maxBids);
    if (!Number.isFinite(maxBids) || maxBids < 1) {
      return { allowed: false, reason: 'INVALID_MAX_BIDS' };
    }
    if ((state.bidsPlaced || 0) >= maxBids) {
      return { allowed: false, reason: 'RETRIES_EXHAUSTED' };
    }
    const cooldownMs = (Number.isFinite(state.cooldownSec) ? state.cooldownSec : 5) * 1000;
    if (state.lastBidAt && now - state.lastBidAt < cooldownMs) {
      return { allowed: false, reason: 'COOLDOWN' };
    }
    return { allowed: true, reason: 'OK' };
  }

  function notifyUser(title, message) {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ action: 'NOTIFY_USER', title, message }).catch(() => {});
    }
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

      if (armedState.assistMode === 'auto_rebid' || armedState.assistMode === 'snipe') {
        const gate = checkAutoRetry(armedState, Date.now());
        if (gate.reason === 'RETRIES_EXHAUSTED') {
          await disarmLocalAndStorage();
          const msg = `AUTO-BID STOPPED: ${armedState.bidsPlaced} bid attempts used and still outbid. Guard disarmed.`;
          await appendAuditEvent(pageData.raNumber, 'AUTO_STOPPED', msg);
          if (ui) {
            ui.playChime('danger');
            ui.showBanner(msg, 'danger');
          }
          notifyUser('Auto-bid stopped — retries used', msg);
          return;
        }
        if (!gate.allowed) return;

        const autoSubmitBtn = selLib.queryFirst(document, selectors.auction.submitButton);
        if (!autoSubmitBtn) {
          await disarmLocalAndStorage();
          await appendAuditEvent(pageData.raNumber, 'AUTO_STOPPED', 'Auto-bid stopped: submit button not found on page.');
          notifyUser('Auto-bid stopped', 'Submit button not found on page.');
          return;
        }

        // Persist the attempt BEFORE clicking: a page reload after submit must not reset the retry counter.
        armedState = { ...armedState, bidsPlaced: (armedState.bidsPlaced || 0) + 1, lastBidAt: Date.now() };
        await chrome.storage.local.set({ auctionArmedState: armedState });
        injectBidValue(inputEl, decision.nextBid);
        setTimeout(() => {
          try {
            autoSubmitBtn.click();
          } catch (_err) {
            // Ignore click error if page changed
          }
        }, 600);

        const bidText = ui ? ui.formatINR(decision.nextBid) : String(decision.nextBid);
        await appendAuditEvent(
          pageData.raNumber,
          'BID_PLACED',
          `Auto-bid ${armedState.bidsPlaced}/${armedState.maxBids}: ${bidText} submitted.`
        );
        return;
      }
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
    }, 1000);
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.auctionArmedState) {
        syncArmedStateFromStorage().then(() => evaluateLiveAuctionTick()).catch(() => {});
      }
    });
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
    checkAutoRetry,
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
