# Tab Overflow

A calm, monochrome Chrome / Edge extension with light and dark themes that reminds you when the current window has more tabs open than your limit — then helps you close them **oldest first, one at a time**.

Built as a Manifest V3 extension with no build step and no runtime dependencies beyond the browser APIs.

Repository: <https://github.com/December-Diaries/tab-overflow>

| In-page banner | Popup — over limit |
| --- | --- |
| ![In-page banner on a fixture page, 12 tabs open against a limit of 7](docs/screenshots/banner-desktop.png) | ![Tab Overflow popup with 12 tabs open against a limit of 7](docs/screenshots/popup-over.png) |

| Popup — dark mode | Undo toast docked below the tabs |
| --- | --- |
| ![Tab Overflow popup in dark mode](docs/screenshots/popup-dark.png) | ![Popup after closing a tab, with the Undo toast docked at the bottom below the list](docs/screenshots/popup-undo.png) |

<p>
  <img src="docs/screenshots/banner-narrow.png" width="420" alt="Wrapped banner at a narrow 600px viewport" />
</p>

More captures are in [`docs/screenshots/`](docs/screenshots/): calm popup at 12/12, dark mode with the Undo toast, Notification mode selected, the blocked-notification note, the all-pinned All clear state, and the fallback review window. Fixture pages are local HTML used only for end-to-end tests and screenshots.

---

## Features

- **Counts only non-pinned tabs** in the current normal browser window. Pinned tabs are ignored everywhere.
- **Toolbar badge always up to date**
  - Hidden at `0`; exact count `1`–`99`; `99+` at `100` and above.
  - Black badge with off-white text while at or under the limit; silver `#C4C6CC` badge with black text while over the limit.
  - Reflects the counted total of the focused normal window.
- **Editable limit** — adjust inline with `−` / `+`, range `1`–`99`, default `7`. Saved instantly to `chrome.storage.sync`.
- **Two reminder styles**, switchable inline in the popup and saved instantly:
  - **Banner** (default) — a fixed full-width strip at the top of the active web page.
  - **Notification** — a silent desktop notification that stays visible until clicked or dismissed (where the OS supports `requireInteraction`).
- **Light / Dark appearance** — a compact theme button in the popup header swaps the entire monochrome palette instantly and saves the choice to `chrome.storage.sync`. Dark mode inverts the ink and surfaces while keeping silver for the over-limit signal.
- **Oldest-first tab list** in the popup:
  - Every counted tab with favicon (generic fallback when unavailable), title, domain, and when it was opened (`opened 2h ago`, `opened earlier`, …).
  - The newest counted tabs beyond the limit are marked with a silver **Over limit** tag and a silver edge mark.
  - Click a row to jump to that tab; the popup closes.
  - Click the row’s `×` to close that one tab. A **5-second Undo** toast restores it at its original strip position with its original age. The toast docks at the bottom edge in place of the footer and shortens the scrolling list above it, so it never covers a tab row.
- **Auto-saved settings** — no Apply button; keyboard-accessible controls with visible focus rings and reduced-motion support.

---

## Install

### Load unpacked in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the folder containing `manifest.json`:
   - the project root, or
   - a folder where you extracted the packaged zip.
