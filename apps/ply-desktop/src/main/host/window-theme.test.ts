import { THEME_MANIFEST } from '@ply/theme/manifest';
import { getResolvedTheme, toSrgbHex } from '@ply/theme/resolved';
import { afterEach, describe, expect, it } from 'vitest';
import { getWindowTheme, setWindowTheme } from './window-theme';

afterEach(() => {
  setWindowTheme(undefined);
});

describe('native window theme', () => {
  it.each(THEME_MANIFEST)(
    'uses an opaque native background and the polarity for $id',
    ({ id, selector, polarity }) => {
      expect(setWindowTheme(selector.slice(1)).polarity).toBe(polarity);
      const { background } = getWindowTheme();
      expect(background).toMatch(/^#[\da-f]{6}$/i);
      expect(background).toBe(toSrgbHex(getResolvedTheme(id).cssVars['--em-background']));
    }
  );

  it('uses a fixed theme for pre-settings startup and old automatic mode', () => {
    expect(getWindowTheme().id).toBe(THEME_MANIFEST[0].id);
    setWindowTheme(THEME_MANIFEST[3].selector.slice(1));
    expect(setWindowTheme(null).id).toBe(THEME_MANIFEST[0].id);
  });
});
