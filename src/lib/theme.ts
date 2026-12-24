export type Theme = 'dark' | 'light';
const KEY = 'flowshift.theme';

export function readStoredTheme(): Theme {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function storeTheme(theme: Theme): void {
  try {
    globalThis.localStorage?.setItem(KEY, theme);
  } catch {
    // Private mode or storage disabled: the theme just won't persist.
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}
