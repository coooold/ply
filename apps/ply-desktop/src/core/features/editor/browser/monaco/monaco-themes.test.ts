import { THEME_MANIFEST } from '@ply/theme/manifest';
import { getResolvedTheme, toSrgbHex } from '@ply/theme/resolved';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMonacoTheme,
  defineMonacoThemes,
  getMonacoTheme,
  getMonacoTypography,
} from './monaco-themes';

describe('Monaco theme adapter', () => {
  it('registers a different Monaco theme for every workbench theme', () => {
    const defineTheme = vi.fn();
    defineMonacoThemes({ editor: { defineTheme } });
    const names = THEME_MANIFEST.map(({ selector }) => getMonacoTheme(selector.slice(1)));
    expect(new Set(names).size).toBe(6);
    expect(defineTheme.mock.calls.map(([name]) => name)).toEqual(names);
  });

  it.each(THEME_MANIFEST)(
    'the $id palette supplies editor, diff and syntax colors',
    ({ id, polarity, selector }) => {
      const palette = getResolvedTheme(id);
      const { colors, rules, base, inherit } = buildMonacoTheme(id);
      expect(base).toBe(polarity === 'dark' ? 'vs-dark' : 'vs');
      expect(inherit).toBe(false);
      expect(colors['editor.background']).toBe(toSrgbHex(palette.cssVars['--monaco-bg']));
      expect(colors['editor.selectionBackground']).toBe(
        toSrgbHex(palette.cssVars['--monaco-selection-bg'])
      );
      expect(colors['diffEditor.insertedLineBackground']).toBe(
        toSrgbHex(palette.cssVars['--monaco-inserted-line-bg'])
      );
      expect(colors['diffEditor.removedLineBackground']).toBe(
        toSrgbHex(palette.cssVars['--monaco-removed-line-bg'])
      );
      expect(rules.find(({ token }) => token === 'string')?.foreground).toBe(
        toSrgbHex(palette.cssVars['--em-syntax-string']).slice(1)
      );
      expect(rules[0]?.foreground).toBe(colors['editor.foreground'].slice(1));
      for (const color of Object.values(colors))
        expect(color).toMatch(/^#[\da-f]{6}([\da-f]{2})?$/i);
      expect(getMonacoTypography(selector.slice(1))).toEqual({
        fontFamily: palette.typography.editorFamily,
        fontSize: palette.typography.editorSize,
        lineHeight: palette.typography.editorLineHeight,
      });
    }
  );
});
