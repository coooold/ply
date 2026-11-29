import { THEME_MANIFEST } from '@ply/theme/manifest';
import { getResolvedTheme } from '@ply/theme/resolved';
import { describe, expect, it } from 'vitest';
import { chatConfigForTheme } from '../config';
import { computeHighlightRaw } from './highlighter';

describe('shared chat theme', () => {
  it('emits theme variables rather than cached theme-specific syntax colors', () => {
    const result = computeHighlightRaw('const label = "a value";', 'typescript');
    const styles = result.lines.flat().map((token) => token.htmlStyle);
    expect(styles).toContainEqual({
      '--shiki-light': 'var(--em-syntax-keyword)',
      '--shiki-dark': 'var(--em-syntax-keyword)',
    });
  });

  it.each(THEME_MANIFEST)('uses $id typography for chat measurement', ({ id }) => {
    const typography = getResolvedTheme(id).typography;
    const config = chatConfigForTheme(id);
    expect(config.fonts.sans).toEqual([typography.sansFamily]);
    expect(config.fonts.mono).toEqual([typography.monoFamily]);
    expect(config.roles.body.size).toBe(typography.sizes.base);
    expect(config.roles.code.size).toBe(typography.sizes.sm);
  });
});
