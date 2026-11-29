import { resolveThemeEntry } from '@core/primitives/theme/api/theme-selection';
import { getAppSettingsService } from '@main/bootstrap/core/service-instances';
import { log } from '@main/lib/logger';

export function getColorFgBg(theme: unknown): string {
  // ANSI foreground/background hints for applications running in the terminal.
  return resolveThemeEntry(theme).polarity === 'light' ? '0;15' : '15;0';
}

export async function getTerminalColorEnv(): Promise<Record<string, string>> {
  try {
    const appTheme = await getAppSettingsService().get('theme');
    return { COLORFGBG: getColorFgBg(appTheme) };
  } catch (error) {
    log.warn('terminal-color-scheme: failed to resolve app theme for COLORFGBG', {
      error: String(error),
    });
    return {};
  }
}
