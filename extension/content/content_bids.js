/**
 * Bid/RA List Scraper & Pagination Helper (content_bids.js)
 *
 * Runs strictly inside the user's authenticated gem.gov.in session.
 * Uses centralized GeMSelectors with MutationObserver dynamic wait.
 */
(function initContentBids(globalScope) {
  'use strict';

  function getSelectorsLib() {
    if (typeof globalScope !== 'undefined' && globalScope.GeMSelectors) {
      return globalScope.GeMSelectors;
    }
    if (typeof require !== 'undefined') {
      return require('../config/selectors.js');
    }
    return null;
  }

  function detectPortalBlock(doc, selectors) {
    const sel = selectors || getSelectorsLib().DEFAULT_SELECTORS;
    if (!doc || !doc.body) return null;

    if (sel.session && Array.isArray(sel.session.loginIndicators)) {
      const loginEl = getSelectorsLib().queryFirst(doc, sel.session.loginIndicators);
      if (loginEl) {
        return 'Login screen detected — please re-authenticate on GeM and resume.';
      }
    }

    const bodyText = (doc.body.innerText || doc.body.textContent || '').toLowerCase();
    if (sel.session && Array.isArray(sel.session.sessionExpiredTextAnchors)) {
      const hit = sel.session.sessionExpiredTextAnchors.find((phrase) => bodyText.includes(phrase.toLowerCase()));
      if (hit) {
        return `Session timeout detected ("${hit}") — please sign in again.`;
      }
    }

    if (sel.session && Array.isArray(sel.session.rateLimitTextAnchors)) {
      const rateHit = sel.session.rateLimitTextAnchors.find((phrase) => bodyText.includes(phrase.toLowerCase()));
      if (rateHit) {
        return `Portal rate-limit or access warning detected ("${rateHit}").`;
      }
    }

    return null;
  }

  function waitForTenderCards(doc, selectors, timeoutMs) {
    const selLib = getSelectorsLib();
    const limit = timeoutMs || 10000;
    const existing = selLib.queryAll(doc, selectors.bidsList.card);
    if (existing.length > 0) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve) => {
      if (typeof MutationObserver === 'undefined' || !doc.body) {
        resolve([]);
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          observer.disconnect();
          resolve(selLib.queryAll(doc, selectors.bidsList.card));
        }
      }, limit);

      const observer = new MutationObserver(() => {
        const found = selLib.queryAll(doc, selectors.bidsList.card);
        if (found.length > 0 && !settled) {
          settled = true;
          clearTimeout(timer);
          observer.disconnect();
          resolve(found);
        }
      });

      observer.observe(doc.body, { childList: true, subtree: true });
    });
  }

  function resolveUrl(href, baseOrigin) {
    if (!href) return '';
    try {
      return new URL(href, baseOrigin || (typeof location !== 'undefined' ? location.href : 'https://bidplus.gem.gov.in/')).href;
    } catch (_err) {
      return href;
    }
  }

  function scrapeBidCards(doc, selectors, baseOrigin) {
    const selLib = getSelectorsLib();
    const sel = selectors || selLib.DEFAULT_SELECTORS;
    const cards = selLib.queryAll(doc, sel.bidsList.card);
    const results = [];
    const seen = new Set();

    for (const card of cards) {
      const bidEl = selLib.queryFirst(card, sel.bidsList.bidNumber);
      let bidNumber = (bidEl && (bidEl.getAttribute('data-bid-no') || bidEl.textContent)) || card.getAttribute('data-bid-no') || '';
      bidNumber = bidNumber.replace(/\s+/g, ' ').trim();
      if (!bidNumber) {
        const cardText = (card.textContent || '');
        const match = cardText.match(/GEM\/\d{4}\/[BR]\/\d+/i);
        if (match) bidNumber = match[0].toUpperCase();
      }
      if (!bidNumber || seen.has(bidNumber)) continue;
      seen.add(bidNumber);

      let bidType = selLib.extractText(card, sel.bidsList.bidType).toUpperCase();
      if (!bidType.includes('RA') && !bidType.includes('BID')) {
        bidType = bidNumber.includes('/R/') ? 'RA' : 'BID';
      } else {
        bidType = bidType.includes('RA') ? 'RA' : 'BID';
      }

      const itemsSummary = selLib.extractText(card, sel.bidsList.itemsSummary)
        || selLib.findTextValueByLabel(card, ['Items', 'Item(s)', 'Item Category']);
      const quantity = selLib.extractText(card, sel.bidsList.quantity)
        || selLib.findTextValueByLabel(card, ['Quantity', 'Total Quantity']);
      const buyerDepartment = selLib.extractText(card, sel.bidsList.buyerDepartment)
        || selLib.findTextValueByLabel(card, ['Department Name', 'Department', 'Ministry/State']);
      const startDate = selLib.extractText(card, sel.bidsList.startDate)
        || selLib.findTextValueByLabel(card, ['Start Date']);
      const endDate = selLib.extractText(card, sel.bidsList.endDate)
        || selLib.findTextValueByLabel(card, ['End Date']);

      const pdfEl = selLib.queryFirst(card, sel.bidsList.pdfLink) || (bidEl && bidEl.tagName === 'A' ? bidEl : null);
      const rawHref = pdfEl ? (pdfEl.getAttribute('href') || pdfEl.href || '') : '';
      const pdfUrl = resolveUrl(rawHref, baseOrigin);

      results.push({
        bid_number: bidNumber,
        bid_type: bidType,
        items_summary: itemsSummary,
        quantity,
        buyer_department: buyerDepartment,
        start_date: startDate,
        end_date: endDate,
        pdf_url: pdfUrl
      });
    }

    return results;
  }

  function escapeCsvCell(value) {
    const str = String(value == null ? '' : value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function buildIndexCsv(items) {
    const headers = [
      'bid_number',
      'bid_type',
      'items_summary',
      'quantity',
      'buyer_department',
      'start_date',
      'end_date',
      'pdf_url'
    ];
    const rows = [headers.join(',')];
    for (const item of items || []) {
      rows.push(headers.map((h) => escapeCsvCell(item[h] || '')).join(','));
    }
    return '\uFEFF' + rows.join('\r\n');
  }

  async function advanceAndScrapeNextPage(doc, selectors) {
    const selLib = getSelectorsLib();
    const block = detectPortalBlock(doc, selectors);
    if (block) return { ok: false, blockedReason: block };

    const activeEl = selLib.queryFirst(doc, selectors.bidsList.activePageIndicator);
    const prevPageText = activeEl ? activeEl.textContent.trim() : '';

    const nextBtn = selLib.queryFirst(doc, selectors.bidsList.nextPageButton);
    if (!nextBtn || nextBtn.disabled || nextBtn.getAttribute('aria-disabled') === 'true') {
      return { ok: true, items: [], hasMore: false };
    }

    const firstCardBefore = selLib.queryFirst(doc, selectors.bidsList.card);
    const beforeBidText = firstCardBefore ? firstCardBefore.textContent.trim() : '';

    nextBtn.click();

    await new Promise((resolve) => {
      const deadline = Date.now() + 8000;
      const poll = setInterval(() => {
        const curActive = selLib.queryFirst(doc, selectors.bidsList.activePageIndicator);
        const curFirst = selLib.queryFirst(doc, selectors.bidsList.card);
        const curPageText = curActive ? curActive.textContent.trim() : '';
        const curBidText = curFirst ? curFirst.textContent.trim() : '';
        if ((prevPageText && curPageText !== prevPageText) || (beforeBidText && curBidText && curBidText !== beforeBidText) || Date.now() >= deadline) {
          clearInterval(poll);
          resolve();
        }
      }, 300);
    });

    const afterBlock = detectPortalBlock(doc, selectors);
    if (afterBlock) return { ok: false, blockedReason: afterBlock };

    const items = scrapeBidCards(doc, selectors);
    return { ok: true, items, hasMore: items.length > 0 };
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      (async () => {
        const selLib = getSelectorsLib();
        const selectors = await selLib.getEffectiveSelectors();

        switch (message && message.action) {
          case 'CHECK_SESSION_HEALTH': {
            const blockedReason = detectPortalBlock(document, selectors);
            sendResponse({ ok: !blockedReason, blockedReason });
            return;
          }
          case 'SCAN_BIDS_PAGE': {
            const blockedReason = detectPortalBlock(document, selectors);
            if (blockedReason) {
              sendResponse({ ok: true, count: 0, blockedReason });
              return;
            }
            await waitForTenderCards(document, selectors, 1500);
            const items = scrapeBidCards(document, selectors);
            sendResponse({ ok: true, count: items.length, blockedReason: null });
            return;
          }
          case 'SCRAPE_BIDS_PAGE': {
            const blockedReason = detectPortalBlock(document, selectors);
            if (blockedReason) {
              sendResponse({ ok: false, blockedReason, items: [] });
              return;
            }
            await waitForTenderCards(document, selectors, 10000);
            const items = scrapeBidCards(document, selectors);
            sendResponse({ ok: true, items });
            return;
          }
          case 'EXPORT_LIST_CSV': {
            const items = scrapeBidCards(document, selectors);
            if (items.length === 0) {
              sendResponse({ ok: false, csv: '' });
              return;
            }
            sendResponse({ ok: true, csv: buildIndexCsv(items), count: items.length });
            return;
          }
          case 'ADVANCE_AND_SCRAPE_NEXT_PAGE': {
            const res = await advanceAndScrapeNextPage(document, selectors);
            sendResponse(res);
            return;
          }
          default:
            break;
        }
      })();
      if (message && ['CHECK_SESSION_HEALTH', 'SCAN_BIDS_PAGE', 'SCRAPE_BIDS_PAGE', 'EXPORT_LIST_CSV', 'ADVANCE_AND_SCRAPE_NEXT_PAGE'].includes(message.action)) {
        return true;
      }
      return false;
    });
  }

  const api = {
    detectPortalBlock,
    scrapeBidCards,
    buildIndexCsv,
    waitForTenderCards,
    advanceAndScrapeNextPage
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.GeMBidsCollector = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
