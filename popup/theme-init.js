// Applies the cached theme before first paint so popup and reminder windows do
// not flash the opposite theme while chrome.storage is being read. popup.js /
// notification.js reconcile with chrome.storage.sync (the source of truth).
(() => {
  try {
    const cached = window.localStorage.getItem('tabOverflowTheme');
    if (cached === 'dark' || cached === 'light') {
      document.documentElement.dataset.theme = cached;
    }
  } catch {
    // localStorage unavailable — the page script will apply the synced value.
  }
})();
