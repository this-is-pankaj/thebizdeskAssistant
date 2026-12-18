/**
 * Centralized GeM DOM Selectors & Resilient Query Helpers.
 *
 * Isolates every gem.gov.in selector behind multi-strategy fallbacks:
 *   1. Explicit data-* attributes
 *   2. Semantic CSS classes / IDs
 *   3. Label/text anchor fallbacks
 *
 * Users can override or patch selectors via Settings -> Import selectors.json
 * without rewriting extension code.
 */
(function initGeMSelectors(globalScope) {
  'use strict';

  const DEFAULT_SELECTORS = {
    version: '1.0.0',
    session: {
      loginIndicators: [
        'form[action*="login"]',
        '#loginForm',
        '#login_form',
        '.login-box',
        'input[name="password"]',
        'input[type="password"]'
      ],
      sessionExpiredTextAnchors: [
        'session expired',
        'session has expired',
        'please login again',
        'sign in to continue',
        'unauthorized access'
      ],
      rateLimitTextAnchors: [
        'too many requests',
        'rate limit',
        'temporarily blocked',
        'please try again later',
        'access denied'
      ]
    },
    bidsList: {
      container: [
        '[data-gem-role="bids-list"]',
        '#bidCard',
        '#pagi_content',
        '.bid-list-container',
        '.card-wrapper',
        'table.bid-table'
      ],
      card: [
        '[data-gem-role="bid-card"]',
        '.card[data-bid-no]',
        '.bid-card',
        '.card.block',
        '#pagi_content .card',
        'table.bid-table tbody tr'
      ],
      bidNumber: [
        '[data-gem-field="bid_number"]',
        '[data-bid-no]',
        '.bid_no a',
        '.bid-number a',
        '.block_header a',
        'a[href*="showbidDocument"]',
        'a[href*="biddocument"]',
        'a[href*="bid_detail"]'
      ],
      bidType: [
        '[data-gem-field="bid_type"]',
        '.bid-type-badge',
        '.bid_type',
        '.badge'
      ],
      itemsSummary: [
        '[data-gem-field="items_summary"]',
        '.bid-items',
        '.item_name',
        '.card-body strong + span',
        'td[data-label="Items"]'
      ],
      quantity: [
        '[data-gem-field="quantity"]',
        '.bid-quantity',
        '.total-qty',
        'td[data-label="Quantity"]'
      ],
      buyerDepartment: [
        '[data-gem-field="buyer_department"]',
        '.buyer-dept',
        '.department-name',
        '.ministry-dept',
        'td[data-label="Department"]'
      ],
      startDate: [
        '[data-gem-field="start_date"]',
        '.start_date',
        '.bid-start-date',
        'td[data-label="Start Date"]'
      ],
      endDate: [
        '[data-gem-field="end_date"]',
        '.end_date',
        '.bid-end-date',
        'td[data-label="End Date"]'
      ],
      pdfLink: [
        '[data-gem-field="pdf_url"]',
        'a[href*="showbidDocument"]',
        'a[href*="biddocument"]',
        'a[href$=".pdf"]',
        'a[title*="Download"]',
        'a.download-bid-pdf'
      ],
      nextPageButton: [
        '[data-gem-role="next-page"]',
        '.pagination li.next:not(.disabled) a',
        '.pagination a[rel="next"]',
        'a.page-link[aria-label="Next"]',
        'button.next-page:not([disabled])'
      ],
      activePageIndicator: [
        '[data-gem-role="active-page"]',
        '.pagination li.active a',
        '.pagination li.active span',
        '.pagination .page-item.active .page-link'
      ]
    },
    auction: {
      container: [
        '[data-gem-role="ra-container"]',
        '#ra-live-container',
        '.ra-auction-panel',
        '.reverse-auction-wrapper',
        '#auction-details',
        '#lotBidDetailsRow',
        'body'
      ],
      raNumber: [
        '[data-gem-field="ra_number"]',
        '#ra_number',
        '.ra-number',
        '.bid_no'
      ],
      currentL1Price: [
        '[data-gem-field="current_l1"]',
        '#lotBidDetailsRow tr:first-child td:nth-child(4)',
        '#current_l1_price',
        '#l1_price',
        '.current-l1-price',
        '.l1-amount'
      ],
      userStatus: [
        '[data-gem-field="seller_status"]',
        '#lotBidDetailsRow tr:first-child td:nth-child(3)',
        '#seller_ra_status',
        '.seller-status-badge',
        '.ra-rank-status'
      ],
      timeRemaining: [
        '[data-gem-field="time_remaining"]',
        '#ra_timer',
        '#time_remaining',
        '.ra-countdown',
        '.countdown-timer'
      ],
      minDecrementRule: [
        '[data-gem-field="min_decrement"]',
        '#minIncAmt',
        '#min_decrement_rule',
        '.min-decrement-info',
        '.decrement-rule'
      ],
      autoExtnUsed: ['#autoExtnUsed'],
      saleMarker: ['#lotBidDetailsRow', '#bidRate'],
      lotNumber: ['[id^="lot"][id$="lotNoValue"]'],
      maxAutoExtn: ['#maxAutoExtn'],
      autoExtnDuration: ['#durationOfEachAutoExtn'],
      bidInput: [
        '[data-gem-field="counter_bid_input"]',
        '#bidRate',
        'input#counter_bid_amount',
        'input[name="bid_amount"]',
        'input[name="price"]',
        '.ra-bid-input'
      ],
      submitButton: [
        '[data-gem-field="submit_bid_btn"]',
        '#submitBidButton',
        'button#submit_ra_bid',
        'button[name="submit_bid"]',
        '.ra-submit-btn',
        'input[type="submit"][value*="Submit"]'
      ],
      otpOrDscIndicator: [
        '[data-gem-role="otp-dsc-modal"]',
        '#otp_verification_modal',
        '#dsc_sign_modal',
        '.otp-modal',
        '.dsc-signing-panel'
      ]
    },
    catalogue: {
      formContainer: [
        '[data-gem-role="catalogue-form"]',
        '#catalogue_form',
        'form[action*="catalogue"]',
        '.catalogue-entry-form'
      ],
      itemTitle: [
        '[data-gem-field="item_title"]',
        'input[name="item_title"]',
        'input[name="product_name"]',
        '#product_title'
      ],
      category: [
        '[data-gem-field="item_category"]',
        'input[name="category"]',
        '#item_category'
      ],
      description: [
        '[data-gem-field="item_description"]',
        'textarea[name="description"]',
        'textarea[name="item_description"]',
        '#product_description'
      ],
      brand: [
        '[data-gem-field="brand"]',
        'input[name="brand"]',
        '#brand_name'
      ],
      model: [
        '[data-gem-field="model"]',
        'input[name="model"]',
        '#model_number'
      ],
      technicalSpecsText: [
        '[data-gem-field="technical_specs"]',
        'textarea[name="technical_specs"]',
        '#technical_specifications'
      ]
    }
  };

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function deepMergeSelectors(base, override) {
    if (!isPlainObject(override)) {
      return structuredCloneCompat(base);
    }
    const merged = structuredCloneCompat(base);
    for (const key of Object.keys(override)) {
      const overrideVal = override[key];
      if (Array.isArray(overrideVal)) {
        const cleaned = overrideVal.filter((item) => typeof item === 'string' && item.trim().length > 0);
        if (cleaned.length > 0) {
          merged[key] = cleaned;
        }
      } else if (isPlainObject(overrideVal) && isPlainObject(merged[key])) {
        merged[key] = deepMergeSelectors(merged[key], overrideVal);
      } else if (typeof overrideVal === 'string') {
        merged[key] = overrideVal;
      }
    }
    return merged;
  }

  function structuredCloneCompat(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function validateSelectorsSchema(candidate) {
    if (!isPlainObject(candidate)) {
      return { valid: false, error: 'Root value must be a JSON object.' };
    }
    const allowedTopKeys = new Set(['version', 'session', 'bidsList', 'auction', 'catalogue']);
    const keys = Object.keys(candidate);
    if (keys.length === 0) {
      return { valid: false, error: 'Selector JSON object cannot be empty.' };
    }
    for (const topKey of keys) {
      if (!allowedTopKeys.has(topKey)) {
        return { valid: false, error: `Unknown section "${topKey}". Allowed: version, session, bidsList, auction, catalogue.` };
      }
      if (topKey === 'version') {
        if (typeof candidate.version !== 'string') {
          return { valid: false, error: '"version" must be a string.' };
        }
        continue;
      }
      const section = candidate[topKey];
      if (!isPlainObject(section)) {
        return { valid: false, error: `Section "${topKey}" must be an object.` };
      }
      for (const fieldKey of Object.keys(section)) {
        const list = section[fieldKey];
        if (!Array.isArray(list) || list.some((s) => typeof s !== 'string' || !s.trim())) {
          return { valid: false, error: `Field "${topKey}.${fieldKey}" must be a non-empty array of selector strings.` };
        }
      }
    }
    return { valid: true };
  }

  function queryFirst(root, selectorList) {
    if (!root || !Array.isArray(selectorList)) return null;
    for (const selector of selectorList) {
      if (typeof selector !== 'string' || !selector.trim()) continue;
      try {
        const el = root.querySelector(selector);
        if (el) return el;
      } catch (_err) {
        // Ignore invalid CSS selector in user overrides so fallbacks continue.
      }
    }
    return null;
  }

  function queryAll(root, selectorList) {
    if (!root || !Array.isArray(selectorList)) return [];
    for (const selector of selectorList) {
      if (typeof selector !== 'string' || !selector.trim()) continue;
      try {
        const list = Array.from(root.querySelectorAll(selector));
        if (list.length > 0) return list;
      } catch (_err) {
        // Ignore invalid CSS selector in user overrides.
      }
    }
    return [];
  }

  function extractText(root, selectorList) {
    const el = queryFirst(root, selectorList);
    if (!el) return '';
    const raw = (typeof el.value === 'string' && el.value.trim()) ? el.value : (el.textContent || '');
    return raw.replace(/\s+/g, ' ').trim();
  }

  function findByLabelText(root, labelPatterns, controlSelector) {
    if (!root || !Array.isArray(labelPatterns)) return null;
    const controls = controlSelector || 'input, select, textarea';
    const labels = Array.from(root.querySelectorAll('label, th, dt, .field-label, strong'));
    for (const label of labels) {
      const text = (label.textContent || '').trim().toLowerCase();
      if (!text) continue;
      const matches = labelPatterns.some((pat) => {
        if (pat instanceof RegExp) return pat.test(text);
        return text.includes(String(pat).toLowerCase());
      });
      if (!matches) continue;

      if (label.htmlFor && typeof root.getElementById === 'function') {
        const target = root.getElementById(label.htmlFor);
        if (target) return target;
      }
      const nested = label.querySelector(controls);
      if (nested) return nested;
      if (label.nextElementSibling) {
        if (label.nextElementSibling.matches && label.nextElementSibling.matches(controls)) {
          return label.nextElementSibling;
        }
        const siblingChild = label.nextElementSibling.querySelector(controls);
        if (siblingChild) return siblingChild;
      }
      if (label.parentElement) {
        const parentControl = label.parentElement.querySelector(controls);
        if (parentControl) return parentControl;
      }
    }
    return null;
  }

  function findTextValueByLabel(root, labelPatterns) {
    if (!root || !Array.isArray(labelPatterns)) return '';
    const nodes = Array.from(root.querySelectorAll('div, p, span, li, td, th, dt, strong, label'));
    for (const node of nodes) {
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 220) continue;
      for (const pat of labelPatterns) {
        const re = pat instanceof RegExp ? pat : new RegExp(`${escapeRegExp(String(pat))}\\s*[:\\-]?\\s*(.+)$`, 'i');
        const match = text.match(re);
        if (match && match[1]) {
          return match[1].trim();
        }
      }
      const lower = text.toLowerCase();
      const labelHit = labelPatterns.some((pat) => !(pat instanceof RegExp) && lower.replace(/[:\s]+$/, '') === String(pat).toLowerCase());
      if (labelHit && node.nextElementSibling) {
        const siblingText = (node.nextElementSibling.textContent || '').replace(/\s+/g, ' ').trim();
        if (siblingText) return siblingText;
      }
    }
    return '';
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeHost(host) {
    return String(host || '').trim().toLowerCase().replace(/^www\./, '');
  }

  // Frames report the top page's host so a profile applies to embedded auction frames too.
  function getCurrentProfileHost() {
    if (typeof location === 'undefined') return '';
    try {
      const origins = location.ancestorOrigins;
      if (origins && origins.length > 0) {
        return normalizeHost(new URL(origins[origins.length - 1]).hostname);
      }
    } catch (_err) {
      // Fall through to the frame's own host.
    }
    return normalizeHost(location.hostname);
  }

  async function getEffectiveSelectors(host) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return structuredCloneCompat(DEFAULT_SELECTORS);
    }
    let effective = structuredCloneCompat(DEFAULT_SELECTORS);
    try {
      const data = await chrome.storage.local.get(['customSelectors', 'selectorProfiles']);
      if (data && data.customSelectors && validateSelectorsSchema(data.customSelectors).valid) {
        effective = deepMergeSelectors(effective, data.customSelectors);
      }
      const profile = data && data.selectorProfiles && data.selectorProfiles[normalizeHost(host || getCurrentProfileHost())];
      if (profile && validateSelectorsSchema(profile).valid) {
        effective = deepMergeSelectors(effective, profile);
      }
    } catch (_err) {
      // Fallback safely to what was merged so far.
    }
    return effective;
  }

  async function saveProfileSelector(host, sectionKey, fieldKey, selectors) {
    const key = normalizeHost(host);
    const cleaned = (selectors || []).filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim());
    if (!key || !DEFAULT_SELECTORS[sectionKey] || !isPlainObject(DEFAULT_SELECTORS[sectionKey]) || !(fieldKey in DEFAULT_SELECTORS[sectionKey])) {
      throw new Error('Unknown selector field.');
    }
    const data = await chrome.storage.local.get(['selectorProfiles']);
    const profiles = isPlainObject(data.selectorProfiles) ? data.selectorProfiles : {};
    const profile = isPlainObject(profiles[key]) ? profiles[key] : {};
    const section = isPlainObject(profile[sectionKey]) ? profile[sectionKey] : {};
    if (cleaned.length > 0) {
      section[fieldKey] = cleaned;
    } else {
      delete section[fieldKey];
    }
    if (Object.keys(section).length > 0) {
      profile[sectionKey] = section;
    } else {
      delete profile[sectionKey];
    }
    if (Object.keys(profile).filter((k) => k !== 'version').length > 0) {
      profile.version = profile.version || '1.0.0';
      profiles[key] = profile;
    } else {
      delete profiles[key];
    }
    await chrome.storage.local.set({ selectorProfiles: profiles });
  }

  // Builds a short, stable CSS selector for an element (id > name > data-* > class > nth-child path).
  function buildCssSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const doc = el.ownerDocument;
    const esc = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : String(v).replace(/([^\w-])/g, '\\$1'));
    const isUnique = (sel) => {
      try { return doc.querySelectorAll(sel).length === 1; } catch (_err) { return false; }
    };
    const tag = el.tagName.toLowerCase();

    if (el.id && isUnique(`#${esc(el.id)}`)) return `#${esc(el.id)}`;
    const name = el.getAttribute('name');
    if (name && isUnique(`${tag}[name="${name.replace(/"/g, '\\"')}"]`)) return `${tag}[name="${name.replace(/"/g, '\\"')}"]`;
    for (const attr of Array.from(el.attributes)) {
      if (/^data-/.test(attr.name) && attr.value && attr.value.length < 60) {
        const sel = `${tag}[${attr.name}="${attr.value.replace(/"/g, '\\"')}"]`;
        if (isUnique(sel)) return sel;
      }
    }
    const classes = Array.from(el.classList || []).filter((c) => /^[A-Za-z_-][\w-]*$/.test(c));
    if (classes.length > 0) {
      const sel = `${tag}.${classes.map(esc).join('.')}`;
      if (isUnique(sel)) return sel;
    }

    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== doc.documentElement) {
      if (node.id && isUnique(`#${esc(node.id)}`)) {
        parts.unshift(`#${esc(node.id)}`);
        break;
      }
      const nodeTag = node.tagName.toLowerCase();
      const siblings = node.parentElement ? Array.from(node.parentElement.children).filter((c) => c.tagName === node.tagName) : [];
      parts.unshift(siblings.length > 1 ? `${nodeTag}:nth-of-type(${siblings.indexOf(node) + 1})` : nodeTag);
      const candidate = parts.join(' > ');
      if (isUnique(candidate)) return candidate;
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  const api = {
    DEFAULT_SELECTORS,
    deepMergeSelectors,
    validateSelectorsSchema,
    queryFirst,
    queryAll,
    extractText,
    findByLabelText,
    findTextValueByLabel,
    getEffectiveSelectors,
    getCurrentProfileHost,
    normalizeHost,
    saveProfileSelector,
    buildCssSelector
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.GeMSelectors = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
