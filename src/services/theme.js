/**
 * Theme handling: light/dark/system, persisted in localStorage so the
 * correct theme is applied before the first paint (no flash).
 */
const THEME_KEY = 'subq-theme';

function storage() {
  try {
    return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getThemePreference() {
  const value = storage()?.getItem(THEME_KEY);
  return ['light', 'dark', 'system'].includes(value) ? value : 'system';
}

export function resolveTheme(preference = getThemePreference()) {
  if (preference === 'light' || preference === 'dark') return preference;
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  return media?.matches ? 'dark' : 'light';
}

export function applyTheme(preference = getThemePreference()) {
  const resolved = resolveTheme(preference);
  if (globalThis.document?.documentElement) {
    globalThis.document.documentElement.dataset.theme = resolved;
    globalThis.document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

export function setThemePreference(preference) {
  const value = ['light', 'dark', 'system'].includes(preference) ? preference : 'system';
  storage()?.setItem(THEME_KEY, value);
  return applyTheme(value);
}

export function watchSystemTheme(callback) {
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  if (!media?.addEventListener) return () => {};
  const handler = () => callback(media.matches ? 'dark' : 'light');
  media.addEventListener('change', handler);
  return () => media.removeEventListener('change', handler);
}
