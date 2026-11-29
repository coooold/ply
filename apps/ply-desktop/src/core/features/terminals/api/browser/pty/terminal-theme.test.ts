import { THEME_MANIFEST } from '@ply/theme/manifest';
import { getResolvedTheme, toSrgbHex } from '@ply/theme/resolved';
import { describe, expect, it } from 'vitest';
import { getTerminalPalette } from './terminal-theme';

describe('xterm theme adapter', () => {
  it.each(THEME_MANIFEST)('supplies chrome and the full ANSI palette for $id', ({ id }) => {
    const { cssVars } = getResolvedTheme(id);
    const palette = getTerminalPalette(id);
    expect(palette.background).toBe(toSrgbHex(cssVars['--xterm-bg']));
    expect(palette.selectionForeground).toBe(toSrgbHex(cssVars['--xterm-selection-fg']));
    for (const color of [
      'black',
      'red',
      'green',
      'yellow',
      'blue',
      'magenta',
      'cyan',
      'white',
    ] as const) {
      const brightColor = `bright${color[0].toUpperCase()}${color.slice(1)}` as const;
      expect(palette[color]).toBe(toSrgbHex(cssVars[`--xterm-ansi-${color}`]));
      expect(Reflect.get(palette, brightColor)).toBe(
        toSrgbHex(cssVars[`--xterm-ansi-bright-${color}`])
      );
    }
  });
});
