import '@tooling/vitest/desktop-styles';
import { deferred } from '@ply/shared/testing';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { TemplateNode } from '../api/plugins/graph';
import type { Json, Ref } from '../api/plugins/protocol';
import { REQUIREMENT_ANALYSIS_FORM_KIND } from '../api/plugins/schemas';
import type { WorkbenchAction, WorkbenchDetail } from '../api/workbench-contract';
import { workflowActionsFor, type WorkflowState } from '../api/workflow-state';
import { requirementsViewRuntime } from '../contributions/browser/requirements-view';
import {
  REQUIREMENT_ANALYSIS_VERSION,
  requirementAnalysisHarness,
  requirementAnalysisSectionTitles,
} from '../plugins/builtin/requirements/manifest';
import { WorkbenchForm } from './workbench-form';

const wire = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  act: vi.fn(),
  history: vi.fn(),
  openTaskWindow: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('../api/client', () => ({
  getOrchestrationClient: async () => ({
    workbenchGet: wire.get,
    workbenchUpdate: wire.update,
    workbenchAct: wire.act,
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
vi.mock('@core/features/workbench/contributions/browser/layout-provider', () => ({
  useWorkspaceLayoutContext: () => ({ isLeftOpen: true }),
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@core/primitives/navigation/browser/navigation-hooks')
  >()),
  useCurrentViewParams: () => ({ params: { requirementId: 'req-1' } }),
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
  const { wrap: Wrap, titlebar: Titlebar, main: Main } = requirementsViewRuntime.runtime.slots;
  if (!Titlebar) throw new Error('Missing requirement titlebar slot');
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <div className="flex h-full min-h-0 min-w-0 flex-col">
          <Wrap requirementId="req-1">
            <Titlebar />
            <Main />
          </Wrap>
        </div>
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

it('keeps requirement details in the titlebar without moving plugin controls out of the body', async () => {
  const detail = {
    ...makeDetail(),
    title: '调整订单关闭后库存预留逻辑'.repeat(15),
    goal: '取消未支付订单\n\n保留订单历史。'.repeat(20),
  };
  wire.get.mockResolvedValue(detail);
  container.className = 'emlight bg-background text-foreground';
  container.style.cssText = 'width: 360px; height: 180px';
  await render();

  const main = page.getByRole('region', { name: '需求', exact: true });
  const operations = page.getByRole('group', { name: '需求操作' });
  const details = operations.getByRole('button', { name: '需求详情' });
  const heading = page.getByRole('heading', { name: detail.title, exact: true });
  await expect.element(heading).toBeVisible();
  await expect.element(details).toBeVisible();
  const titlebar = operations.element().closest('header');
  if (!titlebar) throw new Error('Missing requirement titlebar');
  expect(titlebar.contains(heading.element())).toBe(true);
  expect(titlebar.contains(page.getByText('进行中', { exact: true }).element())).toBe(true);
  expect(titlebar.contains(main.element())).toBe(false);
  expect(titlebar.scrollWidth).toBe(titlebar.clientWidth);
  expect(getComputedStyle(titlebar).borderBottomWidth).toBe('0px');
  expect(details.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    titlebar.getBoundingClientRect().right
  );
  await expect.element(main.getByRole('button', { name: '停止本轮' })).toBeVisible();
  await expect
    .element(operations.getByRole('button', { name: '停止本轮' }))
    .not.toBeInTheDocument();
  expect(wire.subscribe).toHaveBeenCalledOnce();

  const body = main.element().firstElementChild;
  if (!body) throw new Error('Missing requirement body');
  const fixedTop = titlebar.getBoundingClientRect().top;
  body.scrollTop = body.scrollHeight;
  expect(body.scrollTop).toBeGreaterThan(0);
  expect(titlebar.getBoundingClientRect().top).toBe(fixedTop);
});

it('submits a complete development draft without signing it, then signs precisely the delivered version', async () => {
  const markdown = [
    '# 取消订单开发计划',
    '',
    '| 编号 | 任务 |',
    '| --- | --- |',
    '| 1 | 改造订单 API |',
    '',
    '```mermaid',
    'graph TD',
    '  A --> B',
    '```',
    '',
    '![外部图像](https://example.invalid/track.png)',
  ].join('\n');
  const planRef: Ref = { kind: 'development.plan', schemaVersion: 1, id: 'plan', revision: '2' };
  const historyRef: Ref = { ...planRef, revision: '1' };
  const legacyRef: Ref = { ...planRef, revision: '0' };
  wire.get.mockResolvedValue(
    makeDetail({
      ...initialWorkflow,
      artifacts: [
        {
          ref: checkpoint,
          value: {
            documentInstructions: '说明里程碑和任务依赖。',
            suggestion: { markdown: '# AI 草稿' },
          },
        },
      ],
    })
  );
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
            outputs: { plan: [planRef] },
            report,
            check: 'pass',
            createdAt: '2026-11-29T12:00:00.000Z',
          },
        ],
        artifacts: [
          { ref: planRef, value: action.value },
          { ref: historyRef, value: { markdown: '# 已退回的开发计划' } },
          { ref: legacyRef, value: { summary: '没有 Markdown 的旧版本' } },
        ],
      };
      state.deliveries.unshift(
        {
          ...state.deliveries[0],
          id: 'legacy-delivery',
          attemptId: 'legacy-attempt',
          outputs: { plan: [legacyRef] },
        },
        {
          ...state.deliveries[0],
          id: 'history-delivery',
          attemptId: 'history-attempt',
          outputs: { plan: [historyRef] },
        }
      );
      const response = { ...makeDetail(state), revision: 2 };
      wire.get.mockResolvedValue(response);
      return response;
    }
    return makeDetail();
  });
  await render();
  const form = page.getByRole('form', { name: '编辑开发计划' });
  await expect.element(form).toBeVisible();
  await expect.element(form.getByText('说明里程碑和任务依赖。')).toBeVisible();
  await expect.element(form.getByRole('heading', { name: 'AI 草稿' })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '批准此版计划' })).not.toBeInTheDocument();
  const source = form.getByLabelText('Markdown 正文');
  const preview = form.getByRole('region', { name: 'Markdown 预览' });
  await act(async () => source.fill('```mermaid\ninvalid diagram\n```'));
  await expect.element(preview.getByRole('alert')).toHaveTextContent('invalid diagram');
  await act(async () => source.fill(markdown));
  const heading = preview.getByRole('heading', { name: '取消订单开发计划' });
  const table = preview.getByRole('table');
  await expect.element(heading).toBeVisible();
  await expect.element(table).toBeVisible();
  await expect.element(preview.getByRole('img', { name: '外部图像' })).not.toBeInTheDocument();
  const diagram = preview.getByRole('button', { name: 'Expand Mermaid diagram preview' });
  await expect.element(diagram).toBeVisible();
  const image = diagram.element().querySelector('img');
  await vi.waitFor(() => expect(image?.naturalWidth).toBeGreaterThan(0));
  expect(image?.src).toMatch(/^data:image\/svg\+xml/);
  expect(diagram.element().querySelector('svg')).toBeNull();
  const transparent = 'rgba(0, 0, 0, 0)';
  expect(getComputedStyle(heading.element()).borderBottomColor).toBe(transparent);
  expect(getComputedStyle(table.element().querySelector('thead')!).borderBottomColor).toBe(
    transparent
  );
  expect(getComputedStyle(table.element().querySelector('td')!).borderTopColor).toBe(transparent);
  expect(getComputedStyle(diagram.element().parentElement!).borderTopColor).toBe(transparent);
  const captureDir = import.meta.env.VITE_PLY_WORKFLOW_MARKDOWN_CAPTURE_DIR;
  if (captureDir) {
    container.classList.add('emlight');
    await page.viewport(960, 960);
    await page.screenshot({
      element: preview.element(),
      path: `${captureDir}/ply-workflow-markdown-preview.png`,
    });
  }
  await act(async () => diagram.click());
  const viewer = page.getByRole('dialog', { name: 'Mermaid diagram' });
  await expect.element(viewer).toBeVisible();
  expect(viewer.element().querySelector('img')?.src).toBe(image?.src);
  await act(async () => viewer.getByRole('button', { name: 'Close' }).click());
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
          markdown,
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
  const delivery = page.getByRole('article', { name: '当前交付' });
  await expect.element(delivery.getByRole('heading', { name: '取消订单开发计划' })).toBeVisible();
  await expect.element(delivery.getByText('流程使用的结构化信息')).toBeVisible();
  await expect.element(delivery.getByText('实现取消接口')).toBeVisible();
  const download = delivery.getByRole('button', { name: '下载 .md' });
  let saved: { filename: string; url: string } | undefined;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    saved = { filename: this.download, url: this.href };
  });
  try {
    await act(async () => download.click());
    expect(saved?.filename).toBe('开发计划.md');
    const response = await fetch(saved?.url ?? '');
    expect(response.headers.get('Content-Type')).toBe('text/markdown;charset=utf-8');
    expect(await response.text()).toBe(markdown);
  } finally {
    click.mockRestore();
  }
  await expect.element(page.getByRole('heading', { name: '已退回的开发计划' })).toBeVisible();
  await expect.element(page.getByText('没有 Markdown 的旧版本')).toBeVisible();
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

