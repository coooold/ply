import type { AppSettingsService } from '@core/services/settings/node';

type Changed = (previous: ReadonlySet<string>, next: ReadonlySet<string>) => void;

/** Authorization reads the committed preference; notifications only refresh views and wake runs. */
export function createWorkflowPluginPolicy(
  settings: Pick<AppSettingsService, 'getCurrent' | 'on' | 'off'>
) {
  const disabledIds = () => settings.getCurrent('plugins').disabledPluginIds;
  return {
    isEnabled: (id: string) => !disabledIds().includes(id),
    readTextOverrides: () => settings.getCurrent('plugins').textOverrides ?? {},
    subscribe(changed: Changed) {
      let previous = new Set(disabledIds());
      const listener = (key: string) => {
        if (key !== 'plugins') return;
        const next = new Set(disabledIds());
        const old = previous;
        previous = next;
        if (old.size !== next.size || [...old].some((id) => !next.has(id))) changed(old, next);
      };
      settings.on('app-settings:changed', listener);
      return () => settings.off('app-settings:changed', listener);
    },
  };
}
