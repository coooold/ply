import '@ply/ui/style.css';
import { THEME_MANIFEST } from '@ply/theme/manifest';
import '@renderer/index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { workbenchTemplatesKey } from '@core/features/orchestration/contributions/browser/use-workbench-requirements';
import { appSettingsMetaQueryKey } from '@core/features/settings/api/browser/app-settings-client';
import { settingsModalDef } from '@core/features/settings/browser/settings-modal';
import { COMMAND_CATALOG } from '@core/manifests/shared/command-catalog';
import { KeybindingService } from '@core/primitives/keybindings/browser/keybinding-service';
import { modalStore } from '@core/primitives/modals/react/modal-store';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { ThemeProvider } from '@core/primitives/theme/browser/theme-provider';
import { scopes } from '@core/primitives/view-scopes/browser';
import { KeybindingDispatcher } from '@renderer/lib/keybindings/keybinding-dispatcher';
import { ModalRenderer } from '@renderer/lib/modal/modal-renderer';

vi.mock('@core/manifests/browser/modal-catalog', () => ({
  modalCatalog: { byId: () => settingsModalDef },
}));

const workbenchTemplates = vi.hoisted(() => vi.fn());
vi.mock('@core/features/orchestration/api/client', () => ({
  getOrchestrationClient: async () => ({ workbenchTemplates }),
}));

vi.mock('@core/manifests/browser/settings-page-contributions', async () => {
  const { PageLayout } = await import('@ply/ui/react/patterns');
  const { default: ThemeCard } =
    await import('@core/features/settings/browser/components/ThemeCard');
  const { OrchestrationSettingsPage } =
    await import('@core/features/settings/browser/pages/orchestration-settings-page');
  const { PluginsSettingsPage } =
    await import('@core/features/settings/browser/pages/plugins-settings-page');
  const ids = [
    'general',
    'interface',
    'browser',
    'repository',
    'prompts',
    'orchestration',
    'plugins',
    'system',
    'workspaces-local',
    'conversations',
    'clis-models',
    'mcp',
    'skills',
  ];
  const customPages = new Map([
    [
      'interface',
      {
        label: '界面',
        component: () => (
          <>
            <PageLayout.Header className="test-theme-header" title="界面" sticky />
            <ThemeCard />
          </>
        ),
      },
    ],
    ['orchestration', { label: '流程编排', component: OrchestrationSettingsPage }],
    ['plugins', { label: '插件', component: PluginsSettingsPage }],
  ]);
  return {
    settingsPageContributions: ids.map((id) => ({
      id,
      ...(customPages.get(id) ?? {
        label: id === 'general' ? '常规' : id,
        component: () => (
          <>
            <PageLayout.Header title="常规" sticky draggable />
            <div style={{ height: 800 }} />
            <button type="button">最后一项</button>
          </>
        ),
      }),
    })),
  };
});

