import { THEME_MANIFEST } from '@ply/theme/manifest';
import { describe, expect, it } from 'vitest';
import { isThemeClass, resolveThemeEntry, themeClass } from '../api/theme-selection';

describe('desktop theme selection', () => {
  it('persists every built-in theme using its actual CSS class', () => {
    expect(THEME_MANIFEST.filter((entry) => entry.polarity === 'light')).toHaveLength(3);
    expect(THEME_MANIFEST.filter((entry) => entry.polarity === 'dark')).toHaveLength(3);
    for (const entry of THEME_MANIFEST) {
      const selected = themeClass(entry.id);
      expect('.' + selected).toBe(entry.selector);
      expect(isThemeClass(selected)).toBe(true);
      expect(resolveThemeEntry(selected)).toBe(entry);
    }
  });

  it('keeps old explicit selections and no longer follows the system for null', () => {
    expect(resolveThemeEntry('emlight').id).toBe('light');
    expect(resolveThemeEntry('emdark').id).toBe('dark');
    for (const invalid of [null, undefined, 'system', 'unexpected']) {
      expect(resolveThemeEntry(invalid).id).toBe('light');
    }
  });
});
