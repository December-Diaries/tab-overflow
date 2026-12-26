// Tab Overflow — MV3 service worker.
//
// One serial operation queue owns every read/modify/write of session state, so
// bursty tab events cannot race each other into duplicate notifications or
// double-started episodes.

import {
  DEFAULT_LIMIT,
  DEFAULT_MODE,
  DEFAULT_THEME,
  MODES,
  MSG,
  STORAGE_KEYS,
  THEMES,
} from './lib/constants.js';
import {
  badgePresentation,
  blankWindowState,
  buildTabList,
  canHostBanner,
  clampLimit,
  countedTabs,
  excessCount,
  markOverLimit,
  nextEpisode,
  normalizeMode,
  normalizeTheme,
  shouldRestartEpisode,
} from './lib/logic.js';

const REVIEW_WINDOW_WIDTH = 424;
const REVIEW_WINDOW_HEIGHT = 700;
const REMINDER_WINDOW_WIDTH = 404;
const REMINDER_WINDOW_HEIGHT = 224;
const REMINDER_WINDOW_PATH = 'notification/notification.html';
// After a web page reports "complete", give its content script a moment to
// say hello before treating the page as unable to host the banner.
const BANNER_PROBE_DELAY_MS = 450;

/** @type {{tabOpenedAt: Record<string, number>, windowStates: Record<string, any>, activeWindowId: number|null}|null} */
let stateCache = null;
let operationQueue = Promise.resolve();
/** @type {Map<number, ReturnType<typeof setTimeout>>} */
const bannerProbeTimers = new Map();

function enqueue(task) {
  const run = operationQueue.then(task, task);
  operationQueue = run.catch((error) => {
    console.error('[Tab Overflow] operation failed:', error);
  });
  return run;
}

function logError(context, error) {
  console.warn(`[Tab Overflow] ${context}:`, error?.message || error);
}

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

async function loadState() {
  if (stateCache) return stateCache;
  const stored = await chrome.storage.session.get({
    [STORAGE_KEYS.TAB_OPENED_AT]: {},
    [STORAGE_KEYS.WINDOW_STATES]: {},
    [STORAGE_KEYS.ACTIVE_WINDOW_ID]: null,
  });
  stateCache = {
    tabOpenedAt: stored[STORAGE_KEYS.TAB_OPENED_AT] || {},
    windowStates: stored[STORAGE_KEYS.WINDOW_STATES] || {},
    activeWindowId: Number.isFinite(stored[STORAGE_KEYS.ACTIVE_WINDOW_ID])
      ? stored[STORAGE_KEYS.ACTIVE_WINDOW_ID]
      : null,
  };
  return stateCache;
}

async function persistState() {
  if (!stateCache) return;
  await chrome.storage.session.set({
    [STORAGE_KEYS.TAB_OPENED_AT]: stateCache.tabOpenedAt,
    [STORAGE_KEYS.WINDOW_STATES]: stateCache.windowStates,
    [STORAGE_KEYS.ACTIVE_WINDOW_ID]: stateCache.activeWindowId,
  });
}

async function readSettings() {
  const raw = await chrome.storage.sync.get({
    [STORAGE_KEYS.LIMIT]: DEFAULT_LIMIT,
    [STORAGE_KEYS.MODE]: DEFAULT_MODE,
    [STORAGE_KEYS.THEME]: DEFAULT_THEME,
  });
  return {
    limit: clampLimit(raw[STORAGE_KEYS.LIMIT], DEFAULT_LIMIT),
    mode: normalizeMode(raw[STORAGE_KEYS.MODE]),
    theme: normalizeTheme(raw[STORAGE_KEYS.THEME]),
  };
}

async function ensureDefaultSettings() {
  const raw = await chrome.storage.sync.get([
    STORAGE_KEYS.LIMIT,
    STORAGE_KEYS.MODE,
    STORAGE_KEYS.THEME,
  ]);
  const patch = {};
  if (!Number.isFinite(raw[STORAGE_KEYS.LIMIT])) patch[STORAGE_KEYS.LIMIT] = DEFAULT_LIMIT;
  if (raw[STORAGE_KEYS.MODE] !== MODES.BANNER && raw[STORAGE_KEYS.MODE] !== MODES.NOTIFICATION) {
    patch[STORAGE_KEYS.MODE] = DEFAULT_MODE;
  }
  if (raw[STORAGE_KEYS.THEME] !== THEMES.LIGHT && raw[STORAGE_KEYS.THEME] !== THEMES.DARK) {
    patch[STORAGE_KEYS.THEME] = DEFAULT_THEME;
  }
  if (Object.keys(patch).length) await chrome.storage.sync.set(patch);
}