it.each(['1.0.0', REQUIREMENT_ANALYSIS_VERSION])(
  'opens the exact upstream Markdown revision using the existing stage tab for requirements version %s',
  async (version) => {
    const requirements = { ...node, id: 'requirements', type: 'ply.requirements', version };
    const technical = { ...node, id: 'technical', type: 'ply.technical-design' };
    const workflow = { ...template, nodes: [requirements, technical] };
    const original: Ref = { kind: 'requirement.doc', schemaVersion: 1, id: 'spec', revision: '1' };
    const latest = { ...original, revision: '2' };
    const evidence = {
      attemptId: 'attempt',
      report,
      check: 'pass' as const,
      createdAt: '2026-11-29T12:00:00.000Z',
    };
    wire.get.mockResolvedValue(
      makeDetail({
        ...initialWorkflow,
        template: workflow,
        baseTemplate: workflow,
        attempts: [],
        active: {},
        selected: { requirements: 'requirements-2', technical: 'technical-1' },
        artifacts: [
          { ref: original, value: { markdown: '# 技术设计所采用的需求' } },
          { ref: latest, value: { markdown: '# 当前发布的新需求' } },
        ],
        deliveries: [
          {
            ...evidence,
            id: 'requirements-1',
            nodeId: requirements.id,
            inputs: {},
            outputs: { doc: [original] },
          },
          {
            ...evidence,
            id: 'requirements-2',
            nodeId: requirements.id,
            inputs: {},
            outputs: { doc: [latest] },
          },
          {
            ...evidence,
            id: 'technical-1',
            nodeId: technical.id,
            inputs: { requirement: [original] },
            outputs: {},
          },
        ],
      })
    );
    await render();
    if (version === REQUIREMENT_ANALYSIS_VERSION) {
      await act(async () => page.getByRole('tab', { name: /需求分析/ }).click());
      await expect.element(page.getByRole('heading', { name: '当前发布的新需求' })).toBeVisible();
      await expect
        .element(page.getByRole('heading', { name: '技术设计所采用的需求' }))
        .not.toBeInTheDocument();
    }
    await act(async () => page.getByRole('tab', { name: /技术方案/ }).click());
    await expect
      .element(page.getByRole('heading', { name: '技术设计所采用的需求' }))
      .not.toBeInTheDocument();
    await act(async () => page.getByRole('link', { name: '需求文档 · spec @ 1' }).click());
    const originalSection = page.getByRole('region', { name: '需求文档 · spec @ 1' });
    await expect.element(originalSection).toHaveFocus();
    await expect
      .element(originalSection.getByRole('heading', { name: '技术设计所采用的需求' }))
      .toBeVisible();
  }
);

