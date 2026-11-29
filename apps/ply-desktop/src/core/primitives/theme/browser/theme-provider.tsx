import type { Theme } from '@core/primitives/app-settings/api';
import { ThemeProvider as UiThemeProvider } from '@ply/ui/react/primitives';
import { createContext, useEffect, useLayoutEffect, type ReactNode } from 'react';
import {
  resolveThemeEntry,
  THEME_STORAGE_KEY,
  themeClass,
  type ThemeClass,
} from '../api/theme-selection';
import { applyTheme, readCachedTheme } from './apply-theme';

export type EffectiveTheme = ThemeClass;

export interface ThemeContextType {
  theme: ThemeClass;
  setTheme: (theme: ThemeClass) => void;
  effectiveTheme: EffectiveTheme;
  polarity: ReturnType<typeof resolveThemeEntry>['polarity'];
}

export const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export interface ThemeProviderProps {
  readonly children: ReactNode;
  readonly theme: Theme;
  readonly isLoading?: boolean;
  readonly onThemeChange: (theme: ThemeClass) => void;
  readonly onThemeApplied?: (effectiveTheme: EffectiveTheme) => void;
}

export function ThemeProvider({
  children,
  theme,
  isLoading = false,
  onThemeChange,
  onThemeApplied,
}: ThemeProviderProps) {
  const entry = resolveThemeEntry(isLoading ? readCachedTheme() : theme);
  const effectiveTheme = themeClass(entry.id);

  useLayoutEffect(() => {
    applyTheme(document.documentElement, entry);
    if (!isLoading) onThemeApplied?.(effectiveTheme);
  }, [entry, effectiveTheme, isLoading, onThemeApplied]);

  useEffect(() => {
    if (isLoading) return;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(effectiveTheme));
    } catch {
      // This only caches startup paint. The app setting is authoritative.
    }
  }, [effectiveTheme, isLoading]);

  return (
    <ThemeContext.Provider
      value={{
        theme: effectiveTheme,
        setTheme: onThemeChange,
        effectiveTheme,
        polarity: entry.polarity,
      }}
    >
      <UiThemeProvider target="none" theme={entry.id}>
        {children}
      </UiThemeProvider>
    </ThemeContext.Provider>
  );
}
