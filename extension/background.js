/**
 * thebizdeskAssistant — MV3 Service Worker (background.js)
 *
 * Manages:
 *  - Persistent paced PDF download queue with randomized delays
 *  - Deduplication registry of downloaded Bid Numbers
 *  - Pagination handoff with content_bids.js
 *  - Desktop notifications & auction tab keep-alive alarms
 */
'use strict';

const DEFAULT_SETTINGS = {
  subfolder: 'gem_tenders',
  minDelaySec: 3.5,
  maxDelaySec: 7.0,
  desktopNotifications: true
};

const QUEUE_ALARM_NAME = 'gem_download_next_step';
const AUCTION_ALARM_NAME = 'gem_auction_keepalive';

let stepTimerId = null;

function sanitizeBidFilename(bidNumber) {
  const cleaned = String(bidNumber || 'gem_tender')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'gem_tender').slice(0, 120);
}

function sanitizeSubfolder(subfolder) {
  const cleaned = String(subfolder || 'gem_tenders')
    .replace(/[^a-zA-Z0-9_\-/]/g, '')
    .replace(/^\/+|\/+$/g, '');
  return cleaned || 'gem_tenders';
}

function computeRandomDelayMs(minDelaySec, maxDelaySec) {
  const minMs = Math.max(3500, Math.round((Number(minDelaySec) || 3.5) * 1000));
  const maxMs = Math.max(minMs, Math.round((Number(maxDelaySec) || 7.0) * 1000));
  return Math.floor(minMs + Math.random() * (maxMs - minMs + 1));
}

async function getSettings() {
  const data = await chrome.storage.local.get(['settings']);
  return Object.assign({}, DEFAULT_SETTINGS, (data && data.settings) || {});
}

async function getQueueState() {
  const data = await chrome.storage.local.get(['downloadQueueState']);
  return (data && data.downloadQueueState) || {
    status: 'IDLE',
    tabId: null,
    queue: [],
    totalCount: 0,
    completedCount: 0,
    currentPage: 1,
    nextDelayMs: 0,
    pauseReason: '',
    lastSummary: 'Idle — Ready to scan current page',
    options: { skipDownloaded: true, autoPaginate: false, maxPages: 3 }
  };
}

async function setQueueState(state) {
  await chrome.storage.local.set({ downloadQueueState: state });
  if (state.tabId) {
    chrome.tabs.sendMessage(state.tabId, {
      action: 'HUD_UPDATE',
      hudState: {
        mode: state.status === 'RUNNING' ? 'COLLECTING' : (state.status === 'PAUSED' ? 'PAUSED' : 'IDLE'),
        completedCount: state.completedCount,
        totalCount: state.totalCount,
        pauseReason: state.pauseReason
      }
    }).catch(() => {});
  }
}

async function notifyUser(title, message) {
  const settings = await getSettings();
  if (settings.desktopNotifications === false) return;
  try {
    await chrome.notifications.create(`gem_${Date.now()}`, {
      type: 'basic',
      iconUrl: 'assets/icon128.png',
      title: String(title || 'thebizdeskAssistant'),
      message: String(message || '')
    });
  } catch (_err) {
    // Ignore notification permission errors on restricted systems.
  }
}

function clearQueueTimers() {
  if (stepTimerId) {
    clearTimeout(stepTimerId);
    stepTimerId = null;
  }
  chrome.alarms.clear(QUEUE_ALARM_NAME).catch(() => {});
}

function scheduleNextStep(delayMs) {
  clearQueueTimers();
  stepTimerId = setTimeout(() => {
    stepTimerId = null;
    processNextQueueItem().catch(() => {});
  }, delayMs);

  // Backup alarm if SW goes idle (Chrome clamps alarms >= ~30s in unpacked extensions,
  // while setTimeout handles the exact 3.5s-10s pacing).
  chrome.alarms.create(QUEUE_ALARM_NAME, { delayInMinutes: 0.5 });
}

async function enqueueItems(items, options, existingState) {
  const data = await chrome.storage.local.get(['downloadedBids']);
  const downloadedBids = (data && data.downloadedBids) || {};
  const seenInQueue = new Set((existingState.queue || []).map((q) => q.bid_number));
  const filtered = [];

  for (const item of items || []) {
    if (!item || !item.pdf_url || !item.bid_number) continue;
    if (options.skipDownloaded && downloadedBids[item.bid_number]) continue;
    if (seenInQueue.has(item.bid_number)) continue;
    seenInQueue.add(item.bid_number);
    filtered.push(item);
  }
  return filtered;
}