const otherDocumentDrafts: { kind: string; submit: string; fields: Json }[] = [
  {
    kind: 'requirement.doc',
    submit: '提交需求文档',
    fields: {
      title: '取消订单',
      goals: ['支持未付款订单取消'],
      successCriteria: ['取消成功后更新状态'],
      outOfScope: [],
      questions: [],
    },
  },
  {
    kind: 'technical.doc',
    submit: '提交技术方案',
    fields: {
      summary: 'API 校验状态并取消订单',
      modules: [{ repositoryId: 'api', path: 'orders', description: '订单 API' }],
      interfaces: [],
      questions: [],
    },
  },
  {
    kind: 'test.plan',
    submit: '提交测试方案',
    fields: {
      scenarios: [
        {
          id: 'cancel-order',
          title: '取消未付款订单',
          scope: 'repository',
          method: 'manual',
          repositoryIds: ['api'],
          steps: ['创建订单', '取消订单'],
          expected: '状态为已取消',
          taskIds: [],
        },
      ],
    },
  },
];

it.each(otherDocumentDrafts)(
  '$submit preserves structured fields when editing or clearing Markdown',
  async ({ kind, submit, fields }) => {
    const onSubmit = vi.fn(async (_value: Json) => true);
    const initialMarkdown = '# 草稿标题\n\n---\n\n草稿正文';
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new Error('Expected document fields to be an object');
    }
    await act(async () =>
      root.render(
        <WorkbenchForm
          schema={{ kind, schemaVersion: 1 }}
          busy={false}
          title="取消订单"
          projects={[{ id: 'api', name: '订单 API' }]}
          scenarios={[]}
          draft={{ ...fields, markdown: initialMarkdown }}
          documentInstructions="检查编号和验收条件。"
          onSubmit={onSubmit}
        />
      )
    );
    await expect.element(page.getByRole('heading', { name: '草稿标题' })).toBeVisible();
    const separator = page.getByRole('separator');
    await expect.element(separator).toBeVisible();
    expect(getComputedStyle(separator.element()).borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
    const source = page.getByLabelText('Markdown 正文');
    const submitButton = page.getByRole('button', { name: submit });
    await act(async () => source.fill('# 审阅后的正文'));
    await act(async () => submitButton.click());
    expect(onSubmit).toHaveBeenLastCalledWith({ ...fields, markdown: '# 审阅后的正文' });
    await act(async () => source.fill('  '));
    await act(async () => submitButton.click());
    expect(onSubmit).toHaveBeenLastCalledWith(fields);
  }
);

it('opens the original task IDE without exposing workflow rollback controls', async () => {
  const detail = makeDetail();
  detail.nativeTaskByNode.plan = {
    projectId: 'api-project',
    taskId: 'task-1',
    workspaceId: 'tree-1',
    conversationId: 'chat-1',
  };
  wire.get.mockResolvedValue(detail);
  wire.openTaskWindow.mockResolvedValue({ success: true });
  await render();
  await act(async () => page.getByRole('button', { name: '打开任务 IDE' }).click());
  await vi.waitFor(() =>
    expect(wire.openTaskWindow).toHaveBeenCalledExactlyOnceWith({
      projectId: 'api-project',
      taskId: 'task-1',
      conversationId: 'chat-1',
    })
  );
  for (const name of ['回退预览', '回到开工前', '预览影响', '取消回退', '确认回退']) {
    await expect.element(page.getByRole('button', { name })).not.toBeInTheDocument();
  }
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

it('edits the title and multiline delivery goal in place and saves on blur', async () => {
  let detail = makeDetail({ ...initialWorkflow, active: {}, attempts: [] });
  detail.status = 'not-started';
  wire.get.mockImplementation(async () => detail);
  const titleSave = deferred();
  const commit = (values: Pick<WorkbenchDetail, 'title' | 'goal'>) => {
    detail = {
      ...detail,
      title: values.title,
      goal: values.goal,
      revision: detail.revision + 1,
    };
    return detail;
  };
  wire.update
    .mockImplementationOnce(async (values: Pick<WorkbenchDetail, 'title' | 'goal'>) => {
      await titleSave.promise;
      return commit(values);
    })
    .mockImplementation(async (values: Pick<WorkbenchDetail, 'title' | 'goal'>) => commit(values));
  await render();

  await expect
    .element(page.getByRole('button', { name: '编辑需求', exact: true }))
    .not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: detail.title }).click());
  const title = page.getByRole('textbox', { name: '需求标题' });
  await expect.element(title).toHaveFocus();
  await act(async () => title.fill('  支持取消订单  '));
  expect(wire.update).not.toHaveBeenCalled();

  const goal = '允许取消未支付订单\n释放库存预留';
  const popup = page.getByRole('dialog', { name: '需求详情' });
  await act(async () => page.getByRole('button', { name: '需求详情' }).hover());
  await expect.element(popup).toBeVisible();
  await act(async () => popup.getByRole('button', { name: detail.goal }).click());
  const goalEditor = page.getByRole('textbox', { name: '交付目标' });
  await expect.element(goalEditor).toHaveFocus();
  await act(async () => goalEditor.fill(goal));
  await act(async () => popup.getByText('流水线模式', { exact: true }).click());
  expect(wire.update).toHaveBeenCalledExactlyOnceWith({
    id: 'req-1',
    revision: 1,
    title: '支持取消订单',
    goal: '用户取消未支付订单',
  });
  await act(async () => titleSave.resolve());
  await vi.waitFor(() => expect(wire.update).toHaveBeenCalledTimes(2));
  expect(wire.update).toHaveBeenLastCalledWith({
    id: 'req-1',
    revision: 2,
    title: '支持取消订单',
    goal,
  });
  await expect.element(popup.getByRole('button', { name: /释放库存预留/ })).toBeVisible();
  await act(async () => userEvent.keyboard('{Escape}'));

  const savedTitle = page.getByRole('button', { name: '支持取消订单' });
  await act(async () => savedTitle.click());
  await act(async () => title.fill('不应保存的标题'));
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.element(savedTitle).toBeVisible();
  expect(wire.update).toHaveBeenCalledTimes(2);
});

