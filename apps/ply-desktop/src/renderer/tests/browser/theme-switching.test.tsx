import { THEME_MANIFEST } from '@ply/theme/manifest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import ThemeCard from '@core/features/settings/browser/components/ThemeCard';
import {
  themeClass,
  THEME_STORAGE_KEY,
  type ThemeClass,
} from '@core/primitives/theme/api/theme-selection';
import '@ply/ui/style.css';
import '@renderer/index.css';
import { ThemeProvider } from '@core/primitives/theme/browser';

it('selects all six themes in the existing settings entry and applies their design tokens', async () => {
  const reactTest = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousEnvironment = reactTest.IS_REACT_ACT_ENVIRONMENT;
  reactTest.IS_REACT_ACT_ENVIRONMENT = true;
  const html = document.documentElement;
  const previousAttributes = [
    html.className,
    html.dataset.theme,
    html.dataset.themePolarity,
  ] as const;
  const previousCache = localStorage.getItem(THEME_STORAGE_KEY);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  function Fixture() {
    const [theme, setTheme] = useState<ThemeClass>('emlight');
    return (
      <ThemeProvider theme={theme} onThemeChange={setTheme}>
        <ThemeCard />
      </ThemeProvider>
    );
  }

  try {
    await act(async () => root.render(<Fixture />));
    const buttons = [...host.querySelectorAll('button')];
    const backgrounds = new Set<string>();
    expect(buttons).toHaveLength(6);
    expect(host.textContent).not.toContain('跟随系统');

    for (const entry of THEME_MANIFEST) {
      const selected = themeClass(entry.id);
      const button = buttons.find(
        (node) => node.getAttribute('aria-label') === `使用 ${entry.label} 主题`
      )!;
      await act(async () => button.click());
      expect(html.dataset.themePolarity).toBe(entry.polarity);
      expect(THEME_MANIFEST.filter(({ id }) => html.classList.contains(themeClass(id)))).toEqual([
        entry,
      ]);
      expect(host.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
      expect(button.getAttribute('aria-pressed')).toBe('true');
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(JSON.stringify(selected));
      const css = getComputedStyle(html);
      const background = css.getPropertyValue('--em-background').trim();
      expect(background).not.toBe('');
      expect(css.getPropertyValue('--background').trim()).toBe(background);
      expect(css.getPropertyValue('--monaco-bg').trim()).not.toBe('');
      expect(css.getPropertyValue('--em-font-editor').trim()).not.toBe('');
      expect(css.getPropertyValue('--em-font-size-editor').trim()).not.toBe('');
      backgrounds.add(background);
    }
    expect(backgrounds.size).toBe(6);
  } finally {
    await act(async () => root.unmount());
    reactTest.IS_REACT_ACT_ENVIRONMENT = previousEnvironment;
    host.remove();
    html.className = previousAttributes[0];
    if (previousAttributes[1] === undefined) delete html.dataset.theme;
    else html.dataset.theme = previousAttributes[1];
    if (previousAttributes[2] === undefined) delete html.dataset.themePolarity;
    else html.dataset.themePolarity = previousAttributes[2];
    if (previousCache === null) localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, previousCache);
  }
});
