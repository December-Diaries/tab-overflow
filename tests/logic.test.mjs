import test from 'node:test';
import assert from 'node:assert/strict';

import {
  badgePresentation,
  badgeText,
  blankWindowState,
  buildTabList,
  canHostBanner,
  canRemindOnTab,
  clampLimit,
  countedTabs,
  domainFromUrl,
  excessCount,
  formatOpenedAge,
  hostFromUrl,
  isRestrictedPage,
  markOverLimit,
  nextEpisode,
  normalizeMode,
  normalizeTheme,
  notificationContent,
  notificationIdForWindow,
  ordinal,
  shouldRestartEpisode,
  windowIdFromNotificationId,
} from '../lib/logic.js';
import { MODES } from '../lib/constants.js';

const tab = (id, extra = {}) => ({
  id,
  windowId: 1,
  index: id,
  title: `Tab ${id}`,
  url: `https://example${id}.com/page`,
  pinned: false,
  active: false,
  ...extra,
});

test('clampLimit keeps limits inside 1..99 and falls back for junk', () => {
  assert.equal(clampLimit(7), 7);
  assert.equal(clampLimit('12'), 12);
  assert.equal(clampLimit(0), 1);
  assert.equal(clampLimit(-4), 1);
  assert.equal(clampLimit(1000), 99);
  assert.equal(clampLimit('abc'), 7);
  assert.equal(clampLimit(undefined), 7);
  assert.equal(clampLimit(3.9), 3);
  assert.equal(clampLimit(null), 7);
});

test('normalizeMode only accepts banner or notification', () => {
  assert.equal(normalizeMode('banner'), MODES.BANNER);
  assert.equal(normalizeMode('notification'), MODES.NOTIFICATION);
  assert.equal(normalizeMode('email'), MODES.BANNER);
  assert.equal(normalizeMode(undefined), MODES.BANNER);
});

test('normalizeTheme only accepts light or dark', () => {
  assert.equal(normalizeTheme('dark'), 'dark');
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('system'), 'light');
  assert.equal(normalizeTheme(''), 'light');
  assert.equal(normalizeTheme(undefined), 'light');
  assert.equal(normalizeTheme(null), 'light');
});

test('pinned tabs are excluded from counted tabs', () => {
  const tabs = [tab(1), tab(2, { pinned: true }), tab(3, { pinned: true }), tab(4)];
  assert.equal(countedTabs(tabs).length, 2);
  assert.equal(countedTabs(tabs).map((t) => t.id).join(','), '1,4');
  assert.equal(excessCount(10, 7), 3);
  assert.equal(excessCount(7, 7), 0);
  assert.equal(excessCount(2, 7), 0);
});

test('badge hides at zero, shows exact counts, caps at 99+', () => {
  assert.equal(badgeText(0), '');
  assert.equal(badgeText(-1), '');
  assert.equal(badgeText(1), '1');
  assert.equal(badgeText(99), '99');
  assert.equal(badgeText(100), '99+');
  assert.equal(badgeText(250), '99+');
});

test('badge is black when calm and silver when over limit', () => {
  const calm = badgePresentation(7, 7);
  assert.equal(calm.over, false);
  assert.equal(calm.text, '7');
  assert.equal(calm.background, '#111111');
  assert.equal(calm.textColor, '#F7F5EA');

  const over = badgePresentation(10, 7);
  assert.equal(over.over, true);
  assert.equal(over.text, '10');
  assert.equal(over.background, '#C4C6CC');
  assert.equal(over.textColor, '#111111');
});

test('oldest-first list puts legacy tabs first, then tracked tabs by openedAt, stable on ties', () => {
  const now = 1_000_000;
  const tabs = [
    tab(9, { title: 'Known newest' }),
    tab(4, { title: 'Legacy low id' }),
    tab(12, { title: 'Legacy high id' }),
    tab(5, { title: 'Pinned', pinned: true }),
    tab(7, { title: 'Known older' }),
    tab(8, { title: 'Known tie A' }),
    tab(6, { title: 'Known tie B' }),
  ];
  const openedAt = {
    9: now - 1000,
    7: now - 300_000,
    8: now - 180_000,
    6: now - 180_000,
  };
  const list = buildTabList(tabs, openedAt, now);
  assert.deepEqual(
    list.map((t) => t.title),
    ['Legacy low id', 'Legacy high id', 'Known older', 'Known tie B', 'Known tie A', 'Known newest'],
  );
  assert.equal(list.length, 6);
  assert.equal(list[0].ageLabel, 'opened earlier');
  assert.equal(list[2].ageLabel, 'opened 5m ago');
  assert.equal(list[5].ageLabel, 'opened just now');
});

