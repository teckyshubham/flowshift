// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, readStoredTheme, storeTheme } from './theme.js';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('theme', () => {
  it('defaults to light when nothing is stored', () => {
    expect(readStoredTheme()).toBe('light');
  });

  it('returns dark only when dark was stored', () => {
    storeTheme('dark');
    expect(readStoredTheme()).toBe('dark');
    storeTheme('light');
    expect(readStoredTheme()).toBe('light');
    localStorage.setItem('flowshift.theme', 'sepia');
    expect(readStoredTheme()).toBe('light');
  });

  it('falls back to light when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(readStoredTheme()).toBe('light');
  });

  it('applies the theme to <html> and the theme-color meta', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(meta.content).toBe('#18191a');
    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(meta.content).toBe('#f0f2f5');
    meta.remove();
  });
});
