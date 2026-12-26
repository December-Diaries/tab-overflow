// Tab Overflow — end-to-end test in real Chromium with the unpacked extension.
//
// Run with: npx playwright install chromium && npm run e2e
// Optional: CHROME_PATH=/path/to/chrome npm run e2e
//
// The test starts a local fixture server, maps *.test hosts to it, loads the
// extension into a persistent context, and drives real tabs, the service
// worker, banners, notifications, and the popup document.

import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = process.env.EXT_DIR
  ? path.resolve(process.env.EXT_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROFILE_PREFIX = path.join(os.tmpdir(), 'tab-overflow-e2e-');
const SHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '';

const TITLES = {
  'alpha.test/': 'Alpha planning notes',
  'beta.test/': 'Beta reading list',
  'gamma.test/': 'Gamma recipe box',
  'delta.test/': 'Delta travel board',
  'epsilon.test/': 'Epsilon budget sheet',
  'zeta.test/': 'Zeta design review',
  'eta.test/': 'Eta meeting notes',
  'theta.test/': 'Theta launch checklist',
  'theta.test/again': 'Theta launch checklist (again)',
  'iota.test/': 'Iota weekend plan',
  'kappa.test/': 'Kappa reading queue',
  'lambda.test/': 'Lambda release notes',
  'mu.test/': 'Mu interview prep',
  'nu.test/': 'Nu garden planner',
  'xi.test/': 'Xi stationery list',
  'strict.test/': 'Strict CSP page',
};

const NOTIFICATION_BODY = 'Oldest first. Close what you don\u2019t need, one at a time.';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description, read, predicate, timeout = 6000) {
  const started = Date.now();
  let last;
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      last = await read();
      lastError = undefined;
      if (predicate(last)) return last;
    } catch (error) {
      lastError = error;
    }
    await sleep(60);
  }
  const detail = lastError
    ? lastError.message
    : JSON.stringify(last)?.slice(0, 800);
  throw new Error(`Timed out waiting for ${description}. Last value: ${detail}`);
}