test('markOverLimit flags only the newest tabs beyond the limit', () => {
  const tabs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => tab(id));
  const openedAt = Object.fromEntries(tabs.map((t, i) => [t.id, 1000 + i * 1000]));
  const list = markOverLimit(buildTabList(tabs, openedAt, 100_000), 7);
  assert.deepEqual(
    list.filter((t) => t.isOver).map((t) => t.id),
    [8, 9, 10],
  );
  assert.deepEqual(
    list.filter((t) => !t.isOver).map((t) => t.id),
    [1, 2, 3, 4, 5, 6, 7],
  );
  assert.equal(list[0].isOldest, true);
  assert.equal(list[1].isOldest, false);

  const tight = markOverLimit(buildTabList(tabs.slice(0, 3), openedAt, 100_000), 7);
  assert.equal(tight.some((t) => t.isOver), false);
});

test('age labels read naturally across scales', () => {
  const now = 10_000_000_000;
  assert.equal(formatOpenedAge(null, now), 'opened earlier');
  assert.equal(formatOpenedAge(now - 5_000, now), 'opened just now');
  assert.equal(formatOpenedAge(now - 45_000, now), 'opened 45s ago');
  assert.equal(formatOpenedAge(now - 60_000, now), 'opened 1m ago');
  assert.equal(formatOpenedAge(now - 2 * 3600_000, now), 'opened 2h ago');
  assert.equal(formatOpenedAge(now - 3 * 86400_000, now), 'opened 3d ago');
  assert.equal(formatOpenedAge(now - 45 * 86400_000, now), 'opened 1mo ago');
  assert.equal(formatOpenedAge(now - 400 * 86400_000, now), 'opened 1y ago');
});

test('domain and host extraction handle web and browser URLs', () => {
  assert.equal(domainFromUrl('https://www.github.com/a/b'), 'github.com');
  assert.equal(domainFromUrl('http://localhost:3000/x'), 'localhost');
  assert.equal(domainFromUrl('file:///tmp/x.pdf'), 'Local file');
  assert.equal(domainFromUrl('chrome://newtab/'), 'Browser page');
  assert.equal(domainFromUrl('edge://settings'), 'Browser page');
  assert.equal(domainFromUrl('not a url'), '');
  assert.equal(domainFromUrl(''), '');
  assert.equal(hostFromUrl('https://www.figma.com/file/1'), 'www.figma.com');
  assert.equal(hostFromUrl('chrome://extensions'), '');
});

test('only http(s) pages can host the banner', () => {
  assert.equal(canHostBanner('https://fieldnotes.press/x'), true);
  assert.equal(canHostBanner('http://localhost:3000'), true);
  assert.equal(canHostBanner('chrome://newtab/'), false);
  assert.equal(canHostBanner('chrome://extensions'), false);
  assert.equal(canHostBanner('edge://settings'), false);
  assert.equal(canHostBanner('file:///Users/me/a.pdf'), false);
  assert.equal(canHostBanner('chrome-extension://abcdef/pdf/index.html?file=x.pdf'), false);
  assert.equal(canHostBanner('about:blank'), false);
  assert.equal(isRestrictedPage('https://ok.test'), false);
  assert.equal(isRestrictedPage('chrome://newtab'), true);
});

test('reminder eligibility accepts web pages and loading web targets, not New Tab placeholders or restricted pages', () => {
  assert.equal(canRemindOnTab({ url: 'https://example.com/a', status: 'complete' }), true);
  assert.equal(canRemindOnTab({ url: 'https://example.com/a', status: 'loading' }), true);
  assert.equal(canRemindOnTab({ url: '', pendingUrl: 'https://example.com/a', status: 'loading' }), true);
  assert.equal(canRemindOnTab({ url: 'chrome://newtab/', status: 'complete' }), false);
  assert.equal(canRemindOnTab({ url: 'chrome://newtab/', pendingUrl: '', status: 'loading' }), false);
  assert.equal(canRemindOnTab({ url: '', pendingUrl: 'chrome://newtab/', status: 'loading' }), false);
  assert.equal(canRemindOnTab({ url: '', pendingUrl: '', status: 'loading' }), false);
  assert.equal(canRemindOnTab({ url: 'chrome://settings', status: 'complete' }), false);
  assert.equal(canRemindOnTab({ url: 'edge://extensions', status: 'complete' }), false);
  assert.equal(canRemindOnTab({ url: 'file:///tmp/a.pdf', status: 'complete' }), false);
  assert.equal(canRemindOnTab({ url: 'about:blank', status: 'complete' }), false);
  assert.equal(canRemindOnTab(null), false);
});

test('notification copy uses the locked wording and handles singular', () => {
  assert.deepEqual(notificationContent(10, 3), {
    title: '10 tabs open \u2014 3 over your limit',
    message: 'Oldest first. Close what you don\u2019t need, one at a time.',
    button: 'Review tabs',
  });
  assert.equal(notificationContent(8, 1).title, '8 tabs open \u2014 1 over your limit');
});

test('notification ids round-trip window ids', () => {
  assert.equal(notificationIdForWindow(42), 'tab-overflow:window:42');
  assert.equal(windowIdFromNotificationId('tab-overflow:window:42'), 42);
  assert.equal(windowIdFromNotificationId('tab-overflow:window:-5'), -5);
  assert.equal(windowIdFromNotificationId('nope'), null);
  assert.equal(windowIdFromNotificationId(null), null);
});

