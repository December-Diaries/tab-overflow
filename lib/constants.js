// Shared constants for Tab Overflow. Keep this file dependency-free:
// it is imported by the service worker, the popup, and the Node tests.

export const DEFAULT_LIMIT = 7;
export const MIN_LIMIT = 1;
export const MAX_LIMIT = 99;
export const BADGE_MAX = 99;

export const MODES = Object.freeze({
  BANNER: 'banner',
  NOTIFICATION: 'notification',
});
export const DEFAULT_MODE = MODES.BANNER;

export const THEMES = Object.freeze({
  LIGHT: 'light',
  DARK: 'dark',
});
export const DEFAULT_THEME = THEMES.LIGHT;

export const STORAGE_KEYS = Object.freeze({
  LIMIT: 'limit',
  MODE: 'mode',
  THEME: 'theme',
  TAB_OPENED_AT: 'tabOpenedAt',
  WINDOW_STATES: 'windowStates',
  ACTIVE_WINDOW_ID: 'activeWindowId',
});

export const BADGE_COLORS = Object.freeze({
  over: Object.freeze({ background: '#C4C6CC', text: '#111111' }),
  calm: Object.freeze({ background: '#111111', text: '#F7F5EA' }),
});

export const UNDO_WINDOW_MS = 5000;

export const NOTIFICATION_BUTTON = 'Review tabs';
export const NOTIFICATION_BODY =
  'Oldest first. Close what you don\u2019t need, one at a time.';

// Runtime messages. Prefix keeps accidental collisions out of the router.
export const MSG = Object.freeze({
  BANNER_HELLO: 'TO:BANNER_HELLO',
  BANNER_SHOW: 'TO:BANNER_SHOW',
  BANNER_HIDE: 'TO:BANNER_HIDE',
  BANNER_REVIEW: 'TO:BANNER_REVIEW',
  BANNER_DISMISS: 'TO:BANNER_DISMISS',
  REMINDER_REVIEW: 'TO:REMINDER_REVIEW',
  REMINDER_DISMISS: 'TO:REMINDER_DISMISS',
  GET_SNAPSHOT: 'TO:GET_SNAPSHOT',
  SET_LIMIT: 'TO:SET_LIMIT',
  SET_MODE: 'TO:SET_MODE',
  SET_THEME: 'TO:SET_THEME',
  CLOSE_TAB: 'TO:CLOSE_TAB',
  TAB_CLOSED: 'TO:TAB_CLOSED',
  REOPEN_TAB: 'TO:REOPEN_TAB',
  ACTIVATE_TAB: 'TO:ACTIVATE_TAB',
  STATE_CHANGED: 'TO:STATE_CHANGED',
});
