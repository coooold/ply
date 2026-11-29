import '@ply/ui/style.css';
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

const plugin = builtinPluginDescriptors[0];
const otherPlugin = builtinPluginDescriptors.find(({ id }) => id !== plugin.id);
let stored: AppSettings['plugins'];
let root: Root;
let host: HTMLDivElement;

function mount() {
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={queryClient}>
      <PluginSettingsList />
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

it('shows the plugin type and keeps the per-plugin choice after reopening settings', async () => {
  if (!otherPlugin) throw new Error('Expected at least two built-in plugins');
  const pluginSwitch = page.getByRole('switch', { name: plugin.title, exact: true });
  const otherSwitch = page.getByRole('switch', { name: otherPlugin.title, exact: true });
  await expect.element(pluginSwitch).toBeChecked();
  await expect.element(otherSwitch).toBeChecked();
  await expect.element(page.getByText('流程节点插件', { exact: false }).first()).toBeVisible();

  await pluginSwitch.click();
  await expect.element(pluginSwitch).not.toBeChecked();
  await expect.element(otherSwitch).toBeChecked();
  await expect
    .poll(() => stored.disabledPluginIds)
    .toEqual(['ply.previously-installed', plugin.id]);

  root.unmount();
  queryClient.clear();
  mount();
  await expect.element(pluginSwitch).not.toBeChecked();

  await pluginSwitch.click();
  await expect.element(pluginSwitch).toBeChecked();
  await expect.poll(() => stored.disabledPluginIds).toEqual(['ply.previously-installed']);
});

it('restores the previous switch state when the preference cannot be saved', async () => {
  client.update.mockRejectedValueOnce(new Error('Settings storage unavailable'));
  const pluginSwitch = page.getByRole('switch', { name: plugin.title, exact: true });
  await pluginSwitch.click();

  await expect.element(page.getByRole('alert')).toHaveTextContent('未能保存插件设置');
  await expect.element(pluginSwitch).toBeChecked();
  expect(stored.disabledPluginIds).toEqual(['ply.previously-installed']);
});

it('edits manifest text in place, persists across settings reopening, and restores the default', async () => {
  const field = plugin.settings?.[0];
  if (!field) throw new Error('Expected a declared plugin setting');
  const region = page.getByRole('region', { name: plugin.title, exact: true });
  const editor = region.getByRole('textbox', { name: field.label });
  const save = region.getByRole('button', { name: '保存', exact: true });
  const restore = region.getByRole('button', { name: '恢复默认', exact: true });
  await expect.element(editor).toHaveValue(field.defaultValue);
  await expect.element(save).toBeDisabled();
  const override = '  保留缩进\n\n追加验收要求';
  await editor.fill(override);
  client.update.mockRejectedValueOnce(new Error('Settings storage unavailable'));
  await save.click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('未能保存插件设置');
  await expect.element(editor).toHaveValue(override);
  await save.click();
  await expect.poll(() => stored.textOverrides?.[plugin.id]?.[field.key]).toEqual(override);
  expect(stored.disabledPluginIds).toEqual(['ply.previously-installed']);

  root.unmount();
  queryClient.clear();
  mount();
  await expect.element(editor).toHaveValue(override);
  await restore.click();
  await expect.element(editor).toHaveValue(field.defaultValue);
  await expect.poll(() => stored.textOverrides).toEqual({});
});