// ---------------------------------------------------------------------------
// chrome.* wrappers that tolerate missing tabs/windows and transient errors
// ---------------------------------------------------------------------------

async function safeGetWindow(windowId) {
  try {
    return await chrome.windows.get(windowId);
  } catch {
    return null;
  }
}

async function safeQueryTabs(queryInfo) {
  try {
    return await chrome.tabs.query(queryInfo);
  } catch {
    return [];
  }
}

async function getNormalWindows() {
  try {
    const wins = await chrome.windows.getAll({ populate: false, windowTypes: ['normal'] });
    return wins.filter((win) => win.type === 'normal');
  } catch {
    try {
      const wins = await chrome.windows.getAll();
      return wins.filter((win) => win.type === 'normal');
    } catch {
      return [];
    }
  }
}

async function getLastFocusedNormalWindow() {
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (win && win.type === 'normal') return win;
  } catch {
    // fall through to getAll
  }
  const wins = await getNormalWindows();
  return wins.find((win) => win.focused) || wins[0] || null;
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve) => {
    if (!Number.isInteger(tabId)) {
      resolve(null);
      return;
    }
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) resolve(null);
        else resolve(response === undefined ? { ok: true } : response);
      });
    } catch {
      resolve(null);
    }
  });
}

async function sendShowBanner(tabId, payload) {
  const response = await sendTabMessage(tabId, { type: MSG.BANNER_SHOW, payload });
  return Boolean(response && response.ok);
}

async function sendHideBanner(tabId) {
  if (!Number.isInteger(tabId)) return;
  await sendTabMessage(tabId, { type: MSG.BANNER_HIDE });
}

async function hideBannerInAllTabsOfWindow(windowId) {
  const tabs = await safeQueryTabs({ windowId });
  await Promise.all(tabs.map((tab) => sendHideBanner(tab.id)));
}

function broadcastStateChanged(windowId = null) {
  try {
    chrome.runtime
      .sendMessage({ type: MSG.STATE_CHANGED, windowId })
      .catch(() => {});
  } catch {
    // popup is not open; nothing to notify
  }
}

// ---------------------------------------------------------------------------
// Reminder windows (desktop notification card + banner fallback card)
//
// Native chrome.notifications depends on an OS notification service (missing
// in WSL / minimal Linux setups), so Notification mode draws its own compact
// desktop card in a small popup window. Banner mode uses the same mechanism as
// a banner-styled fallback when the active page cannot host the in-page strip
// (blank New Tab, browser-internal pages, PDF viewers, …).
// ---------------------------------------------------------------------------

async function closeWindowById(windowId) {
  if (!Number.isInteger(windowId)) return;
  try {
    await chrome.windows.remove(windowId);
  } catch {
    // already closed
  }
}

async function closeReminderWindowField(ws, field) {
  const id = ws[field];
  ws[field] = null;
  ws.notifiedSignature = null;
  await closeWindowById(id);
}

async function closeAllReminderWindows(ws) {
  const fallbackId = ws.fallbackWindowId;
  const notificationId = ws.notificationWindowId;
  ws.fallbackWindowId = null;
  ws.notificationWindowId = null;
  ws.notifiedSignature = null;
  await Promise.all([closeWindowById(fallbackId), closeWindowById(notificationId)]);
}

async function reminderWindowExists(windowId) {
  if (!Number.isInteger(windowId)) return false;
  try {
    await chrome.windows.get(windowId);
    return true;
  } catch {
    return false;
  }
}

