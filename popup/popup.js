// Tab Overflow — popup controller.
//
// The service worker owns tab ordering, episode state, and reminder delivery.
// The popup asks it for a snapshot, renders all counted tabs oldest-first, and
// sends user actions back to the worker.

import {
  DEFAULT_THEME,
  MAX_LIMIT,
  MIN_LIMIT,
  MODES,
  MSG,
  STORAGE_KEYS,
  THEMES,
  UNDO_WINDOW_MS,
} from '../lib/constants.js';
import {
  clampLimit,
  domainFromUrl,
  formatOpenedAge,
  normalizeTheme,
} from '../lib/logic.js';

const FAVICON_FALLBACK = `
  <svg class="favicon-fallback" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="1.9" y="2.4" width="12.2" height="11.2" rx="3" stroke="currentColor" stroke-width="1.25"/>
    <path d="M2.4 6h11.2M6.2 6v7.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>
  </svg>`;

const CLOSE_ICON = `
  <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path d="M3.2 3.2 10.8 10.8M10.8 3.2 3.2 10.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`;

const refs = {
  app: document.getElementById('app'),
  countChip: document.getElementById('count-chip'),
  themeToggle: document.getElementById('theme-toggle'),
  themeLabel: document.getElementById('theme-label'),
  pinnedNote: document.getElementById('pinned-note'),
  headline: document.getElementById('headline'),
  summaryText: document.getElementById('summary-text'),
  limitDec: document.getElementById('limit-dec'),
  limitInc: document.getElementById('limit-inc'),
  limitValue: document.getElementById('limit-value'),
  modeBannerOpt: document.getElementById('mode-banner-opt'),
  modeNotificationOpt: document.getElementById('mode-notification-opt'),
  modeInputs: Array.from(document.querySelectorAll('input[name="reminder-mode"]')),
  tabList: document.getElementById('tab-list'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyCopy: document.getElementById('empty-copy'),
  toast: document.getElementById('toast'),
  toastText: document.getElementById('toast-text'),
  toastUndo: document.getElementById('toast-undo'),
  srLive: document.getElementById('sr-live'),
};

const params = new URLSearchParams(window.location.search);
const paramWindow = params.get('windowId');
let targetWindowId = paramWindow && /^\d+$/.test(paramWindow) ? Number(paramWindow) : null;

/**
 * @type {null | {ok:boolean, windowId:number, limit:number, mode:string, theme:string,
 *   pinnedCount:number, tabs:any[]}}
 */
let snapshot = null;
let savingLimit = false;
let savingMode = false;
let savingTheme = false;
let pendingLimit = null;
let pendingMode = null;
let pendingTheme = null;
let closingIds = new Set();
const handledCloseRequests = new Set();
let refreshSeq = 0;
let refreshTimer = null;
let toastTimer = null;
let toastUndoTarget = null;
let undoBusy = false;
const SNAPSHOT_CACHE_PREFIX = 'tabOverflowSnapshot:';

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

function sendMessage(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) resolve({ ok: false, error: lastError.message });
        else resolve(response || { ok: false, error: 'empty-response' });
      });
    } catch (error) {
      resolve({ ok: false, error: error?.message || 'send-failed' });
    }
  });
}

function announce(text) {
  refs.srLive.textContent = '';
  window.setTimeout(() => {
    refs.srLive.textContent = text;
  }, 20);
}

function applyTheme(theme) {
  const next = normalizeTheme(theme);
  const dark = next === THEMES.DARK;
  document.documentElement.dataset.theme = next;
  refs.themeLabel.textContent = dark ? 'Light' : 'Dark';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  refs.themeToggle.setAttribute('aria-label', label);
  refs.themeToggle.title = label;
  try {
    window.localStorage.setItem('tabOverflowTheme', next);
  } catch {
    // Storage may be unavailable; the synced setting still applies.
  }
  return next;
}

