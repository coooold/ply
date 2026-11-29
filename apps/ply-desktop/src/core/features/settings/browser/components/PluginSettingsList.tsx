import { Button, Dialog, Switch } from '@ply/ui/react/primitives';
import { Settings, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { builtinPluginDescriptors } from '@core/features/orchestration/api/plugins/builtin-catalog';
import {
  PLUGIN_SETTING_TEXT_MAX_LENGTH,
  type PluginTextSetting,
} from '@core/features/orchestration/api/plugins/protocol';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { modalScope } from '@core/features/workbench/contributions/scopes';
import { disabled, enabled, type ViewScopeImpl } from '@core/primitives/view-scopes/api';
import { scopes } from '@core/primitives/view-scopes/browser';
import { useViewScope } from '@core/primitives/view-scopes/react';
import type { AppSettings } from '@core/services/settings/api';
import { SettingRow } from './SettingRow';

const pluginTypes = {
  'workflow-node': '流程节点插件',
} satisfies Record<(typeof builtinPluginDescriptors)[number]['type'], string>;

type Plugin = (typeof builtinPluginDescriptors)[number];
type PluginsSettings = AppSettings['plugins'];
type PluginEntry = { versions: Plugin[]; fields: Map<string, PluginTextSetting> };

// Locked workflows can still use older versions. Present one entry per stable plugin ID.
const plugins = new Map<string, PluginEntry>();
for (const plugin of builtinPluginDescriptors) {
  const entry: PluginEntry = plugins.get(plugin.id) ?? { versions: [], fields: new Map() };
  entry.versions.push(plugin);
  for (const field of plugin.settings ?? []) {
    if (!entry.fields.has(field.key)) entry.fields.set(field.key, field);
  }
  plugins.set(plugin.id, entry);
}

export function PluginSettingsList() {
  const { value, isLoading, isSaving, updateAsync } = useAppSettingsKey('plugins');
  const submitting = useRef(false);
  const [toggleError, setToggleError] = useState<string>();

  async function commit(partial: Partial<PluginsSettings>): Promise<boolean> {
    if (submitting.current || isSaving) return false;
    submitting.current = true;
    try {
      await updateAsync(partial);
      return true;
    } catch {
      return false;
    } finally {
      submitting.current = false;
    }
  }

  async function toggle(plugin: Plugin, checked: boolean) {
    if (!value || submitting.current || isSaving) return;
    const disabledIds = new Set(value.disabledPluginIds);
    if (checked) disabledIds.delete(plugin.id);
    else disabledIds.add(plugin.id);
    setToggleError(undefined);
    if (!(await commit({ disabledPluginIds: [...disabledIds] }))) {
      setToggleError(plugin.title);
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
      {toggleError && (
        <p role="alert" className="text-sm">
          未能更新「{toggleError}」的启停状态，请重试。
        </p>
      )}
      {Array.from(plugins, ([id, { versions, fields }]) => (
        <PluginSettingsRow
          key={id}
          plugin={versions[0]}
          versionLabels={versions.map(({ version }) => `v${version}`).join('、')}
          fields={[...fields.values()]}
          current={value}
          isSaving={isSaving}
          commit={commit}
          toggle={toggle}
        />
      ))}
    </div>
  );
}

function PluginSettingsRow({
  plugin,
  versionLabels,
  fields,
  current,
  isSaving,
  commit,
  toggle,
}: {
  plugin: Plugin;
  versionLabels: string;
  fields: readonly PluginTextSetting[];
  current: PluginsSettings;
  isSaving: boolean;
  commit(partial: Partial<PluginsSettings>): Promise<boolean>;
  toggle(plugin: Plugin, checked: boolean): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // Missing keys are untouched; undefined means reset to the plugin default.
  const [draft, setDraft] = useState(() => new Map<string, string | undefined>());
  const [saveError, setSaveError] = useState(false);
  const submitting = useRef(false);
  const id = plugin.id;
  const switchId = `plugin-switch-${id}`;
  const currentlyEnabled = !current.disabledPluginIds.includes(id);
  const currentText = current.textOverrides?.[id];
  const changedText = [...draft].filter(([key, value]) => currentText?.[key] !== value);
  const dirty = changedText.length > 0;

  function changeOpen(nextOpen: boolean, details: { cancel(): void }) {
    if (submitting.current) {
      details.cancel();
      return;
    }
    if (nextOpen) {
      setDraft(new Map());
      setSaveError(false);
    }
    setOpen(nextOpen);
  }

  function changeText(key: string, value?: string) {
    setDraft((previous) => new Map(previous).set(key, value));
  }

  async function save() {
    if (!dirty || submitting.current || isSaving) return;
    const overrides = { ...current.textOverrides };
    const pluginOverrides = { ...currentText };
    for (const [key, value] of changedText) {
      if (value === undefined) delete pluginOverrides[key];
      else pluginOverrides[key] = value;
    }
    if (Object.keys(pluginOverrides).length > 0) overrides[id] = pluginOverrides;
    else delete overrides[id];

    submitting.current = true;
    setSaveError(false);
    try {
      if (await commit({ textOverrides: overrides })) setOpen(false);
      else setSaveError(true);
    } finally {
      submitting.current = false;
    }
  }

  const implementation = {
    'modal.close': () => ({
      execute: () => {
        if (!submitting.current) setOpen(false);
      },
    }),
    'app.confirm': () => ({
      availability: () => (isSaving || !dirty ? disabled('暂无可保存的更改') : enabled),
      execute: () => void save(),
    }),
  } satisfies ViewScopeImpl<typeof modalScope>;
  const { attachRef, instance } = useViewScope(modalScope(), implementation);
  useLayoutEffect(() => {
    if (!open || !instance) return;
    // Escape must discard this draft rather than dismissing the enclosing settings view.
    return scopes.activateCapture(instance);
  }, [instance, open]);

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      <SettingRow
        title={plugin.title}
        description={`${pluginTypes[plugin.type]} · ${versionLabels}`}
        htmlFor={switchId}
        control={
          <div className="flex items-center gap-2">
            <Switch
              id={switchId}
              checked={currentlyEnabled}
              disabled={isSaving}
              onCheckedChange={(checked) => void toggle(plugin, checked)}
            />
            <Dialog.Trigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon
                  aria-label={`配置 ${plugin.title}`}
                  title={`配置 ${plugin.title}`}
                  disabled={isSaving}
                />
              }
            >
              <Settings aria-hidden="true" />
            </Dialog.Trigger>
          </div>
        }
      />
      <Dialog.Content ref={attachRef} size={fields.length > 0 ? 'lg' : 'md'}>
        <div className="flex shrink-0 items-center justify-between gap-3 p-4">
          <Dialog.Title>{plugin.title} 配置</Dialog.Title>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={isSaving || !dirty}
              onClick={() => void save()}
            >
              {isSaving ? '保存中…' : '保存'}
            </Button>
            <Dialog.Close
              render={
                <Button type="button" size="sm" variant="ghost" icon aria-label="关闭插件配置" />
              }
              disabled={isSaving}
            >
              <X aria-hidden="true" />
            </Dialog.Close>
          </div>
        </div>
        <Dialog.Body className="flex-1 gap-4" topFade={false}>
          {saveError && (
            <p role="alert" className="text-sm">
              未能保存插件设置，请重试。
            </p>
          )}
          {fields.length > 0 ? (
            <p className="text-xs text-foreground-muted">
              文本设置只用于新建需求，不会改动已有流程。
            </p>
          ) : (
            <p className="text-sm text-foreground-muted">此插件没有可配置项。</p>
          )}
          {fields.map((field) => (
            <PluginTextSettingEditor
              key={field.key}
              id={`plugin-setting-${id}-${field.key}`}
              field={field}
              override={draft.has(field.key) ? draft.get(field.key) : currentText?.[field.key]}
              saving={isSaving}
              onChange={(text) => changeText(field.key, text)}
            />
          ))}
        </Dialog.Body>
      </Dialog.Content>
    </Dialog.Root>
  );
}

function PluginTextSettingEditor({
  id,
  field,
  override,
  saving,
  onChange,
}: {
  id: string;
  field: PluginTextSetting;
  override?: string;
  saving: boolean;
  onChange(text?: string): void;
}) {
  const descriptionId = field.description ? `${id}-description` : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-2">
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
        value={override ?? field.defaultValue}
        disabled={saving}
        onChange={(event) => {
          const text = event.currentTarget.value;
          onChange(text === field.defaultValue ? undefined : text);
        }}
      />
      <div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={`恢复默认：${field.label}`}
          disabled={saving || override === undefined}
          onClick={() => onChange()}
        >
          恢复默认
        </Button>
      </div>
    </div>
  );
}
