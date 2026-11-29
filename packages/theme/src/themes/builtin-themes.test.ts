import Color from 'colorjs.io';
import { describe, expect, it } from 'vitest';
import { SYNTAX_TEMPLATE } from '../core/contract/syntax-template';
import { ALL_THEMES } from './all-themes';
import { THEME_MANIFEST, getThemeEntry, isThemeId } from './registry';
import { getResolvedTheme, toSrgbHex } from './resolved';
import { resolveTypography, typographyCss } from './typography';

describe('built-in style themes', () => {
  it('generates three themes in each polarity and matching runtime data', () => {
    expect(THEME_MANIFEST.filter(({ polarity }) => polarity === 'light')).toHaveLength(3);
    expect(THEME_MANIFEST.filter(({ polarity }) => polarity === 'dark')).toHaveLength(3);
    expect(new Set(THEME_MANIFEST.map(({ id }) => id)).size).toBe(6);
    expect(isThemeId('system')).toBe(false);
    for (const theme of ALL_THEMES) {
      const { id, label, polarity, selector, typography, cssVars } = theme;
      if (!isThemeId(id)) throw new Error(`Theme ${id} missing from generated manifest`);
      expect(getThemeEntry(id)).toEqual({ id, label, polarity, selector });
      expect(getResolvedTheme(id)).toEqual({ id, label, polarity, selector, typography, cssVars });
    }
  });

  it('provides the same color and typography roles for all six themes', () => {
    const expectedKeys = Object.keys(ALL_THEMES[0].cssVars).sort();
    for (const { typography, cssVars } of ALL_THEMES) {
      expect(Object.keys(cssVars).sort()).toEqual(expectedKeys);
      expect(cssVars['--em-font-sans']).toBe(typography.sansFamily);
      expect(cssVars['--em-font-mono']).toBe(typography.monoFamily);
      expect(cssVars['--em-font-size-editor']).toBe(`${typography.editorSize}px`);
      expect(cssVars['--em-font-size-terminal']).toBe(`${typography.terminalSize}px`);
      expect(Object.keys(cssVars).filter((key) => key.startsWith('--xterm-ansi-'))).toHaveLength(
        16
      );
      for (const role of Object.keys(SYNTAX_TEMPLATE)) {
        expect(cssVars[`--em-syntax-${role}`]).toMatch(/^#[a-f0-9]{6}$/);
      }
    }
  });

  it('applies overrides without dropping unmodified typography roles', () => {
    const defaults = resolveTypography();
    const typography = resolveTypography({
      monoFamily: 'Example Mono, monospace',
      sizes: { sm: 15 },
      editorSize: 16,
      terminalSize: 14,
    });
    expect(typography.editorFamily).toBe('Example Mono, monospace');
    expect(typography.sizes.base).toBe(defaults.sizes.base);
    expect(typographyCss(typography)).toMatchObject({
      '--em-font-editor': 'Example Mono, monospace',
      '--em-font-size-editor': '16px',
      '--em-font-size-terminal': '14px',
      '--em-text-sm': '15px',
      '--em-type-code-font-size': 'var(--em-text-sm)',
    });
  });

  it('keeps foreground text readable on each workbench and editor canvas', () => {
    for (const { id, cssVars } of ALL_THEMES) {
      for (const [background, foreground] of [
        ['--em-background', '--em-foreground'],
        ['--em-surface-base', '--em-foreground'],
        ['--em-surface-base', '--em-foreground-muted'],
        ['--em-surface-base', '--em-link-foreground'],
        ['--em-primary-button-background', '--em-primary-button-foreground'],
        ['--em-primary-button-background-hover', '--em-primary-button-foreground'],
        ['--monaco-bg', '--monaco-fg'],
        ['--monaco-bg', '--monaco-line-number'],
        ['--xterm-bg', '--xterm-fg'],
        ...Object.keys(SYNTAX_TEMPLATE).map((role) => ['--monaco-bg', `--em-syntax-${role}`]),
      ]) {
        expect(
          new Color(cssVars[foreground]).contrastWCAG21(new Color(cssVars[background])),
          `${id}: ${foreground} on ${background}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps same-polarity workbenches, editors, and interaction highlights visually distinct', () => {
    const minDistances = {
      '--em-background': 0.025,
      '--em-surface-base': 0.03,
      '--monaco-bg': 0.025,
      '--em-primary-button-background': 0.15,
      '--em-syntax-keyword': 0.045,
      '--em-syntax-string': 0.1,
    };
    for (const [i, theme] of ALL_THEMES.entries()) {
      for (const other of ALL_THEMES.slice(i + 1)) {
        if (theme.polarity !== other.polarity) continue;
        for (const [role, minDistance] of Object.entries(minDistances)) {
          const deltaE = new Color(theme.cssVars[role]).deltaE(
            new Color(other.cssVars[role]),
            'OK'
          );
          expect(deltaE, `${theme.id} vs ${other.id}: ${role}`).toBeGreaterThanOrEqual(minDistance);
        }
      }
    }
  });

  it('preserves alpha when passing theme overlay colors to native consumers', () => {
    expect(toSrgbHex('#cccccc')).toBe('#cccccc');
    expect(toSrgbHex('#ff000080')).toBe('#ff000080');
    for (const { cssVars } of ALL_THEMES) {
      expect(toSrgbHex(cssVars['--monaco-inserted-line-bg'])).toMatch(/^#[a-f0-9]{8}$/);
      expect(toSrgbHex(cssVars['--em-background'])).toMatch(/^#[a-f0-9]{6}$/);
    }
  });
});
