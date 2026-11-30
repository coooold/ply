import '@ply/ui/style.css';
import type { GitBranchRef } from '@ply/core/runtimes/git/api';
import { deferred } from '@ply/shared/testing';
import { Dialog } from '@ply/ui/react/primitives';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { getOrchestrationClient, type OrchestrationClient } from '../api/client';
import type { WorkbenchSummary } from '../api/workbench-contract';
import { workbenchTemplatesKey } from './browser/use-workbench-requirements';
import { requirementIntakeModal } from './requirement-modal';

type Prepare = OrchestrationClient['workbenchPrepare'];

const mock = vi.hoisted(() => ({
  complete: vi.fn(),
  openModal: vi.fn(),
  prepare: vi.fn<Prepare>(),
  create:
    vi.fn<
      (
        input: Parameters<OrchestrationClient['workbenchCreate']>[0]
      ) => Promise<Pick<WorkbenchSummary, 'status'>>
    >(),
  unavailable: false,
}));

function analysisDefinition(version: string, layout: 'linked' | 'unlinked' | 'blocked' = 'linked') {
  return {
    id: 'analysis',
    title: '需求工作流',
    version: '1',
    nodes: [
      {
        id: 'analyze',
        type: 'ply.requirements',
        version,
        config: {},
        scope: {},
        deps: layout === 'blocked' ? [{ nodeId: 'precheck', gate: 'checked' }] : [],
        inputs: { brief: [{ kind: 'intake' }] },
      },
      ...(layout !== 'unlinked'
        ? [
            {
              id: 'plan',
              type: 'ply.development-plan',
              version: '1.0.0',
              config: {},
              scope: {},
              deps: [],
              inputs: {
                requirements: [{ kind: 'output', nodeId: 'analyze', port: 'document' }],
              },
            },
          ]
        : []),
      ...(layout === 'blocked'
        ? [
            {
              id: 'precheck',
              type: 'ply.requirements',
              version: '1.0.0',
              config: {},
              scope: {},
              deps: [],
              inputs: { brief: [{ kind: 'intake' }] },
            },
          ]
        : []),
    ],
  };
}