const steps = [];
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    const ms = Date.now() - started;
    steps.push({ name, ms });
    console.log(`  \u2713 ${name} (${ms}ms)`);
  } catch (error) {
    console.error(`  \u2717 ${name}`);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Fixture server
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  const host = String(req.headers.host || '').split(':')[0];
  let pathname = '/';
  try {
    pathname = new URL(req.url, `http://${host}`).pathname;
  } catch {
    // keep '/'
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  const key = `${host}${pathname}`;
  const title = TITLES[key] || TITLES[`${host}/`] || host;
  const csp =
    host === 'strict.test'
      ? "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:"
      : '';
  const headers = { 'content-type': 'text/html; charset=utf-8' };
  if (csp) headers['content-security-policy'] = csp;
  res.writeHead(200, headers);
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
    <style>body{margin:0;font-family:Georgia,serif;color:#111;background:#fff}main{padding:44px 48px}h1{font-size:40px;margin:0 0 12px}p{font-family:system-ui;color:#555;max-width:620px;line-height:1.6}</style>
    </head><body><main><h1>${title}</h1><p>Tab Overflow fixture page on ${host}.</p></main></body></html>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const PORT = server.address().port;

let profileDir = null;
let context = null;
let sw = null;
let extId = '';
let windowId = null;
const diagnostics = [];

function noteDiagnostic(message) {
  diagnostics.push(message);
  if (diagnostics.length > 80) diagnostics.shift();
}

// ---------------------------------------------------------------------------
// Browser + extension helpers
// ---------------------------------------------------------------------------

const launchOptions = {
  headless: true,
  // Playwright's default headless shell cannot load extensions; the full
  // Chromium build in new headless mode can.
  executablePath: process.env.CHROME_PATH || chromium.executablePath(),
  args: [
    '--no-sandbox',
    '--disable-gpu',
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    `--host-resolver-rules=MAP * 127.0.0.1:${PORT}`,
  ],
  viewport: { width: 1280, height: 800 },
};

async function installSpies() {
  await sw.evaluate(() => {
    // Force the deterministic review window for Review clicks; real action
    // popups are not visible to Playwright.
    chrome.action.openPopup = undefined;
  });
}

const syncSettings = () => sw.evaluate(() => chrome.storage.sync.get(null));
const sessionState = () => sw.evaluate(() => chrome.storage.session.get(null));
const getWindowStates = async () => (await sessionState()).windowStates || {};
const getWindowState = async () => (await getWindowStates())[String(windowId)] || null;
const getOpenedAt = async () => (await sessionState()).tabOpenedAt || {};

const allTabs = () => sw.evaluate(() => chrome.tabs.query({}));
const normalTabs = () => sw.evaluate((wid) => chrome.tabs.query({ windowId: wid }), windowId);
const countedTabs = async () => (await normalTabs()).filter((tab) => !tab.pinned);
const tabByTitle = async (title) => {
  const tabs = await allTabs();
  return tabs.find((tab) => tab.title === title) || null;
};
const activeNormalTab = async () => (await normalTabs()).find((tab) => tab.active) || null;

async function badge() {
  return sw.evaluate(async () => {
    const [text, background, textColor] = await Promise.all([
      chrome.action.getBadgeText({}),
      chrome.action.getBadgeBackgroundColor({}),
      typeof chrome.action.getBadgeTextColor === 'function'
        ? chrome.action.getBadgeTextColor({})
        : Promise.resolve(null),
    ]);
    return { text, background, textColor };
  });
}

async function openTab(host, pathName = '/') {
  const url = `http://${host}${pathName}`;
  const title = TITLES[`${host}${pathName}`] || TITLES[`${host}/`] || host;
  const pagePromise = context.waitForEvent('page');
  // Create the tab already pointing at the target page so the fixture never
  // passes through an intermediate about:blank (which is a restricted page).
  await sw.evaluate(
    async ({ url: target, wid }) => {
      const win = wid === null ? await chrome.windows.getLastFocused({ windowTypes: ['normal'] }) : { id: wid };
      await chrome.tabs.create({ windowId: win.id, url: target, active: true });
    },
    { url, wid: windowId },
  );
  const page = await pagePromise;
  page.on('pageerror', (error) => noteDiagnostic(`page error (${host}): ${error.message}`));
  await waitFor(`tab ${host}${pathName}`, () => tabByTitle(title), Boolean);
  await page.bringToFront();
  return page;
}

async function closeTabByTitle(title) {
  const tab = await tabByTitle(title);
  assert.ok(tab, `Expected an open tab titled "${title}"`);
  await sw.evaluate((id) => chrome.tabs.remove(id), tab.id);
  await waitFor(`tab "${title}" to close`, () => tabByTitle(title), (tabNow) => tabNow === null);
  await waitFor('window evaluation to settle', async () => (await getOpenedAt()), () => true);
  await sleep(120);
}

async function bannerInfo(page) {
  if (!page || page.isClosed()) return { present: false, closed: true };
  return page.evaluate(() => {
    const host = document.querySelector('#tab-overflow-banner-root');
    if (!host || !host.isConnected) return { present: false };
    const root = host.shadowRoot;
    const banner = root?.querySelector('.banner');
    if (!banner) return { present: false };
    const hostStyle = getComputedStyle(host);
    const bannerStyle = getComputedStyle(banner);
    return {
      present: true,
      text: banner.innerText,
      count: root.querySelector('[data-count]')?.textContent,
      over: root.querySelector('[data-over]')?.textContent,
      overMeta: root.querySelector('[data-over-meta]')?.textContent,
      overNoun: root.querySelector('[data-over-noun]')?.textContent,
      limit: root.querySelector('[data-limit]')?.textContent,
      title: root.querySelector('.banner-title')?.textContent,
      hostPosition: hostStyle.position,
      hostTop: hostStyle.top,
      hostZ: hostStyle.zIndex,
      bannerBackground: bannerStyle.backgroundColor,
      titleFont: getComputedStyle(root.querySelector('.banner-title')).fontFamily,
      bodyFont: getComputedStyle(root.querySelector('.banner-body')).fontFamily,
      metaFont: getComputedStyle(root.querySelector('.banner-meta')).fontFamily,
      titleFontSize: getComputedStyle(root.querySelector('.banner-title')).fontSize,
      reviewLabel: root.querySelector('[data-action="review"]')?.textContent,
      dismissLabel: root.querySelector('[data-action="dismiss"]')?.textContent,
    };
  });
}

async function waitBanner(page, predicate = (info) => info.present, description = 'banner') {
  return waitFor(description, () => bannerInfo(page), predicate);
}

async function bannerVisibleOnAnyPage() {
  const results = [];
  for (const page of context.pages()) {
    if (!page.url().startsWith('http')) continue;
    const info = await bannerInfo(page).catch(() => ({ present: false }));
    if (info.present) results.push({ url: page.url(), info });
  }
  return results;
}

async function popupState(popup) {
  return popup.evaluate(() => {
    const rows = [...document.querySelectorAll('.tab-row')].map((row) => ({
      title: row.querySelector('.row-title')?.textContent || '',
      domain: row.querySelector('.row-domain')?.textContent || '',
      age: row.querySelector('.row-age')?.textContent || '',
      over: row.classList.contains('is-over') && Boolean(row.querySelector('.over-tag')),
      active: row.classList.contains('is-active'),
    }));
    const input = document.querySelector('input[name="reminder-mode"]:checked');
    return {
      rows,
      count: rows.length,
      chip: document.querySelector('#count-chip')?.textContent,
      chipOver: document.querySelector('#count-chip')?.dataset.over,
      appOver: document.querySelector('#app')?.dataset.over,
      headline: document.querySelector('#headline')?.textContent,
      summary: document.querySelector('#summary-text')?.textContent,
      pinnedNote: document.querySelector('#pinned-note')?.textContent,
      limit: document.querySelector('#limit-value')?.textContent,
      mode: input?.value || '',
      bannerActive: document.querySelector('#mode-banner-opt')?.classList.contains('is-active'),
      notificationActive: document.querySelector('#mode-notification-opt')?.classList.contains('is-active'),
      emptyShown: document.querySelector('#empty-state')?.hidden === false,
      listShown: document.querySelector('#tab-list')?.hidden === false,
      toastHidden: document.querySelector('#toast')?.hidden !== false,
      toastText: document.querySelector('#toast-text')?.textContent || '',
      undoHidden: document.querySelector('#toast-undo')?.hidden !== false,
      theme: document.documentElement.dataset.theme || '',
      themeLabel: document.querySelector('#theme-label')?.textContent || '',
      themeAria: document.querySelector('#theme-toggle')?.getAttribute('aria-label') || '',
      appHasToast: document.querySelector('#app')?.classList.contains('has-toast') || false,
      footerVisibility: getComputedStyle(document.querySelector('.footer')).visibility,
      listBottom: Math.round(document.querySelector('.list-wrap').getBoundingClientRect().bottom),
      toastTop: document.querySelector('#toast').hidden
        ? null
        : Math.round(document.querySelector('#toast').getBoundingClientRect().top),
      toastBottom: document.querySelector('#toast').hidden
        ? null
        : Math.round(document.querySelector('#toast').getBoundingClientRect().bottom),
      bodyHeight: Math.round(document.querySelector('.app').getBoundingClientRect().height),
    };
  });
}

async function openPopup(trigger = null) {
  const opened = context.waitForEvent('page', { timeout: 8000 });
  if (trigger) {
    await trigger();
  } else {
    await sw.evaluate((url) => {
      chrome.windows.create({ url, type: 'popup', width: 424, height: 700, focused: true });
    }, `chrome-extension://${extId}/popup/popup.html?windowId=${windowId}`);
  }
  const popup = await opened;
  popup.on('pageerror', (error) => noteDiagnostic(`popup pageerror: ${error.message}`));
  await popup.waitForLoadState('domcontentloaded');
  await popup.setViewportSize({ width: 400, height: 600 }).catch(() => {});
  assert.match(popup.url(), /\/popup\/popup\.html\?windowId=\d+$/);
  await waitFor('popup snapshot', () => popupState(popup), (state) => state.count > 0 || state.emptyShown);
  return popup;
}

async function closePopup(popup) {
  if (popup && !popup.isClosed()) await popup.close();
  await sleep(120);
}

function rowFor(popup, title) {
  return popup.locator('.tab-row').filter({ has: popup.locator('.row-title', { hasText: title }) });
}

function reminderPages() {
  return context.pages().filter((page) => !page.isClosed() && page.url().includes('/notification/notification.html'));
}

function reminderPagesOf(kind, targetWindowId = null) {
  return reminderPages().filter((page) => {
    let url;
    try {
      url = new URL(page.url());
    } catch {
      return false;
    }
    if (url.searchParams.get('kind') !== kind) return false;
    if (targetWindowId !== null && Number(url.searchParams.get('windowId')) !== targetWindowId) return false;
    return true;
  });
}

async function reminderPageState(page) {
  return page.evaluate(() => {
    const style = (selector) => getComputedStyle(document.querySelector(selector));
    return {
      kind: document.body.dataset.kind,
      kicker: document.querySelector('#kicker')?.textContent || '',
      meta: document.querySelector('#meta')?.textContent || '',
      title: document.querySelector('#title')?.textContent || '',
      body: document.querySelector('#body')?.textContent || '',
      review: document.querySelector('#review')?.textContent || '',
      dismiss: document.querySelector('#dismiss')?.textContent || '',
      hint: document.querySelector('#hint')?.textContent || '',
      docTitle: document.title,
      bodyBg: style('body').backgroundColor,
      titleFont: style('#title').fontFamily,
      bodyFont: style('#body').fontFamily,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  });
}

async function waitReminderState(kind, targetWindowId, predicate, description = null, timeout = 6000) {
  return waitFor(
    description || `${kind} reminder card state`,
    async () => {
      const page = reminderPagesOf(kind, targetWindowId)[0];
      if (!page) return null;
      try {
        return { page, ...(await reminderPageState(page)) };
      } catch {
        return null;
      }
    },
    (state) => Boolean(state && predicate(state)),
    timeout,
  );
}

async function pageClosed(page) {
  if (!page) return true;
  try {
    await waitFor('page to close', () => page.isClosed(), Boolean, 5000);
    return true;
  } catch {
    return page.isClosed();
  }
}

async function clickBannerButton(page, action) {
  const button = page
    .locator('#tab-overflow-banner-root')
    .locator(`button[data-action="${action}"]`);
  await button.click();
}

// ---------------------------------------------------------------------------
// Test run
// ---------------------------------------------------------------------------

let exitCode = 0;

try {
  profileDir = await mkdtemp(PROFILE_PREFIX);
  context = await chromium.launchPersistentContext(profileDir, launchOptions);

  sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  sw.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && !text.includes('browser is shutting down')) {
      noteDiagnostic(`worker console error: ${text}`);
    }
  });
  extId = new URL(sw.url()).host;
  await sleep(350);
  await installSpies();

  const initialPage = context.pages()[0];

  console.log('\nTab Overflow end-to-end');

  await step('fresh install seeds default limit 7, banner mode, and light theme', async () => {
    assert.deepEqual(await syncSettings(), { limit: 7, mode: 'banner', theme: 'light' });
    const initialBadge = await badge();
    assert.equal(initialBadge.text, '1', 'the initial blank tab is counted and calm');
    assert.deepEqual(initialBadge.background, [17, 17, 17, 255]);
  });

  // ---- Phase A: calm, crossing the limit, banner, dismissal, reset ---------

  const pages = {};

  await step('seven counted tabs stay calm: black badge, no banner', async () => {
    pages.alpha = await openTab('alpha.test');
    await sleep(70);
    await initialPage.close().catch(() => {});
    await sleep(180);
    const rest = [
      ['beta', 'beta.test'],
      ['gamma', 'gamma.test'],
      ['delta', 'delta.test'],
      ['epsilon', 'epsilon.test'],
      ['zeta', 'zeta.test'],
      ['eta', 'eta.test'],
    ];
    for (const [key, host] of rest) {
      pages[key] = await openTab(host);
      await sleep(70);
    }
    await sleep(150);

    windowId = await sw.evaluate(async () => {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      return win.id;
    });
    assert.ok(Number.isInteger(windowId), 'normal window should exist');
    assert.equal((await countedTabs()).length, 7);

    await waitFor('calm badge', badge, (b) => b.text === '7');
    const calm = await badge();
    assert.deepEqual(calm.background, [17, 17, 17, 255], 'calm badge should be black');
    assert.equal((await bannerInfo(pages.eta)).present, false);
    assert.equal(reminderPages().length, 0, 'calm tabs should not open reminder cards');
    assert.equal((await getWindowState()).over, false);
  });

  let popup = null;

  await step('eighth tab starts an episode: silver badge and in-page banner', async () => {
    pages.theta = await openTab('theta.test');
    await waitFor('over badge', badge, (b) => b.text === '8');
    const over = await badge();
    assert.deepEqual(over.background, [196, 198, 204, 255], 'over badge should be silver');
    assert.deepEqual(over.textColor, [17, 17, 17, 255], 'over badge text should be ink');

    const info = await waitBanner(pages.theta, (b) => b.present && b.count === '8');
    assert.equal(info.over, '1');
    assert.equal(info.overNoun, 'tab');
    assert.equal(info.limit, '7');
    assert.equal(info.title, 'A little crowded in here.');
    assert.equal(info.reviewLabel, 'Review oldest tabs');
    assert.equal(info.dismissLabel, 'Dismiss');
    assert.equal(info.hostPosition, 'fixed');
    assert.equal(info.hostTop, '0px');
    assert.equal(info.hostZ, '2147483647');
    assert.equal(info.bannerBackground, 'rgb(17, 17, 17)');
    assert.match(info.titleFont, /Fraunces/);
    assert.match(info.bodyFont, /Geist/);
    assert.match(info.metaFont, /OpenMono Nerd/);
    assert.match(info.text, /TAB OVERFLOW/);
    assert.match(info.text, /8 OPEN/);
    assert.match(info.text, /LIMIT 7/);
    assert.match(info.text, /1 tab over your limit\./);
    assert.match(info.text, /Oldest first · close one by one/i);

    assert.equal((await bannerInfo(pages.eta)).present, false, 'only the active page shows the banner');
    const ws = await getWindowState();
    assert.equal(ws.over, true);
    assert.equal(ws.dismissed, false);
    assert.equal(ws.mode, 'banner');
    assert.equal(ws.overCount, 1);

    await sleep(700); // longer than the banner probe grace period
    assert.equal(reminderPages().length, 0, 'banner mode should not open a reminder card on a web page');
  });

  await step('banner fonts actually load from the extension', async () => {
    const fonts = await pages.theta.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => /Fraunces|Geist|OpenMono/.test(face.family))
        .map((face) => ({ family: face.family, status: face.status }));
    });
    const loaded = new Set(
      fonts
        .filter((face) => face.status === 'loaded')
        .map((face) => face.family.replace(/^["']|["']$/g, '')),
    );
    assert.ok(loaded.has('Fraunces'), `Fraunces should load, got ${JSON.stringify(fonts)}`);
    assert.ok(loaded.has('Geist'), `Geist should load, got ${JSON.stringify(fonts)}`);
    assert.ok(loaded.has('OpenMono Nerd'), `OpenMono Nerd should load, got ${JSON.stringify(fonts)}`);
  });

  await step('banner renders through a strict page CSP and follows the active tab', async () => {
    pages.strict = await openTab('strict.test');
    const info = await waitBanner(pages.strict, (b) => b.present && b.count === '9');
    assert.equal(info.bannerBackground, 'rgb(17, 17, 17)');
    assert.equal(info.hostPosition, 'fixed');
    assert.equal((await bannerInfo(pages.theta)).present, false, 'old active page loses the banner');
    assert.equal((await badge()).text, '9');

    await pages.strict.close();
    const back = await waitBanner(pages.theta, (b) => b.present && b.count === '8');
    assert.equal(back.count, '8');
  });

  await step('Dismiss hides the banner and silences the rest of the episode', async () => {
    await clickBannerButton(pages.theta, 'dismiss');
    await waitBanner(pages.theta, (b) => !b.present, 'banner to hide');
    await waitFor('dismissed state', getWindowState, (ws) => ws?.dismissed === true);

    pages.iota = await openTab('iota.test');
    await waitFor('badge 9', badge, (b) => b.text === '9');
    await sleep(500);
    assert.equal((await bannerInfo(pages.iota)).present, false, 'dismissal persists while still over');
    assert.equal((await getWindowState()).dismissed, true);
    assert.equal((await getWindowState()).over, true);
    assert.equal(reminderPages().length, 0);

    await pages.iota.close();
    await sleep(200);
    assert.equal((await bannerInfo(pages.theta)).present, false, 'still over after one close');
    assert.equal((await countedTabs()).length, 8);

    pages.theta.close().catch(() => {});
    await pages.theta.close();
    await waitFor('episode end at 7 tabs', getWindowState, (ws) => ws?.over === false);
    const calm = await badge();
    assert.equal(calm.text, '7');
    assert.deepEqual(calm.background, [17, 17, 17, 255]);
    assert.equal((await getWindowState()).dismissed, false);
    assert.equal(reminderPages().length, 0);
  });

  await step('next crossing starts a fresh episode with the banner again', async () => {
    pages.theta2 = await openTab('theta.test', '/again');
    const info = await waitBanner(pages.theta2, (b) => b.present && b.count === '8');
    assert.equal(info.over, '1');
    const ws = await getWindowState();
    assert.equal(ws.over, true);
    assert.equal(ws.dismissed, false);
  });

  await step('banner Review opens the popup for that window', async () => {
    popup = await openPopup(() => clickBannerButton(pages.theta2, 'review'));
    const state = await waitFor('review popup', () => popupState(popup), (s) => s.count === 8 && s.appOver === 'true');
    assert.match(popup.url(), new RegExp(`\\?windowId=${windowId}$`));
    assert.equal(state.rows[state.rows.length - 1].active, true, 'review popup targets the window that showed the banner');
    assert.equal(state.mode, 'banner');
    assert.equal(state.rows.filter((row) => row.over).length, 1);
    await closePopup(popup);
    popup = null;
  });

  // ---- Phase B: popup contents, pinned tabs, actions, undo -----------------

  await step('popup lists all counted tabs oldest first and marks the newest excess', async () => {
    popup = await openPopup();
    const state = await waitFor('popup over state', () => popupState(popup), (s) => s.count === 8 && s.appOver === 'true');
    assert.deepEqual(
      state.rows.map((row) => row.title),
      [
        'Alpha planning notes',
        'Beta reading list',
        'Gamma recipe box',
        'Delta travel board',
        'Epsilon budget sheet',
        'Zeta design review',
        'Eta meeting notes',
        'Theta launch checklist (again)',
      ],
    );
    assert.deepEqual(
      state.rows.filter((row) => row.over).map((row) => row.title),
      ['Theta launch checklist (again)'],
    );
    assert.equal(state.rows[7].active, true);
    assert.equal(state.rows[0].age, 'opened just now');
    assert.equal(state.chip, '8');
    assert.equal(state.chipOver, 'true');
    assert.equal(state.appOver, 'true');
    assert.equal(state.headline, 'A little crowded in here.');
    assert.equal(state.summary, '1 tab over your limit. Oldest first — close one by one.');
    assert.equal(state.limit, '7');
    assert.equal(state.mode, 'banner');
    assert.equal(state.bannerActive, true);
    assert.equal(state.pinnedNote, 'Pinned tabs ignored');
    assert.equal(await popup.evaluate(() => document.body.offsetWidth), 400);
    assert.equal(await popup.evaluate(() => document.body.offsetHeight), 600);
    if (SHOT_DIR) await popup.screenshot({ path: path.join(SHOT_DIR, 'popup-over.png') });
  });

  await step('dark mode saves instantly, persists in a new popup, and switches back to light', async () => {
    let state = await popupState(popup);
    assert.equal(state.theme, 'light');
    assert.equal(state.themeLabel, 'Dark');
    assert.equal(state.themeAria, 'Switch to dark mode');
    assert.equal(
      await popup.evaluate(() => getComputedStyle(document.body).backgroundColor),
      'rgb(255, 255, 255)',
    );

    await popup.locator('#theme-toggle').click();
    await waitFor('dark theme saved', syncSettings, (s) => s.theme === 'dark');
    await waitFor('popup in dark theme', () => popupState(popup), (s) => s.theme === 'dark' && s.themeLabel === 'Light');
    await sleep(260); // let color transitions settle
    state = await popupState(popup);
    assert.equal(state.themeAria, 'Switch to light mode');
    const darkCss = await popup.evaluate(() => {
      const style = (selector) => getComputedStyle(document.querySelector(selector));
      return {
        body: style('body').backgroundColor,
        title: style('.row-title').color,
        headline: style('.headline').color,
        brand: style('.brand-name').color,
        summary: style('.summary-text').color,
        sand: style('.stepper').backgroundColor,
        overTagBg: style('.over-tag').backgroundColor,
        overTagColor: style('.over-tag').color,
        chipBg: style('#count-chip').backgroundColor,
        chipColor: style('#count-chip').color,
        titleWeight: style('.row-title').fontWeight,
      };
    });
    assert.equal(darkCss.body, 'rgb(24, 24, 23)', 'popup surface should be dark');
    assert.equal(darkCss.title, 'rgb(243, 242, 238)', 'row titles should be off-white');
    assert.equal(darkCss.headline, 'rgb(243, 242, 238)', 'headline should be off-white');
    assert.equal(darkCss.brand, 'rgb(243, 242, 238)', 'brand name should be off-white');
    assert.equal(darkCss.summary, 'rgb(156, 156, 152)', 'secondary copy should use the muted dark token');
    assert.equal(darkCss.sand, 'rgb(36, 36, 35)', 'controls keep the sand pill treatment');
    assert.equal(darkCss.overTagBg, 'rgb(196, 198, 204)', 'over-limit silver stays silver');
    assert.equal(darkCss.overTagColor, 'rgb(17, 17, 17)', 'over-limit tags keep dark text on silver');
    assert.equal(darkCss.chipBg, 'rgb(196, 198, 204)');
    assert.equal(darkCss.chipColor, 'rgb(17, 17, 17)');
    assert.equal(await popup.evaluate(() => window.localStorage.getItem('tabOverflowTheme')), 'dark');
    if (SHOT_DIR) await popup.screenshot({ path: path.join(SHOT_DIR, 'popup-dark.png') });

    await closePopup(popup);
    popup = null;
    popup = await openPopup();
    await waitFor('dark theme restored in new popup', () => popupState(popup), (s) => s.theme === 'dark' && s.themeLabel === 'Light');
    await sleep(220);
    assert.equal(
      await popup.evaluate(() => getComputedStyle(document.body).backgroundColor),
      'rgb(24, 24, 23)',
    );

    await popup.locator('#theme-toggle').click();
    await waitFor('light theme saved', syncSettings, (s) => s.theme === 'light');
    await waitFor('popup back in light theme', () => popupState(popup), (s) => s.theme === 'light' && s.themeLabel === 'Dark');
    await sleep(260);
    assert.equal(
      await popup.evaluate(() => getComputedStyle(document.body).backgroundColor),
      'rgb(255, 255, 255)',
    );
    assert.equal(await popup.evaluate(() => window.localStorage.getItem('tabOverflowTheme')), 'light');
  });

  await step('pinning a tab removes it from the count and ends the episode live', async () => {
    const betaTab = await tabByTitle('Beta reading list');
    await sw.evaluate((id) => chrome.tabs.update(id, { pinned: true }), betaTab.id);
    await waitFor('pinned 7 state', () => popupState(popup), (s) => s.count === 7 && s.appOver === 'false');
    const state = await popupState(popup);
    assert.ok(!state.rows.some((row) => row.title === 'Beta reading list'));
    assert.equal(state.rows.some((row) => row.over), false);
    assert.equal(state.pinnedNote, '1 pinned tab ignored');
    assert.equal(state.summary, '7 of 7 tabs used. Right at your limit.');
    assert.equal(state.headline, 'Room to breathe.');
    assert.equal(state.chip, '7');
    assert.equal(state.chipOver, 'false');
    assert.equal(state.bannerActive, true);
    const calm = await badge();
    assert.equal(calm.text, '7');
    assert.deepEqual(calm.background, [17, 17, 17, 255]);
    assert.equal((await bannerInfo(pages.theta2)).present, false, 'banner clears at the limit');
    assert.equal((await getWindowState()).over, false);
    if (SHOT_DIR) await popup.screenshot({ path: path.join(SHOT_DIR, 'popup-calm.png') });
  });

  await step('unpinning starts a new episode and updates popup + banner immediately', async () => {
    const betaTab = await tabByTitle('Beta reading list');
    await sw.evaluate((id) => chrome.tabs.update(id, { pinned: false }), betaTab.id);
    await waitFor('popup over again', () => popupState(popup), (s) => s.count === 8 && s.appOver === 'true');
    const state = await popupState(popup);
    assert.equal(state.rows[1].title, 'Beta reading list');
    assert.equal(state.rows.filter((row) => row.over).length, 1);
    assert.equal(state.rows[7].over, true);
    assert.equal(state.pinnedNote, 'Pinned tabs ignored');
    await waitBanner(pages.theta2, (b) => b.present && b.count === '8');
    assert.deepEqual((await badge()).background, [196, 198, 204, 255]);
  });

  await step('clicking a row jumps to that tab, closes the popup, and moves the banner', async () => {
    const closed = popup.waitForEvent('close');
    await rowFor(popup, 'Alpha planning notes').locator('.row-main').click();
    await closed;
    await waitFor('alpha active', activeNormalTab, (tab) => tab?.title === 'Alpha planning notes');
    await waitBanner(pages.alpha, (b) => b.present && b.count === '8');
    await waitBanner(pages.theta2, (b) => !b.present, 'old tab banner to hide');
    popup = null;
  });

  let alphaOpenedAt = null;
  let alphaStripIndex = null;

  await step('closing a row removes one tab, shows a 5s Undo toast, and Undo restores order', async () => {
    const alphaTab = await tabByTitle('Alpha planning notes');
    alphaOpenedAt = (await getOpenedAt())[String(alphaTab.id)];
    alphaStripIndex = alphaTab.index;
    assert.ok(Number.isFinite(alphaOpenedAt));

    popup = await openPopup();
    await waitFor('popup rows 8', () => popupState(popup), (s) => s.count === 8);

    await rowFor(popup, 'Alpha planning notes').locator('.row-close').click();
    await waitFor('tab closed via popup', () => popupState(popup), (s) => s.count === 7 && !s.toastHidden);
    await sleep(240); // let the toast enter animation settle before measuring
    const afterClose = await popupState(popup);
    assert.equal(afterClose.toastText, 'Closed \u201CAlpha planning notes\u201D');
    assert.equal(afterClose.undoHidden, false);
    assert.equal(afterClose.appHasToast, true);
    assert.equal(afterClose.footerVisibility, 'hidden', 'toast replaces the footer while visible');
    assert.ok(
      afterClose.toastTop >= afterClose.listBottom,
      `toast must sit below the list, not cover tabs: toastTop=${afterClose.toastTop}, listBottom=${afterClose.listBottom}`,
    );
    assert.equal(afterClose.toastBottom, afterClose.bodyHeight - 8, 'toast docks 8px from the bottom');
    assert.equal((await countedTabs()).length, 7);
    assert.equal((await getWindowState()).over, false);
    assert.equal((await badge()).text, '7');
    assert.equal(await tabByTitle('Alpha planning notes'), null);
    if (SHOT_DIR) await popup.screenshot({ path: path.join(SHOT_DIR, 'popup-undo.png') });

    await popup.locator('#toast-undo').click();
    await waitFor('undo restored 8 tabs', () => popupState(popup), (s) => s.count === 8 && s.toastHidden);
    const afterUndo = await popupState(popup);
    assert.equal(afterUndo.rows[0].title, 'Alpha planning notes');
    assert.equal(afterUndo.rows[0].over, false);
    assert.equal(afterUndo.rows.filter((row) => row.over).length, 1);
    assert.equal(afterUndo.rows[7].over, true);
    assert.equal(afterUndo.undoHidden, true);
    assert.equal(afterUndo.appHasToast, false);
    assert.equal(afterUndo.footerVisibility, 'visible');

    const restoredTab = await tabByTitle('Alpha planning notes');
    assert.ok(restoredTab, 'Undo should reopen the tab');
    assert.notEqual(restoredTab.id, alphaTab.id);
    assert.equal(restoredTab.index, alphaStripIndex, 'Undo restores the original tab-strip index');
    assert.equal((await getOpenedAt())[String(restoredTab.id)], alphaOpenedAt, 'Undo restores openedAt');
    const tabs = await countedTabs();
    const active = tabs.find((tab) => tab.active);
    const activePage = context.pages().find((p) => !p.isClosed() && p.url() === active.url);
    if (activePage) await waitBanner(activePage, (b) => b.present && b.count === '8');
    assert.equal((await badge()).text, '8');
  });

  await step('closing the current/active tab still shows Undo when the direct reply is lost', async () => {
    const activeRow = popup.locator('.tab-row.is-active');
    await waitFor('active row in popup', () => activeRow.count(), (count) => count === 1);
    const activeTitle = await activeRow.locator('.row-title').innerText();
    assert.ok(activeTitle);

    // Simulate the active-tab reply channel dropping: the worker removes the
    // tab, but the popup's direct sendMessage callback receives no response.
    await popup.evaluate(() => {
      globalThis.__origSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message, callback) => {
        if (message && message.type === 'TO:CLOSE_TAB') {
          globalThis.__origSendMessage(message, () => callback(undefined));
          return;
        }
        return globalThis.__origSendMessage(message, callback);
      };
    });

    await activeRow.locator('.row-close').click();
    const afterLostReply = await waitFor(
      'Undo via TAB_CLOSED broadcast',
      () => popupState(popup),
      (s) => s.count === 7 && !s.toastHidden,
    );
    assert.equal(afterLostReply.toastText, `Closed \u201C${activeTitle}\u201D`);
    assert.equal(afterLostReply.undoHidden, false);
    assert.notEqual(afterLostReply.toastText, 'Couldn\u2019t close that tab. Try again.');
    assert.equal(await tabByTitle(activeTitle), null);
    assert.equal(popup.isClosed(), false);

    await popup.evaluate(() => {
      chrome.runtime.sendMessage = globalThis.__origSendMessage;
      delete globalThis.__origSendMessage;
    });
    await popup.locator('#toast-undo').click();
    await waitFor('undo restores the active tab', () => popupState(popup), (s) => s.count === 8 && s.toastHidden);
    assert.ok(await tabByTitle(activeTitle), 'Undo should reopen the active tab that was closed');
  });

  await step('the Undo toast expires after 5 seconds', async () => {
    await rowFor(popup, 'Theta launch checklist (again)').locator('.row-close').click();
    await waitFor('toast after second close', () => popupState(popup), (s) => s.count === 7 && !s.toastHidden);
    assert.equal((await popupState(popup)).toastText, 'Closed \u201CTheta launch checklist (again)\u201D');
    await waitFor('toast to expire', () => popupState(popup), (s) => s.toastHidden, 7000);
    const state = await popupState(popup);
    assert.equal(state.undoHidden, true);
    assert.equal(state.appHasToast, false);
    assert.equal(state.footerVisibility, 'visible');
    assert.equal(state.count, 7);
    assert.equal(await tabByTitle('Theta launch checklist (again)'), null);
    assert.equal((await badge()).text, '7');
    await closePopup(popup);
    popup = null;
  });

  // ---- Phase C: limit stepper, episode reset, mode switching ---------------

  await step('lowering the limit under the count restarts a dismissed episode immediately', async () => {
    pages.theta3 = await openTab('theta.test', '/again');
    await waitBanner(pages.theta3, (b) => b.present && b.count === '8');
    await clickBannerButton(pages.theta3, 'dismiss');
    await waitBanner(pages.theta3, (b) => !b.present, 'banner to hide');
    await waitFor('dismissed', getWindowState, (ws) => ws?.dismissed === true);

    popup = await openPopup();
    await waitFor('limit 7 field', () => popupState(popup), (s) => s.limit === '7' && s.count === 8);
    await popup.locator('#limit-dec').click();

    await waitFor('limit 6 saved', syncSettings, (s) => s.limit === 6);
    await waitFor('fresh episode at limit 6', getWindowState, (ws) => ws?.limit === 6 && ws?.dismissed === false && ws?.over === true);
    await waitFor('popup at limit 6', () => popupState(popup), (s) => s.limit === '6' && s.summary.startsWith('2 tabs over your limit.'));
    const state = await popupState(popup);
    assert.equal(state.count, 8);
    assert.equal(state.rows.filter((row) => row.over).length, 2);
    assert.deepEqual(state.rows.slice(-2).map((row) => row.over), [true, true]);
    const info = await waitBanner(pages.theta3, (b) => b.present && b.limit === '6' && b.over === '2');
    assert.equal(info.count, '8');
    assert.match(info.text, /2 tabs over your limit\./);
  });

  await step('raising the limit ends the episode; lowering it starts another', async () => {
    await popup.locator('#limit-inc').click();
    await waitFor('limit 7 saved', syncSettings, (s) => s.limit === 7);
    await waitBanner(pages.theta3, (b) => b.present && b.limit === '7' && b.over === '1');
    await waitFor('popup at limit 7', () => popupState(popup), (s) => s.limit === '7' && s.rows.filter((r) => r.over).length === 1);

    await popup.locator('#limit-inc').click();
    await waitFor('limit 8 saved', syncSettings, (s) => s.limit === 8);
    await waitFor('calm at 8/8', getWindowState, (ws) => ws?.limit === 8 && ws?.over === false);
    await waitFor('popup calm 8/8', () => popupState(popup), (s) => s.limit === '8' && s.appOver === 'false');
    const calmState = await popupState(popup);
    assert.equal(calmState.summary, '8 of 8 tabs used. Right at your limit.');
    assert.equal(calmState.headline, 'Room to breathe.');
    assert.equal(calmState.rows.some((row) => row.over), false);
    await waitBanner(pages.theta3, (b) => !b.present, 'banner to hide at 8/8');
    assert.deepEqual((await badge()).background, [17, 17, 17, 255]);

    await popup.locator('#limit-dec').click();
    await waitFor('limit 7 saved again', syncSettings, (s) => s.limit === 7);
    await waitFor('over at 8/7 again', getWindowState, (ws) => ws?.limit === 7 && ws?.over === true && ws?.dismissed === false);
    await waitBanner(pages.theta3, (b) => b.present && b.limit === '7' && b.over === '1');
    await waitFor('popup over 8/7 again', () => popupState(popup), (s) => s.limit === '7' && s.appOver === 'true');
    assert.deepEqual((await badge()).background, [196, 198, 204, 255]);
  });

  await step('switching to Notification mid-episode replaces the banner with a desktop notification card', async () => {
    await waitBanner(pages.theta3, (b) => b.present);
    await popup.locator('#mode-notification-opt .seg-face').click();
    await waitFor('mode notification saved', syncSettings, (s) => s.mode === 'notification');

    const card = await waitReminderState(
      'notification',
      windowId,
      (s) => s.title === '8 tabs open \u2014 1 over your limit',
    );
    assert.equal(card.kind, 'notification');
    assert.equal(card.kicker, 'Tab Overflow');
    assert.equal(card.meta, '');
    assert.equal(card.title, '8 tabs open \u2014 1 over your limit');
    assert.equal(card.body, NOTIFICATION_BODY);
    assert.equal(card.review, 'Review tabs');
    assert.equal(card.dismiss, 'Dismiss');
    assert.equal(card.hint, 'Desktop notification');
    assert.equal(card.docTitle, '8 tabs open \u2014 1 over your limit \u00B7 Tab Overflow');
    assert.match(card.titleFont, /Fraunces/);
    assert.match(card.bodyFont, /Geist/);

    const ws = await waitFor(
      'notification card episode',
      getWindowState,
      (state) => state?.mode === 'notification' && state?.over === true && Number.isInteger(state?.notificationWindowId),
    );
    assert.equal(ws.dismissed, false);
    assert.equal(ws.fallbackWindowId, null);
    assert.equal(ws.bannerTabId, null);
    assert.equal(ws.notifiedSignature, 'notification:8:1:7');
    const win = await sw.evaluate((id) => chrome.windows.get(id), ws.notificationWindowId);
    assert.equal(win.type, 'popup');
    assert.equal(reminderPagesOf('banner', windowId).length, 0, 'Notification mode must not show the banner fallback card');
    await waitBanner(pages.theta3, (b) => !b.present, 'in-page banner to clear on mode switch');
    await waitFor('popup reflects notification mode', () => popupState(popup), (s) => s.mode === 'notification' && s.notificationActive === true && s.bannerActive === false);
    assert.equal((await badge()).text, '8');
    assert.deepEqual((await badge()).background, [196, 198, 204, 255]);
    await closePopup(popup);
    popup = null;
  });

  await step('the notification card updates live when another tab opens', async () => {
    const before = await waitReminderState(
      'notification',
      windowId,
      (s) => s.title === '8 tabs open \u2014 1 over your limit',
    );
    const beforeWindowId = (await getWindowState()).notificationWindowId;
    pages.kappa = await openTab('kappa.test');
    const updated = await waitReminderState(
      'notification',
      windowId,
      (s) => s.title === '9 tabs open \u2014 2 over your limit',
      'notification card update',
    );
    assert.equal(updated.body, NOTIFICATION_BODY);
    const ws = await waitFor(
      'updated notification state',
      getWindowState,
      (state) => state?.notifiedSignature === 'notification:9:2:7' && state?.over === true && state?.dismissed === false,
    );
    assert.equal(ws.notificationWindowId, beforeWindowId, 'notification card should update in place');
    assert.equal(updated.page, before.page);
    assert.equal(reminderPagesOf('notification', windowId).length, 1);
    assert.equal(reminderPagesOf('banner', windowId).length, 0);
    assert.equal(await bannerInfo(pages.kappa).then((b) => b.present), false);
    assert.equal((await badge()).text, '9');
  });

  await step('clicking the notification card opens the popup for that window and dismisses the episode', async () => {
    const card = await waitReminderState('notification', windowId, (s) => s.title === '9 tabs open \u2014 2 over your limit');
    popup = await openPopup(() =>
      card.page.evaluate(() => document.querySelector('#content').click()).catch(() => {}),
    );
    const state = await waitFor('popup from notification card', () => popupState(popup), (s) => s.count === 9 && s.appOver === 'true');
    assert.match(popup.url(), new RegExp(`popup/popup\\.html\\?windowId=${windowId}$`));
    assert.equal(state.rows.filter((row) => row.over).length, 2);
    assert.equal(state.mode, 'notification');
    assert.equal(await pageClosed(card.page), true, 'notification card should close when reviewed');
    await waitFor('notification click dismisses episode', getWindowState, (ws) => ws?.dismissed === true && ws?.notificationWindowId === null);
    assert.equal(reminderPagesOf('notification', windowId).length, 0);
    await closePopup(popup);
    popup = null;
  });

  await step('the Review tabs button on the notification card also opens the popup', async () => {
    await closeTabByTitle('Kappa reading queue');
    await closeTabByTitle('Theta launch checklist (again)');
    await waitFor('back under limit', getWindowState, (ws) => ws?.over === false);
    pages.mu = await openTab('mu.test');
    const card = await waitReminderState('notification', windowId, (s) => s.title === '8 tabs open \u2014 1 over your limit');
    popup = await openPopup(() =>
      card.page.evaluate(() => document.querySelector('#review').click()).catch(() => {}),
    );
    await waitFor('popup from notification card button', () => popupState(popup), (s) => s.count === 8 && s.appOver === 'true');
    await waitFor('notification button dismisses episode', getWindowState, (ws) => ws?.dismissed === true && ws?.notificationWindowId === null);
    assert.equal(await pageClosed(card.page), true);
    assert.equal(reminderPagesOf('notification', windowId).length, 0);
    await closePopup(popup);
    popup = null;
  });

  await step('switching back to Banner mid-episode closes the notification card and shows the banner immediately', async () => {
    await closeTabByTitle('Mu interview prep');
    await waitFor('under limit before Nu', getWindowState, (ws) => ws?.over === false);
    pages.nu = await openTab('nu.test');
    const nuTab = await tabByTitle('Nu garden planner');
    assert.ok(nuTab);
    const card = await waitReminderState('notification', windowId, (s) => s.title === '8 tabs open \u2014 1 over your limit');
    popup = await openPopup();
    await waitFor('popup notification mode', () => popupState(popup), (s) => s.mode === 'notification' && s.count === 8);
    await popup.locator('#mode-banner-opt .seg-face').click();
    await waitFor('mode banner saved', syncSettings, (s) => s.mode === 'banner');
    await waitFor(
      'banner episode after mode switch',
      getWindowState,
      (ws) => ws?.mode === 'banner' && ws?.dismissed === false && ws?.notificationWindowId === null && ws?.fallbackWindowId === null && ws?.bannerTabId === nuTab.id && ws?.over === true,
    );
    const info = await waitBanner(pages.nu, (b) => b.present && b.count === '8' && b.over === '1' && b.limit === '7');
    assert.equal(info.title, 'A little crowded in here.');
    assert.equal(await pageClosed(card.page), true, 'notification card should close on mode switch');
    assert.equal(reminderPages().length, 0);
    const afterSwitch = await popupState(popup);
    assert.equal(afterSwitch.mode, 'banner');
    assert.equal(afterSwitch.bannerActive, true);
    assert.equal(afterSwitch.summary, '1 tab over your limit. Oldest first — close one by one.');
    await closePopup(popup);
    popup = null;
  });

  await step('next episode after switching back to Banner shows the banner again', async () => {
    await closeTabByTitle('Nu garden planner');
    await waitFor('under limit before Xi', getWindowState, (ws) => ws?.over === false);
    pages.xi = await openTab('xi.test');
    const info = await waitBanner(pages.xi, (b) => b.present && b.count === '8' && b.over === '1' && b.limit === '7');
    assert.equal(info.title, 'A little crowded in here.');
    const ws = await getWindowState();
    assert.equal(ws.over, true);
    assert.equal(ws.dismissed, false);
    assert.equal(ws.mode, 'banner');
    assert.equal(reminderPages().length, 0);
    assert.deepEqual((await badge()).background, [196, 198, 204, 255]);
  });

  // ---- Phase D: blank New Tab / restricted page in Banner mode ------------

  await step('a blank New Tab in Banner mode immediately opens its banner-styled fallback card', async () => {
    const xiTab = await tabByTitle('Xi stationery list');
    assert.ok(xiTab);
    const blank = await sw.evaluate(async () => {
      const tab = await chrome.tabs.create({ url: 'chrome://newtab/', active: true });
      return { id: tab.id };
    });
    await waitFor('blank tab counted', () => countedTabs(), (tabs) => tabs.length === 9);
    const card = await waitReminderState(
      'banner',
      windowId,
      (s) => s.title === 'A little crowded in here.' && s.meta === '/ 9 open / limit 7',
    );
    assert.equal(card.kind, 'banner');
    assert.equal(card.kicker, 'Tab Overflow');
    assert.equal(card.meta, '/ 9 open / limit 7');
    assert.match(card.body, /^2 tabs over your limit\./);
    assert.match(card.body, /Review them oldest first and close what you don\u2019t need\.$/);
    assert.equal(card.review, 'Review oldest tabs');
    assert.equal(card.dismiss, 'Dismiss');
    assert.equal(card.hint, 'Oldest first \u00B7 close one by one');
    assert.equal(card.docTitle, 'Tab Overflow \u2014 9 open, limit 7');
    assert.equal(card.bodyBg, 'rgb(17, 17, 17)');
    assert.match(card.titleFont, /Fraunces/);

    const ws = await waitFor(
      'fallback banner card state',
      getWindowState,
      (state) => state?.mode === 'banner' && state?.over === true && Number.isInteger(state?.fallbackWindowId) && state?.notificationWindowId === null && state?.bannerTabId === null,
    );
    assert.equal(ws.notifiedSignature, 'banner:9:2:7');
    const win = await sw.evaluate((id) => chrome.windows.get(id), ws.fallbackWindowId);
    assert.equal(win.type, 'popup');
    assert.equal(reminderPagesOf('notification', windowId).length, 0, 'Banner mode must not open the desktop notification card');
    assert.equal(reminderPagesOf('banner', windowId).length, 1);
    await waitFor('badge 9 with blank New Tab', badge, (b) => b.text === '9');
    assert.equal(await bannerInfo(pages.xi).then((b) => b.present), false, 'old in-page banner hides while the New Tab is active');

    // Switching back to the web tab swaps the fallback card for the in-page banner.
    await sw.evaluate(async (tabId) => {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    }, xiTab.id);
    await waitBanner(pages.xi, (b) => b.present && b.count === '9' && b.over === '2');
    await waitFor('fallback closed on web tab', getWindowState, (state) => state?.fallbackWindowId === null && state?.bannerTabId === xiTab.id);
    assert.equal(await pageClosed(card.page), true);
    assert.equal(reminderPages().length, 0);

    // Clean up the blank tab.
    await sw.evaluate((id) => chrome.tabs.remove(id), blank.id);
    await waitFor('back to 8 counted tabs', () => countedTabs(), (tabs) => tabs.length === 8);
    await waitFor('banner back on Xi at 8/7', getWindowState, (ws) => ws?.bannerTabId === xiTab.id && ws?.over === true);
    await waitBanner(pages.xi, (b) => b.present && b.count === '8' && b.over === '1');
  });

  await step('a blank New Tab in Banner mode swaps the fallback card for the in-page banner once it becomes a web page', async () => {
    const xiTab = await tabByTitle('Xi stationery list');
    assert.ok(xiTab);
    const blank = await sw.evaluate(async () => {
      const tab = await chrome.tabs.create({ url: 'chrome://newtab/', active: true });
      return { id: tab.id };
    });
    await waitFor('blank tab counted', () => countedTabs(), (tabs) => tabs.length === 9);
    const card = await waitReminderState('banner', windowId, (s) => s.meta === '/ 9 open / limit 7');

    // The same tab navigates to a real web page (as happens after a search).
    await sw.evaluate((id) => chrome.tabs.update(id, { url: 'http://omicron.test/' }), blank.id);
    const webPage = await waitFor(
      'new tab to become a web page',
      () => context.pages().find((page) => !page.isClosed() && page.url().includes('omicron.test/')) || null,
      Boolean,
      8000,
    );
    const info = await waitBanner(webPage, (b) => b.present && b.count === '9' && b.over === '2' && b.limit === '7');
    assert.equal(info.overNoun, 'tabs');
    await waitFor('in-page banner attached to the new tab', getWindowState, (ws) => ws?.bannerTabId === blank.id && ws?.fallbackWindowId === null);
    assert.equal(await pageClosed(card.page), true, 'fallback card should close once the in-page banner takes over');
    assert.equal(reminderPages().length, 0);
    assert.equal(await bannerInfo(pages.xi).then((b) => b.present), false);

    // Clean up: activate Xi, remove the test tab.
    await sw.evaluate(async (tabId) => {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    }, xiTab.id);
    await waitBanner(pages.xi, (b) => b.present && b.count === '9' && b.over === '2');
    await sw.evaluate((id) => chrome.tabs.remove(id), blank.id);
    await waitFor('back to 8 counted tabs', () => countedTabs(), (tabs) => tabs.length === 8);
    await waitFor('banner back on Xi at 8/7', getWindowState, (ws) => ws?.bannerTabId === xiTab.id && ws?.over === true);
    await waitBanner(pages.xi, (b) => b.present && b.count === '8' && b.over === '1');
  });

  // ---- Phase E: blank New Tab in Notification mode ------------------------

  await step('a blank New Tab in Notification mode immediately updates the desktop notification card', async () => {
    const xiTab = await tabByTitle('Xi stationery list');
    assert.ok(xiTab);

    // Switching to Notification while over on a web page opens the card right away.
    await sw.evaluate(() => chrome.storage.sync.set({ mode: 'notification' }));
    await waitFor('notification mode saved', syncSettings, (s) => s.mode === 'notification');
    const card = await waitReminderState('notification', windowId, (s) => s.title === '8 tabs open \u2014 1 over your limit');
    const firstWrap = await getWindowState();
    const notificationWindowId = firstWrap.notificationWindowId;
    assert.ok(Number.isInteger(notificationWindowId));
    assert.equal(firstWrap.notifiedSignature, 'notification:8:1:7');
    assert.equal(reminderPagesOf('banner', windowId).length, 0);

    // Opening a blank New Tab immediately updates the card to 9 open / 2 over.
    const blank = await sw.evaluate(async () => {
      const tab = await chrome.tabs.create({ url: 'chrome://newtab/', active: true });
      return { id: tab.id };
    });
    await waitFor('blank tab counted', () => countedTabs(), (tabs) => tabs.length === 9);
    await waitReminderState(
      'notification',
      windowId,
      (s) => s.title === '9 tabs open \u2014 2 over your limit',
      'notification card update for blank New Tab',
    );
    const afterBlank = await waitFor(
      'notification episode at 9/2 while blank New Tab is active',
      getWindowState,
      (ws) => ws?.over === true && ws?.mode === 'notification' && ws?.notifiedSignature === 'notification:9:2:7' && ws?.notificationWindowId === notificationWindowId && ws?.fallbackWindowId === null,
    );
    assert.equal(afterBlank.dismissed, false);
    assert.equal(reminderPagesOf('banner', windowId).length, 0, 'Notification mode must not show a banner fallback card');
    await waitFor('badge 9 with blank New Tab', badge, (b) => b.text === '9');

    // Navigating the tab to a web page leaves the same notification card in place.
    await sw.evaluate((tabId) => chrome.tabs.update(tabId, { url: 'http://pi.test/' }), blank.id);
    const piPage = await waitFor(
      'new tab to become a web page',
      () => context.pages().find((page) => !page.isClosed() && page.url().includes('pi.test/')) || null,
      Boolean,
      8000,
    );
    assert.equal(await bannerInfo(piPage).then((b) => b.present), false, 'Notification mode shows no in-page banner');
    assert.equal(reminderPagesOf('notification', windowId)[0], card.page, 'notification card should stay the same window');
    assert.equal(card.page.isClosed(), false);

    // Clean up: activate Xi, close the test tab, then return to Banner mode.
    await sw.evaluate(async (tabId) => {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    }, xiTab.id);
    await sw.evaluate((tabId) => chrome.tabs.remove(tabId), blank.id);
    await waitFor('back to 8 counted tabs', () => countedTabs(), (tabs) => tabs.length === 8);
    await waitReminderState('notification', windowId, (s) => s.title === '8 tabs open \u2014 1 over your limit', 'notification card back at 8/1');

    await sw.evaluate(() => chrome.storage.sync.set({ mode: 'banner' }));
    await waitFor('banner mode restored', syncSettings, (s) => s.mode === 'banner');
    await waitFor(
      'banner restored on Xi',
      getWindowState,
      (ws) => ws?.mode === 'banner' && ws?.over === true && ws?.bannerTabId === xiTab.id && ws?.notificationWindowId === null,
    );
    await waitBanner(pages.xi, (b) => b.present && b.count === '8' && b.over === '1');
    assert.equal(await pageClosed(card.page), true, 'notification card should close on mode switch');
    assert.equal(reminderPages().length, 0);
  });

  // ---- Phase F: dismissing a fallback banner card silences the episode ----

  await step('Dismiss on the fallback banner card closes it and silences the rest of the episode', async () => {
    const xiTab = await tabByTitle('Xi stationery list');
    assert.ok(xiTab);
    const blank = await sw.evaluate(async () => {
      const tab = await chrome.tabs.create({ url: 'chrome://newtab/', active: true });
      return { id: tab.id };
    });
    await waitFor('blank tab counted', () => countedTabs(), (tabs) => tabs.length === 9);
    const card = await waitReminderState('banner', windowId, (s) => s.meta === '/ 9 open / limit 7');
    await card.page.locator('#dismiss').click({ noWaitAfter: true }).catch(() => {});
    await waitFor(
      'dismissed fallback card',
      getWindowState,
      (ws) => ws?.dismissed === true && ws?.fallbackWindowId === null && ws?.over === true,
    );
    assert.equal(await pageClosed(card.page), true);

    // Navigating the blank tab to a web page keeps the rest of the episode silent.
    await sw.evaluate((id) => chrome.tabs.update(id, { url: 'http://sigma.test/' }), blank.id);
    const sigmaPage = await waitFor(
      'new tab to become a web page',
      () => context.pages().find((page) => !page.isClosed() && page.url().includes('sigma.test/')) || null,
      Boolean,
      8000,
    );
    await sleep(650);
    assert.equal(await bannerInfo(sigmaPage).then((b) => b.present), false, 'dismissed episode should not show the in-page banner');
    assert.equal(reminderPages().length, 0, 'dismissed episode should not open another reminder card');
    const dismissed = await getWindowState();
    assert.equal(dismissed.dismissed, true);
    assert.equal(dismissed.over, true);
    assert.equal(dismissed.bannerTabId, null);

    // Clean up: activate Xi, remove the test tab (the episode stays dismissed until pinned all in the next step).
    await sw.evaluate(async (tabId) => {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    }, xiTab.id);
    await sw.evaluate((id) => chrome.tabs.remove(id), blank.id);
    await waitFor('back to 8 counted tabs', () => countedTabs(), (tabs) => tabs.length === 8);
    await sleep(250);
    assert.equal(await bannerInfo(pages.xi).then((b) => b.present), false);
    assert.equal(reminderPages().length, 0);
  });

  await step('pinning every tab hides the badge at zero and shows the All clear empty state', async () => {
    const counted = await countedTabs();
    assert.equal(counted.length, 8);
    await sw.evaluate(async (ids) => {
      for (const id of ids) await chrome.tabs.update(id, { pinned: true });
    }, counted.map((tab) => tab.id));

    await waitFor('badge hidden at zero', badge, (b) => b.text === '');
    await waitFor('episode ends under limit', getWindowState, (ws) => ws?.over === false && ws?.bannerTabId === null);
    assert.equal(await bannerVisibleOnAnyPage().then((pages) => pages.length), 0, 'no banner should remain when over-limit clears');

    popup = await openPopup();
    const state = await waitFor('empty popup', () => popupState(popup), (s) => s.emptyShown && s.chip === '0');
    assert.equal(state.count, 0);
    assert.equal(state.listShown, false);
    assert.equal(state.appOver, 'false');
    assert.equal(state.headline, 'Room to breathe.');
    assert.equal(state.summary, 'No counted tabs. Nothing to review.');
    assert.equal(state.chipOver, 'false');
    assert.equal(state.pinnedNote, '8 pinned tabs ignored');
    const empty = await popup.evaluate(() => ({
      title: document.querySelector('#empty-title')?.textContent,
      copy: document.querySelector('#empty-copy')?.textContent,
    }));
    assert.equal(empty.title, 'All clear.');
    assert.match(empty.copy, /^8 pinned tabs are ignored/);
    if (SHOT_DIR) await popup.screenshot({ path: path.join(SHOT_DIR, 'popup-empty.png') });
    await closePopup(popup);
    popup = null;
  });

  console.log(`\nAll ${steps.length} end-to-end checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error('\nE2E failure:', error?.stack || error);
  if (diagnostics.length) {
    console.error('\nRecent browser diagnostics:');
    for (const line of diagnostics) console.error(`  ${line}`);
  }
} finally {
  try {
    if (context) await context.close();
  } catch (error) {
    noteDiagnostic(`close: ${error?.message || error}`);
  }
  try {
    server.close();
  } catch {
    // already closed
  }
  if (profileDir) {
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

process.exit(exitCode);
