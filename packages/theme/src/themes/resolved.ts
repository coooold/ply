import Color from 'colorjs.io';
import { RESOLVED_THEMES } from '../__generated__/resolved.gen';
import type { ThemeManifestEntry, ThemeId } from './registry';
import type { ThemeTypography } from './typography';

interface BuiltinResolvedTheme {
  readonly id: ThemeId;
  readonly selector: ThemeManifestEntry['selector'];
  readonly label: string;
  readonly polarity: ThemeManifestEntry['polarity'];
  readonly typography: ThemeTypography;
  readonly cssVars: Readonly<Record<string, string>>;
}

export function getResolvedTheme(id: ThemeId): BuiltinResolvedTheme {
  return RESOLVED_THEMES[id];
}

/** Convert a concrete theme color for canvas/native consumers, preserving alpha. */
export function toSrgbHex(cssColor: string): string {
  const color = new Color(cssColor);
  const { coords, alpha } = color.to('srgb');
  const bytes = alpha === 1 ? coords : [...coords, alpha];
  return (
    '#' +
    bytes
      .map((v) =>
        Math.round(Math.max(0, Math.min(1, v)) * 255)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  );
}
