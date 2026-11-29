import { useCallback, useEffect, type ReactNode } from 'react';
import { syncSharedChatTheme } from '@core/features/conversations/api/browser/chat/shared-chat-context';
import { invalidateAppSettingsKey } from '@core/features/settings/api/browser/app-settings-client';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { applyThemeToAll } from '@core/features/terminals/api/browser/pty/pty';
import { getHostClient } from '@core/primitives/desktop-host/browser/host-client';
import { log } from '@core/primitives/logging/browser/logger';
import { resolveThemeEntry, themeClass } from '@core/primitives/theme/api/theme-selection';
import {
  ThemeProvider as CoreThemeProvider,
  type EffectiveTheme,
} from '@core/primitives/theme/browser';

const defaultTheme = themeClass(resolveThemeEntry(null).id);

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const { value, isLoading, update } = useAppSettingsKey('theme');
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    const refresh = () => invalidateAppSettingsKey('theme');
    void getHostClient()
      .then((client) =>
        client.events.subscribe(undefined, {
          onEvent: (event) => {
            if (event.type === 'theme-changed') refresh();
          },
          onGap: refresh,
        })
      )
      .then((stop) => {
        if (disposed) stop();
        else unsubscribe = stop;
      })
      .catch((error: unknown) => log.warn('Unable to subscribe to theme changes', { error }));
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  const handleThemeApplied = useCallback((effectiveTheme: EffectiveTheme) => {
    syncSharedChatTheme(resolveThemeEntry(effectiveTheme).id);
    applyThemeToAll();
  }, []);

  return (
    <CoreThemeProvider
      theme={value ?? defaultTheme}
      isLoading={isLoading}
      onThemeChange={update}
      onThemeApplied={handleThemeApplied}
    >
      {children}
    </CoreThemeProvider>
  );
}
