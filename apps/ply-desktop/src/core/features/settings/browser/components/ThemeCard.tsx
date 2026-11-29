import { THEME_MANIFEST } from '@ply/theme/manifest';
import { themeClass } from '@core/primitives/theme/api/theme-selection';
import { useTheme } from '@core/primitives/theme/browser';

export default function ThemeCard() {
  const { theme, setTheme } = useTheme();

  return (
    <div className="grid grid-cols-6 gap-1.5 text-tiny" role="group" aria-label="切换主题">
      {(['light', 'dark'] as const).flatMap((polarity) =>
        THEME_MANIFEST.filter((entry) => entry.polarity === polarity).map(({ id, label }) => {
          const value = themeClass(id);
          const selected = theme === value;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTheme(value)}
              aria-label={`使用 ${label} 主题`}
              aria-pressed={selected}
              className="flex min-h-9 min-w-0 cursor-pointer items-center justify-center rounded-md bg-background-1 px-0.5 py-1 text-center leading-tight font-medium text-foreground hover:bg-background-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-pressed:bg-background-3 aria-pressed:font-semibold"
            >
              <span className="max-w-full [overflow-wrap:anywhere]">{label}</span>
            </button>
          );
        })
      )}
    </div>
  );
}