async function showOrUpdateReminderWindow({ windowId, kind, count, overCount, limit, ws }) {
  const field = kind === 'banner' ? 'fallbackWindowId' : 'notificationWindowId';
  const otherField = kind === 'banner' ? 'notificationWindowId' : 'fallbackWindowId';
  const signature = `${kind}:${count}:${overCount}:${limit}`;

  await closeReminderWindowField(ws, otherField);

  let winId = ws[field];
  if (winId && !(await reminderWindowExists(winId))) {
    ws[field] = null;
    ws.notifiedSignature = null;
    winId = null;
  }
  if (winId) {
    // The page refreshes itself from STATE_CHANGED; just remember the state.
    ws.notifiedSignature = signature;
    return true;
  }

  const target = (await safeGetWindow(windowId)) || (await getLastFocusedNormalWindow());
  const options = {
    url: `${chrome.runtime.getURL(REMINDER_WINDOW_PATH)}?windowId=${windowId}&kind=${kind}`,
    type: 'popup',
    width: REMINDER_WINDOW_WIDTH,
    height: REMINDER_WINDOW_HEIGHT,
    focused: true,
  };
  if (
    target &&
    [target.left, target.top, target.width, target.height].every(Number.isFinite)
  ) {
    options.left = Math.round(target.left + target.width - REMINDER_WINDOW_WIDTH - 24);
    options.top = Math.round(target.top + target.height - REMINDER_WINDOW_HEIGHT - 56);
  }

  let created = null;
  try {
    created = await chrome.windows.create(options);
  } catch (error) {
    if (options.left !== undefined || options.top !== undefined) {
      // Some displays / headless environments reject calculated bounds.
      // Retry with the browser's default placement.
      delete options.left;
      delete options.top;
      try {
        created = await chrome.windows.create(options);
      } catch (retryError) {
        logError('reminder window create', retryError);
      }
    } else {
      logError('reminder window create', error);
    }
  }
  winId = created && Number.isInteger(created.id) ? created.id : null;
  ws[field] = winId;
  ws.notifiedSignature = winId ? signature : null;
  return Boolean(winId);
}

function cancelBannerProbe(windowId) {
  const timer = bannerProbeTimers.get(windowId);
  if (timer !== undefined) {
    clearTimeout(timer);
    bannerProbeTimers.delete(windowId);
  }
}

function scheduleBannerProbe(windowId, tabId) {
  if (bannerProbeTimers.has(windowId)) return;
  const timer = setTimeout(() => {
    bannerProbeTimers.delete(windowId);
    enqueue(() => evaluateWindowAndPublish(windowId, { probeTabId: tabId }));
  }, BANNER_PROBE_DELAY_MS);
  bannerProbeTimers.set(windowId, timer);
}

async function clearWindowReminder(windowId, ws) {
  cancelBannerProbe(windowId);
  await hideBannerInAllTabsOfWindow(windowId);
  await closeAllReminderWindows(ws);
  ws.bannerTabId = null;
}