it('opens workflow templates directly from the settings sidebar and search', async () => {
  await page.viewport(1000, 700);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  workbenchTemplates.mockResolvedValue([
    {
      id: 'workflow',
      title: '研发流程',
      version: 1,
      definition: { id: 'workflow', title: '研发流程', version: 1, nodes: [] },
    },
  ]);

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
    const orchestration = dialog.getByRole('button', { name: '流程编排', exact: true });
    const templates = dialog.getByRole('heading', { name: '工作流模板', exact: true });
    await expect.element(templates).not.toBeInTheDocument();
    await orchestration.click();
    await expect.element(templates).toBeVisible();
    await expect.element(dialog.getByRole('button', { name: '编辑 研发流程' })).toBeVisible();

    await general.click();
    await expect.element(templates).not.toBeInTheDocument();
    await dialog.getByRole('searchbox', { name: '搜索设置' }).fill('工作流模板');
    await expect.element(templates).toBeVisible();
    await expect.element(general).not.toBeInTheDocument();
  } finally {
    for (const entry of modalStore.stack) modalStore.removeEntry(entry.key);
    root.unmount();
    queryClient.removeQueries({ queryKey: workbenchTemplatesKey });
    workbenchTemplates.mockReset();
    host.remove();
  }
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

  const dispatcher = new KeybindingDispatcher(
    new KeybindingService(COMMAND_CATALOG.defs, { os: 'mac' }),
    scopes,
    { os: 'mac' }
  );
  const detachKeybindings = dispatcher.attach(window);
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
    const entry = dialog.getByRole('button', { name: '配置 单仓开发', exact: true });
    const generalHeading = dialog.getByRole('heading', { name: '常规', exact: true });
    const pluginHeading = dialog.getByRole('heading', { name: '插件', exact: true });
    await expect.element(generalHeading).toBeVisible();
    await expect.element(plugins).toBeVisible();
    await expect.element(entry).not.toBeInTheDocument();
    await plugins.click();
    await expect.element(pluginHeading).toBeVisible();
    await expect.element(entry).toBeVisible();
    await expect.element(dialog.getByText('流程节点插件', { exact: false }).first()).toBeVisible();

    await expect
      .element(dialog.getByRole('switch', { name: '单仓开发', exact: true }))
      .toBeChecked();
    await entry.click();
    const config = page.getByRole('dialog', { name: '单仓开发 配置', exact: true });
    await expect.element(config.getByRole('switch')).not.toBeInTheDocument();
    const save = config.getByRole('button', { name: '保存', exact: true }).element();
    const close = config.getByRole('button', { name: '关闭插件配置', exact: true }).element();
    const popup = config.element().getBoundingClientRect();
    expect(save.getBoundingClientRect().top - popup.top).toBeLessThan(28);
    expect(save.getBoundingClientRect().left).toBeGreaterThan(popup.left + popup.width / 2);
    expect(close.getBoundingClientRect().left).toBeGreaterThan(save.getBoundingClientRect().right);
    await userEvent.keyboard('{Escape}');
    await expect.element(config).not.toBeInTheDocument();
    await expect.element(dialog).toBeVisible();
    await expect.element(entry).toHaveFocus();

    await general.click();
    await expect.element(generalHeading).toBeVisible();
    const search = dialog.getByRole('searchbox', { name: '搜索设置' });
    await search.fill('单仓开发');
    await expect.element(pluginHeading).toBeVisible();
    await expect.element(entry).toBeVisible();
    await expect.element(dialog.getByRole('button', { name: /插件/ })).toBeVisible();
    await expect.element(general).not.toBeInTheDocument();

    await search.fill('');
    await expect.element(general).toBeVisible();
    await expect.element(pluginHeading).toBeVisible();
  } finally {
    detachKeybindings();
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

it.each([
  ['emlight', 700, 500],
  ['emdark-plus', 1280, 900],
] as const)(
  'keeps a compact theme row and a continuous popup surface in %s',
  async (theme, width, height) => {
    await page.viewport(width, height);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          <ThemeProvider theme={theme} onThemeChange={vi.fn()}>
            <ModalRenderer />
          </ThemeProvider>
        );
        void modalStore.open('settingsModal', {});
      });

      const dialog = page.getByRole('dialog', { name: '设置', exact: true });
      await dialog.getByRole('button', { name: '界面', exact: true }).click();
      const group = dialog.getByRole('group', { name: '切换主题' });
      await expect.element(group).toBeVisible();
      const buttons = [...group.element().querySelectorAll('button')];
      const boxes = buttons.map((button) => button.getBoundingClientRect());
      expect(buttons).toHaveLength(6);
      expect(new Set(boxes.map(({ top }) => top)).size).toBe(1);
      expect(boxes[0].height).toBeLessThanOrEqual(44);
      expect(boxes[5].right).toBeLessThanOrEqual(group.element().getBoundingClientRect().right + 1);
      for (const button of buttons) {
        expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1);
        expect(getComputedStyle(button).borderTopWidth).toBe('0px');
      }
      expect(group.element().querySelector('svg')).toBeNull();
      expect(buttons.map((button) => button.textContent)).toEqual(
        ['light', 'dark'].flatMap((polarity) =>
          THEME_MANIFEST.filter((entry) => entry.polarity === polarity).map(({ label }) => label)
        )
      );
      const selected = buttons.find((button) => button.getAttribute('aria-pressed') === 'true')!;
      const unselected = buttons.find((button) => button !== selected)!;
      expect(getComputedStyle(selected).backgroundColor).not.toBe(
        getComputedStyle(unselected).backgroundColor
      );

      const modal = getComputedStyle(dialog.element());
      const stickyHeader = dialog.element().querySelector('.test-theme-header')!;
      expect(group.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
        stickyHeader.getBoundingClientRect().bottom - 1
      );
      expect(modal.backgroundColor).toBe(getComputedStyle(stickyHeader).backgroundColor);
      expect(modal.backgroundColor).not.toBe(getComputedStyle(document.body).backgroundColor);
      expect(modal.boxShadow).not.toBe('none');
      expect(modal.borderTopWidth).toBe('0px');

      await expect
        .element(group.getByRole('button', { name: '使用 Solarized Dark 主题' }))
        .toBeVisible();
    } finally {
      await act(async () => {
        for (const entry of modalStore.stack) modalStore.removeEntry(entry.key);
        root.unmount();
      });
      host.remove();
    }
  }
);
