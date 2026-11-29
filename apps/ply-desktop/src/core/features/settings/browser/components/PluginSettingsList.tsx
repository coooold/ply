import { Switch } from '@ply/ui/react/primitives';
import { useRef, useState } from 'react';
import { builtinPluginDescriptors } from '@core/features/orchestration/api/plugins/builtin-catalog';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { SettingRow } from './SettingRow';

const pluginTypes = {
  'workflow-node': '流程节点插件',
} satisfies Record<(typeof builtinPluginDescriptors)[number]['type'], string>;

// Upgrading a plugin can leave several installed versions for locked workflows.
// The switch applies to the stable ID, so present only one row per plugin.
type Plugin = (typeof builtinPluginDescriptors)[number];
const plugins = new Map<string, Plugin[]>();
for (const plugin of builtinPluginDescriptors) {
  const versions = plugins.get(plugin.id) ?? [];
  versions.push(plugin);
  plugins.set(plugin.id, versions);
}

export function PluginSettingsList() {
  const { value, isLoading, isSaving, updateAsync } = useAppSettingsKey('plugins');
  const saving = useRef(false);
  const [saveError, setSaveError] = useState(false);

  async function setEnabled(id: string, enabled: boolean) {
    if (!value || saving.current || isSaving) return;
    saving.current = true;
    setSaveError(false);
    const disabledPluginIds = new Set(value.disabledPluginIds);
    if (enabled) disabledPluginIds.delete(id);
    else disabledPluginIds.add(id);
    try {
      await updateAsync({ disabledPluginIds: [...disabledPluginIds] });
    } catch {
      setSaveError(true);
    } finally {
      saving.current = false;
    }
  }

  if (!value) {
    return isLoading ? (
      <p role="status" className="text-sm text-foreground-muted">
        正在读取插件设置…
      </p>
    ) : (
      <p role="alert" className="text-sm">
        无法读取插件设置，请重新打开设置后重试。
      </p>
    );
  }

  if (plugins.size === 0) {
    return <p className="text-sm text-foreground-muted">没有可管理的插件。</p>;
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-foreground-muted">
        停用后，节点不能开始或恢复执行；正在执行的操作不会中断，已有节点也会保留。
      </p>
      {saveError && (
        <p role="alert" className="text-sm">
          未能保存插件设置，请重试。
        </p>
      )}
      {Array.from(plugins, ([id, versions]) => {
        const plugin = versions[0];
        const versionLabels = versions.map(({ version }) => `v${version}`).join('、');
        const switchId = `plugin-switch-${id}`;
        return (
          <SettingRow
            key={id}
            title={plugin.title}
            description={`${pluginTypes[plugin.type]} · ${versionLabels}`}
            htmlFor={switchId}
            control={
              <Switch
                id={switchId}
                aria-label={plugin.title}
                checked={!value.disabledPluginIds.includes(id)}
                disabled={isSaving}
                onCheckedChange={(enabled) => void setEnabled(id, enabled)}
              />
            }
          />
        );
      })}
    </div>
  );
}
