import '@ply/ui/style.css';
import '@renderer/index.css';
import { Sheet } from '@ply/ui/react/primitives';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { automationsModal } from '@core/features/automations/browser/automations-modal';
import { COMMAND_CATALOG } from '@core/manifests/shared/command-catalog';
import { KeybindingService } from '@core/primitives/keybindings/browser/keybinding-service';
import { modalStore } from '@core/primitives/modals/react/modal-store';
import { ThemeProvider } from '@core/primitives/theme/browser/theme-provider';
import { scopes } from '@core/primitives/view-scopes/browser';
import { KeybindingDispatcher } from '@renderer/lib/keybindings/keybinding-dispatcher';
import { ModalRenderer } from '@renderer/lib/modal/modal-renderer';

vi.mock('@core/manifests/browser/modal-catalog', () => ({
  modalCatalog: {
    byId: (id: string) => (id === automationsModal.id ? automationsModal : undefined),
  },
}));

vi.mock('@core/features/automations/browser/use-automations', () => ({
  useAutomations: () => ({ data: [], isLoading: false, isError: false, status: 'success' }),
  useDeleteAutomation: () => ({ mutateAsync: vi.fn() }),
  useUpdateAutomation: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock('@core/features/automations/browser/components/CreateAutomationView', () => ({
  CreateAutomationView: () => <Sheet.Title>新建自动化表单</Sheet.Title>,
}));

vi.mock('@core/features/automations/browser/components/AutomationDetailView', () => ({
  AutomationDetailView: () => null,
}));

vi.mock('@core/features/automations/browser/components/AutomationRow', () => ({
  AutomationRow: () => null,
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

it.each([
  [700, 500],
  [1280, 900],
])('fits automation controls and closes overlays in order at %i×%i', async (width, height) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const platform = { os: 'mac' } as const;
  const detach = new KeybindingDispatcher(
    new KeybindingService(COMMAND_CATALOG.defs, platform),
    scopes,
    platform
  ).attach(window);

  try {
    await page.viewport(width, height);
    await act(async () => {
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <ModalRenderer />
        </ThemeProvider>
      );
    });
    await act(async () => {
      void modalStore.open('automationsModal', {});
    });
    const automationDialog = page.getByRole('dialog', { name: '自动化', exact: true });
    await expect.element(automationDialog).toBeVisible();
    await expect
      .poll(() => automationDialog.element().getBoundingClientRect().width)
      .toBeGreaterThan(window.innerWidth * 0.7);
    const rect = automationDialog.element().getBoundingClientRect();
    expect(rect.height).toBeGreaterThan(window.innerHeight * 0.7);
    expect(rect.right).toBeLessThan(window.innerWidth);
    expect(rect.bottom).toBeLessThan(window.innerHeight);

    const title = automationDialog.getByRole('heading', { name: '自动化', exact: true });
    const create = automationDialog.getByRole('button', { name: '新建自动化', exact: true });
    const close = automationDialog.getByRole('button', { name: '关闭自动化' });
    expect(title.element().getBoundingClientRect().height).toBeLessThanOrEqual(1);
    const createRect = create.element().getBoundingClientRect();
    expect(createRect.top - rect.top).toBeLessThan(28);
    expect(createRect.right).toBeLessThan(close.element().getBoundingClientRect().left);

    await act(async () => create.click());
    const sheet = page.getByRole('dialog', { name: '新建自动化表单' });
    await expect.element(sheet).toBeVisible();

    await act(async () => userEvent.keyboard('{Escape}'));
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(automationDialog).toBeVisible();

    await act(async () => userEvent.keyboard('{Escape}'));
    await expect.element(automationDialog).not.toBeInTheDocument();
  } finally {
    detach();
    await act(async () => {
      for (const entry of modalStore.stack) modalStore.removeEntry(entry.key);
      root.unmount();
    });
    host.remove();
  }
});