async function openPopupForWindow(windowId) {
  if (Number.isInteger(windowId)) {
    // Don't await this before openPopup: keep the user gesture alive.
    chrome.windows.update(windowId, { focused: true }).catch(() => {});
  }

  if (typeof chrome.action.openPopup === 'function') {
    try {
      if (Number.isInteger(windowId)) await chrome.action.openPopup({ windowId });
      else await chrome.action.openPopup();
      return true;
    } catch {
      // Chrome < 127 or a missing user gesture — fall through.
    }
  }

  // Last-resort fallback: show the popup document in a small extension window.
  try {
    const query = Number.isInteger(windowId) ? `?windowId=${windowId}` : '';
    await chrome.windows.create({
      url: chrome.runtime.getURL(`popup/popup.html${query}`),
      type: 'popup',
      width: REVIEW_WINDOW_WIDTH,
      height: REVIEW_WINDOW_HEIGHT,
      focused: true,
    });
    return true;
  } catch (error) {
    logError('open review popup', error);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Badge
// ---------------------------------------------------------------------------

async function resolveActiveWindow() {
  const state = await loadState();
  let win = state.activeWindowId !== null ? await safeGetWindow(state.activeWindowId) : null;
  if (!win || win.type !== 'normal') {
    win = await getLastFocusedNormalWindow();
    const nextId = win ? win.id : null;
    if (state.activeWindowId !== nextId) {
      state.activeWindowId = nextId;
      await persistState();
    }
  }
  return win ? win.id : null;
}

async function refreshBadge() {
  const { limit } = await readSettings();
  const windowId = await resolveActiveWindow();
  const tabs = windowId === null ? [] : await safeQueryTabs({ windowId });
  const badge = badgePresentation(countedTabs(tabs).length, limit);

  try {
    await chrome.action.setBadgeBackgroundColor({ color: badge.background });
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      await chrome.action.setBadgeTextColor({ color: badge.textColor });
    }
    await chrome.action.setBadgeText({ text: badge.text });
  } catch (error) {
    logError('badge update', error);
  }
}

// ---------------------------------------------------------------------------
// Reminder placement
// ---------------------------------------------------------------------------

/**
 * Show or refresh the reminder for a window whose count is currently over the
 * limit and whose episode has not been dismissed. Mutates ws in place.
 */
async function dropReminderReferences(ws) {
  if (ws.bannerTabId) {
    await sendHideBanner(ws.bannerTabId);
    ws.bannerTabId = null;
  }
  await closeAllReminderWindows(ws);
}

async function displayReminder({
  windowId,
  mode,
  activeTab,
  count,
  overCount,
  limit,
  ws,
  probeTabId = null,
}) {
  const activeId = activeTab ? activeTab.id : null;

  if (mode === MODES.NOTIFICATION) {
    cancelBannerProbe(windowId);
    if (ws.bannerTabId) {
      await sendHideBanner(ws.bannerTabId);
      ws.bannerTabId = null;
    }
    if (await showOrUpdateReminderWindow({ windowId, kind: 'notification', count, overCount, limit, ws })) {
      return;
    }
    // If the notification card window could not be created, fall through to
    // the banner path so the reminder is not lost.
  }

  const hostable = Boolean(activeTab && canHostBanner(activeTab.url));
  const pendingUrl = activeTab?.pendingUrl || '';
  const loadingHostable = Boolean(
    activeTab && activeTab.status === 'loading' && (hostable || canHostBanner(pendingUrl)),
  );

  if (!hostable && !loadingHostable) {
    // Blank New Tab / browser-internal page: the in-page banner cannot be
    // injected here, so show the banner-styled fallback card right away.
    // Banner mode still never opens the desktop notification card.
    cancelBannerProbe(windowId);
    if (ws.bannerTabId) {
      await sendHideBanner(ws.bannerTabId);
      ws.bannerTabId = null;
    }
    await showOrUpdateReminderWindow({ windowId, kind: 'banner', count, overCount, limit, ws });
    return;
  }

  // The active tab is (or is loading) an ordinary web page: close any card
  // reminder and use the real in-page banner.
  cancelBannerProbe(windowId);
  await closeReminderWindowField(ws, 'fallbackWindowId');
  await closeReminderWindowField(ws, 'notificationWindowId');

  if (ws.bannerTabId && ws.bannerTabId !== activeId) {
    await sendHideBanner(ws.bannerTabId);
    ws.bannerTabId = null;
  }

  if (hostable) {
    const shown = await sendShowBanner(activeTab.id, {
      count,
      overCount,
      limit,
      windowId,
    });
    if (shown) {
      cancelBannerProbe(windowId);
      ws.bannerTabId = activeId;
      return;
    }
  }

  // Still loading: the banner appears when BANNER_HELLO reports ready.
  if (loadingHostable) {
    if (ws.bannerTabId) {
      await sendHideBanner(ws.bannerTabId);
      ws.bannerTabId = null;
    }
    return;
  }

  // Loaded http(s) page without a content script yet (first install,
  // mid-navigation). Give it one short grace period to say hello.
  if (probeTabId !== activeId) {
    if (ws.bannerTabId) {
      await sendHideBanner(ws.bannerTabId);
      ws.bannerTabId = null;
    }
    scheduleBannerProbe(windowId, activeId);
    return;
  }

  // Grace period expired: this http(s) page cannot host the content script
  // (for example a PDF viewer). Show the banner-styled fallback card instead
  // — still no desktop notification while in Banner mode.
  cancelBannerProbe(windowId);
  await showOrUpdateReminderWindow({ windowId, kind: 'banner', count, overCount, limit, ws });
}

/**
 * Recompute one window's counted tabs, advance its episode, and place or
 * clear its reminder. Must be called inside the serial queue.
 */
async function evaluateWindow(windowId, options = {}) {
  const probeTabId = Number.isInteger(options.probeTabId) ? options.probeTabId : null;
  const win = await safeGetWindow(windowId);
  const state = await loadState();

  if (!win || win.type !== 'normal') {
    cancelBannerProbe(windowId);
    if (state.windowStates[windowId]) {
      await forgetWindow(windowId);
    }
    return null;
  }

  const { limit, mode } = await readSettings();
  const tabs = await safeQueryTabs({ windowId });
  const counted = countedTabs(tabs);
  const count = counted.length;
  const activeTab = tabs.find((tab) => tab.active) || null;
  const prev = { ...blankWindowState(limit, mode), ...(state.windowStates[windowId] || {}) };

  // Changing the reminder style or lowering the limit under the current
  // count is an explicit choice. Either one restarts the episode so the
  // current state is reminded again in the selected style, even if the
  // window was already over the old limit or had been dismissed.
  const restartEpisode = shouldRestartEpisode(prev, { count, limit, mode });
  const episodeInput = restartEpisode
    ? { ...prev, over: false, dismissed: false, mode }
    : { ...prev, mode };

  const { transition, state: episode } = nextEpisode(episodeInput, {
    count,
    limit,
    existing: episodeInput,
  });
  const next = { ...episode, mode };

  if (transition === 'ended') {
    cancelBannerProbe(windowId);
    if (prev.bannerTabId) await sendHideBanner(prev.bannerTabId);
    await closeAllReminderWindows(prev);
    next.bannerTabId = null;
    next.fallbackWindowId = null;
    next.notificationWindowId = null;
    next.notifiedSignature = null;
  } else if (transition === 'none') {
    // Under the limit: make sure no stale surface lingers.
    cancelBannerProbe(windowId);
    if (prev.bannerTabId) await sendHideBanner(prev.bannerTabId);
    await closeAllReminderWindows(prev);
    next.bannerTabId = null;
    next.fallbackWindowId = null;
    next.notificationWindowId = null;
    next.notifiedSignature = null;
  } else {
    // 'started' or 'updated' while over the limit.
    if (transition === 'started') {
      await closeAllReminderWindows(prev);
      // Keep any existing banner id so displayReminder can update it in place
      // (same active tab) or hide it before showing on the active tab.
      next.bannerTabId = prev.bannerTabId || null;
      next.fallbackWindowId = null;
      next.notificationWindowId = null;
      next.notifiedSignature = null;
    }
    if (next.dismissed) {
      cancelBannerProbe(windowId);
      await dropReminderReferences(next);
    } else {
      await displayReminder({
        windowId,
        mode,
        activeTab,
        count,
        overCount: excessCount(count, limit),
        limit,
        ws: next,
        probeTabId,
      });
    }
  }

  state.windowStates[windowId] = next;
  await persistState();
  return { windowId, transition, state: next };
}

async function forgetWindow(windowId) {
  cancelBannerProbe(windowId);
  const state = await loadState();
  const ws = state.windowStates[windowId];
  let fallbackWindowId = null;
  let notificationWindowId = null;
  if (ws) {
    fallbackWindowId = ws.fallbackWindowId;
    notificationWindowId = ws.notificationWindowId;
    ws.fallbackWindowId = null;
    ws.notificationWindowId = null;
    ws.notifiedSignature = null;
    delete state.windowStates[windowId];
  }
  if (state.activeWindowId === windowId) state.activeWindowId = null;
  await persistState();
  await Promise.all([closeWindowById(fallbackWindowId), closeWindowById(notificationWindowId)]);
}

async function evaluateWindowAndPublish(windowId, options = {}) {
  const result = await evaluateWindow(windowId, options);
  await refreshBadge();
  broadcastStateChanged(windowId);
  return result;
}

async function evaluateAllWindows() {
  const wins = await getNormalWindows();
  const alive = new Set();
  for (const win of wins) {
    alive.add(win.id);
    await evaluateWindow(win.id);
  }
  const state = await loadState();
  for (const key of Object.keys(state.windowStates)) {
    const windowId = Number(key);
    if (!alive.has(windowId)) await forgetWindow(windowId);
  }
  await refreshBadge();
}

// ---------------------------------------------------------------------------
// Dismiss / cleanup helpers
// ---------------------------------------------------------------------------

async function dismissWindowReminder(windowId) {
  const state = await loadState();
  const ws = state.windowStates[windowId];
  if (!ws) {
    await hideBannerInAllTabsOfWindow(windowId);
    return { ok: true };
  }
  ws.dismissed = true;
  await clearWindowReminder(windowId, ws);
  await persistState();
  broadcastStateChanged(windowId);
  return { ok: true };
}

async function reconcileOnStart() {
  const state = await loadState();
  const wins = await getNormalWindows();

  // Drop metadata for tabs and windows that vanished while the worker slept.
  const allTabs = await safeQueryTabs({});
  const validTabIds = new Set(allTabs.map((tab) => String(tab.id)));
  for (const key of Object.keys(state.tabOpenedAt)) {
    if (!validTabIds.has(key)) delete state.tabOpenedAt[key];
  }
  const validWindowIds = new Set(wins.map((win) => win.id));
  for (const key of Object.keys(state.windowStates)) {
    if (!validWindowIds.has(Number(key))) {
      const ws = state.windowStates[key];
      if (ws) await closeAllReminderWindows(ws);
      delete state.windowStates[key];
    }
  }
  await persistState();
  await evaluateAllWindows();
  broadcastStateChanged(null);
}

// ---------------------------------------------------------------------------
// Popup snapshot + actions
// ---------------------------------------------------------------------------

async function buildSnapshot(windowId) {
  const { limit, mode, theme } = await readSettings();
  const state = await loadState();
  let win = Number.isInteger(windowId) ? await safeGetWindow(windowId) : null;
  if (!win || win.type !== 'normal') {
    const fallbackId = await resolveActiveWindow();
    win = fallbackId === null ? null : await safeGetWindow(fallbackId);
  }
  if (!win) {
    return { ok: false, error: 'no-window' };
  }

  const rawTabs = await safeQueryTabs({ windowId: win.id });
  const counted = countedTabs(rawTabs);
  const count = counted.length;
  const overCount = excessCount(count, limit);
  const tabs = markOverLimit(buildTabList(rawTabs, state.tabOpenedAt, Date.now()), limit);
  const ws = state.windowStates[win.id] || blankWindowState(limit, mode);

  return {
    ok: true,
    windowId: win.id,
    limit,
    mode,
    theme,
    count,
    pinnedCount: rawTabs.length - count,
    overCount,
    tabs,
    episode: {
      over: Boolean(ws.over),
      dismissed: Boolean(ws.dismissed),
    },
  };
}

function reopenTarget(url) {
  if (!url) return { url: undefined, reopenable: true };
  if (/^(chrome|edge|brave|opera|vivaldi):\/\/newtab\/?$/i.test(url) || /^about:newtab/i.test(url)) {
    return { url: undefined, reopenable: true };
  }
  if (url === 'about:blank') return { url, reopenable: true };
  try {
    const parsed = new URL(url);
    if (['http:', 'https:', 'file:', 'ftp:'].includes(parsed.protocol)) {
      return { url: parsed.href, reopenable: true };
    }
  } catch {
    // invalid URL
  }
  return { url: undefined, reopenable: false };
}

async function closeTabAndCapture(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: 'tab-not-found' };
  }
  const state = await loadState();
  const openedAt = state.tabOpenedAt[String(tabId)];
  const target = reopenTarget(tab.url || '');
  const undo = {
    url: tab.url || '',
    title: tab.title || tab.url || 'Untitled tab',
    index: tab.index,
    windowId: tab.windowId,
    openedAt: Number.isFinite(openedAt) ? openedAt : null,
    reopenable: target.reopenable,
  };
  try {
    await chrome.tabs.remove(tabId);
  } catch (error) {
    return { ok: false, error: error?.message || 'close-failed' };
  }
  return { ok: true, undo };
}