vi.mock('../api/client', () => ({
  getOrchestrationClient: async () => ({
    workbenchTemplates: async () => [
      { id: 'ply.simple', title: '简化流程', version: 1, definition: { workflow: 'simple' } },
      {
        id: 'ply.delivery',
        title: '需求开发',
        version: 2,
        definition: analysisDefinition('2.0.0'),
      },
      { id: 'custom', title: '自定义需求', version: 3, definition: {} },
      {
        id: 'quality',
        title: '需求质量分析',
        version: 3,
        definition: analysisDefinition('3.0.0'),
      },
      {
        id: 'unlinked-quality',
        title: '独立质量分析',
        version: 1,
        definition: analysisDefinition('3.0.0', 'unlinked'),
      },
      {
        id: 'blocked-quality',
        title: '有前置步骤的质量分析',
        version: 1,
        definition: analysisDefinition('3.0.0', 'blocked'),
      },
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
  openModal: mock.openModal,
  useModalController: () => ({ complete: mock.complete }),
}));
vi.mock('@core/primitives/modals/react/use-close-guard', () => ({ useCloseGuard: () => {} }));
vi.mock('@core/primitives/keybindings/browser/confirm-button', async () => ({
  ConfirmButton: (await import('@ply/ui/react/primitives')).Button,
}));

const Modal = requirementIntakeModal.component;
let host: HTMLDivElement, root: Root, cache: QueryClient;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mock.create.mockResolvedValue({ status: 'in-progress' });
  mock.prepare.mockImplementation(async ({ content, projects, mode }) => ({
    content:
      !mode && content.startsWith('https://')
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
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  await cache.prefetchQuery({
    queryKey: workbenchTemplatesKey,
    queryFn: async () => (await getOrchestrationClient()).workbenchTemplates({}),
  });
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
      </QueryClientProvider>
    )
  );
}

const submit = () => page.getByRole('button', { name: '提交需求', exact: true });
const confirm = () => page.getByRole('button', { name: '确认创建', exact: true });
const content = () => page.getByRole('textbox', { name: '需求内容' });

it('opens the shared preview error dialog and retries without losing creation inputs', async () => {
  mock.prepare.mockRejectedValueOnce(new Error('尚未配置可用的通用任务 Agent。'));
  await render();
  const raw = '允许用户取消未支付的订单，保留状态变更记录。';
  await act(async () => {
    await page.getByRole('checkbox', { name: '订单 Web' }).click();
    await page.getByRole('button', { name: 'repo 选择 release' }).click();
    await content().fill(raw);
    await submit().click();
  });

  const error = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(error.getByText('尚未配置可用的通用任务 Agent。')).toBeVisible();
  expect(mock.complete).not.toHaveBeenCalled();
  expect(mock.create).not.toHaveBeenCalled();
  await act(async () => error.getByRole('button', { name: '前往设置' }).click());
  expect(mock.openModal).toHaveBeenCalledExactlyOnceWith('settingsModal', { tab: 'general' });
  await expect.element(error).not.toBeInTheDocument();
  await expect.element(content()).toHaveValue(raw);
  await expect.element(page.getByRole('checkbox', { name: '订单 Web' })).toBeChecked();

  await act(async () => submit().click());
  await expect.element(confirm()).toBeEnabled();
  expect(mock.prepare).toHaveBeenCalledTimes(2);
  expect(mock.prepare.mock.calls[1]?.[0]).toEqual(mock.prepare.mock.calls[0]?.[0]);
  expect(mock.create).not.toHaveBeenCalled();
});

it('creates a custom workflow from both repositories and the confirmed module directories', async () => {
  await render();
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
  expect(mock.create).toHaveBeenCalledExactlyOnceWith({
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

it('uses the default V2 workflow to prepare generated metadata before creating a requirement', async () => {
  const answer = deferred<Awaited<ReturnType<Prepare>>>();
  mock.prepare.mockReturnValueOnce(answer.promise);
  await render();
  await expect
    .element(page.getByRole('button', { name: '需求开发 · v2' }))
    .toHaveAttribute('aria-pressed', 'true');
  const raw = '  https://internal.example/notes?signature=private-key\n\n    附加说明\n';
  const project = {
    projectId: 'repo',
    sourceBranch: { type: 'local', branch: 'main' },
    expectedBaselineCommit: 'a'.repeat(40),
  };
  await act(async () => {
    await content().fill(raw);
    await submit().click();
  });

  expect(mock.prepare).toHaveBeenCalledExactlyOnceWith(
    { mode: 'requirement-v2', content: raw, projects: [project] },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
  await expect.element(confirm()).not.toBeInTheDocument();
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.complete).not.toHaveBeenCalled();

  const generated = {
    content: raw,
    title: '支持订单撤回',
    goal: '允许撤回未支付订单，并在列表中展示原因。',
    projects: [
      {
        projectId: project.projectId,
        expectedBaselineCommit: project.expectedBaselineCommit,
        integrationBranch: '261129-feat-withdraw-order',
      },
    ],
  };
  await act(async () => {
    answer.resolve(generated);
    await answer.promise;
  });
  await expect
    .element(page.getByRole('textbox', { name: '需求名称' }))
    .toHaveValue(generated.title);
  await expect.element(page.getByText(generated.goal, { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole('textbox', { name: '订单 API的需求集成分支' }))
    .toHaveValue(generated.projects[0].integrationBranch);
  await expect.element(page.getByText(raw)).toBeVisible();
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.complete).not.toHaveBeenCalled();

  await act(async () => confirm().click());
  expect(mock.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: generated.title,
      goal: generated.goal,
      content: raw,
      template: { id: 'ply.delivery', version: 2 },
      projects: [
        expect.objectContaining({
          ...project,
          integrationBranch: generated.projects[0].integrationBranch,
        }),
      ],
    })
  );
  expect(mock.create.mock.calls[0][0]).not.toHaveProperty('startRequirementAnalysis');
});

it('creates the simple workflow without requesting requirement analysis', async () => {
  await render();
  await act(async () => page.getByRole('button', { name: '简化流程 · v1' }).click());
  await act(async () => {
    await page.getByRole('textbox', { name: '开发目标' }).fill('修复取消订单后的提示');
    await page.getByRole('button', { name: '预览流程' }).click();
  });
  expect(mock.prepare).toHaveBeenCalledExactlyOnceWith(
    {
      content: '修复取消订单后的提示',
      mode: 'simple',
      projects: [
        {
          projectId: 'repo',
          sourceBranch: { type: 'local', branch: 'main' },
          expectedBaselineCommit: 'a'.repeat(40),
        },
      ],
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
  expect(mock.create).not.toHaveBeenCalled();
  await act(async () => confirm().click());
  expect(mock.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ template: { id: 'ply.simple', version: 1 } })
  );
  expect(mock.create.mock.calls[0][0]).not.toHaveProperty('startRequirementAnalysis');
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
  await expect.element(confirm()).not.toBeInTheDocument();
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.complete).not.toHaveBeenCalled();
});

it('keeps the input and regenerates the preview after returning to edit', async () => {
  await render();
  await act(async () => {
    await page.getByRole('button', { name: '自定义需求 · v3' }).click();
    await content().fill('https://docs.example.com/orders');
    await submit().click();
  });
  await expect.element(confirm()).toBeEnabled();
  await act(async () => page.getByRole('button', { name: '返回修改' }).click());
  await expect.element(content()).toHaveValue('https://docs.example.com/orders');
  await act(async () => {
    await content().fill('新的订单取消需求');
    await submit().click();
  });
  expect(mock.prepare).toHaveBeenCalledTimes(2);
  expect(mock.prepare.mock.calls[1][0].content).toBe('新的订单取消需求');
  await expect.element(confirm()).toBeEnabled();
  expect(mock.create).not.toHaveBeenCalled();
});

it('sends the confirmed v3 preview to Agent analysis and reuses the exact submission on retry', async () => {
  mock.create.mockRejectedValueOnce(new Error('确认结果未收到'));
  await render();
  const raw = '  手工记录\n\n    取消未支付订单\n';
  const send = page.getByRole('button', { name: '创建并发送给 Agent 分析' });
  await act(async () => {
    await page.getByRole('button', { name: '需求质量分析 · v3' }).click();
    await content().fill(raw);
    await submit().click();
  });
  await expect.element(confirm()).not.toBeInTheDocument();
  const title = page.getByRole('textbox', { name: '需求名称' });
  const branch = page.getByRole('textbox', { name: '订单 API的需求集成分支' });
  await act(async () => title.fill(' '));
  await expect.element(send).toBeDisabled();
  await act(async () => {
    await title.fill('订单取消策略');
    await branch.fill('feat/order-cancel');
  });
  expect(mock.create).not.toHaveBeenCalled();
  await act(async () => send.click());
  expect(mock.create).toHaveBeenCalledTimes(1);
  expect(mock.complete).not.toHaveBeenCalled();
  await act(async () => send.click());
  expect(mock.create).toHaveBeenCalledTimes(2);
  expect(mock.create.mock.calls[0]).toEqual(mock.create.mock.calls[1]);
  expect(mock.create.mock.calls[0][0]).toMatchObject({
    startRequirementAnalysis: true,
    template: { id: 'quality', version: 3 },
    title: '订单取消策略',
    content: raw,
    projects: [{ integrationBranch: 'feat/order-cancel' }],
  });
  expect(mock.complete).toHaveBeenCalledExactlyOnceWith();
});

it.each(['独立质量分析 · v1', '有前置步骤的质量分析 · v1'])(
  'does not offer automatic analysis for the ineligible v3 template %s',
  async (template) => {
    await render();
    await act(async () => {
      await page.getByRole('button', { name: template }).click();
      await content().fill('取消订单');
      await submit().click();
    });
    await expect
      .element(page.getByRole('button', { name: '创建并发送给 Agent 分析' }))
      .not.toBeInTheDocument();
    await act(async () => confirm().click());
    expect(mock.create.mock.calls[0][0]).not.toHaveProperty('startRequirementAnalysis');
  }
);

it('blocks submit if the currently selected project is unavailable', async () => {
  mock.unavailable = true;
  await render();
  await act(async () => content().fill('取消订单'));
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
  await act(async () => content().fill('在订单页展示取消原因'));
  await expect.element(submit()).toBeDisabled();
  await act(async () => {
    await web.click();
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
});
