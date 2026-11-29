import { THEME_MANIFEST, type ThemeManifestEntry } from '@ply/theme/manifest';
import { THEME_STORAGE_KEY, themeClass } from '../api/theme-selection';

export function applyTheme(root: HTMLElement, theme: ThemeManifestEntry) {
  const selected = themeClass(theme.id);
  for (const { id } of THEME_MANIFEST) {
    const candidate = themeClass(id);
    root.classList.toggle(candidate, candidate === selected);
  }
  root.dataset.themePolarity = theme.polarity;
  root.dataset.theme = theme.id;
  // The inline splash values are only needed until the real stylesheet is active.
  root.style.removeProperty('--boot-splash-bg');
  root.style.removeProperty('--boot-splash-fg');
  root.style.removeProperty('--boot-splash-font');
}

export function readCachedTheme() {
  try {
    return JSON.parse(localStorage.getItem(THEME_STORAGE_KEY) ?? 'null') as unknown;
  } catch {
    // Inaccessible or malformed startup cache falls back to the default theme.
    return null;
  }
}
