import '@tooling/vitest/desktop-styles';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import type { ProjectRequirement } from '../../api/model';
import { LegacyRequirement } from './legacy-requirement';

const client = vi.hoisted(() => ({ loadLegacyRequirement: vi.fn(), navigate: vi.fn() }));

vi.mock('../../api/client', () => ({
  getOrchestrationClient: async () => ({ loadLegacyRequirement: client.loadLegacyRequirement }),
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useNavigate: () => ({ navigate: client.navigate }),
}));

const basicNode = {
  roleId: 'development',
  execution: { provider: 'codex' },
  prompt: '历史执行提示',
  write: true,
  attemptId: null,
  conversationId: null,
};
const plan: ProjectRequirement = {
  id: 'legacy',
  projectId: 'project',
  title: '历史订单需求',
  requirement: '恢复历史订单中的原始字段。',
  templateId: 'old-delivery',
  sourceBranch: { type: 'local', branch: 'main' },
  nodes: [
    {
      ...basicNode,
      id: 'develop',
      title: '旧开发',
      deps: [],
      status: 'completed',
      taskId: 'existing-task',
      output: '开发已交付',
    },
    {
      ...basicNode,
      id: 'test',
      title: '旧测试',
      deps: ['develop'],
      status: 'paused',
      taskId: null,
    },
  ],
};

let root: Root;
let container: HTMLDivElement;
let cache: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client.loadLegacyRequirement.mockReset().mockResolvedValue(plan);
  client.navigate.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  cache = new QueryClient();
});

afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function renderRequirement() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        <LegacyRequirement projectId="project" requirementId="legacy" />
      </QueryClientProvider>
    )
  );
}

it('显示只读历史，并可导航到已创建的任务', async () => {
  await renderRequirement();
  await expect.element(page.getByText('历史需求仅供查看，不再执行项目级流程。')).toBeVisible();
  await expect.element(page.getByText('原始分支：main')).toBeVisible();
  await expect.element(page.getByText('开发已交付')).toBeVisible();
  await expect.element(page.getByText('已完成', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '删除需求' })).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '打开已有任务' }).click());
  expect(client.navigate).toHaveBeenCalledExactlyOnceWith(
    taskViewDef({ projectId: 'project', taskId: 'existing-task' })
  );

  await act(async () => page.getByRole('tab', { name: '旧测试' }).click());
  await expect.element(page.getByText('已暂停', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '打开已有任务' })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole('button', { name: /执行|继续|暂停|重试/ }))
    .not.toBeInTheDocument();
  expect(client.loadLegacyRequirement).toHaveBeenCalledExactlyOnceWith({
    projectId: 'project',
    graphId: 'legacy',
  });
});

it('只重试读取，找不到记录时显示空状态', async () => {
  client.loadLegacyRequirement.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue(null);
  await renderRequirement();
  await expect.element(page.getByRole('alert')).toHaveTextContent('读取失败');
  await act(async () => page.getByRole('button', { name: '重试读取' }).click());
  await expect.element(page.getByText('找不到历史需求')).toBeVisible();
  expect(client.loadLegacyRequirement).toHaveBeenCalledTimes(2);
});