async function loadInitialTheme() {
  let theme = DEFAULT_THEME;
  try {
    const stored = await chrome.storage.sync.get({ [STORAGE_KEYS.THEME]: DEFAULT_THEME });
    theme = normalizeTheme(stored[STORAGE_KEYS.THEME]);
  } catch {
    // Keep the cached theme when storage is unavailable, and still reveal the popup.
    theme = normalizeTheme(document.documentElement.dataset.theme || DEFAULT_THEME);
  }
  applyTheme(theme);
}

async function initTargetWindow() {
  if (targetWindowId !== null) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && Number.isInteger(tab.windowId)) targetWindowId = tab.windowId;
  } catch {
    // fall through to windows.getCurrent
  }
  if (targetWindowId !== null) return;
  try {
    const win = await chrome.windows.getCurrent();
    if (win && win.type === 'normal') targetWindowId = win.id;
  } catch {
    // The worker will fall back to the last-focused normal window.
  }
}

function scheduleRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    refreshSnapshot();
  }, 30);
}

function normalizeSnapshot(response) {
  return {
    ok: true,
    windowId: response.windowId,
    limit: clampLimit(response.limit),
    mode: response.mode === MODES.NOTIFICATION ? MODES.NOTIFICATION : MODES.BANNER,
    theme: normalizeTheme(response.theme),
    pinnedCount: Number.isFinite(response.pinnedCount) ? response.pinnedCount : 0,
    tabs: Array.isArray(response.tabs) ? response.tabs : [],
  };
}

function cacheSnapshot(value) {
  if (!value || !Number.isInteger(value.windowId)) return;
  try {
    window.localStorage.setItem(`${SNAPSHOT_CACHE_PREFIX}${value.windowId}`, JSON.stringify(value));
  } catch {
    // Cache is an optional speed-up; the worker snapshot still renders.
  }
}

