/**
 * Phase 2 Scaffold: Assisted Catalogue Form Population (content_catalogue.js)
 *
 * Pre-fills non-sensitive text fields on GeM catalogue onboarding forms
 * from parsed CSV / sku_draft.json items. Never submits forms automatically.
 */
(function initContentCatalogue(globalScope) {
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

  function setInputSafely(el, value) {
    if (!el || value == null || value === '') return false;
    el.value = String(value);
    const EventCtor = typeof Event !== 'undefined' ? Event : null;
    if (EventCtor) {
      el.dispatchEvent(new EventCtor('input', { bubbles: true }));
      el.dispatchEvent(new EventCtor('change', { bubbles: true }));
    }
    return true;
  }

  function prefillCatalogueForm(doc, selectors, item) {
    const selLib = getSelectorsLib();
    const sel = selectors || selLib.DEFAULT_SELECTORS;
    const container = selLib.queryFirst(doc, sel.catalogue.formContainer) || doc;
    let filledCount = 0;

    const titleVal = item.item_description || item.title || '';
    const categoryVal = item.item_category || item.category || '';
    const descVal = item.item_description || item.description || '';
    const brandVal = item.brand || (item.attributes && item.attributes.brand) || '';
    const modelVal = item.model || (item.attributes && item.attributes.model) || '';
    const specsVal = item.technical_specs || item.specs_summary
      || (item.attributes ? Object.entries(item.attributes).map(([k, v]) => `${k}: ${v}`).join(' | ') : '');

    const mappings = [
      [sel.catalogue.itemTitle, ['Item Title', 'Product Name'], titleVal],
      [sel.catalogue.category, ['Category', 'Item Category'], categoryVal],
      [sel.catalogue.description, ['Description', 'Product Description'], descVal],
      [sel.catalogue.brand, ['Brand'], brandVal],
      [sel.catalogue.model, ['Model'], modelVal],
      [sel.catalogue.technicalSpecsText, ['Technical Specifications', 'Specifications'], specsVal]
    ];

    for (const [selectorList, labelFallbacks, value] of mappings) {
      if (!value) continue;
      const target = selLib.queryFirst(container, selectorList)
        || selLib.findByLabelText(container, labelFallbacks, 'input, textarea');
      if (setInputSafely(target, value)) {
        filledCount += 1;
      }
    }

    return { ok: filledCount > 0, filledCount };
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.action === 'PREFILL_CATALOGUE_FORM') {
        (async () => {
          const selLib = getSelectorsLib();
          const selectors = await selLib.getEffectiveSelectors();
          const res = prefillCatalogueForm(document, selectors, message.item || {});
          sendResponse(res);
        })();
        return true;
      }
      return false;
    });
  }

  const api = { prefillCatalogueForm };

  if (typeof globalScope !== 'undefined') {
    globalScope.GeMCatalogueHelper = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