4. Pin **Tab Overflow** from the puzzle-piece Extensions menu so its badge is visible.
5. Reload any tabs you already had open once — content scripts only attach to web pages loaded after the extension is installed or reloaded (see [Known limitations](#known-limitations)).

### Load unpacked in Microsoft Edge

1. Open `edge://extensions`.
2. Turn on **Developer mode** in the left sidebar (or **Manage extensions → Developer mode**).
3. Click **Load unpacked** and select the same folder.
4. Pin the extension from the Extensions menu.

### Packaged zip

`npm run zip` builds `dist/tab-overflow-1.0.0.zip` from the runtime files (no `node_modules`, tests, or dev scripts). Most browsers expect an unpacked folder rather than a zip: extract it first, then use **Load unpacked** on the extracted folder.

`manifest.json` targets Chromium `116+`. Chrome 127+ is recommended for the best “click notification → open toolbar popup” path.

---

## Using Tab Overflow

Open the popup from the toolbar icon:

- **Limit** (`− 7 +`) changes the allowed number of counted tabs, `1`–`99`.
- **Banner / Notification** switches how reminders appear. If the window is already over the limit, the current reminder is replaced immediately in the new style; otherwise the choice applies to the next episode.
- **Dark / Light** (moon/sun button in the header) toggles the popup appearance and is remembered for the next time the popup opens.
- **Oldest first** lists the counted tabs in the current window.
- **Clicking a row** switches to that tab and closes the popup.
- **The `×` button** closes that tab immediately and keeps the popup open so you can close several in a row. If it can be reopened, a toast at the bottom offers **Undo** for 5 seconds. Undo reopens the tab in its original tab-strip position and restores its recorded opened time, so it returns to the correct place in the oldest-first list. Browser-internal pages that cannot be recreated (`chrome://`, `edge://` settings pages, etc.) close without an Undo button.
- If every tab in the window is pinned, the list shows an **All clear** empty state explaining that pinned tabs are ignored.

Settings (limit, reminder style, and theme) are shared through Chrome/Edge profile sync when available; per-window episode state and tab ages live only for the browser session.

### The banner

The banner is a fixed strip at the very top of the active page (`position: fixed; top: 0; z-index: 2147483647`), so it does not reflow or push page content. Its host element and styles sit inside a shadow root, so site CSS does not restyle it (including pages with a strict Content-Security-Policy).

- **Review oldest tabs** opens the Tab Overflow popup for that window. If Chrome rejects `chrome.action.openPopup`, it opens the same popup as a small `424 × 700` extension window instead.
- **Dismiss** hides the banner and silences the reminder for the rest of that over-limit episode. It appears again the next time the window crosses the limit after returning to or below it.
- Responsive layouts: the title and body sit side by side on wide screens, collapse to a compact title-only strip around 900px, and wrap onto a second line on narrow windows.
- Typography uses the bundled **Fraunces** (display), **Geist** (UI/body), and **OpenMono Nerd** (meta labels) fonts. Fonts are loaded through `FontFace` and remain isolated to the shadow tree.

### The notification

Notification mode uses `chrome.notifications` with `silent: true` and `requireInteraction: true` so the reminder does not play a sound but stays on screen until you act on it or dismiss it (on operating systems that honor persistent notifications):

- Title: `N tabs open — M over your limit`
- Body: `Oldest first. Close what you don’t need, one at a time.`
- Button: `Review tabs`

Clicking the notification (or its button) opens the popup for that window, clears the notification, and silences that episode. If the count changes while the notification is still up, the existing notification is updated in place with the new numbers.

If the browser reports that notifications are blocked for the extension, Notification mode falls back to the in-page banner and the popup shows a short note above the controls explaining what happened. If you allow notifications again, the next reminder uses a desktop notification. OS-level Do Not Disturb / Focus Assist settings can still suppress notifications while the browser reports them as allowed; the popup note only appears when the browser itself reports the permission as denied.

Banner mode **never** creates a desktop notification — not even as a fallback on a restricted page. On pages that cannot host the banner (`chrome://`, `edge://`, New Tab, the Chrome Web Store, `file://`, PDF viewer pages, extension pages, etc.) Banner mode stays quiet, the previous banner is hidden, and the badge still updates. Switching back to a normal web page brings the banner back.

**New Tab consistency:** Chrome does not let extensions draw into the built-in blank New Tab page (`chrome://newtab`, `edge://newtab`, etc.). Both reminder styles now share one eligibility rule — the active tab must be an ordinary `http(s)` web page, or loading one. Opening a blank New Tab therefore triggers neither a banner nor a desktop notification; as soon as that tab becomes a web page (a search, a typed address, or a link), both styles trigger together for the current count. Opening a link or URL directly in a new tab counts immediately, with the banner appearing once the page is ready to host it.

---

## Reminder rules

An **episode** is one continuous stretch where counted tabs are greater than the limit.

| Event | What happens |
| --- | --- |
| Counted tabs go from **≤ limit** to **> limit** — open a tab, unpin a tab, lower the limit | Episode starts; the current reminder style fires as soon as the active tab is an ordinary web page (or loading one). |
| Count stays over the limit as tabs open or close | Same episode continues; banner numbers and/or notification text refresh when a web page is active; a dismissed episode stays dismissed. |
| Active tab is a blank New Tab or browser-internal page | No reminder is created or updated in either mode; any banner on the previous tab is hidden and an already-visible notification is left untouched. When a web page becomes active, the active episode reminds there. |
| Count returns to **≤ limit** — close tabs or raise the limit | Episode ends; banner and notification clear. The next crossing starts a fresh, un-silenced episode. |
| **Dismiss** banner, or click/close the notification | Silences only the current episode; resets when the count returns to ≤ limit. |
| Lower the limit again **while already over** | Treated as a fresh choice: a new episode starts and reminds immediately, even if the window was already over the old limit and had been dismissed. |
| Raise the limit so the count is **≤ limit** | Episode ends immediately. |
| Switch **Banner ↔ Notification** while over the limit | Restarts the episode in the selected style immediately: the banner is hidden and a notification is created (or the notification clears and the banner appears), even if the episode had been dismissed. Switching while at or under the limit just updates future reminders. |
| Toggle **Dark / Light** | Popup appearance only; saved instantly and never affects reminders. |
| Any tab event, limit change, or window focus change | Toolbar badge always re-evaluates, independent of reminder dismissal or mode. |

Episodes are tracked per normal browser window, so an over-limit window in the background does not borrow another window’s dismissal. The badge shows the focused window’s count.

### Tab ages

- Tabs created while the extension is active get an `openedAt` timestamp on creation. Reopening through Undo restores the original timestamp.
- Tabs that were already open when the extension was installed or the browser session started have no timestamp. They sort first (as the oldest) by ascending tab id and display **“opened earlier”** rather than inventing an age.

---

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `tabs` | Count non-pinned tabs per window, read each tab’s title/URL/favicon/active/pinned state, and close, reopen, or activate tabs from the popup. |
| `storage` | `storage.sync` holds your limit, reminder style, and light/dark theme; `storage.session` holds transient tab-open timestamps and per-window episode state. |
| `notifications` | Shows the silent desktop reminder and handles clicks / button presses. |
| Content script match `http://*/*`, `https://*/*` | Injects the in-page banner only on ordinary web pages. Browser-internal and local pages are not touched. |
| `web_accessible_resources` for `assets/fonts/*.woff2` | Lets the in-page banner load the bundled fonts inside its shadow root. |

There is no analytics, telemetry, remote code, or network service. Everything runs locally in the extension; the only network access is the browser loading favicons reported for your open tabs.

---

## Development

Requirements: Node 20+ for scripts and tests. End-to-end tests use Playwright’s full Chromium build (extensions do not load in the stripped headless shell).

```bash
npm install
npm test             # 19 unit tests for the pure logic in lib/
npm run e2e          # 28 end-to-end checks in real Chromium with the extension loaded
npm run icons        # regenerate assets/icons/icon-{16,32,48,128}.png from the brand mark
npm run zip          # build dist/tab-overflow-<version>.zip
```

### Scripts

- `npm test` runs `node --test tests/*.test.mjs` with no browser needed. Covers limit clamping, mode and theme normalization, pinned exclusion, reminder eligibility on web pages vs. New Tab/restricted pages, badge text and colors, oldest-first sorting and tie-breaking, over-limit marking, age labels, URL/domain helpers, restricted-page detection, notification copy and id round-trips, episode transitions, dismissal, limit lowering/raising, episode-restart rules for mode switches, and ordinals.
- `npm run e2e` starts a local fixture server, maps `*.test` hosts to it, loads the unpacked extension into a persistent Chromium profile, and drives the real service worker, badge, banner, notifications, and popup document. It verifies badge colors, banner DOM/layout/fonts on strict-CSP pages, dismissal, Review/notification opening the popup, light and dark themes (including persistence across popup windows), pin/unpin live updates, popup ordering and over-limit tags, row jumping, close + Undo (index, timestamp, expiry, and the docked toast not overlapping the list), limit lowering/raising, immediate mode-switch reminders in both directions, exact notification payloads (`silent`, `requireInteraction`) and in-place updates, notification click/button handling, restricted pages staying notification-free in Banner mode, blank New Tab deferral in both modes and triggering once it becomes a web page, the blocked-notification banner fallback with popup note, and the all-pinned zero state.
  - First run: `npx playwright install chromium`.
  - Use a specific browser with `CHROME_PATH=/path/to/chrome npm run e2e`.
  - Test an alternate build folder (for example an extracted zip) with `EXT_DIR=/path/to/extracted npm run e2e`.
  - Save popup screenshots with `E2E_SCREENSHOT_DIR=./shots npm run e2e`.
  - On a minimal Linux host, Chromium may need its usual shared libraries (`libnss3`, `libnspr4`, `libasound2`, etc.).
- `npm run icons` renders the Tab Overflow mark at each extension icon size using `sharp`; `assets/icons/icon.svg` is kept beside the PNGs.
- `npm run zip` writes a zip using only Node’s `zlib` (no system `zip` required), with `manifest.json`, `background.js`, `lib/`, `content/`, `popup/`, `assets/`, and `README.md`.

### Project layout

```text
tab-overflow/
├── manifest.json              # MV3 manifest: permissions, action popup, content script, icon sizes
├── background.js              # Service worker: serialized state, episodes, badge, notifications, popup API
├── lib/
│   ├── constants.js           # Shared limits, modes, themes, messages, storage keys, badge colors, notification copy
│   └── logic.js               # Dependency-free pure helpers (sorting, badge, episodes, restart rules, age labels, URLs)
├── content/
│   └── banner.js              # In-page banner in an open shadow root; FontFace loading; message wiring
├── popup/
│   ├── popup.html             # Toolbar popup markup (also used by the fallback review window)
│   ├── popup.css              # Light/dark monochrome tokens, layout, docked toast, reduced-motion styles
│   ├── popup.js               # Snapshot rendering, optimistic settings, theme toggle, close/undo/jump actions
│   └── theme-init.js          # Applies the cached theme before first paint to avoid a theme flash
├── assets/
│   ├── fonts/                 # fraunces-latin-var.woff2, geist-latin-var.woff2, openmono-nerd.woff2
│   └── icons/                 # icon-16/32/48/128.png + icon.svg
├── scripts/
│   ├── generate-icons.mjs     # Brand mark → PNG icons
│   └── package.mjs            # Runtime-only zip packager
├── tests/
│   ├── logic.test.mjs         # Node unit tests
│   └── e2e.mjs                # Playwright/Chromium end-to-end suite
├── docs/screenshots/          # Captured banner, popup, and fallback-window states
└── package.json
```

### How it works

- The **service worker** owns all mutable session state and runs every read/modify/write through one promise queue so bursty tab events cannot start duplicate episodes or notifications.
- Session state is stored in `chrome.storage.session` (`tabOpenedAt`, per-window episode records, active window id), so it survives the worker going idle without touching disk.
- The **popup** is a snapshot renderer: it asks the worker for `GET_SNAPSHOT` and sends `SET_LIMIT`, `SET_MODE`, `SET_THEME`, `CLOSE_TAB`, `REOPEN_TAB`, and `ACTIVATE_TAB`. It updates optimistically while saving and refreshes on `STATE_CHANGED`, storage changes, and a 30-second tick for relative ages. Theme changes are applied locally first (and cached in `localStorage` for the next paint), then reconciled with `chrome.storage.sync`.
- The **content script** only runs on http(s) pages and only builds its host after `BANNER_SHOW`; it reports availability with `BANNER_HELLO` so pages that become active or finish loading get the banner.
- Only messages from a content-script sender with this extension’s id are accepted for banner actions, and privileged popup actions require the extension’s own popup page (including the fallback window variant). Page scripts cannot invoke them.

---

## Design

The visual system is strictly black, white, and monochrome greys, with silver `#C4C6CC` reserved for the over-limit signal and emphasis.

- **Light palette:** ground `#E8E8E6`, surface `#FFFFFF`, sand `#F1F1EF`, ink `#111111`, muted `#666666`, silver `#C4C6CC`, on-ink `#FAFAF7`, on-ink-muted `#A8A8A4`, line `#D9D9D6`.
- **Dark palette:** ground `#0B0B0A`, surface `#181817`, sand `#242423`, ink `#F3F2EE`, muted `#9C9C98`, line `#353533`, on-ink `#151514`. Silver stays `#C4C6CC` with dark `#111111` text on silver chips and tags.
- **Type:** Fraunces for display headlines, Geist for UI and body copy, OpenMono Nerd for uppercase mono labels and counts.
- **Shape:** pill controls and tags, rounded favicon tiles, 4/8/12px radii, 400px × 600px popup, and a fixed full-width banner.
- Design canvas (badge and banner mockup): <https://doop.design/c/WJKjwBxra0>

All fonts are bundled locally in `assets/fonts/` so the extension works offline.

---

## Known limitations

- **Browser-internal pages cannot host the banner.** On New Tab, `chrome://`, `edge://`, the Web Store, `file://`, PDF viewer pages, and other privileged pages, Banner mode stays quiet and shows no desktop notification; the badge still updates. Notification mode also waits for an ordinary web page before creating or updating its notification. *(Earlier builds fell back to a notification on restricted pages; that fallback was removed to keep Banner mode banner-only and both modes consistent.)*
- **Blank New Tab pages need a navigation before reminding.** Chrome forbids extensions from injecting into `chrome://newtab` / `edge://newtab`. Opening a blank New Tab triggers neither style; once it becomes an `http(s)` page (search, typed URL, or link), the episode triggers in both modes. Opening a link directly in a new tab counts immediately, with the banner appearing as soon as the page is ready.
- **Already-open tabs need one reload after install or reload.** Chrome does not inject content scripts into pages that were already loaded, so a pre-existing http(s) tab shows no banner until reloaded (banner mode no longer substitutes a notification). New tabs and future navigations get the banner normally.
- **Notification mode triggers on ordinary web pages.** Notification mode uses the same eligibility rule as the banner, so it waits for a web page instead of firing on a blank New Tab or a browser-internal page.
- **Undo lives in the popup toast.** Once the popup closes or the 5-second toast expires, the extension no longer offers Undo. Browser-internal pages (`chrome://`, `edge://`, etc.) cannot be reopened at all and close without Undo.
- **Tab ages are session data.** After the browser fully quits or the extension is reloaded, previously open tabs have no recorded opened time and display “opened earlier”. Storage may also be cleared if the user clears extension data.
- **Restricted pages and notifications depend on browser/OS settings.** When the browser reports the extension’s notification permission as denied, Notification mode falls back to the in-page banner and the popup shows a note above the controls. If the browser reports notifications as allowed but the operating system blocks them (Focus Assist / Do Not Disturb, per-app notification settings, a missing notification service on minimal Linux desktops, etc.), the desktop notification may still not appear; Banner mode is unaffected. The `requireInteraction: true` flag keeps notifications visible until acted on where the platform honors persistent notifications.
- **Fallback review window on older or locked-down browsers.** `chrome.action.openPopup` is used when available (Chrome 127+); otherwise, or if the browser rejects the call, Review/notification clicks open a small extension popup window instead. Notification buttons and click handling look the same to you either way.
- **Only normal browser windows are tracked.** Popup, app, and DevTools windows are ignored.
- **Favicons come from Chrome.** If a tab has no favicon or its URL fails to load, the popup shows a generic monochrome page icon.
- **Tested in Chromium, not hand-installed in Edge.** The extension uses standard `chrome.*` MV3 APIs supported by Chromium-based Edge; the automated suite was run against Chrome for Testing (Chromium 161) on Linux.
