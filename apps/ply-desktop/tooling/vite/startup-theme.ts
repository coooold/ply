import { DEFAULT_THEME_ID, THEME_MANIFEST } from '@ply/theme/manifest';
import { getResolvedTheme } from '@ply/theme/resolved';
import type { Plugin } from 'vite';
import { THEME_STORAGE_KEY, themeClass } from '../../src/core/primitives/theme/api/theme-selection';

/** Inline the first-paint tokens so the splash does not wait for the application bundle. */
export function startupThemeScript(): string {
  const firstPaint = THEME_MANIFEST.map(({ id, polarity }) => {
    const { cssVars, typography } = getResolvedTheme(id);
    return {
      id,
      polarity,
      className: themeClass(id),
      bg: cssVars['--em-background'],
      fg: cssVars['--em-foreground'],
      font: typography.sansFamily,
    };
  });
  const definitions = JSON.stringify(firstPaint).replaceAll('<', '\\u003c');
  return `(() => {
    const themes = ${definitions};
    let savedTheme;
    try {
      savedTheme = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}) ?? 'null');
    } catch { /* A bad paint cache uses the default theme. */ }
    const selected = themes.find((theme) => theme.className === savedTheme)
      ?? themes.find((theme) => theme.id === ${JSON.stringify(DEFAULT_THEME_ID)});
    const root = document.documentElement;
    root.classList.add(selected.className);
    root.dataset.theme = selected.id;
    root.dataset.themePolarity = selected.polarity;
    root.style.setProperty('--boot-splash-bg', selected.bg);
    root.style.setProperty('--boot-splash-fg', selected.fg);
    root.style.setProperty('--boot-splash-font', selected.font);
  })();`;
}

export function startupThemePlugin(): Plugin {
  const script = startupThemeScript();
  return {
    name: 'ply-startup-theme',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html.replace('<!-- ply:startup-theme -->', () => `<script>${script}</script>`);
      },
    },
  };
}
