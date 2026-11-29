import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { queryClient } from '@core/primitives/query/browser/query-client';
import type { AppSettings } from '@core/services/settings/api';
import { RequirementDocumentsDirectorySetting } from './RequirementDocumentsDirectorySetting';

const calls = vi.hoisted(() => ({
  getWithMeta: vi.fn(),
  update: vi.fn(),
  openSelectDirectoryDialog: vi.fn(),
}));
vi.mock('@core/services/settings/api/client', () => ({ getAppSettingsClient: async () => calls }));
vi.mock('@core/primitives/desktop-host/browser/host-client', () => ({
  getHostClient: async () => calls,
}));

const defaults = { requirementDocumentsDirectory: '/Users/user/Documents/ply/需求文档' };
const selected = { requirementDocumentsDirectory: '/Users/user/业务说明' };
let saved: AppSettings['orchestration'];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  saved = defaults;
  calls.openSelectDirectoryDialog
    .mockReset()
    .mockResolvedValue(selected.requirementDocumentsDirectory);
  calls.getWithMeta.mockReset().mockImplementation(async () => ({
    value: saved,
    defaults,
    overrides: saved === defaults ? {} : saved,
  }));
  calls.update.mockReset().mockImplementation(async ({ value }) => {
    saved = value;
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={queryClient}>
      <RequirementDocumentsDirectorySetting />
    </QueryClientProvider>
  );
});

afterEach(() => {
  root.unmount();
  host.remove();
  queryClient.clear();
});

it('uses the existing host directory picker and persists/restores the location', async () => {
  await expect.element(page.getByText(defaults.requirementDocumentsDirectory)).toBeVisible();
  const choose = page.getByRole('button', { name: '选择目录' });
  const reset = page.getByRole('button', { name: '恢复默认' });
  await expect.element(reset).toBeDisabled();
  await choose.click();
  expect(calls.openSelectDirectoryDialog).toHaveBeenCalledWith({
    title: '选择需求文档保存目录',
    message: '请选择 Git 仓库和工作树之外的本机目录。',
    defaultPath: defaults.requirementDocumentsDirectory,
  });
  await expect.poll(() => saved).toEqual(selected);
  await expect.element(page.getByText(selected.requirementDocumentsDirectory)).toBeVisible();

  await reset.click();
  await expect.poll(() => saved).toEqual(defaults);
  await expect.element(page.getByText(defaults.requirementDocumentsDirectory)).toBeVisible();
});

it('shows write errors and retains the previous location', async () => {
  calls.update.mockRejectedValueOnce(new Error('settings write failed'));
  await page.getByRole('button', { name: '选择目录' }).click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('未能更新需求文档保存目录');
  await expect.element(page.getByText(defaults.requirementDocumentsDirectory)).toBeVisible();
  expect(saved).toEqual(defaults);
});
