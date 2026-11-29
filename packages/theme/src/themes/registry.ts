import { THEME_MANIFEST } from '../__generated__/manifest.gen';

export { THEME_MANIFEST };

export type ThemeManifestEntry = (typeof THEME_MANIFEST)[number];
export type ThemeId = ThemeManifestEntry['id'];

export const DEFAULT_THEME_ID: ThemeId = 'light';

export function isThemeId(value: unknown): value is ThemeId {
  return THEME_MANIFEST.some((entry) => entry.id === value);
}

export function getThemeEntry(id: ThemeId): ThemeManifestEntry {
  const entry = THEME_MANIFEST.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`Unknown ply theme: ${id}`);
  return entry;
}
