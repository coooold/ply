import '@ply/ui/style.css';
import type { GitBranchRef } from '@ply/core/runtimes/git/api';
import { deferred } from '@ply/shared/testing';
import { Dialog, Toaster } from '@ply/ui/react/primitives';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { OrchestrationClient } from '../api/client';
import { requirementIntakeModal } from './requirement-modal';

type Prepare = OrchestrationClient['workbenchPrepare'];

const mock = vi.hoisted(() => ({
  complete: vi.fn(),
  prepare: vi.fn<Prepare>(),
  create: vi.fn<(input: Parameters<OrchestrationClient['workbenchCreate']>[0]) => Promise<void>>(),
  unavailable: false,
}));

vi.mock('../api/client', () => ({
  getOrchestrationClient: async () => ({
    workbenchTemplates: async () => [
      { id: 'default', title: '需求开发', version: 2, definition: {} },
      { id: 'custom', title: '自定义需求', version: 3, definition: {} },
    ],
    workbenchPrepare: mock.prepare,
    workbenchCreate: mock.create,
  }),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => {
  const projects = new Map([
    ['repo', { id: 'repo', type: 'local', name: '订单 API', repositoryWorkspaceId: 'ws1' }],
    ['web', { id: 'web', type: 'local', name: '订单 Web', repositoryWorkspaceId: 'ws2' }],
    [
      'directory',
      { id: 'directory', type: 'local', name: '普通目录', repositoryWorkspaceId: 'folder-ws' },
    ],
  ]);
  return {
    getProjectManagerStore: () => ({ projects }),
    projectData: (project: unknown) => project,
    asAvailableProject: (project: { id: string }) => ({
      project,
      host: {
        liveAction: { kind: mock.unavailable && project.id === 'repo' ? 'disabled' : 'enabled' },
      },
    }),
    projectDisplayName: (project: { name: string }) => project.name,
  };
});
vi.mock('@core/features/source-control/api/browser/stores/source-control-selectors', () => ({
  getGitRepositoryStore: (id: string) => {
    if (id === 'directory') return undefined;
    const main = { type: 'local', branch: 'main' };
    const release = { type: 'local', branch: 'release' };
    return {
      defaultBranchRef: main,
      branchRefs: [main, release],
      refsObservation: { kind: 'fresh' },
      branches: [
        { type: 'local', ref: 'refs/heads/main', oid: 'a'.repeat(40) },
        { type: 'local', ref: 'refs/heads/release', oid: 'b'.repeat(40) },
      ],
    };
  },
}));
vi.mock('@core/features/source-control/contributions/browser/project-branch-selector', () => ({
  ProjectBranchSelector: ({
    projectId,
    onValueChange,
  }: {
    projectId: string;
    onValueChange: (value: GitBranchRef) => void;
  }) => (
    <button type="button" onClick={() => onValueChange({ type: 'local', branch: 'release' })}>
      {projectId} 选择 release
    </button>
  ),
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useModalController: () => ({ complete: mock.complete }),
}));
vi.mock('@core/primitives/modals/react/use-close-guard', () => ({ useCloseGuard: () => {} }));
vi.mock('@core/primitives/keybindings/browser/confirm-button', async () => ({
  ConfirmButton: (await import('@ply/ui/react/primitives')).Button,
}));

const Modal = requirementIntakeModal.component;
let host: HTMLDivElement, root: Root, cache: QueryClient;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mock.create.mockResolvedValue(undefined);
  mock.prepare.mockImplementation(async ({ content, projects }) => ({
    content: content.startsWith('https://')
      ? `需求来源：${content}\n\n允许用户取消未支付的订单。`
      : content,
    title: '取消订单',
    goal: '可取消未支付订单',
    projects: projects.map(({ projectId, expectedBaselineCommit }) => {
      if (!expectedBaselineCommit) throw new Error('分析请求缺少基线提交');
      return {
        projectId,
        expectedBaselineCommit,
        integrationBranch: `261129-feat-cancel-orders-${projectId}`,
      };
    }),
  }));
  mock.unavailable = false;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function render(projectId: string | null = 'repo') {
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        <Dialog.Root open>
          <Dialog.Content>
            <Modal projectId={projectId ?? undefined} />
          </Dialog.Content>
        </Dialog.Root>
        <Toaster />
      </QueryClientProvider>
    )
  );
}

