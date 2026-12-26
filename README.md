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

More captures are in [`docs/screenshots/`](docs/screenshots/): calm popup at 12/12, dark mode with the Undo toast, Notification mode selected in the popup, the all-pinned All clear state, and the fallback review window. Fixture pages are local HTML used only for end-to-end tests and screenshots.

---

## Features

- **Counts only non-pinned tabs** in the current normal browser window. Pinned tabs are ignored everywhere.
- **Toolbar badge always up to date**
  - Hidden at `0`; exact count `1`–`99`; `99+` at `100` and above.
  - Black badge with off-white text while at or under the limit; silver `#C4C6CC` badge with black text while over the limit.
  - Reflects the counted total of the focused normal window.
- **Editable limit** — adjust inline with `−` / `+`, range `1`–`99`, default `7`. Saved instantly to `chrome.storage.sync`.
- **Two reminder styles**, switchable inline in the popup and saved instantly:
  - **Banner** (default) — a fixed full-width strip at the top of the active web page. Banner mode **never** opens a separate notification window or fires a desktop notification.
  - **Notification** — a native system notification (`chrome.notifications`, shown as a Windows/Edge/Chrome toast), triggered immediately even from a blank New Tab.
  - **Blank New Tab note:** Chrome/Edge do not let extensions inject anything into `chrome://newtab` or `edge://newtab`. Opening a blank New Tab therefore fires the Notification immediately; Banner mode stays quiet until the tab becomes a regular web page (search, typed URL, or link), at which point the in-page banner appears. Replacing the browser's New Tab page is the only way to show a banner there, and this extension deliberately does not hijack it.
- **Light / Dark appearance** — a compact theme button in the popup header swaps the entire monochrome palette instantly and saves the choice to `chrome.storage.sync`. Dark mode inverts the ink and surfaces while keeping silver for the over-limit signal.
- **Oldest-first tab list** in the popup:
  - Every counted tab with favicon (generic fallback when unavailable), title, domain, and when it was opened (`opened 2h ago`, `opened earlier`, …).
  - The newest counted tabs beyond the limit are marked with a silver **Over limit** tag and a silver edge mark.
  - Click a row to jump to that tab; the popup closes.
  - Click the row’s `×` to close that one tab. A **5-second Undo** toast restores it at its original strip position with its original age. The toast docks at the bottom edge in place of the footer and shortens the scrolling list above it, so it never covers a tab row.
  - Closing the **current/active tab** works too, including when the direct reply to the popup is dropped: the worker broadcasts the close result separately so Undo still appears and the popup stays open for the next tab.
