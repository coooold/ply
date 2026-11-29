import { THEME_MANIFEST, type ThemeId } from '@ply/theme/manifest';
import { getResolvedTheme, toSrgbHex } from '@ply/theme/resolved';
import type { ITheme } from '@xterm/xterm';
import { resolveThemeEntry } from '@core/primitives/theme/api/theme-selection';

export function getActiveTerminalThemeId(): ThemeId {
  const root = typeof document === 'undefined' ? undefined : document.documentElement;
  const entry = THEME_MANIFEST.find(({ selector }) => root?.classList.contains(selector.slice(1)));
  return (entry ?? resolveThemeEntry(undefined)).id;
}

const terminalColors = {
  background: '--xterm-bg',
  foreground: '--xterm-fg',
  cursor: '--xterm-cursor',
  cursorAccent: '--xterm-cursor-accent',
  selectionBackground: '--xterm-selection-bg',
  selectionForeground: '--xterm-selection-fg',
  scrollbarSliderBackground: '--em-syntax-editor-scrollbar-bg',
  scrollbarSliderHoverBackground: '--em-syntax-editor-scrollbar-hover',
  scrollbarSliderActiveBackground: '--em-syntax-editor-scrollbar-hover',
  overviewRulerBorder: '--em-border',
  black: '--xterm-ansi-black',
  red: '--xterm-ansi-red',
  green: '--xterm-ansi-green',
  yellow: '--xterm-ansi-yellow',
  blue: '--xterm-ansi-blue',
  magenta: '--xterm-ansi-magenta',
  cyan: '--xterm-ansi-cyan',
  white: '--xterm-ansi-white',
  brightBlack: '--xterm-ansi-bright-black',
  brightRed: '--xterm-ansi-bright-red',
  brightGreen: '--xterm-ansi-bright-green',
  brightYellow: '--xterm-ansi-bright-yellow',
  brightBlue: '--xterm-ansi-bright-blue',
  brightMagenta: '--xterm-ansi-bright-magenta',
  brightCyan: '--xterm-ansi-bright-cyan',
  brightWhite: '--xterm-ansi-bright-white',
} as const satisfies Partial<Record<keyof ITheme, string>>;

const palettes = new Map<ThemeId, ITheme>();

export function getTerminalPalette(themeId: ThemeId): ITheme {
  const cached = palettes.get(themeId);
  if (cached) return cached;
  const { cssVars } = getResolvedTheme(themeId);
  const palette: ITheme = Object.fromEntries(
    Object.entries(terminalColors).map(([role, token]) => [role, toSrgbHex(cssVars[token])])
  );
  palettes.set(themeId, palette);
  return palette;
}

export function getActiveTerminalPalette(): ITheme {
  return getTerminalPalette(getActiveTerminalThemeId());
}
