import { runInNewContext } from 'node:vm';
import { getThemeEntry, THEME_MANIFEST } from '@ply/theme/manifest';
import { getResolvedTheme } from '@ply/theme/resolved';
import { startupThemeScript } from '@tooling/vite/startup-theme';
import { describe, expect, it } from 'vitest';
import { THEME_STORAGE_KEY, themeClass } from '@core/primitives/theme/api/theme-selection';

function executeFirstPaint(cachedValue: string | null) {
  const classes = new Set<string>();
  const variables = new Map<string, string>();
  const dataset: Record<string, string> = {};
  runInNewContext(startupThemeScript(), {
    document: {
      documentElement: {
        classList: classes,
        dataset,
        style: { setProperty: variables.set.bind(variables) },
      },
    },
    localStorage: {
      getItem(key: string) {
        expect(key).toBe(THEME_STORAGE_KEY);
        return cachedValue;
      },
    },
  });
  return { classes, variables, dataset };
}

describe('inline first-paint theme', () => {
  it.each(THEME_MANIFEST)('restores $id before the application bundle runs', ({ id, polarity }) => {
    const className = themeClass(id);
    const { cssVars, typography } = getResolvedTheme(id);
    const { classes, variables, dataset } = executeFirstPaint(JSON.stringify(className));
    expect([...classes]).toEqual([className]);
    expect(dataset).toEqual({ theme: id, themePolarity: polarity });
    expect(variables.get('--boot-splash-bg')).toBe(cssVars['--em-background']);
    expect(variables.get('--boot-splash-fg')).toBe(cssVars['--em-foreground']);
    expect(variables.get('--boot-splash-font')).toBe(typography.sansFamily);
  });

  it.each([null, 'null', 'not valid JSON', '"unknown"'])(
    'uses the default for stale caches (%s)',
    (cachedValue) => {
      const { dataset } = executeFirstPaint(cachedValue);
      expect(dataset.theme).toBe(getThemeEntry('light').id);
    }
  );
});