test('episode starts on crossing, updates while over, ends under the limit', () => {
  const first = nextEpisode({ over: false, dismissed: false }, { count: 8, limit: 7 });
  assert.equal(first.transition, 'started');
  assert.equal(first.state.over, true);
  assert.equal(first.state.dismissed, false);
  assert.equal(first.state.overCount, 1);

  const again = nextEpisode(first.state, { count: 10, limit: 7 });
  assert.equal(again.transition, 'updated');
  assert.equal(again.state.over, true);
  assert.equal(again.state.overCount, 3);

  const still = nextEpisode(again.state, { count: 8, limit: 7 });
  assert.equal(still.transition, 'updated');
  assert.equal(still.state.over, true);

  const ended = nextEpisode(still.state, { count: 7, limit: 7 });
  assert.equal(ended.transition, 'ended');
  assert.equal(ended.state.over, false);
  assert.equal(ended.state.dismissed, false);
  assert.equal(ended.state.overCount, 0);

  const quiet = nextEpisode(ended.state, { count: 5, limit: 7 });
  assert.equal(quiet.transition, 'none');
});

test('dismissal persists within an episode and resets on the next crossing', () => {
  const started = nextEpisode(blankWindowState(), { count: 9, limit: 7 });
  assert.equal(started.transition, 'started');

  const dismissed = { ...started.state, dismissed: true };
  const updated = nextEpisode(dismissed, { count: 11, limit: 7 });
  assert.equal(updated.transition, 'updated');
  assert.equal(updated.state.dismissed, true);

  const ended = nextEpisode(updated.state, { count: 6, limit: 7 });
  assert.equal(ended.transition, 'ended');
  assert.equal(ended.state.dismissed, false);

  const next = nextEpisode(ended.state, { count: 8, limit: 7 });
  assert.equal(next.transition, 'started');
  assert.equal(next.state.dismissed, false);
});

test('lowering the limit under the current count starts an episode; raising ends one', () => {
  const calm = { over: false, dismissed: false };
  const lowered = nextEpisode(calm, { count: 8, limit: 6 });
  assert.equal(lowered.transition, 'started');
  assert.equal(lowered.state.over, true);
  assert.equal(lowered.state.dismissed, false);

  const raised = nextEpisode(lowered.state, { count: 8, limit: 9 });
  assert.equal(raised.transition, 'ended');
  assert.equal(raised.state.over, false);
});

test('switching mode or lowering the limit restarts an active, unended episode', () => {
  const over = nextEpisode({ over: false, dismissed: false }, { count: 10, limit: 7 }).state;
  const dismissed = { ...over, dismissed: true, mode: MODES.BANNER, limit: 7 };

  // Switching reminder style mid-episode starts a fresh, un-dismissed episode.
  assert.equal(shouldRestartEpisode(dismissed, { count: 10, limit: 7, mode: MODES.NOTIFICATION }), true);
  assert.equal(shouldRestartEpisode(dismissed, { count: 10, limit: 7, mode: MODES.BANNER }), false);
  // Lowering the limit under the count does as well.
  assert.equal(shouldRestartEpisode(dismissed, { count: 10, limit: 6, mode: MODES.BANNER }), true);
  // Raising the limit, being under the limit, or not being in an episode does not.
  assert.equal(shouldRestartEpisode(dismissed, { count: 10, limit: 8, mode: MODES.BANNER }), false);
  assert.equal(shouldRestartEpisode(dismissed, { count: 5, limit: 6, mode: MODES.NOTIFICATION }), false);
  assert.equal(shouldRestartEpisode({ over: false, mode: MODES.BANNER, limit: 7 }, { count: 8, limit: 7, mode: MODES.NOTIFICATION }), false);

  // Feeding a restarted episode through nextEpisode yields 'started' with dismissal cleared.
  const restarted = nextEpisode(
    { ...dismissed, over: false, dismissed: false, mode: MODES.NOTIFICATION },
    { count: 10, limit: 7, existing: { ...dismissed, mode: MODES.NOTIFICATION } },
  );
  assert.equal(restarted.transition, 'started');
  assert.equal(restarted.state.over, true);
  assert.equal(restarted.state.dismissed, false);
  assert.equal(restarted.state.mode, MODES.NOTIFICATION);
});

test('ordinal formats edge cases', () => {
  assert.equal(ordinal(1), '1st');
  assert.equal(ordinal(2), '2nd');
  assert.equal(ordinal(3), '3rd');
  assert.equal(ordinal(4), '4th');
  assert.equal(ordinal(11), '11th');
  assert.equal(ordinal(12), '12th');
  assert.equal(ordinal(13), '13th');
  assert.equal(ordinal(21), '21st');
  assert.equal(ordinal(102), '102nd');
});
