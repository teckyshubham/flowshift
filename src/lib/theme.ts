export type Theme = 'dark' | 'light';
const KEY = 'flowshift.theme';

export function readStoredTheme(): Theme {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function storeTheme(theme: Theme): void {
  try {
    globalThis.localStorage?.setItem(KEY, theme);
  } catch {
    // Private mode or storage disabled: the theme just won't persist.
  }
}

/** Browser chrome colour per theme; matches --bg in tokens.css. */
export const THEME_COLOR: Record<Theme, string> = { light: '#f0f2f5', dark: '#18191a' };

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}
