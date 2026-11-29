import { getResolvedTheme, toSrgbHex } from '@ply/theme/resolved';
import { resolveThemeEntry } from '@core/primitives/theme/api/theme-selection';

let activeTheme = resolveThemeEntry(undefined);

export function getWindowTheme() {
  const theme = getResolvedTheme(activeTheme.id);
  return { ...theme, background: toSrgbHex(theme.cssVars['--em-background']) };
}

export function setWindowTheme(value: unknown) {
  activeTheme = resolveThemeEntry(value);
  return getWindowTheme();
}
