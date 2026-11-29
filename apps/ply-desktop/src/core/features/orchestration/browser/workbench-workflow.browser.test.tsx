import '@tooling/vitest/desktop-styles';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { TemplateNode } from '../api/plugins/graph';
import type { Ref } from '../api/plugins/protocol';
import type { WorkbenchAction, WorkbenchDetail } from '../api/workbench-contract';
import { workflowActionsFor, type WorkflowState } from '../api/workflow-state';
import { WorkbenchWorkflow } from './workbench-workflow';

const wire = vi.hoisted(() => ({
  get: vi.fn(),
  act: vi.fn(),
  preview: vi.fn(),
  history: vi.fn(),
  openTaskWindow: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('../api/client', () => ({
  getOrchestrationClient: async () => ({
    workbenchGet: wire.get,
    workbenchAct: wire.act,
    workbenchPreview: wire.preview,
    workbenchHistory: wire.history,
    events: { subscribe: wire.subscribe },
  }),
}));
vi.mock('@core/primitives/desktop-host/browser/host-client', () => ({
  getHostClient: async () => ({ openTaskWindow: wire.openTaskWindow }),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectStore: (id: string) => ({ name: id === 'api-project' ? '订单 API' : 'Web 应用' }),
  projectData: (project: unknown) => project,
}));

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
const node: TemplateNode = {
  id: 'plan',
  type: 'ply.development-plan',
  version: '1.0.0',
  config: {},
  scope: {},
  inputs: {},
  deps: [],
};
const checkpoint: Ref = {
  kind: 'workbench.checkpoint',
  schemaVersion: 1,
  id: 'checkpoint',
  revision: '1',
};
const report: Ref = { kind: 'delivery.report', schemaVersion: 1, id: 'report', revision: '1' };
const template: WorkflowState['baseTemplate'] = {
  id: 'standard',
  version: '1',
  title: '默认模板',
  nodes: [node],
  protocol: 1,
};
const initialWorkflow: WorkflowState = {
  protocol: 1,
  template: { ...template },
  baseTemplate: { ...template },
  repositoryIds: ['api', 'web'],
  active: { plan: 'attempt-1' },
  selected: {},
  attempts: [
    {
      id: 'attempt-1',
      nodeId: node.id,
      status: 'waiting',
      inputs: {},
      startedAt: '2026-11-29T12:00:00.000Z',
      consumedEvents: [],
      waiting: {
        reason: '请补齐计划',
        checkpoint,
        request: {
          kind: 'form',
          id: 'plan-form',
          schema: { kind: 'development.plan', schemaVersion: 1 },
        },
      },
    },
  ],
  artifacts: [],
  deliveries: [],
  decisions: [],
  reviews: [],
  revisions: [],
  operations: [],
};

function makeDetail(state = initialWorkflow): WorkbenchDetail {
  return {
    id: 'req-1',
    title: '取消订单',
    goal: '用户取消未支付订单',
    status: 'in-progress',
    stage: '开发计划',
    nextAction: '审阅开发计划',
    revision: 1,
    mode: 'workflow',
    strategy: 'branch',
    template: { id: 'standard', version: 1 },
    state,
    nativeTaskByNode: {},
    nodeTitles: { plan: '开发计划' },
    rollbackStatus: { version: 1, attempts: [], cleanup: [], reverts: [] },
    projects: [
      {
        projectId: 'api-project',
        repositoryId: 'api',
        baselineCommit: 'aaaa',
        integrationBranch: 'req/cancel',
      },
      {
        projectId: 'web-project',
        repositoryId: 'web',
        baselineCommit: 'bbbb',
        integrationBranch: 'req/cancel',
      },
    ],
    availableActions: workflowActionsFor(state),
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  wire.subscribe.mockResolvedValue(() => {});
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  queryClient = new QueryClient();
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchWorkflow requirementId="req-1" renderLegacy={() => null} />
      </QueryClientProvider>
    )
  );
}

it('identifies the disabled plugin without hiding the checkpoint or cancellation action', async () => {
  const detail = makeDetail();
  detail.availableActions = workflowActionsFor(initialWorkflow, undefined, () => false);
  wire.get.mockResolvedValue(detail);
  await render();
  await expect
    .element(page.getByText('此插件已禁用。要执行此节点，请在设置中启用「开发计划」。'))
    .toBeVisible();
  await expect.element(page.getByText('请补齐计划', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('form', { name: '编辑开发计划' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '停止本轮' })).toBeVisible();
});

it('submits a complete development draft without signing it, then signs precisely the delivered version', async () => {
  wire.get.mockResolvedValue(makeDetail());
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    if (action.kind === 'resume') {
      const state: WorkflowState = {
        ...initialWorkflow,
        selected: { plan: 'delivery-1' },
        attempts: [
          {
            ...initialWorkflow.attempts[0],
            status: 'delivered',
            waiting: undefined,
            deliveryId: 'delivery-1',
          },
        ],
        deliveries: [
          {
            id: 'delivery-1',
            attemptId: 'attempt-1',
            nodeId: 'plan',
            inputs: {},
            outputs: {},
            report,
            check: 'pass',
            createdAt: '2026-11-29T12:00:00.000Z',
          },
        ],
      };
      const response = { ...makeDetail(state), revision: 2 };
      wire.get.mockResolvedValue(response);
      return response;
    }
    return makeDetail();
  });
  await render();
  const form = page.getByRole('form', { name: '编辑开发计划' });
  await expect.element(form).toBeVisible();
  await expect.element(page.getByRole('button', { name: '批准此版计划' })).not.toBeInTheDocument();
  await act(async () => form.getByLabelText('名称', { exact: true }).fill('取消未支付订单'));
  await act(async () => form.getByLabelText('业务目标').fill('可取消未支付订单'));
  await act(async () =>
    form.getByLabelText('验收标准（每行一项）').fill('取消后状态正确\n重复操作无副作用')
  );
  await act(async () => form.getByLabelText('任务目标').fill('实现取消接口'));
  await act(async () => page.getByRole('tab', { name: '开发', exact: true }).click());
  await expect.element(form).not.toBeInTheDocument();
  await act(async () => page.getByRole('tab', { name: '开发计划', exact: true }).click());
  await expect.element(form.getByLabelText('任务目标')).toHaveValue('实现取消接口');
  await act(async () => form.getByRole('button', { name: '提交计划草案' }).click());
  await vi.waitFor(() =>
    expect(wire.act).toHaveBeenCalledWith({
      id: 'req-1',
      action: {
        kind: 'resume',
        nodeId: 'plan',
        attemptId: 'attempt-1',
        requestId: 'plan-form',
        eventId: expect.any(String),
        value: {
          milestones: [
            expect.objectContaining({
              title: '取消未支付订单',
              goal: '可取消未支付订单',
              acceptance: ['取消后状态正确', '重复操作无副作用'],
              tasks: [expect.objectContaining({ goal: '实现取消接口', repositoryId: 'api' })],
            }),
          ],
        },
      },
    })
  );
  await expect.element(page.getByRole('button', { name: '批准此版计划' })).toBeVisible();
  await act(async () => page.getByRole('button', { name: '批准此版计划' }).click());
  await vi.waitFor(() =>
    expect(wire.act).toHaveBeenCalledWith({
      id: 'req-1',
      action: {
        kind: 'decide',
        items: [{ nodeId: 'plan', deliveryId: 'delivery-1' }],
        decision: 'accept',
        note: '',
      },
    })
  );
});

it('opens the original task IDE and will not confirm a rollback against a stale preview', async () => {
  const detail = makeDetail();
  detail.nativeTaskByNode.plan = {
    projectId: 'api-project',
    taskId: 'task-1',
    workspaceId: 'tree-1',
    conversationId: 'chat-1',
  };
  wire.get.mockResolvedValue(detail);
  wire.openTaskWindow.mockResolvedValue({ success: true });
  wire.preview.mockResolvedValue({
    revision: 1,
    nodes: ['plan'],
    worktrees: ['/test/tree'],
    cleanup: [],
  });
  await render();
  await act(async () => page.getByRole('button', { name: '打开任务 IDE' }).click());
  await vi.waitFor(() =>
    expect(wire.openTaskWindow).toHaveBeenCalledExactlyOnceWith({
      projectId: 'api-project',
      taskId: 'task-1',
      conversationId: 'chat-1',
    })
  );
  await act(async () => page.getByRole('button', { name: '回退预览' }).click());
  await act(async () => page.getByRole('button', { name: '预览影响' }).click());
  await expect.element(page.getByText('/test/tree')).toBeVisible();
  wire.get.mockResolvedValue({ ...detail, revision: 2 });
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(page.getByText('需求已有更新，请重新预览后再确认。')).toBeVisible();
  await expect.element(page.getByRole('button', { name: '确认回退' })).not.toBeInTheDocument();
  expect(wire.act).not.toHaveBeenCalled();
});

it('batch signs only the chosen fixed deliverables and uses their candidate references', async () => {
  const taskNodes = ['api', 'web'].map((repositoryId): TemplateNode => ({
    id: 'task-' + repositoryId,
    type: 'ply.repo-task',
    version: '1.0.0',
    config: { goal: repositoryId === 'api' ? '取消接口' : '取消按钮', modulePaths: [] },
    scope: { milestoneId: 'm1', repositoryId },
    inputs: {},
    deps: [],
  }));
  const candidate = (id: string): Ref => ({
    kind: 'repo.commit',
    schemaVersion: 1,
    id,
    revision: '1',
  });
  const state: WorkflowState = {
    ...initialWorkflow,
    template: { ...initialWorkflow.template, nodes: taskNodes },
    active: { 'task-api': 'attempt-api', 'task-web': 'attempt-web' },
    selected: { 'task-api': 'delivery-api', 'task-web': 'delivery-web' },
    attempts: taskNodes.map(({ id, scope }) => ({
      id: 'attempt-' + scope.repositoryId,
      nodeId: id,
      status: 'delivered',
      startedAt: '2026-11-29T12:00:00.000Z',
      inputs: {},
      consumedEvents: [],
      deliveryId: 'delivery-' + scope.repositoryId,
    })),
    deliveries: taskNodes.map(({ id, scope }) => ({
      id: 'delivery-' + scope.repositoryId,
      attemptId: 'attempt-' + scope.repositoryId,
      nodeId: id,
      inputs: {},
      outputs: {},
      candidate: candidate(scope.repositoryId ?? id),
      report,
      check: 'pass',
      createdAt: '2026-11-29T12:00:00.000Z',
    })),
  };
  const detail = makeDetail(state);
  wire.get.mockResolvedValue(detail);
  wire.act.mockResolvedValue(detail);
  await render();
  const api = page.getByRole('article', { name: '取消接口', exact: true });
  const web = page.getByRole('article', { name: '取消按钮', exact: true });
  await act(async () => api.getByRole('checkbox', { name: '选择此版用于批量签收' }).click());
  await act(async () => web.getByRole('checkbox', { name: '选择此版用于批量签收' }).click());
  await act(async () => page.getByRole('button', { name: '批量签收 2 个任务版本' }).click());
  await vi.waitFor(() =>
    expect(wire.act).toHaveBeenCalledExactlyOnceWith({
      id: 'req-1',
      action: {
        kind: 'decide',
        decision: 'accept',
        note: '',
        items: [
          { nodeId: 'task-api', deliveryId: 'delivery-api', candidate: candidate('api') },
          { nodeId: 'task-web', deliveryId: 'delivery-web', candidate: candidate('web') },
        ],
      },
    })
  );
});

it('reads archived conversation pages inline by attempt and preserves message order', async () => {
  const state: WorkflowState = {
    ...initialWorkflow,
    active: {},
    attempts: [{ ...initialWorkflow.attempts[0], status: 'cancelled', waiting: undefined }],
    operations: [{ attemptId: 'attempt-1', key: 'session', service: 'repo.task', request: {} }],
  };
  wire.get.mockResolvedValue(makeDetail(state));
  wire.history
    .mockResolvedValueOnce({
      kind: 'available',
      messages: [{ id: '2', role: 'assistant', text: '后面的消息' }],
      nextBefore: 10,
      truncated: false,
    })
    .mockResolvedValueOnce({
      kind: 'available',
      messages: [{ id: '1', role: 'user', text: '<b>更早的消息</b>' }],
      nextBefore: null,
      truncated: false,
    });
  await render();
  await act(async () => page.getByRole('button', { name: '查看历史会话' }).click());
  await expect.element(page.getByText('后面的消息')).toBeVisible();
  await act(async () => page.getByRole('button', { name: '加载更早的消息' }).click());
  await expect.element(page.getByText('<b>更早的消息</b>', { exact: true })).toBeVisible();
  const history = page.getByRole('region', { name: '历史会话' });
  expect(
    history
      .getByRole('listitem')
      .elements()
      .map(({ textContent }) => textContent)
  ).toEqual(['负责人<b>更早的消息</b>', 'Agent后面的消息']);
  expect(wire.history.mock.calls).toEqual([
    [{ requirementId: 'req-1', attemptId: 'attempt-1' }],
    [{ requirementId: 'req-1', attemptId: 'attempt-1', before: 10 }],
  ]);
});

it('shows one dependency-ordered step at a time and supports arrow-key activation', async () => {
  const requirement = { ...node, id: 'requirements', type: 'ply.requirements' };
  const design = {
    ...node,
    id: 'technical',
    type: 'ply.technical-design',
    inputs: { requirements: [{ kind: 'output' as const, nodeId: requirement.id, port: 'doc' }] },
  };
  const longTitle = '技术方案：'.concat('订单关闭后同步状态与库存预留'.repeat(5));
  const testDesign = {
    ...node,
    id: 'tests',
    type: 'ply.test-design',
    deps: [{ nodeId: requirement.id, gate: 'checked' as const }],
  };
  const plan = {
    ...node,
    deps: [
      { nodeId: design.id, gate: 'checked' as const },
      { nodeId: testDesign.id, gate: 'checked' as const },
    ],
  };
  const detail = makeDetail({
    ...initialWorkflow,
    active: {},
    attempts: [],
    template: { ...template, nodes: [plan, design, testDesign, requirement] },
  });
  detail.nodeTitles.technical = longTitle;
  detail.status = 'not-started';
  wire.get.mockResolvedValue(detail);
  container.className = 'emlight bg-background p-4 text-foreground';
  container.style.width = '900px';
  await render();

  const list = page.getByRole('tablist', { name: '需求步骤' });
  const requirementTab = list.getByRole('tab', { name: '需求分析' });
  await expect.element(requirementTab).toHaveAttribute('aria-selected', 'true');
  expect(
    list
      .getByRole('tab')
      .elements()
      .map(({ textContent }) => textContent)
  ).toEqual([
    '需求分析',
    longTitle,
    '测试方案',
    '开发计划',
    '开发',
    '需求级代码审查',
    '人工测试验收',
    '归档',
  ]);

  const technical = list.getByRole('tab', { name: longTitle });
  const technicalPanel = page.getByRole('tabpanel', { name: longTitle });
  const requirementPanel = page.getByRole('tabpanel', { name: '需求分析' });
  await expect.element(requirementPanel.getByRole('article', { name: '需求分析' })).toBeVisible();
  await expect.element(technicalPanel).not.toBeInTheDocument();
  await expect.element(page.getByText('尚未开始')).toBeVisible();

  container.tabIndex = -1;
  container.focus();
  await act(async () => userEvent.keyboard('{Tab}'));
  const editor = page.getByRole('button', { name: '编辑需求' });
  expect(document.activeElement).toBe(editor.element());
  await act(async () => userEvent.keyboard('{Tab}'));
  expect(document.activeElement).toBe(requirementTab.element());
  expect(requirementTab.element().matches(':focus-visible')).toBe(true);
  await act(async () => userEvent.keyboard('{ArrowRight}'));
  expect(document.activeElement).toBe(technical.element());
  await expect.element(technical).toHaveAttribute('aria-selected', 'true');
  await expect.element(technicalPanel.getByText('前置：需求分析（交付）')).toBeVisible();
  await expect.element(requirementPanel).not.toBeInTheDocument();
  expect(page.getByRole('tabpanel').elements()).toHaveLength(1);
  expect(container.scrollWidth).toBe(container.clientWidth);

  const lightSurface = getComputedStyle(
    technical.element().firstElementChild ?? technical.element()
  ).backgroundColor;
  const captureDir = import.meta.env.VITE_PLY_REQUIREMENT_DETAIL_CAPTURE_DIR;
  if (captureDir) {
    await page.viewport(950, 900);
    await page.screenshot({
      element: container,
      path: `${captureDir}/requirement-detail-light.png`,
    });
  }

  container.classList.replace('emlight', 'emdark');
  container.style.width = '540px';
  expect(
    getComputedStyle(technical.element().firstElementChild ?? technical.element()).backgroundColor
  ).not.toBe(lightSurface);
  expect(container.scrollWidth).toBe(container.clientWidth);
  await act(async () => userEvent.keyboard('{Tab}'));
  expect(document.activeElement).toBe(technicalPanel.element());
  expect(technicalPanel.element().matches(':focus-visible')).toBe(true);

  const archiveTab = list.getByRole('tab', { name: '归档', exact: true });
  await act(async () => archiveTab.click());
  const archivePanel = page.getByRole('tabpanel', { name: '归档', exact: true });
  await expect.element(archivePanel.getByText('待生成', { exact: true })).toBeVisible();
  await expect.element(archivePanel.getByText('前置：人工测试验收')).toBeVisible();
  if (captureDir) {
    await page.viewport(590, 900);
    await page.screenshot({
      element: container,
      path: `${captureDir}/requirement-detail-dark.png`,
    });
  }
});

it('initially selects the next actionable step instead of already verified work', async () => {
  const requirements = { ...node, id: 'requirements', type: 'ply.requirements' };
  const technical = {
    ...node,
    id: 'technical',
    type: 'ply.technical-design',
    deps: [{ nodeId: requirements.id, gate: 'checked' as const }],
  };
  const detail = makeDetail({
    ...initialWorkflow,
    template: { ...template, nodes: [requirements, technical, node] },
    active: { requirements: 'finished-attempt' },
    selected: { requirements: 'verified-delivery' },
    attempts: [
      {
        ...initialWorkflow.attempts[0],
        id: 'finished-attempt',
        nodeId: requirements.id,
        status: 'delivered',
        waiting: undefined,
        deliveryId: 'verified-delivery',
      },
    ],
    deliveries: [
      {
        id: 'verified-delivery',
        attemptId: 'finished-attempt',
        nodeId: requirements.id,
        check: 'pass',
        inputs: {},
        outputs: {},
        report,
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    ],
  });
  detail.availableActions.plan = { ...detail.availableActions.plan, start: false };
  expect(detail.availableActions.requirements.return).toBe(true);
  expect(detail.availableActions.technical.start).toBe(true);
  wire.get.mockResolvedValue(detail);
  await render();

  await expect
    .element(page.getByRole('tab', { name: '技术方案', exact: true }))
    .toHaveAttribute('aria-selected', 'true');
  await expect.element(page.getByRole('tabpanel', { name: '技术方案', exact: true })).toBeVisible();
});

it('does not jump tabs when a selected planned step materializes during a refresh', async () => {
  const detail = makeDetail();
  wire.get.mockResolvedValue(detail);
  await render();
  const review = page.getByRole('tab', { name: '需求级代码审查', exact: true });
  await act(async () => review.click());
  const reviewPanel = page.getByRole('tabpanel', { name: '需求级代码审查', exact: true });
  await expect.element(reviewPanel.getByText('待生成', { exact: true })).toBeVisible();
  const reviewTabElement = review.element();

  const reviewNode: TemplateNode = {
    ...node,
    type: 'ply.candidate-review',
    id: 'generated-review',
    deps: [{ nodeId: node.id, gate: 'accepted' }],
  };
  const updated = makeDetail({
    ...initialWorkflow,
    template: { ...template, nodes: [node, reviewNode] },
  });
  wire.get.mockResolvedValue({ ...updated, revision: detail.revision + 1 });
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());

  await expect.element(review).toHaveAttribute('aria-selected', 'true');
  await expect.element(reviewPanel.getByText('前置：开发计划（签收）')).toBeVisible();
  await expect.element(reviewPanel.getByText('待生成', { exact: true })).not.toBeInTheDocument();
  expect(review.element()).toBe(reviewTabElement);
});

it('offers an export only for the selected and still-current archive', async () => {
  const archive = { ...node, id: 'archive', type: 'ply.archive' };
  const archiveRef: Ref = {
    kind: 'delivery.archive',
    schemaVersion: 1,
    id: 'archive-ref',
    revision: '1',
  };
  const state: WorkflowState = {
    ...initialWorkflow,
    template: { ...template, nodes: [node, archive] },
    active: { archive: 'archived-attempt' },
    selected: { archive: 'archive-delivery' },
    attempts: [
      {
        ...initialWorkflow.attempts[0],
        id: 'archived-attempt',
        nodeId: archive.id,
        status: 'delivered',
        waiting: undefined,
        deliveryId: 'archive-delivery',
      },
    ],
    deliveries: [
      {
        id: 'archive-delivery',
        attemptId: 'archived-attempt',
        nodeId: archive.id,
        check: 'pass',
        inputs: {},
        outputs: { archive: [archiveRef] },
        report,
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    ],
  };
  const archived = { ...makeDetail(state), status: 'archived' } satisfies WorkbenchDetail;
  wire.get.mockResolvedValue(archived);
  await render();
  await expect.element(page.getByText('已归档', { exact: true })).toBeVisible();
  const button = page.getByRole('button', { name: '导出归档报告' });
  await expect.element(button).toBeVisible();

  const reopened = {
    ...archived,
    status: 'in-progress',
    revision: archived.revision + 1,
    state: { ...state, active: {} },
    availableActions: { ...archived.availableActions, archive: { start: true } },
  };
  await act(async () => queryClient.setQueryData(['orchestration-workflow', 'req-1'], reopened));
  await expect.element(page.getByText('进行中', { exact: true })).toBeVisible();
  await expect.element(button).not.toBeInTheDocument();
  await expect.element(page.getByText('待重新核对', { exact: true })).toBeVisible();
});
