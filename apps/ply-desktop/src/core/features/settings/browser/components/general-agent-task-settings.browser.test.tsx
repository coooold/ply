import '@tooling/vitest/desktop-styles';
import { deferred } from '@ply/shared/testing';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { generalAgentTaskExecutionSchema } from '@core/primitives/agents/api/general-agent-task-execution';
import { queryClient } from '@core/primitives/query/browser/query-client';
import type { AppSettings } from '@core/services/settings/api';
import { GeneralAgentTaskSettings } from './GeneralAgentTaskSettings';

const calls = vi.hoisted(() => ({
  getWithMeta: vi.fn(),
  update: vi.fn(),
  testGeneralAgentTask: vi.fn(),
}));
vi.mock('@core/services/settings/api/client', () => ({ getAppSettingsClient: async () => calls }));
vi.mock('@core/features/agents/api/browser/client', () => ({ getAgentsClient: async () => calls }));
vi.mock('@core/features/conversations/api/browser/provider-preferences', () => ({
  useProviderSettings: () => ({ settings: { catalogs: [] } }),
}));
vi.mock('@core/features/agents/api/browser/use-agents', () => ({
  useAgents: () => ({
    data: [
      {
        id: 'claude',
        capabilities: {
          models: { kind: 'selectable', modelOptions: { sonnet: { name: 'Sonnet' } } },
        },
      },
    ],
  }),
}));

type Settings = AppSettings['generalAgentTask'];
const defaults: Settings = { provider: 'codex' };
const codex = {
  provider: 'codex',
  model: { key: 'model', value: 'configured-codex' },
  effort: { key: 'reasoning_effort', value: 'high' },
} satisfies Settings;
let saved: Settings;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  saved = codex;
  calls.getWithMeta.mockReset().mockImplementation(async () => ({
    value: saved,
    defaults,
    overrides: saved,
  }));
  calls.update.mockReset().mockImplementation(async ({ value }: { value: Settings }) => {
    // Simulates serialization through Wire; cleared options are omitted.
    saved = generalAgentTaskExecutionSchema.parse(JSON.parse(JSON.stringify(value)));
  });
  calls.testGeneralAgentTask.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={queryClient}>
      <GeneralAgentTaskSettings />
    </QueryClientProvider>
  );
});

afterEach(() => {
  root.unmount();
  host.remove();
  queryClient.clear();
});

const field = (name: string) => page.getByRole('combobox', { name, exact: true });
async function choose(fieldName: string, option: string) {
  await field(fieldName).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

it('allows switching Agent and persists model and effort without carrying over incompatible settings', async () => {
  await expect.element(field('模型')).toHaveTextContent('configured-codex');
  await choose('Agent 类型', 'Claude Code');
  await expect.poll(() => saved).toEqual({ provider: 'claude' });
  await expect.element(field('模型')).toHaveTextContent('跟随 Agent 默认值');
  await expect.element(field('思考强度')).toHaveTextContent('跟随 Agent 默认值');
  await choose('模型', 'Sonnet');
  await expect.poll(() => saved.model).toEqual({ key: 'model', value: 'sonnet' });
  await choose('思考强度', '最高');
  await expect.poll(() => saved.effort).toEqual({ key: 'effort', value: 'max' });
  expect(calls.update).toHaveBeenLastCalledWith({
    key: 'generalAgentTask',
    value: {
      provider: 'claude',
      model: { key: 'model', value: 'sonnet' },
      effort: { key: 'effort', value: 'max' },
    },
  });
});

it('tests the current config through Wire, prevents re-entry, and displays success and failure', async () => {
  const testing = deferred<{ success: boolean; message: string }>();
  calls.testGeneralAgentTask.mockReturnValueOnce(testing.promise);
  calls.testGeneralAgentTask.mockResolvedValueOnce({
    success: false,
    message: '当前 Agent 未登录。',
  });
  const test = page.getByRole('button', { name: '测试', exact: true });
  await test.click();
  await expect.element(page.getByRole('button', { name: '测试中…' })).toBeDisabled();
  await expect.element(field('Agent 类型')).toBeDisabled();
  expect(calls.testGeneralAgentTask).toHaveBeenCalledExactlyOnceWith({ execution: codex });
  expect(calls.update).not.toHaveBeenCalled();
  testing.resolve({ success: true, message: '通用 Agent 任务执行成功。' });
  await expect.element(page.getByRole('status')).toHaveTextContent('通用 Agent 任务执行成功。');
  await test.click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('当前 Agent 未登录。');
  await expect.element(field('模型')).toHaveTextContent('configured-codex');
});
