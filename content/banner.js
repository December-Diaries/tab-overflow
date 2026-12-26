// Tab Overflow — in-page banner content script.
//
// Runs on http(s) pages only. Everything lives inside an open shadow root on a
// dedicated host at the top of <html>, so page CSS cannot restyle it and site
// markup cannot clash with it. The shadow root is open so assistive tooling
// and automated tests can inspect the controls; it is still style-isolated.
// The banner is only created once the service worker says the window is over
// the limit.

(() => {
  if (globalThis.__tabOverflowBannerLoaded) return;
  globalThis.__tabOverflowBannerLoaded = true;

  const MSG = {
    BANNER_HELLO: 'TO:BANNER_HELLO',
    BANNER_SHOW: 'TO:BANNER_SHOW',
    BANNER_HIDE: 'TO:BANNER_HIDE',
    BANNER_REVIEW: 'TO:BANNER_REVIEW',
    BANNER_DISMISS: 'TO:BANNER_DISMISS',
  };

  const extensionRoot = chrome.runtime.getURL('');
  let host = null;
  let refs = null;
  let isShown = false;

  // @font-face declarations inside a shadow root are not registered by the
  // browser, so the bundled faces are added to the document's FontFaceSet
  // instead. They remain scoped to this extension's content script; the page
  // is never given the FontFace objects, and font-family is only applied
  // inside the shadow tree.
  const FONT_DEFS = [
    {
      family: 'Fraunces',
      file: 'assets/fonts/fraunces-latin-var.woff2',
      descriptors: { weight: '100 900', style: 'normal', display: 'swap' },
    },
    {
      family: 'Geist',
      file: 'assets/fonts/geist-latin-var.woff2',
      descriptors: { weight: '100 900', style: 'normal', display: 'swap' },
    },
    {
      family: 'OpenMono Nerd',
      file: 'assets/fonts/openmono-nerd.woff2',
      descriptors: { weight: '400', style: 'normal', display: 'swap' },
    },
  ];
  let fontsPromise = null;

  function ensureFonts() {
    if (fontsPromise) return fontsPromise;
    fontsPromise = (async () => {
      if (typeof FontFace !== 'function' || !document.fonts) return;
      await Promise.all(
        FONT_DEFS.map(async ({ family, file, descriptors }) => {
          try {
            const face = new FontFace(
              family,
              `url("${extensionRoot}${file}")`,
              descriptors,
            );
            document.fonts.add(face);
            await face.load();
          } catch {
            // Font loading can be blocked by a host page; system fallbacks
            // already listed in the font stacks keep the banner readable.
          }
        }),
      );
    })();
    return fontsPromise;
  }

  const STYLES = `
    :host {
      --to-ink: #111111;
      --to-surface: #FFFFFF;
      --to-on-ink: #FAFAF7;
      --to-on-ink-muted: #A8A8A4;
      --to-silver: #C4C6CC;
      --to-display: "Fraunces", Georgia, "Times New Roman", serif;
      --to-body: "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      --to-mono: "OpenMono Nerd", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    }

    *, *::before, *::after { box-sizing: border-box; }

    .banner {
      display: flex;
      align-items: center;
      gap: 16px;
      width: 100%;
      margin: 0;
      padding: 16px 32px 16px 24px;
      background: var(--to-ink);
      color: var(--to-on-ink);
      font-family: var(--to-body);
      font-size: 13px;
      font-weight: 400;
      line-height: 1.45;
      text-align: left;
      letter-spacing: normal;
      text-transform: none;
      -webkit-font-smoothing: antialiased;
      box-shadow: 0 10px 24px -16px rgba(0, 0, 0, 0.55);
      animation: to-banner-enter 180ms cubic-bezier(0.2, 0.7, 0.2, 1);
    }

    @keyframes to-banner-enter {
      from { transform: translateY(-100%); }
      to { transform: translateY(0); }
    }

    .banner-glyph {
      flex: 0 0 42px;
      width: 42px;
      height: 42px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 999px;
      background: rgba(250, 250, 247, 0.08);
      box-shadow: inset 0 0 0 1px rgba(250, 250, 247, 0.14);
    }
    .banner-glyph svg { display: block; width: 26px; height: 26px; }

    .banner-main {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .banner-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin: 0;
      font-family: var(--to-mono);
      font-size: 10px;
      font-weight: 400;
      line-height: 1.2;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: var(--to-on-ink-muted);
    }
    .meta-dot {
      flex: 0 0 6px;
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--to-silver);
    }
    .meta-sep { opacity: 0.45; }
    .meta-mobile-sep { display: none; }
    .meta-mobile-over { display: none; color: var(--to-silver); }

    .banner-row {
      display: flex;
      align-items: baseline;
      gap: 20px;
      min-width: 0;
      margin: 0;
    }

    .banner-title {
      margin: 0;
      padding: 0;
      font-family: var(--to-display);
      font-size: 25px;
      font-weight: 500;
      line-height: 1.1;
      letter-spacing: -0.01em;
      color: var(--to-on-ink);
      white-space: nowrap;
      text-transform: none;
    }

    .banner-body {
      margin: 0;
      max-width: 350px;
      font-family: var(--to-body);
      font-size: 13px;
      line-height: 1.45;
      color: var(--to-on-ink-muted);
    }
    .banner-body strong {
      color: var(--to-silver);
      font-weight: 600;
    }

    .banner-actions {
      flex: 0 0 auto;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      margin-left: 20px;
    }
    .banner-buttons {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .banner-hint {
      font-family: var(--to-mono);
      font-size: 10px;
      line-height: 1;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: var(--to-on-ink-muted);
      white-space: nowrap;
    }

    .btn {
      appearance: none;
      -webkit-appearance: none;
      border: 0;
      margin: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 38px;
      padding: 0 16px;
      border-radius: 999px;
      background: var(--to-on-ink);
      color: var(--to-ink);
      font-family: var(--to-body);
      font-size: 13px;
      font-weight: 600;
      line-height: 1;
      letter-spacing: 0.005em;
      text-transform: none;
      white-space: nowrap;
      cursor: pointer;
      box-shadow: 0 1px 0 rgba(17, 17, 17, 0.4), 0 6px 14px rgba(17, 17, 17, 0.3);
      transition: background-color 160ms ease, transform 160ms ease, color 160ms ease;
    }
    .btn:hover { background: color-mix(in srgb, var(--to-on-ink) 86%, var(--to-silver)); transform: translateY(-1px); }
    .btn:active { transform: translateY(0); }
    .btn:focus-visible { outline: 2px solid var(--to-on-ink); outline-offset: 2px; }
    .btn[data-variant="quiet"] {
      padding: 0 12px;
      background: transparent;
      color: var(--to-on-ink-muted);
      box-shadow: none;
    }
    .btn[data-variant="quiet"]:hover {
      background: rgba(250, 250, 247, 0.1);
      color: var(--to-on-ink);
      transform: none;
    }
    .btn[data-variant="quiet"]:focus-visible { outline-color: var(--to-on-ink); }
    .btn[disabled] { opacity: 0.6; cursor: default; }

    @media (max-width: 1120px) {
      .banner { gap: 12px; padding: 14px 20px 14px 18px; }
      .banner-hint { display: none; }
      .banner-body { max-width: 310px; }
    }

    @media (max-width: 900px) {
      .banner-body { display: none; }
      .meta-mobile-sep { display: inline; }
      .meta-mobile-over { display: inline; }
      .banner-actions { margin-left: 8px; }
      .banner-title { font-size: 23px; }
    }

    @media (max-width: 640px) {
      .banner {
        flex-wrap: wrap;
        align-items: center;
        gap: 10px 12px;
        padding: 12px 14px;
      }
      .banner-glyph { flex-basis: 36px; width: 36px; height: 36px; }
      .banner-glyph svg { width: 22px; height: 22px; }
      .banner-main { flex: 1 1 calc(100% - 52px); }
      .banner-title { font-size: 21px; white-space: normal; }
      .banner-actions {
        flex: 1 1 100%;
        margin-left: 0;
        align-items: flex-start;
      }
      .btn { height: 36px; padding: 0 14px; }
      .btn[data-variant="quiet"] { padding: 0 10px; }
    }

    @media (prefers-reduced-motion: reduce) {
      .banner { animation: none; }
      .btn { transition: none; }
      .btn:hover { transform: none; }
    }

    @media (forced-colors: active) {
      .banner { border-bottom: 1px solid CanvasText; }
      .btn { border: 1px solid ButtonText; }
      .btn[data-variant="quiet"] { border-color: transparent; }
    }
  `;

  const MARKUP = `
    <section class="banner" role="region" aria-label="Tab Overflow reminder">
      <div class="banner-glyph" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <rect x="7" y="8" width="18" height="4" rx="2" fill="#FAFAF7"></rect>
          <rect x="7" y="14" width="18" height="4" rx="2" fill="#A8A8A4"></rect>
          <rect x="7" y="20" width="11" height="4" rx="2" fill="#C4C6CC"></rect>
        </svg>
      </div>
      <div class="banner-main">
        <div class="banner-meta">
          <span class="meta-dot"></span>
          <span>Tab Overflow</span>
          <span class="meta-sep">/</span>
          <span><span data-count>10</span> open</span>
          <span class="meta-sep">/</span>
          <span>Limit <span data-limit>7</span></span>
          <span class="meta-sep meta-mobile-sep">/</span>
          <span class="meta-mobile-over"><span data-over-meta>3</span> over limit</span>
        </div>
        <div class="banner-row">
          <h2 class="banner-title">A little crowded in here.</h2>
          <p class="banner-body">
            <strong><span data-over>3</span> <span data-over-noun>tabs</span> over your limit.</strong>
            Review them oldest first and close what you don\u2019t need.
          </p>
        </div>
      </div>
      <div class="banner-actions">
        <div class="banner-buttons">
          <button class="btn" type="button" data-action="review" data-variant="primary">Review oldest tabs</button>
          <button class="btn" type="button" data-action="dismiss" data-variant="quiet">Dismiss</button>
        </div>
        <span class="banner-hint">Oldest first \u00B7 close one by one</span>
      </div>
    </section>
  `;

  function applyHostStyles(element) {
    const styles = {
      all: 'initial',
      position: 'fixed',
      top: '0',
      left: '0',
      right: '0',
      width: '100%',
      height: 'auto',
      display: 'block',
      'z-index': '2147483647',
      margin: '0',
      padding: '0',
      border: '0',
      background: 'transparent',
      'pointer-events': 'auto',
      'font-synthesis': 'none',
      'text-size-adjust': '100%',
      '-webkit-text-size-adjust': '100%',
    };
    for (const [property, value] of Object.entries(styles)) {
      element.style.setProperty(property, value, 'important');
    }
  }

  function buildHost() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'tab-overflow-banner-root';
    applyHostStyles(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = MARKUP;
    shadow.append(style, ...wrapper.childNodes);

    refs = {
      root: shadow.querySelector('.banner'),
      count: shadow.querySelector('[data-count]'),
      limit: shadow.querySelector('[data-limit]'),
      over: shadow.querySelector('[data-over]'),
      overMeta: shadow.querySelector('[data-over-meta]'),
      overNoun: shadow.querySelector('[data-over-noun]'),
      mobileSep: shadow.querySelector('.meta-mobile-sep'),
      review: shadow.querySelector('[data-action="review"]'),
      dismiss: shadow.querySelector('[data-action="dismiss"]'),
    };

    refs.review.addEventListener('click', () => {
      refs.review.disabled = true;
      try {
        chrome.runtime.sendMessage({ type: MSG.BANNER_REVIEW }).catch(() => {});
      } catch {
        // extension was reloaded; nothing left to open
      }
      window.setTimeout(() => {
        if (refs?.review) refs.review.disabled = false;
      }, 600);
    });

    refs.dismiss.addEventListener('click', () => {
      hide();
      try {
        chrome.runtime.sendMessage({ type: MSG.BANNER_DISMISS }).catch(() => {});
      } catch {
        // extension was reloaded
      }
    });
  }

  function updateContent(data) {
    if (!refs) return;
    const count = Math.max(0, Number(data?.count) || 0);
    const overCount = Math.max(0, Number(data?.overCount) || 0);
    const limit = Math.max(0, Number(data?.limit) || 0);
    refs.count.textContent = String(count);
    refs.over.textContent = String(overCount);
    refs.overMeta.textContent = String(overCount);
    refs.overNoun.textContent = overCount === 1 ? 'tab' : 'tabs';
    refs.limit.textContent = String(limit);
  }

  function mountHost() {
    const parent = document.documentElement || document.body;
    if (!parent) return;
    if (host.parentNode !== parent) parent.appendChild(host);
  }

  function show(data) {
    buildHost();
    ensureFonts();
    updateContent(data);
    mountHost();
    isShown = true;
  }

  function hide() {
    if (!isShown && !host?.isConnected) return;
    isShown = false;
    if (host && host.parentNode) host.parentNode.removeChild(host);
  }

  function respondSafely(sendResponse, payload) {
    try {
      sendResponse(payload);
    } catch {
      // message channel closed
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === MSG.BANNER_SHOW) {
      show(message.payload || {});
      respondSafely(sendResponse, { ok: true });
      return false;
    }
    if (message.type === MSG.BANNER_HIDE) {
      hide();
      respondSafely(sendResponse, { ok: true });
      return false;
    }
    return false;
  });

  // Tell the service worker this page can host the banner. If the window's
  // episode is active and this is its active tab, the worker replies with
  // BANNER_SHOW. If nothing is pending this is a single cheap message.
  try {
    chrome.runtime.sendMessage({ type: MSG.BANNER_HELLO }).catch(() => {});
  } catch {
    // extension context invalidated while the page stayed open
  }
})();