it('keeps an unsaved inline draft available for retry after a save fails', async () => {
  let detail = makeDetail();
  wire.get.mockImplementation(async () => detail);
  wire.update
    .mockRejectedValueOnce(new Error('保存暂时失败，请重试。'))
    .mockImplementationOnce(async ({ title }: { title: string }) => {
      detail = { ...detail, title, revision: 2 };
      return detail;
    });
  await render();

  const newTitle = '只允许取消未支付订单';
  await act(async () => page.getByRole('button', { name: detail.title }).click());
  const editor = page.getByRole('textbox', { name: '需求标题' });
  await act(async () => editor.fill(newTitle));
  await act(async () => page.getByText('进行中', { exact: true }).click());
  await expect.element(page.getByText('保存暂时失败，请重试。', { exact: true })).toBeVisible();
  const draft = page.getByRole('button', { name: newTitle });
  await expect.element(draft).toBeVisible();
  await act(async () => draft.click());
  await expect.element(editor).toHaveValue(newTitle);
  await act(async () => userEvent.keyboard('{Enter}'));
  await expect.element(draft).toBeVisible();
  await expect
    .element(page.getByText('保存暂时失败，请重试。', { exact: true }))
    .not.toBeInTheDocument();
  expect(wire.update).toHaveBeenCalledTimes(2);
});

it('preserves a failed goal draft when clicking outside the titlebar details', async () => {
  const detail = makeDetail({ ...initialWorkflow, active: {}, attempts: [] });
  wire.get.mockResolvedValue(detail);
  wire.update.mockRejectedValue(new Error('暂时无法保存交付目标'));
  await render();

  const trigger = page.getByRole('button', { name: '需求详情' });
  const popup = page.getByRole('dialog', { name: '需求详情' });
  await act(async () => trigger.hover());
  await expect.element(popup).toBeVisible();
  await act(async () => popup.getByRole('button', { name: detail.goal }).click());
  const editor = popup.getByRole('textbox', { name: '交付目标' });
  const draft = '允许取消订单\n保留取消记录';
  await act(async () => editor.fill(draft));
  await act(async () => page.getByText('进行中', { exact: true }).hover());
  await expect.element(editor).toHaveFocus();
  await act(async () => page.getByText('进行中', { exact: true }).click());
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(page.getByText('暂时无法保存交付目标')).toBeVisible();
  expect(wire.update).toHaveBeenCalledExactlyOnceWith({
    id: detail.id,
    title: detail.title,
    goal: draft,
    revision: detail.revision,
  });

  await act(async () => trigger.hover());
  await expect.element(popup).toBeVisible();
  await act(async () => popup.getByRole('button', { name: /保留取消记录/ }).click());
  await expect.element(editor).toHaveValue(draft);
});

