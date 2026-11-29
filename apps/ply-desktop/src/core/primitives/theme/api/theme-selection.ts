import {
  DEFAULT_THEME_ID,
  getThemeEntry,
  THEME_MANIFEST,
  type ThemeId,
  type ThemeManifestEntry,
} from '@ply/theme/manifest';

type SelectorClass<T extends string> = T extends `.${infer ClassName}` ? ClassName : never;
export type ThemeClass = SelectorClass<ThemeManifestEntry['selector']>;

export const THEME_STORAGE_KEY = 'emdash-theme';

function classForEntry(entry: ThemeManifestEntry): ThemeClass {
  return entry.selector.slice(1) as ThemeClass;
}

export function themeClass(id: ThemeId): ThemeClass {
  return classForEntry(getThemeEntry(id));
}

export function isThemeClass(value: unknown): value is ThemeClass {
  return THEME_MANIFEST.some((entry) => classForEntry(entry) === value);
}

export function resolveThemeEntry(value: unknown): ThemeManifestEntry {
  // Persisted light/dark classes remain valid; old “follow system” (null) uses the default.
  return (
    THEME_MANIFEST.find((entry) => classForEntry(entry) === value) ??
    getThemeEntry(DEFAULT_THEME_ID)
  );
}