- **Fast-opening popup** — the static popup shell paints immediately with no synchronous `localStorage` read and no blocking theme/target lookups; the live snapshot and theme load asynchronously in parallel. *For the fastest possible open when developing on Windows, load the unpacked extension from a Windows-local folder rather than the `\\wsl.localhost\...` network path — see [Windows / WSL tip](#windows--wsl-tip).*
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
- **The `×` button** closes that tab immediately — including the current/active tab — and keeps the popup open so you can close several in a row. If it can be reopened, a toast at the bottom offers **Undo** for 5 seconds. Undo reopens the tab in its original tab-strip position and restores its recorded opened time, so it returns to the correct place in the oldest-first list. Browser-internal pages that cannot be recreated (`chrome://`, `edge://` settings pages, etc.) close without an Undo button.
- If every tab in the window is pinned, the list shows an **All clear** empty state explaining that pinned tabs are ignored.

Settings (limit, reminder style, and theme) are shared through Chrome/Edge profile sync when available; per-window episode state and tab ages live only for the browser session.

### The banner

The banner is a fixed strip at the very top of the active page (`position: fixed; top: 0; z-index: 2147483647`), so it does not reflow or push page content. Its host element and styles sit inside a shadow root, so site CSS does not restyle it (including pages with a strict Content-Security-Policy).

- **Review oldest tabs** opens the Tab Overflow popup for that window. If Chrome rejects `chrome.action.openPopup`, it opens the same popup as a small `424 × 700` extension window instead.
- **Dismiss** hides the banner and silences the reminder for the rest of that over-limit episode. It appears again the next time the window crosses the limit after returning to or below it.
- Responsive layouts: the title and body sit side by side on wide screens, collapse to a compact title-only strip around 900px, and wrap onto a second line on narrow windows.
- Typography uses the bundled **Fraunces** (display), **Geist** (UI/body), and **OpenMono Nerd** (meta labels) fonts. Fonts are loaded through `FontFace` and remain isolated to the shadow tree.

### The notification

Notification mode uses the browser's native notification API (`chrome.notifications`), which on Windows appears as a normal system notification for Edge/Chrome:

- Title: `N tabs open — M over your limit`
- Body: `Oldest first. Close what you don’t need, one at a time.`
- Button: `Review tabs`
- `silent: true` (no notification sound), standard Windows toast behavior.

Clicking the notification (or its button) opens the Tab Overflow popup for that window, clears the notification, and silences that episode. If the count changes while the notification is up, the same notification is updated in place with the new numbers. Banner mode never calls `chrome.notifications` and never opens a separate reminder window.

Because the notification is native, it does not need an injectable page: opening a **blank New Tab** in Notification mode fires/updates the system notification immediately. On Windows, make sure system notifications are enabled for Edge/Chrome and Focus Assist / Do Not Disturb is not blocking them; if the browser reports the extension's notification permission as denied, Notification mode falls back to the in-page banner on ordinary web pages.

Chrome and Edge do not allow extensions to inject the in-page banner into the built-in blank New Tab page (`chrome://newtab`, `edge://newtab`) or other privileged pages (`chrome://`, `edge://`, Web Store, `file://`, PDF viewer pages, extension pages). In **Banner mode** those pages simply stay quiet — no notification and no popup window — and the badge still updates. As soon as an ordinary `http(s)` web page is active (the New Tab is searched or navigated, or you switch to another web tab), the current episode's banner appears.

---

## Reminder rules

An **episode** is one continuous stretch where counted tabs are greater than the limit.

| Event | What happens |
| --- | --- |
| Counted tabs go from **≤ limit** to **> limit** — open any tab (including a blank New Tab), unpin a tab, lower the limit | Episode starts; Notification mode fires the native notification immediately (including on a blank New Tab), Banner mode shows the in-page banner as soon as the active tab is an ordinary web page. |
| Count stays over the limit as tabs open or close | Same episode continues; banner numbers and/or native notification text refresh; a dismissed episode stays dismissed. |
| Active tab is a blank New Tab or browser-internal page | Banner mode stays quiet (no banner, no notification, no popup window); the badge still updates. Notification mode fires/updates the native notification normally. When a web page becomes active, Banner mode shows the banner for the active episode. |
| Count returns to **≤ limit** — close tabs or raise the limit | Episode ends; banner and notification clear. The next crossing starts a fresh, un-silenced episode. |
| **Dismiss** banner, click **Review tabs** on the notification, or close/clear the notification | Silences only the current episode; resets when the count returns to ≤ limit. |
| Lower the limit again **while already over** | Treated as a fresh choice: a new episode starts and reminds immediately, even if the window was already over the old limit and had been dismissed. |
| Raise the limit so the count is **≤ limit** | Episode ends immediately. |
| Switch **Banner ↔ Notification** while over the limit | Restarts the episode in the selected style immediately: the banner is hidden and a native notification is created (or the notification clears and the banner appears), even if the episode had been dismissed. Switching while at or under the limit just updates future reminders. |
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
| `notifications` | Shows the native Notification-mode reminder and handles its click / **Review tabs** button. |
| Content script match `http://*/*`, `https://*/*` | Injects the in-page banner only on ordinary web pages. Browser-internal and local pages are not touched. |
| `web_accessible_resources` for `assets/fonts/*.woff2` | Lets the in-page banner load the bundled fonts inside its shadow root. |

There is no analytics, telemetry, remote code, or network service. Everything runs locally in the extension; the only network access is the browser loading favicons reported for your open tabs.

---

## Development

Requirements: Node 20+ for scripts and tests. End-to-end tests use Playwright’s full Chromium build (extensions do not load in the stripped headless shell).

```bash
npm install
npm test             # 18 unit tests for the pure logic in lib/
npm run e2e          # 29 end-to-end checks in real Chromium with the extension loaded
npm run icons        # regenerate assets/icons/icon-{16,32,48,128}.png from the brand mark
npm run zip          # build dist/tab-overflow-<version>.zip
```

### Scripts

- `npm test` runs `node --test tests/*.test.mjs` with no browser needed. Covers limit clamping, mode and theme normalization, pinned exclusion, badge text and colors, oldest-first sorting and tie-breaking, over-limit marking, age labels, URL/domain/restricted-page helpers, notification copy and ID round-trips, episode transitions, dismissal, limit lowering/raising, episode-restart rules for mode switches, and ordinals.
- `npm run e2e` starts a local fixture server, maps `*.test` hosts to it, loads the unpacked extension into a persistent Chromium profile, and drives the real service worker, badge, banner, native notification API calls, and popup document. It verifies badge colors, banner DOM/layout/fonts on strict-CSP pages, dismissal, Review/notification opening the popup, light and dark themes, pin/unpin live updates, popup ordering and over-limit tags, row jumping, close + Undo (index, timestamp, expiry, docked toast not overlapping, closing the active tab through the `TAB_CLOSED` broadcast when the direct reply is lost, and closing the active blank New Tab), limit lowering/raising, immediate mode-switch reminders, native notification payloads/updates/click/button handling, restricted pages staying notification-free in Banner mode, blank New Tab behavior in both modes (native notification immediately in Notification mode; Banner waits for a web page), and the all-pinned zero state.
  - First run: `npx playwright install chromium`.
  - Use a specific browser with `CHROME_PATH=/path/to/chrome npm run e2e`.
  - Test an alternate build folder (for example an extracted zip) with `EXT_DIR=/path/to/extracted npm run e2e`.
  - Save popup screenshots with `E2E_SCREENSHOT_DIR=./shots npm run e2e`.
  - On a minimal Linux host, Chromium may need its usual shared libraries (`libnss3`, `libnspr4`, `libasound2`, etc.).
- `npm run icons` renders the Tab Overflow mark at each extension icon size using `sharp`; `assets/icons/icon.svg` is kept beside the PNGs.
- `npm run zip` writes a zip using only Node’s `zlib` (no system `zip` required), with `manifest.json`, `background.js`, `lib/`, `content/`, `popup/`, `assets/`, and `README.md`.

### Windows / WSL tip

If you load the unpacked extension from a WSL network path such as `\\wsl.localhost\Ubuntu\home\...`, Edge/Chrome has to fetch every popup file, script module, and font over the WSL 9P filesystem on each open — that can add roughly a second to the toolbar popup even though the page itself is fast. Copy or extract the extension to a Windows-local folder (for example `C:\Users\<you>\tab-overflow`), then use **Load unpacked** on that folder. The popup, notification click target, and review window will open at local speed.

### Project layout

```text
tab-overflow/
├── manifest.json              # MV3 manifest: permissions, action popup, content script, icon sizes
├── background.js              # Service worker: serialized state, episodes, badge, native notifications, popup API
├── lib/
│   ├── constants.js           # Shared limits, modes, themes, messages, storage keys, badge colors, notification copy
│   └── logic.js               # Dependency-free pure helpers (sorting, badge, episodes, restart rules, age labels, URLs)
├── content/
│   └── banner.js              # In-page banner in an open shadow root; FontFace loading; message wiring
├── popup/
│   ├── popup.html             # Toolbar popup markup (also used by the fallback review window)
│   ├── popup.css              # Light/dark monochrome tokens, layout, docked toast, reduced-motion styles
│   └── popup.js               # Snapshot rendering, optimistic settings, theme, close/undo/jump, TAB_CLOSED sync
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

- The **service worker** owns all mutable session state and runs every read/modify/write through one promise queue so bursty tab events cannot start duplicate episodes or duplicate reminders.
- Session state is stored in `chrome.storage.session` (`tabOpenedAt`, per-window episode records, active window id), so it survives the worker going idle without touching disk.
- The **popup** is a snapshot renderer: it asks the worker for `GET_SNAPSHOT` and sends `SET_LIMIT`, `SET_MODE`, `SET_THEME`, `CLOSE_TAB`, `REOPEN_TAB`, and `ACTIVATE_TAB`. Its shell paints immediately with no synchronous `localStorage` or blocking target/theme lookups; the worker snapshot and theme load asynchronously in parallel, settings update optimistically while saving, and it refreshes on `STATE_CHANGED`, `TAB_CLOSED`, storage changes, and a 30-second tick for relative ages.
- **Notifications** use `chrome.notifications` (native OS toast) and do not depend on an injectable page. They are created/updated immediately on count changes, cleared when the episode ends or the style switches, and clicks/button presses open the review popup for that window.
- **Closing tabs:** the worker removes the tab and both replies directly and broadcasts `TAB_CLOSED` with the captured Undo data. If closing the active tab (including a blank New Tab) drops the direct reply channel, the broadcast still drives the Undo toast in the popup.
- The **content script** only runs on http(s) pages and only builds its host after `BANNER_SHOW`; it reports availability with `BANNER_HELLO` so pages that become active or finish loading get the banner. Banner mode stays quiet on pages that cannot host it.
- Only messages from a content-script sender with this extension’s id are accepted for banner actions; privileged popup actions require the extension’s own popup page (including the fallback review-window variant). Page scripts cannot invoke them.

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

- **Notifications are native OS notifications.** Notification mode uses `chrome.notifications` (a Windows/Edge/Chrome system toast), not a separate extension window. If Windows Focus Assist / Do Not Disturb is on, or notifications for Edge/Chrome are disabled in Windows settings, the toast can be suppressed even though the extension requested it.
- **Browser-internal pages cannot host the in-page banner.** On blank New Tab, `chrome://`, `edge://`, the Web Store, `file://`, PDF viewer pages, and other privileged pages, Banner mode stays quiet: no banner, no notification, and no popup window (the badge still updates). Once an `http(s)` page is active, Banner mode shows the in-page banner for the active episode.
- **Blank New Tabs in Banner mode wait for a web page.** Chrome/Edge forbid injecting into `chrome://newtab` / `edge://newtab`. Banner mode therefore cannot draw there without replacing your New Tab page (which this extension does not do). Notification mode does fire immediately on a blank New Tab because native notifications do not need page access.
- **Already-open tabs need one reload after install or reload.** Chrome does not inject content scripts into pages that were already loaded, so a pre-existing http(s) tab shows no in-page banner until reloaded. New tabs and future navigations get the in-page banner normally.
- **Undo lives in the popup toast.** Once the popup closes or the 5-second toast expires, the extension no longer offers Undo. Browser-internal pages (`chrome://`, `edge://`, etc.) cannot be reopened at all and close without Undo. Closing the active/current tab works when the direct reply is lost: the worker’s `TAB_CLOSED` broadcast supplies the Undo data instead.
- **Tab ages are session data.** After the browser fully quits or the extension is reloaded, previously open tabs have no recorded opened time and display “opened earlier”. Storage may also be cleared if the user clears extension data.
- **Fallback review window on older or locked-down browsers.** `chrome.action.openPopup` is used when available (Chrome 127+); otherwise, or if the browser rejects the call, Review/notification actions open a small extension popup window instead. Notification button and click handling look the same to you either way.
- **Only normal browser windows are tracked.** Popup, app, and DevTools windows are ignored.
- **Unpacked-from-WSL loading is slower.** If Edge/Chrome loads the unpacked extension directly from a `\\wsl.localhost\...` path, every popup asset is fetched over the WSL filesystem on open. For best popup-open speed, load from a Windows-local folder; see [Windows / WSL tip](#windows--wsl-tip).
- **Favicons come from Chrome.** If a tab has no favicon or its URL fails to load, the popup shows a generic monochrome page icon.
- **Tested in Chromium, not hand-installed in Edge.** The extension uses standard `chrome.*` MV3 APIs supported by Chromium-based Edge; the automated suite was run against Chrome for Testing (Chromium 161) on Linux.