it('moves pipeline and project metadata into the hover card without unlocking a started goal', async () => {
  const detail = makeDetail();
  detail.nextAction = '查看工作流';
  const baseline = 'a0123456789bcdef0123456789bcdef0123456789';
  detail.projects[0] = {
    ...detail.projects[0],
    baselineCommit: baseline,
    integrationBranch: 'req/api-cancel-order',
    targetBranch: 'release/main',
    modules: ['services/orders'],
  };
  wire.get.mockResolvedValue(detail);
  container.className = 'emlight bg-background p-4 text-foreground';
  container.style.width = '540px';
  await page.viewport(580, 820);
  await render();

  const trigger = page.getByRole('button', { name: '需求详情' });
  const popup = page.getByRole('dialog', { name: '需求详情' });
  const title = page.getByRole('button', { name: detail.title, exact: true });
  await expect.element(title).toBeVisible();
  const titleText = title.element().firstElementChild;
  if (!titleText) throw new Error('Missing requirement title text');
  expect(titleText.scrollWidth).toBe(titleText.clientWidth);
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: detail.goal })).not.toBeInTheDocument();
  await expect.element(page.getByText(detail.goal, { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByText(/已经开工。修订交付目标/)).not.toBeInTheDocument();
  await expect.element(page.getByText('下一步：查看工作流')).not.toBeInTheDocument();
  await act(async () => trigger.hover());
  await expect.element(popup).toBeVisible();
  await expect.element(popup.getByText(detail.goal, { exact: true })).toBeVisible();
  for (const value of [
    '流水线模式',
    '完整工作流',
    '订单 API',
    'Web 应用',
    '基线',
    baseline,
    '开发分支',
    'req/api-cancel-order',
    'release/main',
    'services/orders',
    '独立分支交付',
  ]) {
    await expect.element(popup.getByText(value, { exact: true }).first()).toBeVisible();
  }
  expect(container.scrollWidth).toBe(container.clientWidth);
  const captureDir = import.meta.env.VITE_PLY_REQUIREMENT_DETAIL_CAPTURE_DIR;
  if (captureDir) {
    await Promise.all(
      popup
        .element()
        .getAnimations()
        .map((animation) => animation.finished)
    );
    await page.screenshot({ path: `${captureDir}/requirement-details-hover.png` });
  }
  await act(async () => popup.getByText(baseline, { exact: true }).hover());
  await expect.element(popup).toBeVisible();
  await act(async () => page.getByRole('button', { name: detail.title }).hover());
  await expect.element(popup).not.toBeInTheDocument();
  await act(async () => {
    container.tabIndex = -1;
    container.focus();
    await userEvent.keyboard('{Tab}{Tab}');
  });
  await expect.element(trigger).toHaveFocus();
  await expect.element(popup).toBeVisible();
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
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
  await expect.element(page.getByRole('button', { name: detail.title })).toHaveFocus();
  await act(async () => userEvent.keyboard('{Tab}'));
  const details = page.getByRole('button', { name: '需求详情' });
  await expect.element(details).toHaveFocus();
  const popup = page.getByRole('dialog', { name: '需求详情' });
  await expect.element(popup).toBeVisible();
  await act(async () => userEvent.keyboard('{Tab}'));
  await expect.element(popup.getByRole('button', { name: detail.goal })).toHaveFocus();
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(details).toHaveFocus();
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

const analysisNode: TemplateNode = {
  ...node,
  id: 'requirements',
  type: 'ply.requirements',
  version: REQUIREMENT_ANALYSIS_VERSION,
};
const analysisScope = { ...template, nodes: [analysisNode] };
const analysisWorkflow: WorkflowState = {
  ...initialWorkflow,
  template: analysisScope,
  baseTemplate: analysisScope,
  active: {},
  attempts: [],
};
const analysisRef: Ref = {
  kind: 'requirement.doc',
  schemaVersion: 1,
  id: 'requirement',
  revision: 'r1',
};
const firstAnalysis = {
  title: '取消订单',
  goals: ['取消未支付的订单'],
  successCriteria: ['同一订单只能取消一次'],
  questions: [],
  outOfScope: [],
  markdown: '# 需求草稿一\n\n原始背景',
};
const analysisAttempt = {
  ...initialWorkflow.attempts[0],
  nodeId: analysisNode.id,
};
const analysisDelivery = {
  id: 'requirements-delivery-1',
  attemptId: analysisAttempt.id,
  nodeId: analysisNode.id,
  inputs: {},
  outputs: { document: [analysisRef] },
  report,
  check: 'pass' as const,
  createdAt: '2026-11-29T12:00:00.000Z',
};

function analysisWaiting({
  state = analysisWorkflow,
  requestId,
  checkpointValue,
  attemptId = analysisAttempt.id,
  job = false,
}: {
  state?: WorkflowState;
  requestId: string;
  checkpointValue: Json;
  attemptId?: string;
  job?: boolean;
}): WorkflowState {
  const request = job
    ? { kind: 'job' as const, id: requestId, service: 'authoring.draft', key: 'draft' }
    : {
        kind: 'form' as const,
        id: requestId,
        schema: { kind: REQUIREMENT_ANALYSIS_FORM_KIND, schemaVersion: 1 },
      };
  return {
    ...state,
    active: { [analysisNode.id]: attemptId },
    attempts: [
      ...state.attempts.filter((attempt) => attempt.id !== attemptId),
      {
        ...analysisAttempt,
        id: attemptId,
        waiting: { reason: job ? '正在生成需求草稿' : '请核对需求分析', checkpoint, request },
      },
    ],
    artifacts: [
      ...state.artifacts.filter(({ ref }) => ref.kind !== checkpoint.kind),
      { ref: checkpoint, value: checkpointValue },
    ],
  };
}

function analysisDelivered(attemptId: string): WorkflowState {
  return {
    ...analysisWorkflow,
    active: { [analysisNode.id]: attemptId },
    selected: { [analysisNode.id]: analysisDelivery.id },
    attempts: [
      {
        ...analysisAttempt,
        id: attemptId,
        status: 'delivered',
        waiting: undefined,
        deliveryId: analysisDelivery.id,
      },
    ],
    deliveries: [{ ...analysisDelivery, attemptId }],
    artifacts: [{ ref: analysisRef, value: firstAnalysis }],
  };
}

function analysisDetail(state: WorkflowState, revision: number) {
  return {
    ...makeDetail(state),
    revision,
    nodeTitles: { [analysisNode.id]: '需求分析' },
    availableActions: workflowActionsFor(state, (entry) => entry.id === analysisNode.id),
  };
}

it('renders all sections of the requirements draft when the background analysis finishes', async () => {
  const bodies = [
    '用户需要取消尚未付款的订单。',
    '只覆盖未支付订单，不涉及退款。',
    '未支付订单：尚未完成付款的订单。',
    '订单所有人可发起取消。',
    '新增未支付订单的取消入口。',
    '订单所有人发起取消，系统更新订单状态。',
    'FR-01：取消成功后显示已取消。',
    '同一订单只能取消一次。',
    '订单记录保存取消时间。',
    '重复请求不得改变首次取消结果。',
    '保留已支付订单的现有流程。',
    '取消时间的保留期限待确认。',
    '已读取用户提交的取消订单说明。',
  ];
  const headings = requirementAnalysisSectionTitles.map((title, index) => `${index + 1}. ${title}`);
  const markdown = [
    '# 取消订单需求文档',
    ...headings.map((heading, index) => `## ${heading}\n\n${bodies[index]}`),
  ].join('\n\n');
  const initialCheckpoint = {
    documentInstructions: requirementAnalysisHarness,
    round: 0,
    canRevise: true,
  };
  const running = analysisWaiting({
    requestId: 'draft-job',
    checkpointValue: initialCheckpoint,
    job: true,
  });
  const questions = ['取消时间要保留多久？'];
  const ready = analysisWaiting({
    requestId: 'draft-review',
    checkpointValue: {
      ...initialCheckpoint,
      suggestion: { ...firstAnalysis, markdown, questions },
      clarificationQuestions: questions,
    },
  });
  wire.get.mockResolvedValue(analysisDetail(analysisWorkflow, 1));
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(running, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();

  await act(async () => page.getByRole('button', { name: '生成需求文档' }).click());
  await expect.element(page.getByText('正在生成需求草稿')).toBeVisible();
  const draft = page.getByRole('region', { name: '需求文档草稿' });
  await expect.element(draft).not.toBeInTheDocument();

  wire.get.mockResolvedValue(analysisDetail(ready, 3));
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());

  await expect.element(draft.getByRole('heading', { name: '取消订单需求文档' })).toBeVisible();
  expect(draft.element().querySelectorAll('h2')).toHaveLength(13);
  expect(
    Array.from(draft.element().querySelectorAll('h2'), (heading) => heading.textContent)
  ).toEqual(headings);
  for (const body of bodies)
    await expect.element(draft.getByText(body, { exact: true })).toBeVisible();
  await expect.element(page.getByRole('form', { name: '需求澄清' })).toBeVisible();
  await expect.element(page.getByLabelText('Markdown 正文')).toHaveValue(markdown);
  await expect.element(page.getByRole('button', { name: '停止本轮' })).not.toBeInTheDocument();
  await expect.element(page.getByText(/暂未生成需求草稿/)).not.toBeInTheDocument();
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    { kind: 'start', nodeId: analysisNode.id },
  ]);
});

