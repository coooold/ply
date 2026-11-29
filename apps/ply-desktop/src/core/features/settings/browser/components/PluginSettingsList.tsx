import { Button, Switch } from '@ply/ui/react/primitives';
import { useRef, useState } from 'react';
import { builtinPluginDescriptors } from '@core/features/orchestration/api/plugins/builtin-catalog';
import {
  PLUGIN_SETTING_TEXT_MAX_LENGTH,
  type PluginTextSetting,
} from '@core/features/orchestration/api/plugins/protocol';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import type { AppSettings } from '@core/services/settings/api';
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

  async function save(partial: Partial<AppSettings['plugins']>) {
    if (!value || saving.current || isSaving) return false;
    saving.current = true;
    setSaveError(false);
    try {
      await updateAsync(partial);
      return true;
    } catch {
      setSaveError(true);
      return false;
    } finally {
      saving.current = false;
    }
  }

  async function setEnabled(id: string, enabled: boolean) {
    if (!value) return;
    const disabledPluginIds = new Set(value.disabledPluginIds);
    if (enabled) disabledPluginIds.delete(id);
    else disabledPluginIds.add(id);
    await save({ disabledPluginIds: [...disabledPluginIds] });
  }

  async function saveField(id: string, field: PluginTextSetting, text: string) {
    const overrides = { ...value?.textOverrides };
    const fields = { ...overrides[id] };
    if (text === field.defaultValue) delete fields[field.key];
    else fields[field.key] = text;
    if (Object.keys(fields).length > 0) overrides[id] = fields;
    else delete overrides[id];
    return save({ textOverrides: overrides });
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
        文本设置只用于新建需求，不会改动已有流程。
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
        const fields = new Map<string, PluginTextSetting>();
        for (const version of versions) {
          for (const field of version.settings ?? []) {
            if (!fields.has(field.key)) fields.set(field.key, field);
          }
        }
        return (
          <section key={id} aria-label={plugin.title} className="flex min-w-0 flex-col gap-3">
            <SettingRow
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
            {Array.from(fields.values(), (field) => (
              <PluginTextSettingEditor
                key={field.key}
                id={`plugin-setting-${id}-${field.key}`}
                field={field}
                override={value.textOverrides?.[id]?.[field.key]}
                saving={isSaving}
                onSave={(text) => saveField(id, field, text)}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}

function PluginTextSettingEditor({
  id,
  field,
  override,
  saving,
  onSave,
}: {
  id: string;
  field: PluginTextSetting;
  override?: string;
  saving: boolean;
  onSave(text: string): Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string>();
  const current = override ?? field.defaultValue;
  const text = draft ?? current;
  const descriptionId = field.description ? `${id}-description` : undefined;
  async function commit(value: string) {
    if (await onSave(value)) setDraft(undefined);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 pb-2">
      <label htmlFor={id} className="text-sm font-medium">
        {field.label}
      </label>
      {field.description && (
        <p id={descriptionId} className="text-xs text-foreground-muted">
          {field.description}
        </p>
      )}
      <textarea
        id={id}
        aria-describedby={descriptionId}
        className="bg-muted focus-visible:outline-ring w-full resize-y rounded-sm px-3 py-2 text-sm text-foreground focus-visible:outline-2"
        rows={5}
        maxLength={PLUGIN_SETTING_TEXT_MAX_LENGTH}
        value={text}
        disabled={saving}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={saving || text === current}
          onClick={() => void commit(text)}
        >
          保存
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving || (text === field.defaultValue && override === undefined)}
          onClick={() => void commit(field.defaultValue)}
        >
          恢复默认
        </Button>
      </div>
    </div>
  );
}