function readCachedSnapshot(windowId) {
  if (!Number.isInteger(windowId)) return null;
  try {
    const raw = window.localStorage.getItem(`${SNAPSHOT_CACHE_PREFIX}${windowId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.ok !== true || parsed.windowId !== windowId || !Array.isArray(parsed.tabs)) {
      return null;
    }
    return normalizeSnapshot(parsed);
  } catch {
    return null;
  }
}

async function refreshSnapshot() {
  const seq = ++refreshSeq;
  const response = await sendMessage({ type: MSG.GET_SNAPSHOT, windowId: targetWindowId });
  if (seq !== refreshSeq) return;

  if (!response || !response.ok) {
    if (!snapshot) renderUnavailable();
    return;
  }

  // Don't let a stale in-flight snapshot undo an optimistic settings change.
  if (savingLimit && response.limit !== pendingLimit) return;
  if (savingMode && response.mode !== pendingMode) return;
  if (savingTheme && normalizeTheme(response.theme) !== pendingTheme) return;

  if (targetWindowId !== response.windowId) targetWindowId = response.windowId;
  snapshot = normalizeSnapshot(response);
  cacheSnapshot(snapshot);
  render();
}

// ---------------------------------------------------------------------------
// Derivations
// ---------------------------------------------------------------------------

function derive() {
  const tabs = snapshot ? snapshot.tabs : [];
  const limit = snapshot ? snapshot.limit : 7;
  const mode = snapshot ? snapshot.mode : MODES.BANNER;
  const theme = snapshot ? snapshot.theme : DEFAULT_THEME;
  const pinnedCount = snapshot ? snapshot.pinnedCount : 0;
  const count = tabs.length;
  const overCount = Math.max(0, count - limit);
  const over = overCount > 0;
  const overFrom = count - overCount;
  const markedTabs = tabs.map((tab, index) => ({ ...tab, isOver: index >= overFrom }));
  return {
    tabs: markedTabs,
    count,
    limit,
    mode,
    theme,
    pinnedCount,
    overCount,
    over,
  };
}

// ---------------------------------------------------------------------------
// Render: summary + controls
// ---------------------------------------------------------------------------

function renderSummary(view) {
  const { count, limit, pinnedCount, over, overCount } = view;

  refs.app.dataset.over = String(over);
  refs.countChip.textContent = count > 99 ? '99+' : String(count);
  refs.countChip.dataset.over = String(over);
  refs.countChip.setAttribute('aria-label', `${count} counted ${count === 1 ? 'tab' : 'tabs'} in this window`);

  refs.pinnedNote.textContent =
    pinnedCount > 0
      ? `${pinnedCount} pinned ${pinnedCount === 1 ? 'tab' : 'tabs'} ignored`
      : 'Pinned tabs ignored';

  refs.headline.textContent = over ? 'A little crowded in here.' : 'Room to breathe.';

  if (over) {
    const mark = document.createElement('span');
    mark.className = 'over-mark';
    const strong = document.createElement('strong');
    strong.textContent = `${overCount} ${overCount === 1 ? 'tab' : 'tabs'} over your limit.`;
    mark.append(strong);
    refs.summaryText.replaceChildren(mark, document.createTextNode(' Oldest first — close one by one.'));
  } else {
    const strong = document.createElement('strong');
    let rest;
    if (count === 0) {
      strong.textContent = 'No counted tabs.';
      rest = 'Nothing to review.';
    } else if (count === limit) {
      strong.textContent = `${count} of ${limit} tabs used.`;
      rest = 'Right at your limit.';
    } else {
      strong.textContent = `${count} of ${limit} tabs used.`;
      rest = `Room for ${limit - count} more.`;
    }
    refs.summaryText.replaceChildren(strong, document.createTextNode(` ${rest}`));
  }
}

function renderControls(view) {
  const { limit, mode, theme } = view;

  applyTheme(savingTheme && pendingTheme ? pendingTheme : theme);

  refs.limitValue.textContent = String(limit);
  refs.limitDec.disabled = savingLimit || limit <= MIN_LIMIT;
  refs.limitInc.disabled = savingLimit || limit >= MAX_LIMIT;

  let selectedMode = mode;
  if (savingMode && pendingMode) selectedMode = pendingMode;

  for (const input of refs.modeInputs) {
    input.checked = input.value === selectedMode;
    input.disabled = savingMode;
  }
  refs.modeBannerOpt.classList.toggle('is-active', selectedMode === MODES.BANNER);
  refs.modeNotificationOpt.classList.toggle('is-active', selectedMode === MODES.NOTIFICATION);
}

// ---------------------------------------------------------------------------
// Render: list
// ---------------------------------------------------------------------------

function createFallbackFavicon() {
  const template = document.createElement('template');
  template.innerHTML = FAVICON_FALLBACK.trim();
  return template.content.firstElementChild;
}

function usableFaviconUrl(url) {
  return typeof url === 'string' && /^(https?:\/\/|data:image\/)/i.test(url);
}

function createFavicon(tab) {
  const wrap = document.createElement('span');
  wrap.className = 'favicon-wrap';
  wrap.setAttribute('aria-hidden', 'true');

  if (usableFaviconUrl(tab.favIconUrl)) {
    const img = document.createElement('img');
    img.className = 'favicon';
    img.alt = '';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.src = tab.favIconUrl;
    img.addEventListener(
      'error',
      () => {
        img.replaceWith(createFallbackFavicon());
      },
      { once: true },
    );
    wrap.append(img);
  } else {
    wrap.append(createFallbackFavicon());
  }
  return wrap;
}

function buildRow(tab) {
  const row = document.createElement('div');
  row.className = 'tab-row';
  row.setAttribute('role', 'listitem');
  row.dataset.tabId = String(tab.id);
  if (tab.isOver) row.classList.add('is-over');
  if (tab.active) row.classList.add('is-active');

  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'row-main';
  main.dataset.focusKey = `open:${tab.id}`;
  main.title = tab.title || 'Untitled tab';

  const text = document.createElement('span');
  text.className = 'row-text';

  const titleLine = document.createElement('span');
  titleLine.className = 'row-title-line';

  const title = document.createElement('span');
  title.className = 'row-title';
  title.textContent = tab.title || 'Untitled tab';
  titleLine.append(title);

  if (tab.isOver) {
    const tag = document.createElement('span');
    tag.className = 'over-tag';
    tag.textContent = 'Over limit';
    titleLine.append(tag);
  }

  const meta = document.createElement('span');
  meta.className = 'row-meta';

  const domain = document.createElement('span');
  domain.className = 'row-domain';
  domain.textContent = domainFromUrl(tab.url) || 'Unknown page';

  const sep = document.createElement('span');
  sep.className = 'meta-sep';
  sep.setAttribute('aria-hidden', 'true');
  sep.textContent = '·';

  const age = document.createElement('span');
  age.className = 'row-age';
  age.textContent = formatOpenedAge(tab.openedAt, Date.now());

  meta.append(domain, sep, age);
  text.append(titleLine, meta);
  main.append(createFavicon(tab), text);
  main.addEventListener('click', () => openTab(tab.id));

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'row-close';
  close.dataset.focusKey = `close:${tab.id}`;
  close.setAttribute('aria-label', `Close “${tab.title || 'Untitled tab'}”`);
  close.title = 'Close tab';
  close.innerHTML = CLOSE_ICON.trim();
  close.disabled = closingIds.has(tab.id);
  close.addEventListener('click', () => closeTab(tab, close));

  row.append(main, close);
  return row;
}

function renderEmpty(view) {
  const { pinnedCount } = view;
  refs.tabList.hidden = true;
  refs.emptyState.hidden = false;
  if (pinnedCount > 0) {
    refs.emptyTitle.textContent = 'All clear.';
    refs.emptyCopy.textContent =
      pinnedCount === 1
        ? '1 pinned tab is ignored — open a regular tab and it will appear here, oldest first.'
        : `${pinnedCount} pinned tabs are ignored — open a regular tab and it will appear here, oldest first.`;
  } else {
    refs.emptyTitle.textContent = 'Nothing to review.';
    refs.emptyCopy.textContent = 'Open tabs appear here, oldest first, so you can close them one at a time.';
  }
}

function renderList(view) {
  if (view.tabs.length === 0) {
    refs.tabList.replaceChildren();
    renderEmpty(view);
    return;
  }

  refs.emptyState.hidden = true;
  refs.tabList.hidden = false;

  const previousScroll = refs.tabList.scrollTop;
  const active = document.activeElement;
  const focusKey = active instanceof HTMLElement && active.dataset.focusKey ? active.dataset.focusKey : null;

  const fragment = document.createDocumentFragment();
  for (const tab of view.tabs) fragment.append(buildRow(tab));
  refs.tabList.replaceChildren(fragment);
  refs.tabList.scrollTop = previousScroll;

  if (focusKey) {
    const selector = `[data-focus-key="${focusKey.replace(/"/g, '\\"')}"]`;
    const next = refs.tabList.querySelector(selector);
    if (next instanceof HTMLElement && !next.disabled) {
      next.focus({ preventScroll: true });
    }
  }
}

