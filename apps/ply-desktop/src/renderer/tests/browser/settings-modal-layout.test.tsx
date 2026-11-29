import '@ply/ui/style.css';
import '@renderer/index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { appSettingsMetaQueryKey } from '@core/features/settings/api/browser/app-settings-client';
import { settingsModalDef } from '@core/features/settings/browser/settings-modal';
import { modalStore } from '@core/primitives/modals/react/modal-store';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { ThemeProvider } from '@core/primitives/theme/browser/theme-provider';
import { ModalRenderer } from '@renderer/lib/modal/modal-renderer';

vi.mock('@core/manifests/browser/modal-catalog', () => ({
  modalCatalog: { byId: () => settingsModalDef },
}));

vi.mock('@core/manifests/browser/settings-page-contributions', async () => {
  const { PageLayout } = await import('@ply/ui/react/patterns');
  const { PluginsSettingsPage } =
    await import('@core/features/settings/browser/pages/plugins-settings-page');
  const ids = [
    'general',
    'interface',
    'browser',
    'repository',
    'prompts',
    'plugins',
    'system',
    'workspaces-local',
    'conversations',
    'clis-models',
    'mcp',
    'skills',
  ];
  return {
    settingsPageContributions: ids.map((id) => ({
      id,
      label: id === 'plugins' ? '插件' : id === 'general' ? '常规' : id,
      component:
        id === 'plugins'
          ? PluginsSettingsPage
          : () => (
              <>
                <PageLayout.Header title="常规" sticky draggable />
                <div style={{ height: 800 }} />
                <button type="button">最后一项</button>
              </>
            ),
    })),
  };
});

it('opens plugins as a top-level page and finds it by a plugin name', async () => {
  await page.viewport(1000, 700);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const settingsKey = appSettingsMetaQueryKey('plugins');
  queryClient.setQueryData(settingsKey, {
    value: { disabledPluginIds: [] },
    defaults: { disabledPluginIds: [] },
    overrides: {},
  });

  try {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <ModalRenderer />
        </ThemeProvider>
      </QueryClientProvider>
    );
    void modalStore.open('settingsModal', {});

    const dialog = page.getByRole('dialog', { name: '设置', exact: true });
    const general = dialog.getByRole('button', { name: '常规', exact: true });
    const plugins = dialog.getByRole('button', { name: '插件', exact: true });
    const pluginSwitch = dialog.getByRole('switch', { name: '单仓开发', exact: true });
    const generalHeading = dialog.getByRole('heading', { name: '常规', exact: true });
    const pluginHeading = dialog.getByRole('heading', { name: '插件', exact: true });
    await expect.element(generalHeading).toBeVisible();
    await expect.element(plugins).toBeVisible();
    await expect.element(pluginSwitch).not.toBeInTheDocument();
    await plugins.click();
    await expect.element(pluginHeading).toBeVisible();
    await expect.element(pluginSwitch).toBeChecked();
    await expect.element(dialog.getByText('流程节点插件', { exact: false }).first()).toBeVisible();

    await general.click();
    await expect.element(generalHeading).toBeVisible();
    const search = dialog.getByRole('searchbox', { name: '搜索设置' });
    await search.fill('单仓开发');
    await expect.element(pluginHeading).toBeVisible();
    await expect.element(pluginSwitch).toBeChecked();
    await expect.element(dialog.getByRole('button', { name: /插件/ })).toBeVisible();
    await expect.element(general).not.toBeInTheDocument();

    await search.fill('');
    await expect.element(general).toBeVisible();
    await expect.element(pluginHeading).toBeVisible();
  } finally {
    for (const entry of modalStore.stack) modalStore.removeEntry(entry.key);
    root.unmount();
    queryClient.removeQueries({ queryKey: settingsKey });
    host.remove();
  }
});

it.each([
  ['emlight', 700, 500],
  ['emdark', 1280, 900],
] as const)('fits settings content and the close control in %s', async (theme, width, height) => {
  await page.viewport(width, height);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  try {
    await act(async () => {
      root.render(
        <ThemeProvider theme={theme} onThemeChange={vi.fn()}>
          <ModalRenderer />
        </ThemeProvider>
      );
    });
    await act(async () => {
      void modalStore.open('settingsModal', {});
    });

    const dialog = page.getByRole('dialog', { name: '设置', exact: true });
    await expect.element(dialog).toBeVisible();
    const title = dialog.getByRole('heading', { name: '设置', exact: true }).element();
    const section = dialog.getByRole('heading', { name: '常规' }).element();
    const search = dialog.getByRole('searchbox', { name: '搜索设置' }).element();
    const close = dialog.getByRole('button', { name: '关闭设置' });
    const top = dialog.element().getBoundingClientRect().top;
    expect(title.getBoundingClientRect().height).toBeLessThanOrEqual(1);
    expect(section.getBoundingClientRect().top - top).toBeLessThan(28);
    expect(search.getBoundingClientRect().top - top).toBeLessThan(28);
    expect(section.getBoundingClientRect().right).toBeLessThan(
      close.element().getBoundingClientRect().left
    );

    const lastItem = dialog.getByRole('button', { name: '最后一项' });
    lastItem.element().scrollIntoView({ block: 'end' });
    await expect.element(lastItem).toBeInViewport();
    await act(async () => close.click());
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await act(async () => {
      for (const entry of modalStore.stack) modalStore.removeEntry(entry.key);
      root.unmount();
    });
    host.remove();
  }
});
