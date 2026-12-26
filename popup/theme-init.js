// Applies the cached theme before first paint so the popup/review window does
// not flash the opposite theme while chrome.storage is being read. popup.js
// reconciles with chrome.storage.sync (the source of truth) and removes the
// temporary theme-loading class; the timer is only a safety net.
(() => {
  try {
    const cached = window.localStorage.getItem('tabOverflowTheme');
    if (cached === 'dark' || cached === 'light') {
      document.documentElement.dataset.theme = cached;
    }
  } catch {
    // localStorage unavailable — popup.js will apply the synced value.
  }
  window.setTimeout(() => {
    document.documentElement.classList.remove('theme-loading');
  }, 600);
})();