const submit = () => page.getByRole('button', { name: '提交需求', exact: true });
const confirm = () => page.getByRole('button', { name: '确认创建', exact: true });
const content = () => page.getByRole('textbox', { name: '需求内容' });

it('previews the generated fields and creates only on confirmation, retrying with the same id', async () => {
  mock.create.mockRejectedValueOnce(new Error('写入失败'));
  await render();
  await expect
    .element(page.getByPlaceholder('填写需求思路，或粘贴完整的需求文档链接'))
    .toBeVisible();
  await expect.element(page.getByRole('textbox', { name: '需求名称' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('textbox', { name: '需求目标' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('textbox', { name: /需求集成分支/ })).not.toBeInTheDocument();
  await act(async () => {
    await page.getByRole('checkbox', { name: '订单 Web' }).click();
    await page.getByRole('button', { name: 'repo 选择 release' }).click();
    await content().fill('  https://docs.example.com/orders  ');
    await page.getByRole('button', { name: '自定义需求 · v3' }).click();
  });
  await expect.element(submit()).toBeEnabled();
  await act(async () => submit().click());
  const projects = [
    {
      projectId: 'repo',
      sourceBranch: { type: 'local', branch: 'release' },
      expectedBaselineCommit: 'b'.repeat(40),
    },
    {
      projectId: 'web',
      sourceBranch: { type: 'local', branch: 'main' },
      expectedBaselineCommit: 'a'.repeat(40),
    },
  ];
  expect(mock.prepare).toHaveBeenCalledExactlyOnceWith(
    { content: 'https://docs.example.com/orders', projects },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.complete).not.toHaveBeenCalled();

  await expect.element(page.getByRole('heading', { name: '需求预览' })).toBeVisible();
  await expect.element(page.getByText('取消订单', { exact: true })).toBeVisible();
  await expect.element(page.getByText('可取消未支付订单', { exact: true })).toBeVisible();
  await expect.element(page.getByText('261129-feat-cancel-orders-repo')).toBeVisible();
  await expect.element(page.getByText('261129-feat-cancel-orders-web')).toBeVisible();
  await act(async () => {
    await page
      .getByRole('textbox', { name: '订单 API的服务模块目录' })
      .fill('services/orders\nservices/audit');
    await confirm().click();
  });
  await expect.element(page.getByText('创建需求失败')).toBeVisible();
  expect(mock.complete).not.toHaveBeenCalled();

  await act(async () => confirm().click());
  expect(mock.create).toHaveBeenCalledTimes(2);
  expect(mock.create.mock.calls[0]).toEqual(mock.create.mock.calls[1]);
  expect(mock.create.mock.calls[0][0]).toEqual({
    id: expect.any(String),
    title: '取消订单',
    goal: '可取消未支付订单',
    content: '需求来源：https://docs.example.com/orders\n\n允许用户取消未支付的订单。',
    template: { id: 'custom', version: 3 },
    strategy: 'branch',
    projects: [
      {
        ...projects[0],
        integrationBranch: '261129-feat-cancel-orders-repo',
        modules: ['services/orders', 'services/audit'],
      },
      {
        ...projects[1],
        integrationBranch: '261129-feat-cancel-orders-web',
        modules: [],
      },
    ],
  });
  expect(mock.complete).toHaveBeenCalledOnce();
});

it('blocks non-Git projects and requires a target for each repo in the mainline preview', async () => {
  await render();
  await expect.element(page.getByRole('checkbox', { name: /普通目录/ })).toBeDisabled();
  await act(async () => {
    await page.getByRole('button', { name: '合入主干交付' }).click();
    await page.getByRole('checkbox', { name: '订单 Web' }).click();
    await content().fill('考虑允许用户取消未支付订单');
    await submit().click();
  });
  const apiTarget = page.getByRole('textbox', { name: '订单 API的主干目标分支' });
  const webTarget = page.getByRole('textbox', { name: '订单 Web的主干目标分支' });
  await expect.element(apiTarget).toHaveValue('main');
  await expect.element(webTarget).toHaveValue('main');
  await act(async () => webTarget.fill(' '));
  await expect.element(confirm()).toBeDisabled();
  await act(async () => webTarget.fill('trunk'));
  await expect.element(confirm()).toBeEnabled();
  await act(async () => confirm().click());
  expect(mock.create.mock.calls[0][0]).toEqual(
    expect.objectContaining({
      strategy: 'mainline',
      projects: [
        expect.objectContaining({ projectId: 'repo', targetBranch: 'main' }),
        expect.objectContaining({ projectId: 'web', targetBranch: 'trunk' }),
      ],
    })
  );
});

it('cancels pending analysis without accepting a late result', async () => {
  const result = deferred<Awaited<ReturnType<Prepare>>>();
  mock.prepare.mockReturnValueOnce(result.promise);
  await render();
  await act(async () => {
    await content().fill('取消订单');
    await submit().click();
  });
  await expect.element(page.getByRole('button', { name: '生成预览中…' })).toBeDisabled();
  await expect.element(confirm()).not.toBeInTheDocument();
  const signal = mock.prepare.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  await act(async () => page.getByRole('button', { name: '取消生成' }).click());
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    result.resolve({
      content: '取消订单',
      title: '过时结果',
      goal: '不应显示旧结果',
      projects: [
        {
          projectId: 'repo',
          expectedBaselineCommit: 'a'.repeat(40),
          integrationBranch: '261129-feat-outdated',
        },
      ],
    });
    await result.promise;
  });
  await expect.element(content()).toHaveValue('取消订单');
  await expect.element(submit()).toBeEnabled();
  await expect.element(page.getByText('过时结果', { exact: true })).not.toBeInTheDocument();
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.complete).not.toHaveBeenCalled();
});

it('keeps the input after analysis fails and regenerates on return to editing', async () => {
  mock.prepare.mockRejectedValueOnce(new Error('无法读取需求文档'));
  await render();
  await act(async () => {
    await content().fill('https://docs.example.com/orders');
    await submit().click();
  });
  await expect.element(page.getByRole('alert')).toHaveTextContent('无法读取需求文档');
  await expect.element(content()).toHaveValue('https://docs.example.com/orders');
  await expect.element(submit()).toBeEnabled();
  expect(mock.create).not.toHaveBeenCalled();

  await act(async () => submit().click());
  await expect.element(confirm()).toBeEnabled();
  await act(async () => page.getByRole('button', { name: '返回修改' }).click());
  await expect.element(content()).toHaveValue('https://docs.example.com/orders');
  await act(async () => {
    await content().fill('新的订单取消需求');
    await submit().click();
  });
  expect(mock.prepare).toHaveBeenCalledTimes(3);
  expect(mock.prepare.mock.calls[2][0].content).toBe('新的订单取消需求');
  await expect.element(confirm()).toBeEnabled();
  expect(mock.create).not.toHaveBeenCalled();
});

it('blocks submit if the currently selected project is unavailable', async () => {
  mock.unavailable = true;
  await render();
  await expect.element(page.getByText('订单 API：项目当前不可用。')).toBeVisible();
  await expect.element(submit()).toBeDisabled();
  expect(mock.prepare).not.toHaveBeenCalled();
  expect(mock.create).not.toHaveBeenCalled();
});

it('lets the global dock entry start without a preselected project', async () => {
  await render(null);
  const api = page.getByRole('checkbox', { name: '订单 API' });
  const web = page.getByRole('checkbox', { name: '订单 Web' });
  await expect.element(api).not.toBeChecked();
  await expect.element(web).not.toBeChecked();
  await expect.element(page.getByText('请选择至少一个参与项目。')).toBeVisible();
  await act(async () => {
    await web.click();
    await content().fill('在订单页展示取消原因');
    await submit().click();
  });
  expect(mock.create).not.toHaveBeenCalled();
  await act(async () => confirm().click());
  expect(mock.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      projects: [expect.objectContaining({ projectId: 'web' })],
    })
  );
  expect(mock.complete).toHaveBeenCalledExactlyOnceWith();
  await expect.element(page.getByText('需求已新增')).toBeVisible();
});