it('retries an older failed draft without requesting more input', async () => {
  const failed = analysisWaiting({
    requestId: 'old-review',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      round: 0,
      canRevise: true,
      draftError: '隔离需求分析不能使用当前 Codex 登录。',
    },
  });
  const running = analysisWaiting({
    requestId: 'draft-job',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      round: 1,
      canRevise: true,
    },
    job: true,
  });
  wire.get.mockResolvedValue(analysisDetail(failed, 1));
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(running, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();
  await expect.element(page.getByRole('alert')).toHaveTextContent('不能使用当前 Codex 登录');
  const button = page.getByRole('button', { name: '重新生成草稿' });
  await expect.element(button).toBeEnabled();
  await expect.element(page.getByLabelText('补充说明')).not.toBeInTheDocument();
  await act(async () => button.click());

  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    expect.objectContaining({
      kind: 'resume',
      nodeId: analysisNode.id,
      requestId: 'old-review',
      value: { kind: 'retry' },
    }),
  ]);
  await expect.element(page.getByText('正在生成需求草稿')).toBeVisible();
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
});

it('shows the first requirements draft and resumes only after all clarification answers', async () => {
  const questions = ['谁可以取消订单？', '已支付订单能否取消？'];
  const waiting = analysisWaiting({
    requestId: 'clarification',
    checkpointValue: {
      documentInstructions: '逐条核对来源和验收标准。',
      round: 1,
      canRevise: true,
      suggestion: { ...firstAnalysis, questions },
      clarificationQuestions: questions,
    },
  });
  const reviewed = analysisWaiting({
    requestId: 'reviewed',
    checkpointValue: {
      documentInstructions: '逐条核对来源和验收标准。',
      round: 2,
      canRevise: true,
      suggestion: { ...firstAnalysis, markdown: '# 已澄清需求' },
    },
  });
  wire.get.mockResolvedValue(analysisDetail(analysisWorkflow, 1));
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    const detail =
      action.kind === 'start' ? analysisDetail(waiting, 2) : analysisDetail(reviewed, 3);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();

  await act(async () => page.getByRole('button', { name: '生成需求文档' }).click());
  await expect.element(page.getByRole('heading', { name: '需求草稿一' })).toBeVisible();
  const form = page.getByRole('form', { name: '需求澄清' });
  const continueAction = form.getByRole('button', { name: '提交回答并继续' });
  await expect.element(continueAction).toBeDisabled();
  await expect.element(page.getByRole('button', { name: '验收通过' })).not.toBeInTheDocument();
  await act(async () => form.getByLabelText(/谁可以取消订单/).fill('下单用户'));
  await expect.element(continueAction).toBeDisabled();
  await act(async () => form.getByLabelText(/已支付订单能否取消/).fill('不可取消'));
  await act(async () => continueAction.click());

  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    { kind: 'start', nodeId: analysisNode.id },
    {
      kind: 'resume',
      nodeId: analysisNode.id,
      attemptId: analysisAttempt.id,
      requestId: 'clarification',
      eventId: expect.any(String),
      value: { kind: 'clarify', answers: ['下单用户', '不可取消'] },
    },
  ]);
  await expect.element(page.getByRole('heading', { name: '已澄清需求' })).toBeVisible();
  await expect.element(page.getByLabelText('Markdown 正文')).toHaveValue('# 已澄清需求');
});

