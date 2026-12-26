// Tab Overflow — desktop reminder card controller.
//
// Used by Notification mode (kind=notification) and by Banner mode as a
// banner-styled fallback card on pages that cannot host the in-page banner
// (blank New Tab, browser-internal pages, PDF viewers, …).

import {
  DEFAULT_THEME,
  MSG,
  NOTIFICATION_BODY,
  STORAGE_KEYS,
} from '../lib/constants.js';
import { normalizeTheme, notificationContent } from '../lib/logic.js';

const params = new URLSearchParams(window.location.search);
const requestedWindow = params.get('windowId');
let targetWindowId =
  requestedWindow !== null && /^\d+$/.test(requestedWindow) ? Number(requestedWindow) : null;
const kind = params.get('kind') === 'banner' ? 'banner' : 'notification';

const refs = {
  card: document.getElementById('card'),
  kicker: document.getElementById('kicker'),
  meta: document.getElementById('meta'),
  close: document.getElementById('close'),
  content: document.getElementById('content'),
  title: document.getElementById('title'),
  body: document.getElementById('body'),
  review: document.getElementById('review'),
  dismiss: document.getElementById('dismiss'),
  hint: document.getElementById('hint'),
};

let snapshot = null;
let refreshing = false;
let refreshAgain = false;
let busy = false;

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

function applyTheme(theme) {
  const next = normalizeTheme(theme);
  document.documentElement.dataset.theme = next;
  try {
    window.localStorage.setItem('tabOverflowTheme', next);
  } catch {
    // synced setting still applies
  }
}

async function loadInitialTheme() {
  let theme = normalizeTheme(window.localStorage.getItem('tabOverflowTheme') || DEFAULT_THEME);
  try {
    const stored = await chrome.storage.sync.get({ [STORAGE_KEYS.THEME]: DEFAULT_THEME });
    theme = normalizeTheme(stored[STORAGE_KEYS.THEME]);
  } catch {
    // keep cached value
  }
  applyTheme(theme);
}

function setKind(nextKind) {
  document.body.dataset.kind = nextKind;
  refs.card.dataset.kind = nextKind;
}

function render() {
  if (!snapshot) return;
  const { count, limit, theme, overCount } = snapshot;
  const over = Math.max(0, overCount || 0);
  setKind(kind);
  applyTheme(theme);

  if (kind === 'notification') {
    const content = notificationContent(count, over);
    refs.kicker.textContent = 'Tab Overflow';
    refs.meta.textContent = '';
    refs.title.textContent = content.title;
    refs.body.textContent = NOTIFICATION_BODY;
    refs.review.textContent = content.button;
    refs.hint.textContent = 'Desktop notification';
    document.title = `${content.title} \u00B7 Tab Overflow`;
  } else {
    refs.kicker.textContent = 'Tab Overflow';
    refs.meta.textContent = `/ ${count} open / limit ${limit}`;
    refs.title.textContent = 'A little crowded in here.';
    const strong = document.createElement('strong');
    strong.textContent = `${over} ${over === 1 ? 'tab' : 'tabs'} over your limit.`;
    refs.body.replaceChildren(
      strong,
      document.createTextNode(' Review them oldest first and close what you don\u2019t need.'),
    );
    refs.review.textContent = 'Review oldest tabs';
    refs.hint.textContent = 'Oldest first \u00B7 close one by one';
    document.title = `Tab Overflow \u2014 ${count} open, limit ${limit}`;
  }
}

async function refresh() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  try {
    const response = await sendMessage({ type: MSG.GET_SNAPSHOT, windowId: targetWindowId });
    if (response && response.ok) {
      snapshot = response;
      if (targetWindowId === null) targetWindowId = response.windowId;
      render();
    }
  } finally {
    refreshing = false;
  }
  if (refreshAgain) {
    refreshAgain = false;
    refresh();
  }
}

function requestReview() {
  if (busy) return;
  busy = true;
  refs.review.disabled = true;
  sendMessage({ type: MSG.REMINDER_REVIEW, windowId: targetWindowId });
  // Background marks the episode dismissed and closes this card window.
  window.setTimeout(() => {
    busy = false;
    refs.review.disabled = false;
  }, 1800);
}

function requestDismiss() {
  if (busy) return;
  busy = true;
  sendMessage({ type: MSG.REMINDER_DISMISS, windowId: targetWindowId }).then((response) => {
    busy = false;
    if (!response || !response.ok) window.close();
  });
  window.setTimeout(() => {
    busy = false;
  }, 1500);
}

refs.review.addEventListener('click', (event) => {
  event.stopPropagation();
  requestReview();
});
refs.dismiss.addEventListener('click', (event) => {
  event.stopPropagation();
  requestDismiss();
});
refs.close.addEventListener('click', (event) => {
  event.stopPropagation();
  requestDismiss();
});
refs.content.addEventListener('click', () => requestReview());

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') requestDismiss();
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== MSG.STATE_CHANGED) return;
  if (
    message.windowId !== null &&
    message.windowId !== undefined &&
    message.windowId !== targetWindowId
  ) {
    return;
  }
  refresh();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync') return;
  if (changes[STORAGE_KEYS.THEME]) {
    applyTheme(changes[STORAGE_KEYS.THEME].newValue);
  }
  if (changes[STORAGE_KEYS.MODE] || changes[STORAGE_KEYS.LIMIT]) refresh();
});

async function init() {
  setKind(kind);
  await Promise.allSettled([loadInitialTheme(), refresh()]);
  window.setInterval(refresh, 10_000);
}

init();