async function reopenClosedTab(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  let windowId = Number.isInteger(data.windowId) ? data.windowId : null;
  let win = windowId !== null ? await safeGetWindow(windowId) : null;
  if (!win || win.type !== 'normal') {
    win = await getLastFocusedNormalWindow();
  }
  if (!win) return { ok: false, error: 'no-window' };

  const target = reopenTarget(typeof data.url === 'string' ? data.url : '');
  if (!target.reopenable) return { ok: false, error: 'cannot-reopen' };

  const props = { windowId: win.id, active: false };
  if (target.url) props.url = target.url;
  if (Number.isInteger(data.index) && data.index >= 0) props.index = data.index;

  let created;
  try {
    created = await chrome.tabs.create(props);
  } catch {
    // Index out of range or a URL rule rejected it — retry simply.
    try {
      delete props.index;
      created = await chrome.tabs.create(props);
    } catch (error) {
      return { ok: false, error: error?.message || 'reopen-failed' };
    }
  }

  if (created && Number.isFinite(data.openedAt)) {
    const state = await loadState();
    state.tabOpenedAt[String(created.id)] = data.openedAt;
    await persistState();
  }
  return { ok: true, tabId: created?.id ?? null };
}

async function activateTab(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: 'tab-not-found' };
  }
  await chrome.tabs.update(tabId, { active: true });
  try {
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    // window may have closed between calls
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// chrome event wiring
// ---------------------------------------------------------------------------

chrome.tabs.onCreated.addListener((tab) => {
  enqueue(async () => {
    if (tab.id !== undefined) {
      const state = await loadState();
      if (state.tabOpenedAt[String(tab.id)] === undefined) {
        state.tabOpenedAt[String(tab.id)] = Date.now();
        await persistState();
      }
    }
    if (tab.windowId !== undefined) {
      await evaluateWindowAndPublish(tab.windowId);
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  enqueue(async () => {
    const state = await loadState();
    if (state.tabOpenedAt[String(tabId)] !== undefined) {
      delete state.tabOpenedAt[String(tabId)];
      await persistState();
    }
    if (removeInfo.isWindowClosing) {
      await forgetWindow(removeInfo.windowId);
      await refreshBadge();
      broadcastStateChanged(removeInfo.windowId);
      return;
    }
    await evaluateWindowAndPublish(removeInfo.windowId);
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab || tab.windowId === undefined) return;
  const structural =
    changeInfo.pinned !== undefined ||
    changeInfo.url !== undefined ||
    changeInfo.status === 'complete';
  if (structural) {
    enqueue(() => evaluateWindowAndPublish(tab.windowId));
  } else if (changeInfo.title !== undefined || changeInfo.favIconUrl !== undefined) {
    broadcastStateChanged(tab.windowId);
  }
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  enqueue(() => evaluateWindowAndPublish(activeInfo.windowId));
});

chrome.tabs.onDetached.addListener((tabId, detachInfo) => {
  enqueue(() => evaluateWindowAndPublish(detachInfo.oldWindowId));
});

chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
  enqueue(() => evaluateWindowAndPublish(attachInfo.newWindowId));
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  enqueue(async () => {
    const state = await loadState();
    const oldStamp = state.tabOpenedAt[String(removedTabId)];
    if (oldStamp !== undefined) {
      state.tabOpenedAt[String(addedTabId)] = oldStamp;
      delete state.tabOpenedAt[String(removedTabId)];
      await persistState();
    }
    let tab = null;
    try {
      tab = await chrome.tabs.get(addedTabId);
    } catch {
      // tab gone already
    }
    if (tab?.windowId !== undefined) await evaluateWindowAndPublish(tab.windowId);
  });
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  enqueue(async () => {
    const win = await safeGetWindow(windowId);
    if (!win || win.type !== 'normal') return;
    const state = await loadState();
    state.activeWindowId = windowId;
    await persistState();
    await evaluateWindowAndPublish(windowId);
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  enqueue(async () => {
    const state = await loadState();
    let changed = false;
    for (const [key, ws] of Object.entries(state.windowStates)) {
      let closedReminderWindow = false;
      if (ws.fallbackWindowId === windowId) {
        ws.fallbackWindowId = null;
        closedReminderWindow = true;
      }
      if (ws.notificationWindowId === windowId) {
        ws.notificationWindowId = null;
        closedReminderWindow = true;
      }
      if (closedReminderWindow) {
        ws.notifiedSignature = null;
        // The user closed the reminder card window directly: silence this episode.
        if (ws.over) ws.dismissed = true;
        changed = true;
        broadcastStateChanged(Number(key));
      }
    }
    if (changed) await persistState();
    await forgetWindow(windowId);
    await refreshBadge();
    broadcastStateChanged(windowId);
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync') return;
  if (!changes[STORAGE_KEYS.LIMIT] && !changes[STORAGE_KEYS.MODE]) return;

  enqueue(async () => {
    // Lowering the limit under the current count or switching reminder style
    // restarts an active episode, so every window is re-evaluated here.
    await evaluateAllWindows();
    broadcastStateChanged(null);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  const fromContentScript = Boolean(sender && sender.tab && sender.id === chrome.runtime.id);
  // The toolbar popup has no sender.tab; the review window and the reminder
  // cards are popup documents hosted in extension tabs, so accept those pages.
  const popupUrl = chrome.runtime.getURL('popup/popup.html');
  const notificationUrl = chrome.runtime.getURL(REMINDER_WINDOW_PATH);
  const fromExtensionPage = Boolean(
    sender &&
      sender.id === chrome.runtime.id &&
      typeof sender.url === 'string' &&
      (sender.url.startsWith(popupUrl) || sender.url.startsWith(notificationUrl)),
  );

  switch (message.type) {
    case MSG.BANNER_HELLO: {
      if (!fromContentScript) return false;
      const { windowId } = sender.tab;
      const tabId = sender.tab.id;
      enqueue(async () => {
        const tabs = await safeQueryTabs({ windowId });
        const active = tabs.find((tab) => tab.active);
        if (active && active.id === tabId) {
          await evaluateWindowAndPublish(windowId);
        }
      });
      sendResponse({ ok: true });
      return false;
    }

    case MSG.BANNER_REVIEW: {
      if (!fromContentScript) return false;
      openPopupForWindow(sender.tab.windowId);
      sendResponse({ ok: true });
      return false;
    }

    case MSG.BANNER_DISMISS: {
      if (!fromContentScript) return false;
      enqueue(async () => {
        await dismissWindowReminder(sender.tab.windowId);
        await refreshBadge();
      }).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    case MSG.REMINDER_REVIEW: {
      if (!fromExtensionPage) return false;
      const targetWindowId = Number.isInteger(message.windowId) ? message.windowId : null;
      // Open immediately so the click still counts as a user gesture.
      if (targetWindowId !== null) openPopupForWindow(targetWindowId);
      if (targetWindowId !== null) {
        enqueue(async () => {
          await dismissWindowReminder(targetWindowId);
          await refreshBadge();
        });
      }
      sendResponse({ ok: true });
      return false;
    }

    case MSG.REMINDER_DISMISS: {
      if (!fromExtensionPage) return false;
      const targetWindowId = Number.isInteger(message.windowId) ? message.windowId : null;
      enqueue(async () => {
        if (targetWindowId !== null) await dismissWindowReminder(targetWindowId);
        await refreshBadge();
      }).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    case MSG.GET_SNAPSHOT: {
      if (!fromExtensionPage) return false;
      const requested = Number.isInteger(message.windowId) ? message.windowId : null;
      enqueue(() => buildSnapshot(requested)).then(
        (snapshot) => sendResponse(snapshot),
        (error) => sendResponse({ ok: false, error: error?.message || 'snapshot-failed' }),
      );
      return true;
    }

    case MSG.SET_LIMIT: {
      if (!fromExtensionPage) return false;
      const nextLimit = clampLimit(message.limit, NaN);
      if (!Number.isFinite(nextLimit)) {
        sendResponse({ ok: false, error: 'invalid-limit' });
        return false;
      }
      chrome.storage.sync.set({ [STORAGE_KEYS.LIMIT]: nextLimit }).then(
        () => sendResponse({ ok: true, limit: nextLimit }),
        (error) => sendResponse({ ok: false, error: error?.message || 'save-failed' }),
      );
      return true;
    }

    case MSG.SET_MODE: {
      if (!fromExtensionPage) return false;
      if (message.mode !== MODES.BANNER && message.mode !== MODES.NOTIFICATION) {
        sendResponse({ ok: false, error: 'invalid-mode' });
        return false;
      }
      chrome.storage.sync.set({ [STORAGE_KEYS.MODE]: message.mode }).then(
        () => sendResponse({ ok: true, mode: message.mode }),
        (error) => sendResponse({ ok: false, error: error?.message || 'save-failed' }),
      );
      return true;
    }

    case MSG.SET_THEME: {
      if (!fromExtensionPage) return false;
      if (message.theme !== THEMES.LIGHT && message.theme !== THEMES.DARK) {
        sendResponse({ ok: false, error: 'invalid-theme' });
        return false;
      }
      chrome.storage.sync.set({ [STORAGE_KEYS.THEME]: message.theme }).then(
        () => sendResponse({ ok: true, theme: message.theme }),
        (error) => sendResponse({ ok: false, error: error?.message || 'save-failed' }),
      );
      return true;
    }

    case MSG.CLOSE_TAB: {
      if (!fromExtensionPage) return false;
      const requestId = typeof message.requestId === 'string' ? message.requestId : null;
      enqueue(() => closeTabAndCapture(message.tabId)).then(
        (result) => {
          if (result.ok) {
            // Broadcast success as well as replying. Closing the active tab
            // can tear down the direct message channel on some browsers, and
            // the broadcast still lets the popup show Undo instead of an error.
            try {
              chrome.runtime
                .sendMessage({
                  type: MSG.TAB_CLOSED,
                  windowId: result.undo?.windowId ?? null,
                  requestId,
                  tabId: message.tabId,
                  title: result.undo?.title || 'Untitled tab',
                  undo: result.undo,
                })
                .catch(() => {});
            } catch {
              // popup not open
            }
          }
          sendResponse({ ...result, requestId });
        },
        (error) => sendResponse({ ok: false, requestId, error: error?.message || 'close-failed' }),
      );
      return true;
    }

    case MSG.REOPEN_TAB: {
      if (!fromExtensionPage) return false;
      enqueue(() => reopenClosedTab(message.tab)).then(
        async (result) => {
          if (result.ok && result.tabId) {
            // tabs.onCreated will evaluate; publish a snapshot update too so
            // the open popup refreshes immediately even if no event lands yet.
            broadcastStateChanged(Number.isInteger(message.tab?.windowId) ? message.tab.windowId : null);
          }
          sendResponse(result);
        },
        (error) => sendResponse({ ok: false, error: error?.message || 'reopen-failed' }),
      );
      return true;
    }

    case MSG.ACTIVATE_TAB: {
      if (!fromExtensionPage) return false;
      activateTab(message.tabId).then(
        (result) => sendResponse(result),
        (error) => sendResponse({ ok: false, error: error?.message || 'activate-failed' }),
      );
      return true;
    }

    default:
      return false;
  }
});

chrome.runtime.onInstalled.addListener(() => {
  enqueue(async () => {
    await ensureDefaultSettings();
    await reconcileOnStart();
  });
});

chrome.runtime.onStartup.addListener(() => {
  enqueue(reconcileOnStart);
});
