/**
 * Point-and-click selector picker.
 * The popup closes when the page is clicked, so the picked selector is saved straight into
 * chrome.storage (selectorProfiles[host]) and the popup simply reads it back on reopen.
 * Picking never triggers the clicked element's own action.
 */
(function initSelectorPicker() {
  'use strict';

  const selLib = typeof window !== 'undefined' ? window.GeMSelectors : null;
  if (!selLib || typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;

  let active = null;
  let highlight = null;
  let banner = null;

  function stopPicking() {
    if (!active) return;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('mousedown', swallow, true);
    document.removeEventListener('mouseup', swallow, true);
    document.removeEventListener('keydown', onKey, true);
    if (highlight) highlight.remove();
    if (banner) banner.remove();
    highlight = null;
    banner = null;
    active = null;
  }

  function swallow(ev) {
    ev.preventDefault();
    ev.stopPropagation();
  }

  function isOwnUi(el) {
    return el === highlight || el === banner || (banner && banner.contains(el));
  }

  function onMove(ev) {
    const el = ev.target;
    if (!el || isOwnUi(el) || !highlight) return;
    const rect = el.getBoundingClientRect();
    Object.assign(highlight.style, {
      display: 'block',
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`
    });
  }

  async function onClick(ev) {
    swallow(ev);
    const el = ev.target;
    if (!el || isOwnUi(el) || !active) return;
    const { sectionKey, fieldKey, host } = active;
    const selector = selLib.buildCssSelector(el);
    stopPicking();
    if (!selector) return;
    try {
      await selLib.saveProfileSelector(host, sectionKey, fieldKey, [selector]);
    } catch (_err) {
      // Ignore: the popup Test button will show the field is still unmapped.
    }
  }

  function onKey(ev) {
    if (ev.key === 'Escape') {
      swallow(ev);
      stopPicking();
    }
  }

  function startPicking(sectionKey, fieldKey, host) {
    stopPicking();
    active = { sectionKey, fieldKey, host };

    highlight = document.createElement('div');
    highlight.setAttribute('data-bizdesk-picker', 'highlight');
    highlight.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;display:none;' +
      'border:2px solid #2563eb;background:rgba(37,99,235,.15);box-sizing:border-box;';

    banner = document.createElement('div');
    banner.setAttribute('data-bizdesk-picker', 'banner');
    banner.textContent = `Click the element for "${sectionKey}.${fieldKey}" (Esc to cancel)`;
    banner.style.cssText = 'position:fixed;z-index:2147483647;top:8px;left:50%;transform:translateX(-50%);' +
      'background:#1e3a8a;color:#fff;padding:6px 12px;border-radius:6px;font:13px sans-serif;pointer-events:none;';

    document.documentElement.appendChild(highlight);
    document.documentElement.appendChild(banner);
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('mousedown', swallow, true);
    document.addEventListener('mouseup', swallow, true);
    document.addEventListener('keydown', onKey, true);
  }

  // Once any frame saves a pick, every other frame's picker stands down.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.selectorProfiles) stopPicking();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message) return false;
    if (message.action === 'START_SELECTOR_PICK') {
      startPicking(message.sectionKey, message.fieldKey, message.host || selLib.getCurrentProfileHost());
    } else if (message.action === 'CANCEL_SELECTOR_PICK') {
      stopPicking();
    }
    return false;
  });
})();