function render() {
  if (!snapshot) return;
  const view = derive();
  renderSummary(view);
  renderControls(view);
  renderList(view);
}

function renderUnavailable() {
  snapshot = null;
  refs.limitDec.disabled = true;
  refs.limitInc.disabled = true;
  for (const input of refs.modeInputs) input.disabled = true;
  refs.headline.textContent = 'Couldn’t read this window.';
  refs.summaryText.textContent = 'Close the popup and open Tab Overflow again.';
  refs.countChip.textContent = '—';
  refs.countChip.dataset.over = 'false';
  refs.emptyState.hidden = false;
  refs.tabList.hidden = true;
  refs.emptyTitle.textContent = 'No snapshot available.';
  refs.emptyCopy.textContent = 'The background worker did not answer. Try reopening the popup.';
}

// ---------------------------------------------------------------------------
// Toast + undo
// ---------------------------------------------------------------------------

function hideToast() {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastUndoTarget = null;
  undoBusy = false;
  refs.toast.classList.remove('is-visible');
  refs.toast.hidden = true;
  refs.toastUndo.hidden = true;
  refs.toastUndo.disabled = false;
  refs.app.classList.remove('has-toast');
}

function showToast({ message, undo = null, duration = 5000 }) {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastUndoTarget = undo;
  undoBusy = false;
  refs.toastText.textContent = message;
  refs.toastUndo.hidden = !undo;
  refs.toastUndo.disabled = false;
  refs.toast.style.setProperty('--toast-ms', `${duration}ms`);
  refs.app.classList.add('has-toast');
  refs.toast.hidden = false;
  refs.toast.classList.remove('is-visible');
  void refs.toast.offsetWidth; // restart enter + timer animations
  refs.toast.classList.add('is-visible');

  toastTimer = window.setTimeout(() => {
    toastTimer = null;
    hideToast();
  }, duration);
}