async function processNextQueueItem() {
  const state = await getQueueState();
  if (state.status !== 'RUNNING') return;

  if (!state.queue || state.queue.length === 0) {
    // Check if auto-pagination is enabled and allowed.
    if (state.options.autoPaginate && state.currentPage < state.options.maxPages && state.tabId) {
      try {
        const pageRes = await chrome.tabs.sendMessage(state.tabId, { action: 'ADVANCE_AND_SCRAPE_NEXT_PAGE' });
        if (pageRes && pageRes.blockedReason) {
          state.status = 'PAUSED';
          state.pauseReason = pageRes.blockedReason;
          await setQueueState(state);
          await notifyUser('GeM Collection Paused', pageRes.blockedReason);
          return;
        }
        if (pageRes && pageRes.ok && Array.isArray(pageRes.items) && pageRes.items.length > 0) {
          const added = await enqueueItems(pageRes.items, state.options, state);
          state.currentPage += 1;
          if (added.length > 0) {
            state.queue.push(...added);
            state.totalCount += added.length;
            await setQueueState(state);
            const settings = await getSettings();
            const delayMs = computeRandomDelayMs(settings.minDelaySec, settings.maxDelaySec);
            state.nextDelayMs = delayMs;
            await setQueueState(state);
            scheduleNextStep(delayMs);
            return;
          }
        }
      } catch (_err) {
        // Tab closed or navigated away; finish cleanly.
      }
    }

    const doneCount = state.completedCount;
    state.status = 'IDLE';
    state.nextDelayMs = 0;
    state.pauseReason = '';
    state.lastSummary = `Completed ${doneCount} PDF download${doneCount === 1 ? '' : 's'}.`;
    await setQueueState(state);
    if (doneCount > 0) {
      await notifyUser('GeM Collection Complete', state.lastSummary);
    }
    return;
  }

  // Before triggering the next download, check active tab hasn't timed out.
  if (state.tabId) {
    try {
      const checkRes = await chrome.tabs.sendMessage(state.tabId, { action: 'CHECK_SESSION_HEALTH' });
      if (checkRes && checkRes.blockedReason) {
        state.status = 'PAUSED';
        state.pauseReason = checkRes.blockedReason;
        await setQueueState(state);
        await notifyUser('GeM Session Alert', checkRes.blockedReason);
        return;
      }
    } catch (_err) {
      // Tab may be unavailable; continue only if url is valid, or pause safely.
    }
  }

  const nextItem = state.queue.shift();
  const settings = await getSettings();
  const subfolder = sanitizeSubfolder(settings.subfolder);
  const safeName = sanitizeBidFilename(nextItem.bid_number);
  const filename = `${subfolder}/${safeName}.pdf`;

  try {
    await chrome.downloads.download({
      url: nextItem.pdf_url,
      filename,
      conflictAction: 'uniquify',
      saveAs: false
    });

    const regData = await chrome.storage.local.get(['downloadedBids']);
    const downloadedBids = (regData && regData.downloadedBids) || {};
    downloadedBids[nextItem.bid_number] = {
      downloadedAt: Date.now(),
      filename
    };
    await chrome.storage.local.set({ downloadedBids });
    state.completedCount += 1;
  } catch (err) {
    state.pauseReason = `Download error for ${nextItem.bid_number}: ${err.message || 'Unknown error'}`;
  }

  if (state.queue.length > 0 || (state.options.autoPaginate && state.currentPage < state.options.maxPages)) {
    const delayMs = computeRandomDelayMs(settings.minDelaySec, settings.maxDelaySec);
    state.nextDelayMs = delayMs;
    await setQueueState(state);
    scheduleNextStep(delayMs);
  } else {
    await setQueueState(state);
    await processNextQueueItem();
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === QUEUE_ALARM_NAME) {
    const state = await getQueueState();
    if (state.status === 'RUNNING' && !stepTimerId) {
      await processNextQueueItem();
    }
  } else if (alarm.name === AUCTION_ALARM_NAME) {
    const data = await chrome.storage.local.get(['auctionArmedState']);
    const armed = data && data.auctionArmedState;
    if (armed && armed.isArmed && armed.tabId) {
      chrome.tabs.sendMessage(armed.tabId, { action: 'AUCTION_KEEPALIVE_PING' }).catch(() => {});
    } else {
      chrome.alarms.clear(AUCTION_ALARM_NAME).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (!message || !message.action) {
      sendResponse({ ok: false });
      return;
    }

    switch (message.action) {
      case 'START_DOWNLOAD_QUEUE': {
        clearQueueTimers();
        const options = Object.assign(
          { skipDownloaded: true, autoPaginate: false, maxPages: 3 },
          message.options || {}
        );
        const baseState = {
          status: 'RUNNING',
          tabId: message.tabId || (sender.tab && sender.tab.id) || null,
          queue: [],
          totalCount: 0,
          completedCount: 0,
          currentPage: 1,
          nextDelayMs: 0,
          pauseReason: '',
          lastSummary: '',
          options
        };
        const added = await enqueueItems(message.items || [], options, baseState);
        baseState.queue = added;
        baseState.totalCount = added.length;
        if (added.length === 0 && !options.autoPaginate) {
          baseState.status = 'IDLE';
          baseState.lastSummary = 'All visible Bid PDFs were already downloaded.';
          await setQueueState(baseState);
          sendResponse({ ok: true, state: baseState });
          return;
        }
        await setQueueState(baseState);
        processNextQueueItem().catch(() => {});
        sendResponse({ ok: true, state: baseState });
        return;
      }

      case 'PAUSE_DOWNLOAD_QUEUE': {
        clearQueueTimers();
        const state = await getQueueState();
        if (state.status === 'RUNNING') {
          state.status = 'PAUSED';
          state.pauseReason = message.reason || 'Paused by user';
          await setQueueState(state);
        }
        sendResponse({ ok: true, state });
        return;
      }

      case 'RESUME_DOWNLOAD_QUEUE': {
        const state = await getQueueState();
        if (state.status === 'PAUSED') {
          state.status = 'RUNNING';
          state.pauseReason = '';
          await setQueueState(state);
          processNextQueueItem().catch(() => {});
        }
        sendResponse({ ok: true, state });
        return;
      }

      case 'STOP_DOWNLOAD_QUEUE': {
        clearQueueTimers();
        const state = await getQueueState();
        const done = state.completedCount || 0;
        const resetState = {
          status: 'IDLE',
          tabId: state.tabId,
          queue: [],
          totalCount: 0,
          completedCount: 0,
          currentPage: 1,
          nextDelayMs: 0,
          pauseReason: '',
          lastSummary: `Stopped after ${done} download${done === 1 ? '' : 's'}.`,
          options: state.options
        };
        await setQueueState(resetState);
        sendResponse({ ok: true, state: resetState });
        return;
      }

      case 'GET_QUEUE_STATUS': {
        const state = await getQueueState();
        sendResponse(state);
        return;
      }

      case 'CLEAR_DOWNLOADED_REGISTRY': {
        await chrome.storage.local.set({ downloadedBids: {} });
        sendResponse({ ok: true });
        return;
      }

      case 'NOTIFY_USER': {
        await notifyUser(message.title, message.message);
        sendResponse({ ok: true });
        return;
      }

      case 'ARM_AUCTION_ALARM': {
        chrome.alarms.create(AUCTION_ALARM_NAME, { periodInMinutes: 0.5 });
        sendResponse({ ok: true });
        return;
      }

      case 'CLEAR_AUCTION_ALARM': {
        await chrome.alarms.clear(AUCTION_ALARM_NAME);
        sendResponse({ ok: true });
        return;
      }

      case 'EMERGENCY_STOP_ALL': {
        clearQueueTimers();
        await chrome.alarms.clear(AUCTION_ALARM_NAME);
        const state = await getQueueState();
        await setQueueState({
          status: 'IDLE',
          tabId: state.tabId,
          queue: [],
          totalCount: 0,
          completedCount: 0,
          currentPage: 1,
          nextDelayMs: 0,
          pauseReason: '',
          lastSummary: 'Stopped via on-page HUD.',
          options: state.options
        });
        await chrome.storage.local.set({ auctionArmedState: { isArmed: false } });
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false });
    }
  })();
  return true;
});