it('keeps the source-material draft visible and editable after a clarification job fails', async () => {
  const question = '如何验收取消成功？';
  const instruction = '保留需求资料的验收信息。';
  const suggestion = { ...firstAnalysis, successCriteria: [], questions: [question] };
  const failed = analysisWaiting({
    requestId: 'source-review',
    checkpointValue: {
      documentInstructions: instruction,
      round: 1,
      canRevise: true,
      sourceMaterialDraft: true,
      suggestion,
      answers: [{ question, answer: '订单显示已取消' }],
      draftError: '需求分析 Agent 未能连接。',
    },
  });
  wire.get.mockResolvedValue(analysisDetail(failed, 1));
  wire.act.mockResolvedValue(analysisDetail(analysisDelivered(analysisAttempt.id), 2));
  await render();

  const draft = page.getByRole('region', { name: '需求文档草稿' });
  const editor = page.getByRole('form', { name: '编辑需求草稿' });
  await expect.element(draft.getByText('根据已提供资料整理 · 尚未验收')).toBeVisible();
  await expect.element(draft.getByRole('heading', { name: '需求草稿一' })).toBeVisible();
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByRole('alert')).toHaveTextContent('Agent 未能连接');
  await expect.element(page.getByRole('form', { name: '需求澄清' })).not.toBeInTheDocument();
  await expect.element(editor.getByText(instruction)).not.toBeInTheDocument();

  const approve = editor.getByRole('button', { name: '开始验收' });
  await expect.element(approve).toBeDisabled();
  const revised = '# 更新后的取消订单需求\n\n取消后，订单显示已取消。';
  await act(async () => editor.getByLabelText('Markdown 正文').fill(revised));
  await expect.element(draft.getByRole('heading', { name: '更新后的取消订单需求' })).toBeVisible();
  await act(async () => editor.getByLabelText('验收标准（每行一项）').fill('订单显示已取消'));
  await act(async () => approve.click());
  expect(wire.act.mock.calls[0]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'source-review',
    value: { kind: 'submit', markdown: revised, successCriteria: ['订单显示已取消'] },
  });
});

it('blocks approval of an outdated AI draft and allows retry without repeating clarifications', async () => {
  const question = '谁可以取消订单？';
  const checkpointValue = {
    documentInstructions: requirementAnalysisHarness,
    round: 1,
    canRevise: true,
    suggestion: { ...firstAnalysis, questions: [question] },
    answers: [{ question, answer: '下单用户' }],
  };
  const failed = analysisWaiting({
    requestId: 'outdated-review',
    checkpointValue: { ...checkpointValue, draftError: '需求分析 Agent 未能连接。' },
  });
  const running = analysisWaiting({
    requestId: 'draft-job',
    checkpointValue: { ...checkpointValue, round: 2 },
    job: true,
  });
  wire.get.mockResolvedValue(analysisDetail(failed, 1));
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(running, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();

  await expect.element(page.getByRole('heading', { name: '需求草稿一' })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '验收通过' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('form', { name: '需求澄清' })).not.toBeInTheDocument();
  const retry = page.getByRole('button', { name: '重新生成草稿' });
  await expect.element(retry).toBeEnabled();
  await act(async () => retry.click());

  expect(wire.act.mock.calls[0]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'outdated-review',
    value: { kind: 'retry' },
  });
  await expect.element(page.getByText('正在生成需求草稿')).toBeVisible();
});

it('reports permission failures with the workflow error and offers only a retry', async () => {
  const denied: WorkflowState = {
    ...analysisWorkflow,
    active: { [analysisNode.id]: analysisAttempt.id },
    attempts: [
      {
        ...analysisAttempt,
        status: 'failed',
        failure: {
          code: 'SCOPE_DENIED',
          message: '当前权限不足，无法读取需求资料。',
          evidence: [],
        },
      },
    ],
  };
  const running = analysisWaiting({
    requestId: 'draft-job',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      round: 0,
      canRevise: true,
    },
    job: true,
  });
  wire.get.mockResolvedValue(analysisDetail(denied, 1));
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    const detail =
      action.kind === 'revise' ? analysisDetail(analysisWorkflow, 2) : analysisDetail(running, 3);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();

  await expect.element(page.getByText('执行失败', { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('当前权限不足，无法读取需求资料。（SCOPE_DENIED）');
  await expect.element(page.getByLabelText('Markdown 正文')).not.toBeInTheDocument();
  await expect.element(page.getByRole('form', { name: '需求澄清' })).not.toBeInTheDocument();
  for (const name of ['开始验收', '停止本轮', '回退预览', '发起新一轮变更']) {
    await expect.element(page.getByRole('button', { name })).not.toBeInTheDocument();
  }
  await act(async () => page.getByRole('button', { name: '重试', exact: true }).click());
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    { kind: 'revise', nodeId: analysisNode.id, reason: '重试首次需求分析' },
    { kind: 'start', nodeId: analysisNode.id },
  ]);
  await expect.element(page.getByText('正在生成需求草稿')).toBeVisible();
});

it('keeps the already accepted document readable when a prior workflow revision fails', async () => {
  const accepted = analysisDelivered(analysisAttempt.id);
  accepted.decisions = [
    {
      kind: 'accepted',
      deliveryId: analysisDelivery.id,
      nodeId: analysisNode.id,
      ownerId: 'owner',
      createdAt: '2026-11-29T12:00:00.000Z',
      note: '',
    },
  ];
  accepted.active[analysisNode.id] = 'second-analysis';
  accepted.attempts.push({
    ...analysisAttempt,
    id: 'second-analysis',
    status: 'failed',
    failure: { code: 'SCOPE_DENIED', message: '只读工具未获授权。', evidence: [] },
  });
  wire.get.mockResolvedValue({ ...analysisDetail(accepted, 1), strategy: 'mainline' });
  await render();
  await expect.element(page.getByRole('alert')).toHaveTextContent('只读工具未获授权。');
  await expect.element(page.getByRole('heading', { name: '需求草稿一' })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '下载 .md' })).toBeVisible();
  await expect
    .element(page.getByRole('region', { name: '工作树与主干回退记录' }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '验收通过' })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole('button', { name: '发起新一轮变更' }))
    .not.toBeInTheDocument();
});

