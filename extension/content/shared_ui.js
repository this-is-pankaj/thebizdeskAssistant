/**
 * Shared On-Page HUD & Audio Alert Utilities (shared_ui.js)
 *
 * Injects:
 *   1. Draggable, minimizable bottom-right status pill on gem.gov.in with one-click STOP
 *   2. Prominent top notification banner for staged auction counter-bids / floor stops
 *   3. Local Web Audio API chime generator (zero external audio files)
 */
(function initSharedUI(globalScope) {
  'use strict';

  const HOST_ID = 'gem-copilot-hud-host';

  function formatINR(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '--';
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2
    }).format(num);
  }

  function playChime(kind) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      const ctx = new AudioCtx();
      const pattern = kind === 'danger' ? [440, 349.23, 293.66] : [587.33, 880.0, 1046.5];
      pattern.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = kind === 'danger' ? 'triangle' : 'sine';
        osc.frequency.value = freq;
        const start = ctx.currentTime + idx * 0.13;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.26);
      });
      return true;
    } catch (_err) {
      return false;
    }
  }

  function ensureHudRoot() {
    if (typeof document === 'undefined' || !document.body) return null;
    let host = document.getElementById(HOST_ID);
    if (host && host.shadowRoot) return host.shadowRoot;

    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.position = 'fixed';
    host.style.zIndex = '2147483647';
    host.style.pointerEvents = 'none';
    host.style.inset = '0';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .banner {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        display: none;
        align-items: center;
        gap: 12px;
        padding: 12px 18px;
        border-radius: 10px;
        background: #FFFBEB;
        border: 2px solid #D97706;
        color: #78350F;
        box-shadow: 0 10px 25px rgba(15, 23, 42, 0.2);
        font-size: 14px;
        font-weight: 700;
        max-width: 90vw;
      }
      .banner.visible { display: flex; }
      .banner.danger { background: #FEF2F2; border-color: #DC2626; color: #7F1D1D; }
      .banner-close {
        appearance: none;
        border: 1px solid rgba(15,23,42,0.2);
        background: #FFFFFF;
        color: #0F172A;
        border-radius: 6px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .pill {
        position: fixed;
        right: 18px;
        bottom: 18px;
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        border-radius: 999px;
        background: #0F172A;
        color: #F8FAFC;
        border: 1px solid #334155;
        box-shadow: 0 8px 20px rgba(15, 23, 42, 0.28);
        font-size: 12px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        user-select: none;
        cursor: grab;
      }
      .pill.minimized .pill-label,
      .pill.minimized .pill-stop {
        display: none;
      }
      .dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: #94A3B8;
        flex-shrink: 0;
      }
      .dot.collecting { background: #3B82F6; }
      .dot.armed { background: #10B981; }
      .dot.warning { background: #F59E0B; }
      .pill-btn {
        appearance: none;
        border: none;
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .pill-stop {
        background: #DC2626;
        color: #FFFFFF;
      }
      .pill-min {
        background: #334155;
        color: #E2E8F0;
      }
    `;

    const banner = document.createElement('div');
    banner.className = 'banner';
    banner.id = 'copilotBanner';
    banner.innerHTML = `
      <span id="copilotBannerText"></span>
      <button type="button" class="banner-close" id="copilotBannerDismiss">Dismiss</button>
    `;

    const pill = document.createElement('div');
    pill.className = 'pill';
    pill.id = 'copilotPill';
    pill.innerHTML = `
      <span class="dot" id="copilotDot"></span>
      <span class="pill-label" id="copilotLabel">thebizdeskAssistant: Idle</span>
      <button type="button" class="pill-btn pill-stop" id="copilotStopBtn" title="Emergency Stop">STOP</button>
      <button type="button" class="pill-btn pill-min" id="copilotMinBtn" title="Minimize/Expand">_</button>
    `;

    shadow.appendChild(style);
    shadow.appendChild(banner);
    shadow.appendChild(pill);
    document.body.appendChild(host);

    shadow.getElementById('copilotBannerDismiss').addEventListener('click', () => {
      banner.classList.remove('visible');
    });

    shadow.getElementById('copilotMinBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      pill.classList.toggle('minimized');
    });

    shadow.getElementById('copilotStopBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ action: 'EMERGENCY_STOP_ALL' }).catch(() => {});
      }
      updateHud({ mode: 'IDLE' });
      showBanner('thebizdeskAssistant stopped and Auction Guard disarmed.', 'danger');
    });

    makeDraggable(pill);
    return shadow;
  }

  function makeDraggable(el) {
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;
    el.addEventListener('mousedown', (ev) => {
      if (ev.target && ev.target.tagName === 'BUTTON') return;
      dragging = true;
      const rect = el.getBoundingClientRect();
      offsetX = ev.clientX - rect.left;
      offsetY = ev.clientY - rect.top;
      el.style.cursor = 'grabbing';
    });
    window.addEventListener('mousemove', (ev) => {
      if (!dragging) return;
      el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, ev.clientX - offsetX))}px`;
      el.style.top = `${Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, ev.clientY - offsetY))}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
    });
    window.addEventListener('mouseup', () => {
      if (dragging) {
        dragging = false;
        el.style.cursor = 'grab';
      }
    });
  }

  function updateHud(state) {
    const shadow = ensureHudRoot();
    if (!shadow) return;
    const dot = shadow.getElementById('copilotDot');
    const label = shadow.getElementById('copilotLabel');
    if (!dot || !label) return;

    dot.className = 'dot';
    if (!state || state.mode === 'IDLE') {
      label.textContent = 'thebizdeskAssistant: Idle';
    } else if (state.mode === 'COLLECTING') {
      dot.classList.add('collecting');
      label.textContent = `Collecting: ${state.completedCount || 0}/${state.totalCount || 0}`;
    } else if (state.mode === 'PAUSED') {
      dot.classList.add('warning');
      label.textContent = 'Collection Paused';
    } else if (state.mode === 'RA_ARMED') {
      dot.classList.add('armed');
      label.textContent = `RA Armed: Floor ${formatINR(state.floorPrice)}`;
    }
  }

  function showBanner(text, variant) {
    const shadow = ensureHudRoot();
    if (!shadow) return;
    const banner = shadow.getElementById('copilotBanner');
    const textEl = shadow.getElementById('copilotBannerText');
    if (!banner || !textEl) return;

    banner.className = 'banner visible';
    if (variant === 'danger') {
      banner.classList.add('danger');
    }
    textEl.textContent = text;
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.action === 'HUD_UPDATE') {
        updateHud(msg.hudState);
      }
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', ensureHudRoot);
    } else {
      ensureHudRoot();
    }
  }

  const api = {
    updateHud,
    showBanner,
    playChime,
    formatINR
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.GeMSharedUI = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
