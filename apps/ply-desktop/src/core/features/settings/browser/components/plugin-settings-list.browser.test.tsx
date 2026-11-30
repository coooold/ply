import '@ply/ui/style.css';
import { Dialog } from '@ply/ui/react/primitives';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { builtinPluginDescriptors } from '@core/features/orchestration/api/plugins/builtin-catalog';
import { queryClient } from '@core/primitives/query/browser/query-client';
import type { AppSettings } from '@core/services/settings/api';
import { PluginSettingsList } from './PluginSettingsList';

const client = vi.hoisted(() => ({ getWithMeta: vi.fn(), update: vi.fn() }));
vi.mock('@core/services/settings/api/client', () => ({ getAppSettingsClient: async () => client }));

const plugin = builtinPluginDescriptors.find(({ id }) => id === 'ply.requirements');
if (!plugin?.settings) throw new Error('Expected the requirement analysis plugin settings');
const [field, secondField] = plugin.settings;
const qualityGate = plugin.settings.find(({ key }) => key === 'qualityGate');
if (!qualityGate) throw new Error('Expected the requirement quality gate setting');
const otherPlugin = builtinPluginDescriptors.find(
  ({ id, settings }) => id !== plugin.id && !settings
);
if (!otherPlugin) throw new Error('Expected a built-in plugin with no declared settings');

const entry = page.getByRole('button', { name: `配置 ${plugin.title}`, exact: true });
const dialog = page.getByRole('dialog', { name: `${plugin.title} 配置`, exact: true });
const enabled = page.getByRole('switch', { name: plugin.title, exact: true });
const editor = dialog.getByRole('textbox', { name: field.label, exact: true });
const secondEditor = dialog.getByRole('textbox', { name: secondField.label, exact: true });
const qualityEditor = dialog.getByRole('textbox', { name: '需求质量门禁', exact: true });
const close = dialog.getByRole('button', { name: '关闭插件配置', exact: true });
const save = dialog.getByRole('button', { name: '保存', exact: true });
let stored: AppSettings['plugins'];
let root: Root;
let host: HTMLDivElement;

function mount() {
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={queryClient}>
      <Dialog.Root defaultOpen>
        <Dialog.Content>
          <Dialog.Title>应用设置</Dialog.Title>
          <PluginSettingsList />
        </Dialog.Content>
      </Dialog.Root>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  stored = { disabledPluginIds: ['ply.previously-installed'] };
  client.getWithMeta.mockReset().mockImplementation(async () => ({
    value: stored,
    defaults: { disabledPluginIds: [] },
    overrides: {},
  }));
  client.update.mockReset().mockImplementation(async ({ value }) => {
    stored = value;
  });
  host = document.createElement('div');
  document.body.append(host);
  mount();
});

afterEach(() => {
  root.unmount();
  host.remove();
  queryClient.clear();
});