it('submits the edited preview for acceptance without accepting it, then accepts only the selected version', async () => {
  const reviewed = analysisWaiting({
    requestId: 'review',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      round: 1,
      canRevise: true,
      suggestion: firstAnalysis,
    },
  });
  const edited = '# 修改后的取消订单需求';
  const delivered = analysisDelivered(analysisAttempt.id);
  delivered.artifacts[0] = { ref: analysisRef, value: { ...firstAnalysis, markdown: edited } };
  const accepted: WorkflowState = {
    ...delivered,
    decisions: [
      {
        kind: 'accepted',
        ownerId: 'owner',
        deliveryId: analysisDelivery.id,
        nodeId: analysisNode.id,
        note: '',
        createdAt: analysisDelivery.createdAt,
      },
    ],
  };
  wire.get.mockResolvedValue(analysisDetail(reviewed, 1));
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    const detail =
      action.kind === 'resume' ? analysisDetail(delivered, 2) : analysisDetail(accepted, 3);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();

  const editor = page.getByLabelText('Markdown 正文');
  await expect.element(editor).toHaveValue(firstAnalysis.markdown);
  await act(async () => editor.fill(edited));
  await expect.element(page.getByRole('heading', { name: '修改后的取消订单需求' })).toBeVisible();
  await act(async () => page.getByRole('button', { name: '开始验收' }).click());
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    expect.objectContaining({
      kind: 'resume',
      attemptId: analysisAttempt.id,
      requestId: 'review',
      value: { kind: 'submit', markdown: edited, successCriteria: firstAnalysis.successCriteria },
    }),
  ]);
  await expect.element(page.getByText('待验收', { exact: true })).toBeVisible();
  for (const name of ['退回此版', '回退预览', '发起新一轮变更', '停止本轮']) {
    await expect.element(page.getByRole('button', { name })).not.toBeInTheDocument();
  }
  await expect.element(page.getByLabelText(/签收备注|变更说明/)).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '验收通过' }).click());
  expect(wire.act.mock.calls[1]?.[0].action).toEqual({
    kind: 'decide',
    decision: 'accept',
    items: [{ nodeId: analysisNode.id, deliveryId: analysisDelivery.id }],
    note: '',
  });
  await expect.element(page.getByText('已验收', { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole('button', { name: '发起新一轮变更' }))
    .not.toBeInTheDocument();
});

it('keeps a delivered draft available for acceptance retry after a transport failure', async () => {
  const initial = analysisDetail(
    analysisWaiting({
      requestId: 'review',
      checkpointValue: {
        canRevise: false,
        round: 1,
        documentInstructions: '逐条核对验收标准。',
        suggestion: firstAnalysis,
        draftError: '只读 Agent 当前不可用。',
      },
    }),
    1
  );
  wire.get.mockResolvedValueOnce(initial);
  wire.get.mockRejectedValue(new Error('暂时不能刷新'));
  let acceptanceAttempts = 0;
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    const delivered = analysisDelivered(analysisAttempt.id);
    if (action.kind === 'resume') return analysisDetail(delivered, 2);
    if (++acceptanceAttempts === 1) throw new Error('签收暂时不可用');
    return analysisDetail(
      {
        ...delivered,
        decisions: [
          {
            kind: 'accepted',
            ownerId: 'owner',
            deliveryId: analysisDelivery.id,
            nodeId: analysisNode.id,
            note: '',
            createdAt: analysisDelivery.createdAt,
          },
        ],
      },
      3
    );
  });
  await render();
  const manual = page.getByRole('form', { name: '编辑需求草稿' });
  await expect.element(manual.getByLabelText('Markdown 正文')).toHaveValue(firstAnalysis.markdown);
  await act(async () => manual.getByLabelText('Markdown 正文').fill('# 手工改稿'));
  await act(async () => manual.getByRole('button', { name: '开始验收' }).click());
  await expect.element(page.getByText('待验收', { exact: true })).toBeVisible();
  await act(async () => page.getByRole('button', { name: '验收通过' }).click());
  await expect.element(page.getByRole('alert').getByText('签收暂时不可用')).toBeVisible();
  await act(async () => page.getByRole('button', { name: '验收通过' }).click());
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    expect.objectContaining({
      kind: 'resume',
      value: {
        kind: 'submit',
        markdown: '# 手工改稿',
        successCriteria: ['同一订单只能取消一次'],
      },
    }),
    ...Array.from({ length: 2 }, () =>
      expect.objectContaining({
        kind: 'decide',
        items: [{ nodeId: analysisNode.id, deliveryId: analysisDelivery.id }],
      })
    ),
  ]);
});

it('shows document write failures and lets the owner retry saving without another acceptance', async () => {
  const detail = analysisDetail(analysisDelivered(analysisAttempt.id), 1);
  wire.get.mockResolvedValue({ ...detail, requirementDocumentSaveError: '目录不可写' });
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    expect(action).toEqual({ kind: 'recover' });
    wire.get.mockResolvedValue({ ...detail, revision: 2 });
    return { ...detail, revision: 2 };
  });
  await render();
  const error = page.getByRole('alert');
  await expect.element(error.getByText('需求文档保存失败：目录不可写')).toBeVisible();
  await act(async () => error.getByRole('button', { name: '重试保存' }).click());
  await expect.element(error.getByText('需求文档保存失败：目录不可写')).not.toBeInTheDocument();
  expect(wire.act).toHaveBeenCalledOnce();
});
