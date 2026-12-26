// Pure helpers shared by the service worker, popup, and tests.
// Nothing in here touches chrome.* so it runs in Node unchanged.

import {
  BADGE_COLORS,
  BADGE_MAX,
  DEFAULT_LIMIT,
  DEFAULT_MODE,
  MAX_LIMIT,
  MIN_LIMIT,
  MODES,
  NOTIFICATION_BODY,
  NOTIFICATION_BUTTON,
  THEMES,
} from './constants.js';

export function clampLimit(value, fallback = DEFAULT_LIMIT) {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(n)));
}

export function normalizeMode(value) {
  return value === MODES.NOTIFICATION ? MODES.NOTIFICATION : MODES.BANNER;
}

export function normalizeTheme(value) {
  return value === THEMES.DARK ? THEMES.DARK : THEMES.LIGHT;
}

export function isCountedTab(tab) {
  return Boolean(tab) && !tab.pinned;
}

export function countedTabs(tabs) {
  return (tabs || []).filter(isCountedTab);
}

export function excessCount(count, limit) {
  return Math.max(0, count - limit);
}

export function isOverLimit(count, limit) {
  return count > limit;
}

export function badgeText(count) {
  if (!Number.isFinite(count) || count <= 0) return '';
  if (count > BADGE_MAX) return `${BADGE_MAX}+`;
  return String(Math.trunc(count));
}

export function badgePresentation(count, limit) {
  const over = count > limit;
  const palette = over ? BADGE_COLORS.over : BADGE_COLORS.calm;
  return {
    text: badgeText(count),
    over,
    background: palette.background,
    textColor: palette.text,
  };
}

/**
 * Oldest-first ordering for counted tabs.
 *
 * - Tabs with a recorded openedAt come after "legacy" tabs that were already
 *   open before the extension could track them.
 * - Legacy tabs are ordered by ascending tab id (older Chrome tabs have lower
 *   ids), and their age is shown as "opened earlier" rather than invented.
 * - Ties break on ascending tab id so the order never flickers.
 *
 * The last `count - limit` tabs in this order are the over-limit tabs.
 */
export function buildTabList(tabs, openedAt = {}, now = Date.now()) {
  const counted = countedTabs(tabs).map((tab) => {
    const raw = openedAt[String(tab.id)];
    const stamp = Number.isFinite(raw) ? raw : null;
    return {
      id: tab.id,
      windowId: tab.windowId,
      index: tab.index,
      title: tab.title || tab.url || tab.pendingUrl || 'Untitled tab',
      url: tab.url || tab.pendingUrl || '',
      favIconUrl: tab.favIconUrl || '',
      pinned: false,
      active: Boolean(tab.active),
      openedAt: stamp,
    };
  });

  counted.sort((a, b) => {
    if (a.openedAt === null && b.openedAt === null) return a.id - b.id;
    if (a.openedAt === null) return -1;
    if (b.openedAt === null) return 1;
    if (a.openedAt !== b.openedAt) return a.openedAt - b.openedAt;
    return a.id - b.id;
  });

  return counted.map((tab, index) => ({
    ...tab,
    ageLabel: formatOpenedAge(tab.openedAt, now),
  }));
}

/** Adds the isOver flag once the limit is known. */
export function markOverLimit(tabList, limit) {
  const overCount = Math.max(0, tabList.length - Math.max(0, limit));
  const overFrom = tabList.length - overCount;
  return tabList.map((tab, index) => ({
    ...tab,
    isOver: index >= overFrom,
    isOldest: index === 0,
  }));
}