it('shows switches and icon-only configuration entries, without the retired plugin', async () => {
  await expect.element(entry).toBeVisible();
  await expect
    .element(page.getByRole('button', { name: /^配置 / }))
    .toHaveLength(new Set(builtinPluginDescriptors.map(({ id }) => id)).size);
  await expect.element(page.getByText('流程节点插件', { exact: false }).first()).toBeVisible();
  await expect.element(enabled).toBeChecked();
  expect(entry.element().textContent?.trim()).toBe('');
  expect(entry.element().querySelector('svg')).not.toBeNull();
  await expect.element(page.getByText('旧模板兼容节点', { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByRole('textbox')).not.toBeInTheDocument();
  await page.getByRole('button', { name: `配置 ${otherPlugin.title}`, exact: true }).click();
  const otherDialog = page.getByRole('dialog', { name: `${otherPlugin.title} 配置`, exact: true });
  await expect.element(otherDialog.getByRole('switch')).not.toBeInTheDocument();
  await expect.element(otherDialog.getByText('此插件没有可配置项。')).toBeVisible();
  await expect
    .element(otherDialog.getByRole('button', { name: '保存', exact: true }))
    .toBeDisabled();
  await expect.element(otherDialog.getByRole('textbox')).not.toBeInTheDocument();
});

it('saves all edited fields in one update, retaining enablement and unrelated settings', async () => {
  stored = {
    disabledPluginIds: [...stored.disabledPluginIds, plugin.id],
    textOverrides: {
      [plugin.id]: { retiredField: '保留同插件退役字段' },
      'ply.previously-installed': { rules: '保留其他插件字段' },
    },
  };
  await entry.click();
  await expect.element(editor).toHaveValue(field.defaultValue);
  await expect.element(secondEditor).toHaveValue(secondField.defaultValue);
  await expect.element(qualityEditor).toHaveValue(qualityGate.defaultValue);
  await expect.element(save).toBeDisabled();

  const override = '  保留缩进\n\n追加验收要求';
  await editor.fill(override);
  const secondOverride = 'team-kb:search';
  await secondEditor.fill(secondOverride);
  const qualityOverride = '必须写明权限边界。\n必须列出重复请求的预期行为。';
  await qualityEditor.fill(qualityOverride);
  expect(client.update).not.toHaveBeenCalled();
  await expect.element(save).toHaveLength(1);
  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(client.update).toHaveBeenCalledTimes(1);
  expect(stored).toEqual({
    disabledPluginIds: ['ply.previously-installed', plugin.id],
    textOverrides: {
      [plugin.id]: {
        retiredField: '保留同插件退役字段',
        [field.key]: override,
        [secondField.key]: secondOverride,
        [qualityGate.key]: qualityOverride,
      },
      'ply.previously-installed': { rules: '保留其他插件字段' },
    },
  });

  root.unmount();
  queryClient.clear();
  mount();
  await expect.element(enabled).not.toBeChecked();
  await entry.click();
  await expect.element(editor).toHaveValue(override);
  await expect.element(secondEditor).toHaveValue(secondOverride);
  await expect.element(qualityEditor).toHaveValue(qualityOverride);
});

it('discards the draft on close and restores defaults only after saving', async () => {
  const override = '已保存的配置';
  stored.textOverrides = { [plugin.id]: { [field.key]: override } };
  await enabled.click();
  await expect
    .poll(() => stored.disabledPluginIds)
    .toEqual(['ply.previously-installed', plugin.id]);
  await entry.click();
  await expect.element(editor).toHaveValue(override);
  const restore = dialog.getByRole('button', { name: `恢复默认：${field.label}`, exact: true });
  await restore.click();
  await expect.element(editor).toHaveValue(field.defaultValue);
  await secondEditor.fill('尚未保存');
  await close.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByRole('dialog', { name: '应用设置' })).toBeVisible();
  await expect.element(entry).toHaveFocus();
  await expect.element(enabled).not.toBeChecked();
  expect(client.update).toHaveBeenCalledTimes(1);

  await entry.click();
  await expect.element(editor).toHaveValue(override);
  await expect.element(secondEditor).toHaveValue(secondField.defaultValue);
  await restore.click();
  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(client.update).toHaveBeenCalledTimes(2);
  expect(stored.disabledPluginIds).toEqual(['ply.previously-installed', plugin.id]);
  expect(stored.textOverrides?.[plugin.id]).toBeUndefined();
});

it('retains a failed draft so all changes can be retried together', async () => {
  client.update.mockRejectedValueOnce(new Error('Settings storage unavailable'));
  await entry.click();
  await editor.fill('等待重试');
  await save.click();
  await expect.element(dialog.getByRole('alert')).toHaveTextContent('未能保存插件设置');
  await expect.element(editor).toHaveValue('等待重试');
  expect(stored).toEqual({ disabledPluginIds: ['ply.previously-installed'] });

  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(client.update).toHaveBeenCalledTimes(2);
  expect(stored.disabledPluginIds).toEqual(['ply.previously-installed']);
  expect(stored.textOverrides?.[plugin.id]?.[field.key]).toBe('等待重试');
});

it('rolls back a failed list toggle and persists the next successful change', async () => {
  client.update.mockRejectedValueOnce(new Error('Settings storage unavailable'));
  await enabled.click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('启停状态');
  await expect.element(enabled).toBeChecked();
  expect(stored.disabledPluginIds).toEqual(['ply.previously-installed']);

  await enabled.click();
  await expect
    .poll(() => stored.disabledPluginIds)
    .toEqual(['ply.previously-installed', plugin.id]);
  await expect.element(enabled).not.toBeChecked();
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
});