async function undoLastClose() {
  const undo = toastUndoTarget;
  if (!undo || undoBusy) return;
  undoBusy = true;
  refs.toastUndo.disabled = true;

  const response = await sendMessage({ type: MSG.REOPEN_TAB, tab: undo });
  if (response && response.ok) {
    hideToast();
    announce('Tab reopened');
    await refreshSnapshot();
  } else {
    undoBusy = false;
    showToast({ message: 'Couldn’t reopen that tab.', duration: 3000 });
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function changeLimit(delta) {
  if (!snapshot || savingLimit) return;
  const current = snapshot.limit;
  const next = clampLimit(current + delta);
  if (next === current) return;

  savingLimit = true;
  pendingLimit = next;
  snapshot.limit = next; // optimistic
  render();

  const response = await sendMessage({ type: MSG.SET_LIMIT, limit: next });
  savingLimit = false;
  pendingLimit = null;

  if (!response || !response.ok) {
    showToast({ message: 'Couldn’t save the limit. Try again.', duration: 3000 });
  } else if (next > current) {
    announce(`Tab limit raised to ${next}`);
  } else {
    announce(`Tab limit lowered to ${next}`);
  }
  await refreshSnapshot();
}

async function setMode(nextMode) {
  if (!snapshot || savingMode) return;
  if (nextMode !== MODES.BANNER && nextMode !== MODES.NOTIFICATION) return;
  if (snapshot.mode === nextMode) return;

  savingMode = true;
  pendingMode = nextMode;
  snapshot.mode = nextMode; // optimistic
  render();

  const response = await sendMessage({ type: MSG.SET_MODE, mode: nextMode });
  savingMode = false;
  pendingMode = null;

  if (!response || !response.ok) {
    snapshot.mode = nextMode === MODES.BANNER ? MODES.NOTIFICATION : MODES.BANNER;
    showToast({ message: 'Couldn’t save the reminder style.', duration: 3000 });
    render();
  } else {
    announce(
      nextMode === MODES.BANNER
        ? 'Reminders will appear in a banner on the page'
        : 'Reminders will arrive as desktop notifications',
    );
  }
  await refreshSnapshot();
}

async function toggleTheme() {
  if (!snapshot || savingTheme) return;
  const current = normalizeTheme(snapshot.theme);
  const next = current === THEMES.DARK ? THEMES.LIGHT : THEMES.DARK;

  savingTheme = true;
  pendingTheme = next;
  snapshot.theme = next; // optimistic
  render();

  const response = await sendMessage({ type: MSG.SET_THEME, theme: next });
  savingTheme = false;
  pendingTheme = null;

  if (!response || !response.ok) {
    snapshot.theme = current;
    applyTheme(current);
    showToast({ message: 'Couldn’t save the theme. Try again.', duration: 3000 });
    render();
  } else {
    announce(next === THEMES.DARK ? 'Dark mode on' : 'Light mode on');
  }
  await refreshSnapshot();
}

function rememberHandledClose(requestId) {
  if (!requestId) return;
  handledCloseRequests.add(requestId);
  window.setTimeout(() => handledCloseRequests.delete(requestId), 10_000);
}

function makeCloseRequestId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function applyCloseSuccess({ tabId, title, undo, requestId }) {
  if (requestId && handledCloseRequests.has(requestId)) return;
  if (requestId) rememberHandledClose(requestId);
  closingIds.delete(tabId);

  const label = title || undo?.title || 'Untitled tab';
  if (undo && undo.reopenable) {
    const undoPayload = {
      url: undo.url,
      title: label,
      index: undo.index,
      windowId: undo.windowId,
      openedAt: Number.isFinite(undo.openedAt) ? undo.openedAt : null,
      reopenable: true,
    };
    showToast({
      message: `Closed “${label}”`,
      undo: undoPayload,
      duration: UNDO_WINDOW_MS,
    });
  } else {
    showToast({
      message: `Closed “${label}” — this browser page can’t be reopened.`,
      undo: null,
      duration: 3200,
    });
  }
  announce(`Closed ${label}`);
  refreshSnapshot();
}

async function closeTab(tab, button) {
  if (closingIds.has(tab.id)) return;
  closingIds.add(tab.id);
  button.disabled = true;

  const requestId = makeCloseRequestId();
  const response = await sendMessage({ type: MSG.CLOSE_TAB, tabId: tab.id, requestId });

  if (response && response.ok) {
    applyCloseSuccess({
      tabId: tab.id,
      title: response.undo?.title || tab.title,
      undo: response.undo,
      requestId: response.requestId || requestId,
    });
    return;
  }

  // Closing the active tab can sever the direct reply channel on some Chrome
  // versions even though the tab was removed. The worker also broadcasts
  // TAB_CLOSED, so give that broadcast a moment before reporting an error.
  window.setTimeout(() => {
    if (handledCloseRequests.has(requestId)) return;
    closingIds.delete(tab.id);
    button.disabled = false;
    showToast({ message: 'Couldn’t close that tab. Try again.', duration: 3000 });
    refreshSnapshot();
  }, 400);
}

async function openTab(tabId) {
  const response = await sendMessage({ type: MSG.ACTIVATE_TAB, tabId });
  if (response && response.ok) {
    // An action popup closes when the active tab changes; a fallback review
    // window has to close itself.
    window.close();
  } else {
    showToast({ message: 'Couldn’t switch to that tab. Try again.', duration: 3000 });
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function bindEvents() {
  refs.themeToggle.addEventListener('click', toggleTheme);
  refs.limitDec.addEventListener('click', () => changeLimit(-1));
  refs.limitInc.addEventListener('click', () => changeLimit(1));

  for (const input of refs.modeInputs) {
    input.addEventListener('change', () => {
      if (input.checked) setMode(input.value);
    });
  }

  refs.toastUndo.addEventListener('click', undoLastClose);

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === MSG.TAB_CLOSED) {
      if (message.windowId !== targetWindowId) return;
      applyCloseSuccess({
        tabId: message.tabId,
        title: message.undo?.title || message.title,
        undo: message.undo,
        requestId: message.requestId,
      });
      return;
    }
    if (message.type !== MSG.STATE_CHANGED) return;
    if (
      message.windowId !== null &&
      message.windowId !== undefined &&
      message.windowId !== targetWindowId
    ) {
      return;
    }
    scheduleRefresh();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    if (changes[STORAGE_KEYS.THEME]) {
      const next = normalizeTheme(changes[STORAGE_KEYS.THEME].newValue);
      if (!savingTheme) {
        if (snapshot) snapshot.theme = next;
        applyTheme(next);
      }
      return;
    }
    if (changes[STORAGE_KEYS.LIMIT] || changes[STORAGE_KEYS.MODE]) scheduleRefresh();
  });
}

async function init() {
  bindEvents();
  // Paint immediately from cached theme/snapshot, and start the worker request
  // in parallel so nothing blocks the popup from appearing.
  loadInitialTheme();
  const targetReady = initTargetWindow();
  refreshSnapshot();
  targetReady.then(() => {
    if (snapshot) return;
    const cached = readCachedSnapshot(targetWindowId);
    if (cached) {
      snapshot = cached;
      render();
    }
  });
  // Keep relative ages ("opened 2m ago") fresh while the popup stays open.
  window.setInterval(() => {
    if (snapshot) render();
  }, 30_000);
}

init();