export function formatOpenedAge(openedAt, now = Date.now()) {
  if (!Number.isFinite(openedAt)) return 'opened earlier';
  const diff = Math.max(0, now - openedAt);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return 'opened just now';
  if (sec < 60) return `opened ${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `opened ${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `opened ${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `opened ${day}d ago`;
  const month = Math.floor(day / 30);
  if (month < 12) return `opened ${month}mo ago`;
  const year = Math.floor(day / 365);
  return `opened ${year}y ago`;
}

export function domainFromUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.hostname.replace(/^www\./i, '');
    }
    if (u.protocol === 'file:') return 'Local file';
    if (u.protocol === 'chrome:' || u.protocol === 'edge:' || u.protocol === 'about:') {
      return 'Browser page';
    }
    if (u.protocol === 'chrome-extension:' || u.protocol === 'extension:') {
      return 'Extension';
    }
    return u.protocol.replace(/:$/, '');
  } catch {
    return '';
  }
}

export function hostFromUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname;
  } catch {
    // invalid URL
  }
  return '';
}

export function tabAgeMs(tab, openedAt = {}, now = Date.now()) {
  const stamp = openedAt[String(tab.id)];
  return Number.isFinite(stamp) ? Math.max(0, now - stamp) : null;
}

/**
 * Only ordinary web pages can host the in-page banner. Everything else
 * (chrome://, edge://, New Tab, the Web Store, PDF viewer, file://, view-source)
 * falls back to a desktop notification.
 */
export function canHostBanner(url) {
  return /^https?:\/\//i.test(url || '');
}

/**
 * Reminders only fire from the same tab state in both modes: the active tab
 * must be an ordinary web page, or a tab currently loading one. Transient
 * New Tab / blank tabs and browser-internal pages are skipped until they
 * become a web page.
 */
export function canRemindOnTab(tab) {
  if (!tab) return false;
  if (canHostBanner(tab.url)) return true;
  return tab.status === 'loading' && canHostBanner(tab.pendingUrl);
}

export function isRestrictedPage(url) {
  return !canHostBanner(url);
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return count === 1 ? singular : plural;
}

export function notificationContent(count, over) {
  return {
    title: `${count} ${pluralize(count, 'tab')} open \u2014 ${over} over your limit`,
    message: NOTIFICATION_BODY,
    button: NOTIFICATION_BUTTON,
  };
}

export function notificationIdForWindow(windowId) {
  return `tab-overflow:window:${windowId}`;
}

export function windowIdFromNotificationId(id) {
  const match = /^tab-overflow:window:(-?\d+)$/.exec(String(id || ''));
  return match ? Number(match[1]) : null;
}

export function blankWindowState(limit = DEFAULT_LIMIT, mode = DEFAULT_MODE) {
  return {
    over: false,
    dismissed: false,
    count: 0,
    overCount: 0,
    limit,
    mode,
    bannerTabId: null,
    notificationId: null,
    notifiedSignature: null,
  };
}

/**
 * Episode transition.
 *
 * An episode starts when the count moves from within the limit to over it.
 * It continues while the count stays over, even as tabs come and go, and ends
 * the moment the count is back at or under the limit.
 *
 * prev = { over, dismissed }. Returns { state, transition } where transition is
 * one of: 'started' | 'updated' | 'ended' | 'none'.
 */
export function nextEpisode(prev, { count, limit, existing = {} }) {
  const wasOver = Boolean(prev?.over);
  const over = count > limit;
  const overCount = excessCount(count, limit);
  const base = blankWindowState(limit, existing.mode ?? DEFAULT_MODE);

  if (!over) {
    return {
      transition: wasOver ? 'ended' : 'none',
      state: {
        ...base,
        count,
        overCount: 0,
        limit,
      },
    };
  }

  if (!wasOver) {
    return {
      transition: 'started',
      state: {
        ...base,
        over: true,
        count,
        overCount,
        limit,
      },
    };
  }

  return {
    transition: 'updated',
    state: {
      ...base,
      ...existing,
      over: true,
      dismissed: Boolean(prev.dismissed),
      count,
      overCount,
      limit,
    },
  };
}

/**
 * Whether an already-active episode should be restarted (fresh, un-dismissed,
 * reminded immediately) because the user explicitly changed the reminder
 * style or lowered the limit under the current count.
 */
export function shouldRestartEpisode(prev, { count, limit, mode }) {
  if (!prev?.over || count <= limit) return false;
  const modeSwitch = Boolean(prev.mode && mode && prev.mode !== mode);
  const limitLowered = limit < prev.limit;
  return modeSwitch || limitLowered;
}

/** Formats a number as an English ordinal for UI copy like "8th". */
export function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}
