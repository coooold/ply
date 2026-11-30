import '@tooling/vitest/desktop-styles';
import { deferred } from '@ply/shared/testing';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type * as modalApi from '@core/manifests/browser/modal-api';
import type * as navigationHooks from '@core/primitives/navigation/browser/navigation-hooks';
import { createDefaultTemplate } from '../api/plugins/builtins';
import { bindRequirement, type TemplateNode } from '../api/plugins/graph';
import type { Json, Ref } from '../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_FORM_KIND,
  TECHNICAL_ANALYSIS_FORM_KIND,
  TECHNICAL_QUALITY_PROOF_KIND,
} from '../api/plugins/schemas';
import type { WorkbenchAction, WorkbenchDetail } from '../api/workbench-contract';
import { workflowActionsFor, type WorkflowState } from '../api/workflow-state';
import { requirementsViewRuntime } from '../contributions/browser/requirements-view';
import {
  REQUIREMENT_ANALYSIS_VERSION,
  requirementAnalysisHarness,
  requirementAnalysisSectionTitles,
} from '../plugins/builtin/requirements/manifest';
import { TECHNICAL_DESIGN_QUALITY_VERSION } from '../plugins/builtin/technical-design/manifest';
import { WorkbenchForm } from './workbench-form';

const wire = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  act: vi.fn(),
  history: vi.fn(),
  openTaskWindow: vi.fn(),
  openModal: vi.fn(),
  subscribe: vi.fn(),
  progressSubscribe: vi.fn(),
}));

vi.mock('../api/client', () => ({
  getOrchestrationClient: async () => ({
    workbenchGet: wire.get,
    workbenchUpdate: wire.update,
    workbenchAct: wire.act,
    workbenchHistory: wire.history,
    events: { subscribe: wire.subscribe },
    requirementAnalysisProgress: { subscribe: wire.progressSubscribe },
  }),
}));
vi.mock('@core/manifests/browser/modal-api', async (importOriginal) => ({
  ...(await importOriginal<typeof modalApi>()),
  openModal: wire.openModal,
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
  ...(await importOriginal<typeof navigationHooks>()),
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
  wire.progressSubscribe.mockResolvedValue(() => {});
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

it('blocks editing a disabled plugin without hiding its checkpoint or cancellation action', async () => {
  const detail = makeDetail();
  detail.availableActions = workflowActionsFor(initialWorkflow, undefined, () => false);
  wire.get.mockResolvedValue(detail);
  await render();
  await expect.element(page.getByText('请补齐计划', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('form', { name: '编辑开发计划' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '停止本轮' })).toBeVisible();
});

it('keeps requirement details in the titlebar without moving plugin controls out of the body', async () => {
  const detail = {
    ...makeDetail(),
    title: '调整订单关闭后库存预留逻辑并同步订单取消记录和库存变更记录',
    goal: '取消未支付订单\n\n保留订单历史。'.repeat(20),
  };
  wire.get.mockResolvedValue(detail);
  container.className = 'emlight bg-background text-foreground';
  container.style.cssText = 'width: 900px; height: 180px';
  await render();

  const main = page.getByRole('region', { name: '需求', exact: true });
  const operations = page.getByRole('group', { name: '需求操作' });
  const details = operations.getByRole('button', { name: '需求详情' });
  const heading = page.getByRole('heading', { name: detail.title, exact: true });
  await expect.element(heading).toBeVisible();
  await expect.element(details).toBeVisible();
  const titleText = heading.getByRole('button', { name: detail.title }).element().firstElementChild;
  if (!titleText) throw new Error('Missing requirement title text');
  expect(titleText.scrollWidth).toBe(titleText.clientWidth);

  container.style.width = '360px';
  expect(titleText.scrollWidth).toBeGreaterThan(titleText.clientWidth);
  expect(titleText.clientWidth).toBeGreaterThan(0);
  const titlebar = operations.element().closest('header');
  if (!titlebar) throw new Error('Missing requirement titlebar');
  expect(titlebar.contains(heading.element())).toBe(true);
  await expect.element(main.getByRole('tab', { name: '开发计划' })).toBeVisible();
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

  const body = main.getByRole('tabpanel').element().closest('.overflow-y-auto');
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
  const technical = { ...node, id: 'technical', type: 'ply.technical-design' };
  wire.get.mockResolvedValue(
    makeDetail({
      ...initialWorkflow,
      template: { ...template, nodes: [node, technical] },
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
  await act(async () => page.getByRole('tab', { name: '技术方案', exact: true }).click());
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
  await act(async () => page.getByRole('tab', { name: '开发计划' }).click());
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
  // Use the titlebar separator: unlike the flow tab, it cannot be covered by the card.
  const outsideTrigger = page.getByText('/', { exact: true });
  await act(async () => outsideTrigger.hover());
  await expect.element(editor).toHaveFocus();
  await act(async () => outsideTrigger.click());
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

it('shows the dependency flow and only switches to reached plugin pages', async () => {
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
  const state: WorkflowState = {
    ...initialWorkflow,
    active: {},
    attempts: [],
    template: { ...template, nodes: [plan, design, testDesign, requirement] },
  };
  const detail = makeDetail(state);
  detail.nodeTitles.technical = longTitle;
  detail.status = 'not-started';
  wire.get.mockResolvedValue(detail);
  container.className = 'emlight bg-background p-4 text-foreground';
  container.style.width = '900px';
  await page.viewport(950, 900);
  await render();

  const list = page.getByRole('tablist', { name: '需求步骤' });
  const requirementTab = list.getByRole('tab', { name: '需求分析' });
  await expect.element(requirementTab).toHaveAttribute('aria-selected', 'true');
  expect(
    list
      .getByRole('tab')
      .elements()
      .map((tab) => tab.getAttribute('aria-label'))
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
  const archiveTab = list.getByRole('tab', { name: '归档', exact: true });
  const testTab = list.getByRole('tab', { name: '测试方案' });
  const technicalPanel = page.getByRole('tabpanel', { name: longTitle });
  const requirementPanel = page.getByRole('tabpanel', { name: '需求分析' });
  await expect.element(requirementPanel.getByRole('article', { name: '需求分析' })).toBeVisible();
  await expect.element(technicalPanel).not.toBeInTheDocument();
  await expect.element(requirementTab.getByText('可开始')).toBeVisible();
  await expect.element(technical).toBeDisabled();
  await expect.element(technical.getByText('未到达')).toBeVisible();
  await expect.element(archiveTab).toBeDisabled();
  await expect.element(archiveTab.getByText('待生成')).toBeVisible();
  expect(technical.element().getBoundingClientRect().x).toBe(
    testTab.element().getBoundingClientRect().x
  );
  expect(list.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    requirementPanel.element().getBoundingClientRect().top
  );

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
  await expect.element(requirementTab).toHaveFocus();
  await act(async () => (archiveTab.element() as HTMLButtonElement).click());
  await expect.element(requirementTab).toHaveAttribute('aria-selected', 'true');
  await expect.element(page.getByRole('tabpanel', { name: '归档' })).not.toBeInTheDocument();

  const doc: Ref = { kind: 'requirement.doc', schemaVersion: 1, id: 'req-doc', revision: '1' };
  const advanced = makeDetail({
    ...state,
    selected: { [requirement.id]: 'approved-requirement' },
    deliveries: [
      {
        id: 'approved-requirement',
        attemptId: 'requirements-attempt',
        nodeId: requirement.id,
        check: 'pass',
        inputs: {},
        outputs: { doc: [doc] },
        report,
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    ],
    artifacts: [{ ref: doc, value: {} }],
  });
  wire.get.mockResolvedValue({ ...advanced, nodeTitles: detail.nodeTitles, revision: 2 });
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(requirementTab.getByText('交付已验证')).toBeVisible();
  await expect.element(technical).toBeEnabled();
  await expect.element(testTab).toBeEnabled();
  await expect.element(list.getByRole('tab', { name: '开发计划' })).toBeDisabled();

  await act(async () => userEvent.keyboard('{ArrowRight}'));
  expect(document.activeElement).toBe(technical.element());
  await expect.element(technical).toHaveAttribute('aria-selected', 'true');
  await expect.element(technicalPanel.getByText('前置：需求分析（交付）')).toBeVisible();
  await expect
    .element(technicalPanel.getByRole('button', { name: '开始', exact: true }))
    .toBeVisible();
  await expect.element(requirementPanel).not.toBeInTheDocument();
  expect(page.getByRole('tabpanel').elements()).toHaveLength(1);
  expect(container.scrollWidth).toBe(container.clientWidth);

  const surface = technical.element().firstElementChild;
  if (!surface) throw new Error('Missing workflow step surface');
  const lightSurface = getComputedStyle(surface).backgroundColor;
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
  expect(getComputedStyle(surface).backgroundColor).not.toBe(lightSurface);
  expect(container.scrollWidth).toBe(container.clientWidth);
  await act(async () => userEvent.keyboard('{Tab}'));
  expect(document.activeElement).toBe(technicalPanel.element());
  expect(technicalPanel.element().matches(':focus-visible')).toBe(true);

  await act(async () => requirementTab.click());
  await expect.element(requirementPanel).toBeVisible();
  await expect.element(technicalPanel).not.toBeInTheDocument();
  expect(wire.act).not.toHaveBeenCalled();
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

it('fixes the compact workflow directly below the titlebar on the body surface', async () => {
  const locked = {
    ...createDefaultTemplate(undefined, {
      requirementAnalysisVersion: REQUIREMENT_ANALYSIS_VERSION,
    }),
    protocol: 1 as const,
  };
  const state = analysisDelivered('delivered-analysis');
  const detail = analysisDetail(
    {
      ...state,
      template: locked,
      baseTemplate: locked,
      artifacts: [
        {
          ref: analysisRef,
          value: {
            ...firstAnalysis,
            markdown:
              '# 取消未支付订单\n\n## 背景\n\n用户可以主动关闭尚未支付的订单。\n\n' +
              '## 验收标准\n\n- 取消后释放库存预留。\n- 重复取消不会再次扣减库存。\n\n' +
              '订单历史保留取消时间与操作记录。\n\n'.repeat(18),
          },
        },
      ],
    },
    1
  );
  wire.get.mockResolvedValue({ ...detail, stage: '需求分析', nextAction: '验收需求' });
  container.className = 'emlight bg-background text-foreground';
  container.style.cssText = 'width: 900px; height: 500px';
  await page.viewport(950, 550);
  await render();

  const list = page.getByRole('tablist', { name: '需求步骤' });
  const analysisTab = list.getByRole('tab', { name: '需求分析' });
  await expect.element(analysisTab.getByText('待验收')).toBeVisible();
  const titlebar = container.querySelector('header');
  const flowHeader = list.element().closest('header');
  const bodySurface = flowHeader?.closest('section');
  if (!titlebar || !flowHeader || !bodySurface) throw new Error('Missing workbench headers');
  const checkJoinedHeader = () => {
    expect(flowHeader.getBoundingClientRect().top).toBe(titlebar.getBoundingClientRect().bottom);
    expect(flowHeader.getBoundingClientRect().left).toBe(titlebar.getBoundingClientRect().left);
    expect(flowHeader.getBoundingClientRect().right).toBe(titlebar.getBoundingClientRect().right);
    expect(getComputedStyle(flowHeader).backgroundColor).toBe(
      getComputedStyle(bodySurface).backgroundColor
    );
  };
  checkJoinedHeader();
  const graph = list.element().getBoundingClientRect();
  const tabBounds = list
    .getByRole('tab')
    .elements()
    .map((tab) => tab.getBoundingClientRect());
  expect(tabBounds).toHaveLength(8);
  expect(graph.height).toBeLessThan(64);
  expect(new Set(tabBounds.map(({ top, height }) => Math.round(top + height / 2))).size).toBe(1);
  expect(tabBounds.at(-1)?.right).toBeLessThanOrEqual(container.getBoundingClientRect().right);
  const content = analysisTab.element().lastElementChild;
  if (!content) throw new Error('Missing workflow step content');
  expect(Number.parseFloat(getComputedStyle(content).paddingInlineStart)).toBeGreaterThanOrEqual(4);
  const { top, bottom } = content.getBoundingClientRect();
  const title = analysisTab
    .getByText('需求分析', { exact: true })
    .element()
    .getBoundingClientRect();
  const status = analysisTab.getByText('待验收', { exact: true }).element().getBoundingClientRect();
  expect(title.top).toBeGreaterThan(top);
  expect(status.bottom).toBeLessThan(bottom);
  const reviewTitle = list.getByText('需求级代码审查', { exact: true }).element();
  expect(reviewTitle.scrollWidth).toBe(reviewTitle.clientWidth);
  const captureDir = import.meta.env.VITE_PLY_REQUIREMENT_DETAIL_CAPTURE_DIR;
  if (captureDir) {
    await page.screenshot({
      element: container,
      path: `${captureDir}/requirement-flow-default.png`,
    });
  }

  const panel = page.getByRole('tabpanel', { name: '需求分析' }).element();
  const scrollHost = panel.closest('.overflow-y-auto');
  if (!scrollHost) throw new Error('Missing workbench scroll host');
  expect(scrollHost.contains(flowHeader)).toBe(false);
  const panelTop = panel.getBoundingClientRect().top;
  scrollHost.scrollTop = 160;
  expect(scrollHost.scrollTop).toBeGreaterThan(0);
  expect(panel.getBoundingClientRect().top).toBeLessThan(panelTop);
  expect(list.element().getBoundingClientRect().top).toBe(graph.top);
  checkJoinedHeader();

  const light = getComputedStyle(flowHeader).backgroundColor;
  container.classList.replace('emlight', 'emdark');
  checkJoinedHeader();
  expect(getComputedStyle(flowHeader).backgroundColor).not.toBe(light);
  if (captureDir) {
    await page.screenshot({
      element: container,
      path: `${captureDir}/requirement-flow-fixed-dark.png`,
    });
  }
  await page.viewport(1440, 550);
  container.style.width = '1400px';
  checkJoinedHeader();
});

it('keeps the plugin page usable when many parallel stages exceed the fixed header height', async () => {
  const branches = Array.from({ length: 12 }, (_, i) => ({
    ...node,
    id: `branch-${i}`,
    type: 'ply.technical-design',
  }));
  const state = { ...initialWorkflow, template: { ...template, nodes: [...branches, node] } };
  const detail = makeDetail(state);
  detail.availableActions = workflowActionsFor(
    state,
    undefined,
    (type) => type !== 'ply.technical-design'
  );
  wire.get.mockResolvedValue(detail);
  container.className = 'emlight bg-background text-foreground';
  container.style.cssText = 'width: 740px; height: 500px';
  await page.viewport(800, 550);
  await render();

  const selected = page.getByRole('tab', { name: '开发计划', exact: true });
  await expect.element(selected).toHaveAttribute('aria-selected', 'true');
  const canvas = page.getByRole('tablist', { name: '需求步骤' }).element();
  const graphViewport = canvas.parentElement;
  const panel = page.getByRole('tabpanel', { name: '开发计划' }).element();
  const body = panel.closest('.overflow-y-auto');
  if (!graphViewport || !body) throw new Error('Missing workflow scroll viewports');
  expect(graphViewport.scrollHeight).toBeGreaterThan(graphViewport.clientHeight);
  await expect.poll(() => graphViewport.scrollTop).toBeGreaterThan(0);
  expect(selected.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    graphViewport.getBoundingClientRect().bottom
  );
  expect(body.clientHeight).toBeGreaterThan(200);
  expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
  await expect.element(page.getByRole('form', { name: '编辑开发计划' })).toBeVisible();
});

it('allows reaching a ready but disabled plugin and inspecting history after rollback', async () => {
  const requirement = { ...node, id: 'requirements', type: 'ply.requirements' };
  const technical = {
    ...node,
    id: 'technical',
    type: 'ply.technical-design',
    deps: [{ nodeId: requirement.id, gate: 'accepted' as const }],
  };
  const plan = { ...node, deps: [{ nodeId: technical.id, gate: 'checked' as const }] };
  const state: WorkflowState = {
    ...initialWorkflow,
    template: { ...template, nodes: [requirement, technical, plan] },
    active: {},
    attempts: [{ ...initialWorkflow.attempts[0], status: 'delivered', waiting: undefined }],
    deliveries: [
      {
        id: 'historical-plan',
        attemptId: 'attempt-1',
        nodeId: node.id,
        check: 'pass',
        inputs: {},
        outputs: {},
        report,
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    ],
  };
  const detail = makeDetail(state);
  detail.availableActions = workflowActionsFor(state, undefined, (id) => id !== requirement.type);
  wire.get.mockResolvedValue(detail);
  await render();

  const requirementTab = page.getByRole('tab', { name: '需求分析' });
  const technicalTab = page.getByRole('tab', { name: '技术方案' });
  const planTab = page.getByRole('tab', { name: '开发计划' });
  await expect.element(requirementTab.getByText('插件已禁用')).toBeVisible();
  await expect.element(requirementTab).toBeEnabled();
  await expect.element(technicalTab).toBeDisabled();
  await expect.element(planTab.getByText('待前置交付')).toBeVisible();
  await act(async () => requirementTab.click());
  await act(async () => userEvent.keyboard('{ArrowRight}'));
  await expect.element(planTab).toHaveFocus();
  await expect.element(planTab).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name: '开发计划' });
  await expect.element(panel.getByRole('article', { name: '历史交付' })).toBeVisible();
  expect(wire.act).not.toHaveBeenCalled();
});

it('unlocks a generated step only after its prerequisites pass, without changing the open page', async () => {
  const detail = makeDetail();
  wire.get.mockResolvedValue(detail);
  await render();
  const review = page.getByRole('tab', { name: '需求级代码审查', exact: true });
  const reviewPanel = page.getByRole('tabpanel', { name: '需求级代码审查', exact: true });
  const planTab = page.getByRole('tab', { name: '开发计划', exact: true });
  await expect.element(review.getByText('待生成', { exact: true })).toBeVisible();
  await expect.element(review).toBeDisabled();

  const reviewNode: TemplateNode = {
    ...node,
    type: 'ply.candidate-review',
    id: 'generated-review',
    deps: [{ nodeId: node.id, gate: 'accepted' }],
  };
  const materialized: WorkflowState = {
    ...initialWorkflow,
    template: { ...template, nodes: [node, reviewNode] },
  };
  wire.get.mockResolvedValue({ ...makeDetail(materialized), revision: detail.revision + 1 });
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(review.getByText('未到达')).toBeVisible();
  await expect.element(review).toBeDisabled();
  await expect.element(reviewPanel).not.toBeInTheDocument();

  const deliveryId = 'approved-plan';
  const approved = makeDetail({
    ...materialized,
    active: {},
    selected: { [node.id]: deliveryId },
    deliveries: [
      {
        id: deliveryId,
        attemptId: 'attempt-1',
        nodeId: node.id,
        check: 'pass',
        inputs: {},
        outputs: {},
        report,
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    ],
    decisions: [
      {
        ownerId: 'owner',
        kind: 'accepted',
        deliveryId,
        nodeId: node.id,
        note: '',
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    ],
  });
  wire.get.mockResolvedValue({ ...approved, revision: detail.revision + 2 });
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(review).toBeEnabled();
  await expect.element(planTab).toHaveAttribute('aria-selected', 'true');
  await act(async () => review.click());
  await expect.element(review).toHaveAttribute('aria-selected', 'true');
  await expect.element(reviewPanel.getByText('前置：开发计划（签收）')).toBeVisible();
  expect(wire.act).not.toHaveBeenCalled();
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
  const archiveStep = page.getByRole('tab', { name: '归档' });
  await expect.element(archiveStep.getByText('归档完成', { exact: true })).toBeVisible();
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
  await expect.element(button).not.toBeInTheDocument();
  await expect
    .element(page.getByRole('tab', { name: '归档' }).getByText('待重新核对', { exact: true }))
    .toBeVisible();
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
  nodeId = analysisNode.id,
  formKind = REQUIREMENT_ANALYSIS_FORM_KIND,
  job = false,
}: {
  state?: WorkflowState;
  requestId: string;
  checkpointValue: Record<string, Json>;
  attemptId?: string;
  nodeId?: string;
  formKind?: string;
  job?: boolean;
}): WorkflowState {
  const request = job
    ? { kind: 'job' as const, id: requestId, service: 'authoring.draft', key: 'draft' }
    : {
        kind: 'form' as const,
        id: requestId,
        schema: { kind: formKind, schemaVersion: 1 },
      };
  return {
    ...state,
    active: { ...state.active, [nodeId]: attemptId },
    attempts: [
      ...state.attempts.filter((attempt) => attempt.id !== attemptId),
      {
        ...analysisAttempt,
        id: attemptId,
        nodeId,
        waiting: { reason: job ? '正在生成需求草稿' : '请核对需求分析', checkpoint, request },
      },
    ],
    artifacts: [
      ...state.artifacts.filter(({ ref }) => ref.kind !== checkpoint.kind),
      {
        ref: checkpoint,
        value: { ...checkpointValue, [job ? 'jobId' : 'formId']: requestId },
      },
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

async function appendToRequirementHeading(
  suffix: string,
  title = '需求草稿一',
  region = '需求文档草稿'
) {
  const heading = page
    .getByRole('region', { name: region })
    .getByRole('heading', { name: title, exact: true });
  await act(async () => {
    await heading.click();
    const selection = window.getSelection();
    if (!selection) throw new Error('无法选择需求标题');
    const range = document.createRange();
    range.selectNodeContents(heading.element());
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await userEvent.keyboard(suffix);
  });
}

it('updates one read-only editor from the matching live job and unlocks the same editor for the full draft', async () => {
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
    const detail = {
      ...analysisDetail(running, 2),
      requirementAnalysisProgress: {
        attemptId: analysisAttempt.id,
        jobId: 'old-job',
        sequence: 1,
        phase: 'writing',
        markdown: '# 过期版本',
      },
    };
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();

  await act(async () => page.getByRole('button', { name: '生成需求文档' }).click());
  await expect.element(page.getByText('正在生成需求文档…')).toBeVisible();
  const draft = page.getByRole('region', { name: '需求文档草稿' });
  const editor = draft.getByRole('textbox', { name: 'Markdown 正文' });
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  await expect.element(draft.getByRole('heading', { name: '过期版本' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '停止' })).toBeVisible();
  const editorElement = editor.element();
  await vi.waitFor(() => expect(wire.progressSubscribe).toHaveBeenCalledOnce());
  await act(async () =>
    wire.progressSubscribe.mock.calls[0]?.[1].onEvent({
      attemptId: analysisAttempt.id,
      jobId: 'draft-job',
      sequence: 2,
      phase: 'writing',
      provider: 'claude',
      markdown: '# 取消订单需求文档\n\n正在补写正文。',
    })
  );
  await expect.element(page.getByText('正在更新需求文档')).toBeVisible();
  await expect.element(page.getByText('Claude', { exact: true })).toBeVisible();
  await expect.element(draft.getByText('正在补写正文。')).toBeVisible();
  await act(async () =>
    wire.progressSubscribe.mock.calls[0]?.[1].onEvent({
      attemptId: analysisAttempt.id,
      jobId: 'draft-job',
      sequence: 3,
      phase: 'writing',
      provider: 'claude',
      markdown: '# 取消订单需求文档\n\n已经更新第一段。\n\n正在新增第二段。',
    })
  );
  await expect.element(draft.getByText('已经更新第一段。')).toBeVisible();
  await expect.element(draft.getByText('正在新增第二段。')).toBeVisible();

  wire.get.mockResolvedValue(analysisDetail(ready, 3));
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());

  const clarificationDialog = page.getByRole('dialog', { name: '需求澄清' });
  await expect.element(clarificationDialog).toBeVisible();
  wire.act.mockImplementationOnce(async () => {
    const completed = analysisWaiting({
      requestId: 'draft-review-completed',
      checkpointValue: {
        ...initialCheckpoint,
        suggestion: { ...firstAnalysis, markdown, questions: [] },
        answers: [{ question: questions[0], answer: null }],
      },
    });
    const detail = analysisDetail(completed, 4);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await act(async () =>
    clarificationDialog.getByRole('button', { name: '跳过，由 Agent 补全' }).click()
  );
  await expect.element(clarificationDialog).not.toBeInTheDocument();
  await expect.element(draft.getByRole('heading', { name: headings[12] })).toBeVisible();
  expect(draft.element().querySelectorAll('h2')).toHaveLength(13);
  expect(
    Array.from(draft.element().querySelectorAll('h2'), (heading) => heading.textContent)
  ).toEqual(headings);
  for (const body of bodies)
    await expect.element(draft.getByText(body, { exact: true })).toBeVisible();
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  expect(editor.element()).toBe(editorElement);
  await expect.element(page.getByRole('button', { name: '停止' })).not.toBeInTheDocument();
  const panel = page.getByRole('tabpanel', { name: '需求分析' });
  await expect
    .element(panel.getByRole('heading', { name: '需求分析', exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '停止本轮' })).not.toBeInTheDocument();
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    { kind: 'start', nodeId: analysisNode.id },
    {
      kind: 'resume',
      nodeId: analysisNode.id,
      attemptId: analysisAttempt.id,
      requestId: 'draft-review',
      eventId: expect.any(String),
      value: { kind: 'clarify', answers: [null] },
    },
  ]);
});

it.each([
  ['停止', 'interrupt-requirement-analysis'],
  ['结束澄清', 'finish-requirement-analysis'],
] as const)('targets only the active analysis job when selecting %s', async (label, kind) => {
  const running = analysisWaiting({
    requestId: 'clarification-job',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      round: 1,
      canRevise: true,
      suggestion: firstAnalysis,
    },
    job: true,
  });
  const waiting = analysisWaiting({
    requestId: 'draft-review',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      round: 2,
      canRevise: true,
      suggestion: firstAnalysis,
      ...(kind === 'finish-requirement-analysis' && { clarificationEnded: true }),
    },
  });
  wire.get.mockResolvedValue(analysisDetail(running, 1));
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(waiting, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();
  await expect
    .element(page.getByLabelText('Markdown 正文'))
    .toHaveAttribute('aria-readonly', 'true');
  await act(async () => page.getByRole('button', { name: label, exact: true }).click());
  expect(wire.act.mock.calls[0]?.[0].action).toEqual({
    kind,
    nodeId: analysisNode.id,
    attemptId: analysisAttempt.id,
    requestId: 'clarification-job',
  });
  await expect
    .element(page.getByLabelText('Markdown 正文'))
    .toHaveAttribute('aria-readonly', 'false');
  await expect.element(page.getByRole('button', { name: '开始验收' })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '停止' })).not.toBeInTheDocument();
});

it.each([true, false])(
  'keeps the editor and composer in place until the host finishes stopping (completed draft: %s)',
  async (hasDraft) => {
    const checkpointValue = {
      documentInstructions: requirementAnalysisHarness,
      round: 1,
      canRevise: true,
      ...(hasDraft && { suggestion: firstAnalysis }),
    };
    const running = analysisWaiting({ requestId: 'analysis-job', checkpointValue, job: true });
    const stopping: WorkflowState = {
      ...running,
      attempts: running.attempts.map((attempt) => ({ ...attempt, status: 'cancelling' })),
    };
    const stopped = analysisWaiting({
      requestId: 'stopped-form',
      checkpointValue: {
        ...checkpointValue,
        ...(!hasDraft && { draftError: '已停止生成。' }),
      },
    });
    const unsubscribe = vi.fn();
    wire.progressSubscribe.mockResolvedValue(unsubscribe);
    wire.get.mockResolvedValue(analysisDetail(running, 1));
    wire.act.mockImplementation(async () => {
      const detail = analysisDetail(stopping, 2);
      wire.get.mockResolvedValue(detail);
      return detail;
    });
    await render();
    const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
    const prompt = page.getByRole('textbox', { name: '补充澄清' });
    await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
    const editorNode = editor.element();
    const promptNode = prompt.element();
    await vi.waitFor(() => expect(wire.progressSubscribe).toHaveBeenCalledOnce());

    const stop = page.getByRole('button', { name: '停止', exact: true });
    await expect.element(stop).toHaveAttribute('aria-keyshortcuts', 'Escape');
    if (hasDraft) {
      await act(async () => prompt.click());
      await act(async () => userEvent.keyboard('{Escape}'));
    } else {
      await act(async () => stop.click());
    }
    await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
    expect(editor.element()).toBe(editorNode);
    expect(prompt.element()).toBe(promptNode);
    await expect.element(prompt).toHaveAttribute('readonly');
    await expect.element(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
    if (hasDraft) await expect.element(editor).toHaveTextContent('需求草稿一');
    await expect.element(page.getByRole('button', { name: '停止' })).not.toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: '结束澄清' })).not.toBeInTheDocument();
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(wire.progressSubscribe).toHaveBeenCalledOnce();
    expect(wire.act).toHaveBeenCalledOnce();

    wire.get.mockResolvedValue(analysisDetail(stopped, 3));
    await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    if (hasDraft) {
      await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
      await expect.element(prompt).not.toHaveAttribute('readonly');
      expect(editor.element()).toBe(editorNode);
      await expect.element(page.getByRole('button', { name: '开始验收' })).toBeVisible();

      const revised = analysisWaiting({
        requestId: 'next-clarification-job',
        checkpointValue: { ...checkpointValue, round: 2, pendingFeedback: true },
        job: true,
      });
      wire.act.mockImplementationOnce(async () => {
        const next = analysisDetail(revised, 4);
        wire.get.mockResolvedValue(next);
        return next;
      });
      const feedback = '补充撤销后的操作记录';
      await act(async () => prompt.fill(feedback));
      await act(async () => userEvent.keyboard('{Shift>}{Enter}{/Shift}'));
      expect(wire.act.mock.lastCall?.[0].action).toMatchObject({
        kind: 'resume',
        requestId: 'stopped-form',
        value: { kind: 'revise', feedback },
      });
      await expect.element(prompt).toHaveAttribute('readonly');
    } else {
      await expect.element(page.getByRole('button', { name: '重新生成草稿' })).toBeVisible();
    }
  }
);

it('shows the same execution dialog for startup failure and links directly to General settings', async () => {
  wire.get.mockResolvedValue(analysisDetail(analysisWorkflow, 1));
  wire.act.mockRejectedValue(new Error('未找到可用的 Agent。'));
  await render();
  const start = page.getByRole('button', { name: '生成需求文档' });
  const dialog = page.getByRole('dialog', { name: '执行失败' });

  await act(async () => start.click());
  await expect.element(dialog).toHaveTextContent('未找到可用的 Agent。');
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
  await act(async () => dialog.getByRole('button', { name: '前往设置' }).click());
  expect(wire.openModal).toHaveBeenCalledExactlyOnceWith('settingsModal', { tab: 'general' });
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(start).toBeEnabled();
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(dialog).not.toBeInTheDocument();

  // A genuinely new command failure with identical text is still shown once.
  await act(async () => start.click());
  await expect.element(dialog).toHaveTextContent('未找到可用的 Agent。');
  expect(wire.act).toHaveBeenCalledTimes(2);
});

it('keeps the first draft surface and deduplicates a background failure across repeated and older snapshots', async () => {
  const checkpointValue = {
    documentInstructions: requirementAnalysisHarness,
    canRevise: true,
    round: 0,
  };
  const running = analysisWaiting({ requestId: 'first-job', checkpointValue, job: true });
  const failed = (id: string, requestId: string, round: number) =>
    analysisWaiting({
      requestId,
      checkpointValue: {
        ...checkpointValue,
        round,
        draftFailure: { id, code: 'JOB_FAILED' },
        draftError: '需求分析超时。',
      },
    });
  wire.get.mockResolvedValue(analysisDetail(running, 1));
  await render();
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  const editorNode = editor.element();
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  const publish = async (detail: WorkbenchDetail) => {
    const before = wire.get.mock.calls.length;
    wire.get.mockResolvedValue(detail);
    await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
    await vi.waitFor(() => expect(wire.get.mock.calls.length).toBeGreaterThan(before));
  };
  const firstFailure = failed('first-job', 'retained-failed-form', 1);
  await publish(analysisDetail(firstFailure, 2));
  await expect.element(dialog).toHaveTextContent('需求分析超时。（JOB_FAILED）');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
  await expect
    .element(page.getByRole('tab', { name: '需求分析' }).getByText('草稿生成失败'))
    .toBeVisible();
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  expect(editor.element()).toBe(editorNode);
  await expect.element(page.getByRole('button', { name: '重新生成草稿' })).toBeEnabled();
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument();

  await publish(analysisDetail(firstFailure, 2));
  await publish(analysisDetail(failed('first-job', 'retained-failing-saved-form', 2), 3));
  await publish(analysisDetail(failed('stale-job', 'stale-form', 0), 1));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(editor.element()).toBe(editorNode);

  const second = analysisWaiting({
    requestId: 'second-job',
    checkpointValue: { ...checkpointValue, round: 3 },
    job: true,
  });
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(second, 4);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await act(async () => page.getByRole('button', { name: '重新生成草稿' }).click());
  expect(wire.act.mock.calls[0]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'retained-failing-saved-form',
    value: { kind: 'retry' },
  });
  await publish(analysisDetail(failed('second-job', 'second-failed-form', 3), 5));
  await expect.element(dialog).toHaveTextContent('需求分析超时。（JOB_FAILED）');
});

it('keeps edited Markdown and the clarification input after transport and background failures', async () => {
  const checkpointValue = {
    documentInstructions: requirementAnalysisHarness,
    canRevise: true,
    round: 0,
    suggestion: firstAnalysis,
  };
  const initial = analysisWaiting({ requestId: 'first-form', checkpointValue });
  const edited = '# 需求草稿一 edited\n\n原始背景';
  const clarification = '只允许未支付订单取消。';
  const revision = {
    ...checkpointValue,
    round: 1,
    suggestion: { ...firstAnalysis, markdown: edited },
    pendingFeedback: true,
    feedback: clarification,
  };
  const running = analysisWaiting({
    requestId: 'clarify-job',
    checkpointValue: revision,
    job: true,
  });
  const failed = analysisWaiting({
    requestId: 'failed-clarification',
    checkpointValue: {
      ...revision,
      draftFailure: { id: 'clarify-job', code: 'SCOPE_DENIED' },
      draftError: '当前 Agent 权限不足。',
    },
  });
  wire.get.mockResolvedValue(analysisDetail(initial, 1));
  wire.act.mockRejectedValueOnce(new Error('暂时无法提交澄清。')).mockImplementation(async () => {
    const detail = analysisDetail(running, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  const input = page.getByRole('textbox', { name: '补充澄清' });
  const send = page.getByRole('button', { name: '发送', exact: true });
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(editor).toHaveTextContent('需求草稿一');
  await appendToRequirementHeading(' edited');
  const editorNode = editor.element();
  await act(async () => input.fill(clarification));
  await act(async () => send.click());

  await expect.element(dialog).toHaveTextContent('暂时无法提交澄清。');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
  expect(editor.element()).toBe(editorNode);
  await expect.element(editor).toHaveTextContent('需求草稿一 edited');
  await expect.element(input).toHaveValue(clarification);
  await act(async () => send.click());
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  expect(wire.act.mock.calls[1]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'first-form',
    value: { kind: 'revise', feedback: clarification, markdown: edited },
  });

  wire.get.mockResolvedValue(analysisDetail(failed, 3));
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(dialog).toHaveTextContent('当前 Agent 权限不足。（SCOPE_DENIED）');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
  expect(editor.element()).toBe(editorNode);
  await expect.element(editor).toHaveTextContent('需求草稿一 edited');
  await expect.element(input).toHaveValue(clarification);
  await expect.element(page.getByRole('button', { name: '重新生成草稿' })).toBeEnabled();
  await expect.element(page.getByRole('button', { name: '开始验收' })).not.toBeInTheDocument();
});

it('does not clear local input if dispatch fails before creating a new checkpoint', async () => {
  const initial = analysisWaiting({
    requestId: 'existing-form',
    checkpointValue: {
      documentInstructions: requirementAnalysisHarness,
      canRevise: true,
      round: 0,
      suggestion: firstAnalysis,
    },
  });
  initial.artifacts[0].attemptId = analysisAttempt.id;
  const failed: WorkflowState = {
    ...initial,
    attempts: initial.attempts.map((attempt) => ({
      ...attempt,
      status: 'failed',
      waiting: undefined,
      failure: { code: 'SCOPE_DENIED', message: '无法创建分析作业。', evidence: [] },
    })),
  };
  wire.get.mockResolvedValue(analysisDetail(initial, 1));
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(failed, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  const input = page.getByRole('textbox', { name: '补充澄清' });
  await expect.element(editor).toHaveTextContent('需求草稿一');
  await appendToRequirementHeading(' edited');
  const editorNode = editor.element();
  await act(async () => input.fill('仅限未支付订单。'));
  await act(async () => page.getByRole('button', { name: '发送', exact: true }).click());
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(dialog).toHaveTextContent('无法创建分析作业。');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());

  expect(editor.element()).toBe(editorNode);
  await expect.element(editor).toHaveTextContent('需求草稿一 edited');
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  await expect.element(input).toHaveValue('仅限未支付订单。');
  await expect.element(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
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
  failed.attempts[0].consumedEvents = [
    {
      kind: 'job',
      id: 'legacy-first-job',
      eventId: 'legacy-first-job/result',
      value: { kind: 'runner-error', message: '隔离需求分析不能使用当前 Codex 登录。' },
    },
  ];
  wire.get.mockResolvedValue(analysisDetail(failed, 1));
  wire.act.mockImplementation(async () => {
    const detail = analysisDetail(running, 2);
    wire.get.mockResolvedValue(detail);
    return detail;
  });
  await render();
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(dialog).toHaveTextContent('不能使用当前 Codex 登录');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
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
  await expect.element(page.getByText('正在生成需求文档…')).toBeVisible();
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
});

it('shows the first requirements draft and resumes only after all clarification answers', async () => {
  const questions = [
    { question: '谁可以取消订单？', options: ['下单用户', '店铺管理员'] },
    { question: '已支付订单能否取消？', options: ['不可取消', '退款确认后可以'] },
  ];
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
  const dialog = page.getByRole('dialog', { name: '需求澄清' });
  const continueAction = dialog.getByRole('button', { name: '提交答复' });
  await expect.element(dialog).toBeVisible();
  const next = dialog.getByRole('button', { name: '下一题' });
  await expect.element(next).toBeDisabled();
  await act(async () => dialog.getByRole('radio', { name: '下单用户' }).click());
  await act(async () => next.click());
  expect(wire.act).toHaveBeenCalledOnce();
  await expect.element(continueAction).toBeDisabled();
  await act(async () => dialog.getByRole('radio', { name: '不可取消' }).click());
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
  await expect.element(page.getByLabelText('Markdown 正文')).toHaveTextContent('已澄清需求');
});

it('keeps the source-material draft visible and editable after a clarification job fails', async () => {
  const question = '如何验收取消成功？';
  const instruction = '保留需求资料的验收信息。';
  const outcome = '\n\n## 可验证结果\n\n- 订单显示已取消';
  const suggestion = {
    ...firstAnalysis,
    markdown: firstAnalysis.markdown + outcome,
    successCriteria: [],
    questions: [question],
  };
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
  const editor = draft.getByRole('textbox', { name: 'Markdown 正文' });
  await expect.element(draft.getByText(/根据已提供资料整理/)).not.toBeInTheDocument();
  await expect.element(draft.getByRole('heading', { name: '需求草稿一' })).toBeVisible();
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByRole('alert')).toHaveTextContent('Agent 未能连接');
  await expect.element(page.getByRole('textbox', { name: '澄清回答' })).not.toBeInTheDocument();
  await expect.element(editor.getByText(instruction)).not.toBeInTheDocument();

  const approve = page.getByRole('button', { name: '开始验收' });
  await expect.element(approve).toBeEnabled();
  const revised = '# 需求草稿一 revised\n\n原始背景' + outcome;
  await appendToRequirementHeading(' revised');
  await expect.element(draft.getByRole('heading', { name: '需求草稿一 revised' })).toBeVisible();
  await expect.element(page.getByLabelText('验收标准（每行一项）')).not.toBeInTheDocument();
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
    checkpointValue: {
      ...checkpointValue,
      draftFailure: { id: 'failed-clarification-job' },
      draftError: '需求分析 Agent 未能连接。',
    },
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
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(dialog).toHaveTextContent('需求分析 Agent 未能连接。');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());

  await expect.element(page.getByRole('heading', { name: '需求草稿一' })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '验收通过' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('textbox', { name: '澄清回答' })).not.toBeInTheDocument();
  const retry = page.getByRole('button', { name: '重新生成草稿' });
  await expect.element(retry).toBeEnabled();
  await act(async () => retry.click());

  expect(wire.act.mock.calls[0]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'outdated-review',
    value: { kind: 'retry' },
  });
  await expect.element(page.getByText('正在生成需求文档…')).toBeVisible();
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

  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect
    .element(dialog)
    .toHaveTextContent('当前权限不足，无法读取需求资料。（SCOPE_DENIED）');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
  await expect
    .element(page.getByLabelText('Markdown 正文'))
    .toHaveAttribute('aria-readonly', 'true');
  await expect.element(page.getByRole('textbox', { name: '澄清回答' })).not.toBeInTheDocument();
  for (const name of ['开始验收', '停止本轮', '回退预览', '发起新一轮变更']) {
    await expect.element(page.getByRole('button', { name })).not.toBeInTheDocument();
  }
  await act(async () => page.getByRole('button', { name: '重试', exact: true }).click());
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    { kind: 'revise', nodeId: analysisNode.id, reason: '重试首次需求分析' },
    { kind: 'start', nodeId: analysisNode.id },
  ]);
  await expect.element(page.getByText('正在生成需求文档…')).toBeVisible();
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
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(dialog).toHaveTextContent('只读工具未获授权。');
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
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
  const edited = '# 需求草稿一 edited\n\n原始背景';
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
  await expect.element(editor).toHaveTextContent('需求草稿一');
  await appendToRequirementHeading(' edited');
  await expect.element(page.getByRole('heading', { name: '需求草稿一 edited' })).toBeVisible();
  await act(async () => page.getByRole('button', { name: '开始验收' }).click());
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    expect.objectContaining({
      kind: 'resume',
      attemptId: analysisAttempt.id,
      requestId: 'review',
      value: { kind: 'submit', markdown: edited, successCriteria: firstAnalysis.successCriteria },
    }),
  ]);
  await expect
    .element(page.getByRole('tab', { name: '需求分析' }).getByText('待验收', { exact: true }))
    .toBeVisible();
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
  await expect
    .element(page.getByRole('tab', { name: '需求分析' }).getByText('已验收', { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole('button', { name: '发起新一轮变更' }))
    .not.toBeInTheDocument();
});

it('serializes a pending auto-save and immediately accepts using its new form plus the latest edits', async () => {
  const checkpointValue = {
    documentInstructions: requirementAnalysisHarness,
    canRevise: true,
    round: 0,
    suggestion: firstAnalysis,
  };
  const initial = analysisWaiting({ requestId: 'auto-form-1', checkpointValue });
  const ack = deferred<WorkbenchDetail>();
  const delivered = analysisDelivered(analysisAttempt.id);
  wire.get.mockResolvedValue(analysisDetail(initial, 1));
  wire.act.mockImplementation(async ({ action }: { action: WorkbenchAction }) => {
    if (
      action.kind === 'resume' &&
      typeof action.value === 'object' &&
      action.value &&
      'kind' in action.value &&
      action.value.kind === 'save'
    ) {
      const own = await ack.promise;
      wire.get.mockResolvedValue(own);
      return own;
    }
    const own = analysisDetail(delivered, 4);
    wire.get.mockResolvedValue(own);
    return own;
  });
  await render();
  await appendToRequirementHeading(' first');
  await vi.waitFor(() => expect(wire.act).toHaveBeenCalledOnce());
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  await expect.element(page.getByRole('button', { name: '保存修改' })).not.toBeInTheDocument();
  const saving: WorkflowState = {
    ...initial,
    attempts: initial.attempts.map((attempt) => ({
      ...attempt,
      status: 'running',
      pendingEvent: {
        kind: 'form',
        id: 'auto-form-1',
        eventId: 'persisting',
        value: { kind: 'save', markdown: '# 需求草稿一 first\n\n原始背景' },
      },
    })),
  };
  wire.get.mockResolvedValue(analysisDetail(saving, 2));
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  await vi.waitFor(() =>
    expect(
      queryClient.getQueryData<WorkbenchDetail>(['orchestration-workflow', 'req-1'])?.revision
    ).toBe(2)
  );
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  await expect.element(editor).toHaveTextContent('需求草稿一 first');
  await expect.element(page.getByText('正在生成需求文档…')).not.toBeInTheDocument();
  await appendToRequirementHeading(' newer', '需求草稿一 first');
  await expect.element(page.getByLabelText('验收标准（每行一项）')).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '开始验收' }).click());
  expect(wire.act).toHaveBeenCalledOnce();
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  const saved = analysisWaiting({
    requestId: 'auto-form-2',
    checkpointValue: {
      ...checkpointValue,
      round: 1,
      suggestion: { ...firstAnalysis, markdown: '# 需求草稿一 first\n\n原始背景' },
    },
  });
  await act(async () => ack.resolve(analysisDetail(saved, 3)));
  await expect
    .element(page.getByRole('tabpanel', { name: /需求分析/ }).getByText('待验收', { exact: true }))
    .toBeVisible();
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    expect.objectContaining({
      kind: 'resume',
      requestId: 'auto-form-1',
      value: { kind: 'save', markdown: '# 需求草稿一 first\n\n原始背景' },
    }),
    expect.objectContaining({
      kind: 'resume',
      requestId: 'auto-form-2',
      value: {
        kind: 'submit',
        markdown: '# 需求草稿一 first newer\n\n原始背景',
        successCriteria: firstAnalysis.successCriteria,
      },
    }),
  ]);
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
  await expect.element(page.getByLabelText('Markdown 正文')).toHaveTextContent('需求草稿一');
  await appendToRequirementHeading(' updated');
  await act(async () => page.getByRole('button', { name: '开始验收' }).click());
  await expect
    .element(page.getByRole('tab', { name: '需求分析' }).getByText('待验收', { exact: true }))
    .toBeVisible();
  await act(async () => page.getByRole('button', { name: '验收通过' }).click());
  const dialog = page.getByRole('dialog', { name: '执行失败' });
  await expect.element(dialog.getByText('签收暂时不可用')).toBeVisible();
  await act(async () => dialog.getByRole('button', { name: '知道了' }).click());
  await act(async () => page.getByRole('button', { name: '验收通过' }).click());
  expect(wire.act.mock.calls.map(([call]) => call.action)).toEqual([
    expect.objectContaining({
      kind: 'resume',
      value: {
        kind: 'submit',
        markdown: '# 需求草稿一 updated\n\n原始背景',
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
  const error = page.getByRole('dialog', { name: '保存失败' });
  await expect.element(error.getByText('需求文档保存失败：目录不可写')).toBeVisible();
  await act(async () => error.getByRole('button', { name: '重试保存' }).click());
  await expect.element(error.getByText('需求文档保存失败：目录不可写')).not.toBeInTheDocument();
  expect(wire.act).toHaveBeenCalledOnce();
});

it('places the v3 start action beneath the flow and leaves later steps disabled', async () => {
  const brief = { kind: 'requirement.brief', schemaVersion: 1, id: 'brief', revision: '1' };
  const locked = bindRequirement({ ...createDefaultTemplate(), protocol: 1 as const }, brief);
  wire.get.mockResolvedValue(
    analysisDetail(
      {
        ...analysisWorkflow,
        template: locked,
        baseTemplate: locked,
        artifacts: [{ ref: brief, value: {} }],
      },
      1
    )
  );
  wire.act.mockResolvedValue(analysisDetail(analysisWorkflow, 2));
  await render();

  const diagram = page.getByRole('tablist', { name: '需求步骤' });
  const controls = page.getByRole('group', { name: '需求分析操作' });
  const start = controls.getByRole('button', { name: '启动分析' });
  await expect
    .element(diagram.getByRole('tab', { name: '需求分析' }))
    .toHaveAttribute('aria-selected', 'true');
  await expect.element(diagram.getByRole('tab', { name: '归档' })).toBeDisabled();
  await expect.element(start).toBeEnabled();
  const composer = controls.getByRole('textbox', { name: '补充澄清' });
  await expect.element(composer).toBeVisible();
  await expect.element(composer).toHaveAttribute('readonly');
  expect(
    diagram.element().compareDocumentPosition(controls.element()) & Node.DOCUMENT_POSITION_FOLLOWING
  ).not.toBe(0);
  expect(wire.act).not.toHaveBeenCalled();
  await act(async () => start.click());
  expect(wire.act.mock.calls[0]?.[0].action).toEqual({ kind: 'start', nodeId: analysisNode.id });
});

it('fixes v3 controls at the top, reviews the latest draft, and advances only after renewed review and sign-off', async () => {
  const locked = { ...createDefaultTemplate(), protocol: 1 as const };
  const state = { ...analysisWorkflow, template: locked, baseTemplate: locked };
  const body = Array.from({ length: 35 }, (_, i) => `取消条件 ${i + 1}。`).join('\n\n');
  const markdown = `# 需求草稿一\n\n${body}`;
  const edited = `# 需求草稿一 已更新\n\n${body}`;
  const clarified = `${edited}\n\n重复请求应返回原取消结果。`;
  const rules = ['范围清楚', '处理重复提交'];
  const checkpointValue = {
    documentInstructions: requirementAnalysisHarness,
    canRevise: true,
    round: 0,
    qualityGate: rules,
    suggestion: { ...firstAnalysis, markdown },
  };
  const failedReport: Json = {
    rules,
    result: {
      summary: '还有一条规则未通过',
      checks: [
        { ruleIndex: 0, passed: true, score: 90, evidence: '只覆盖未支付订单' },
        {
          ruleIndex: 1,
          passed: false,
          score: 45,
          evidence: '没有写重复操作',
          suggestion: '说明重复取消的行为',
        },
      ],
    },
  };
  const passedReport = {
    rules,
    result: {
      summary: '所有规则通过',
      goals: ['取消条件 1。'],
      successCriteria: ['取消条件 2。'],
      outOfScope: [],
      checks: [
        { ruleIndex: 0, passed: true, score: 96, evidence: '只覆盖未支付订单' },
        { ruleIndex: 1, passed: true, score: 100, evidence: '规定了重复请求的返回值' },
      ],
    },
  };
  const initial = analysisWaiting({ state, requestId: 'quality-form-1', checkpointValue });
  const afterSave = {
    ...checkpointValue,
    suggestion: { ...firstAnalysis, markdown: edited },
  };
  const saved = analysisWaiting({ state, requestId: 'quality-form-2', checkpointValue: afterSave });
  const working = analysisWaiting({
    state,
    requestId: 'quality-job',
    checkpointValue: { ...afterSave, qualityReviewPending: true },
    job: true,
  });
  const failed = analysisWaiting({
    state,
    requestId: 'quality-form-3',
    checkpointValue: { ...afterSave, qualityReview: failedReport, qualityReviewAttempted: true },
  });
  const passing = analysisWaiting({
    state,
    requestId: 'quality-pass-1',
    checkpointValue: { ...afterSave, qualityReview: passedReport, qualityReviewAttempted: true },
  });
  const revised = {
    ...afterSave,
    suggestion: { ...firstAnalysis, markdown: clarified },
    qualityReviewAttempted: true,
  } satisfies Json;
  const afterClarification = analysisWaiting({
    state,
    requestId: 'quality-form-4',
    checkpointValue: revised,
  });
  const passingAfterClarification = analysisWaiting({
    state,
    requestId: 'quality-pass-2',
    checkpointValue: { ...revised, qualityReview: passedReport },
  });
  const formal = analysisDelivered(analysisAttempt.id);
  const proof: Ref = {
    kind: 'ply.requirements.quality',
    schemaVersion: 1,
    id: 'proof',
    revision: '1',
  };
  const delivered = {
    ...formal,
    template: locked,
    baseTemplate: locked,
    deliveries: formal.deliveries.map((delivery) => ({
      ...delivery,
      outputs: { ...delivery.outputs, quality: [proof] },
    })),
    artifacts: [
      {
        ref: analysisRef,
        value: {
          ...firstAnalysis,
          markdown: clarified,
        },
      },
      { ref: proof, value: { ...passedReport, document: analysisRef } },
    ],
  };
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
  const ack = deferred<WorkbenchDetail>();
  const detailFor = (step: WorkflowState, revision: number) => ({
    ...analysisDetail(step, revision),
    stage: step === accepted ? '技术方案' : '需求分析',
  });
  wire.get.mockResolvedValue(detailFor(initial, 1));
  wire.act
    .mockImplementationOnce(async () => {
      const detail = await ack.promise;
      wire.get.mockResolvedValue(detail);
      return detail;
    })
    .mockImplementationOnce(async () => {
      const detail = detailFor(working, 3);
      wire.get.mockResolvedValue(detail);
      return detail;
    })
    .mockImplementationOnce(async () => {
      const detail = detailFor(passing, 5);
      wire.get.mockResolvedValue(detail);
      return detail;
    })
    .mockImplementationOnce(async () => {
      const detail = detailFor(afterClarification, 6);
      wire.get.mockResolvedValue(detail);
      return detail;
    })
    .mockImplementationOnce(async () => {
      const detail = detailFor(passingAfterClarification, 7);
      wire.get.mockResolvedValue(detail);
      return detail;
    })
    .mockImplementationOnce(async () => {
      const detail = detailFor(accepted, 8);
      wire.get.mockResolvedValue(detail);
      return detail;
    });
  container.className = 'emlight bg-background text-foreground';
  container.style.cssText = 'width: 900px; max-width: 100%; height: 420px';
  await page.viewport(950, 600);
  await render();

  const panel = page.getByRole('tabpanel', { name: '需求分析' });
  const diagram = page.getByRole('tablist', { name: '需求步骤' });
  const editor = panel.getByRole('textbox', { name: 'Markdown 正文' });
  const composer = page.getByRole('textbox', { name: '补充澄清' });
  const startReview = page.getByRole('button', { name: '开始验收', exact: true });
  const sign = page.getByRole('button', { name: '签收', exact: true });
  const next = page.getByRole('tab', { name: '技术方案' });
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByRole('button', { name: '发送', exact: true })).toBeVisible();
  await expect.element(startReview).toBeEnabled();
  await expect.element(sign).not.toBeInTheDocument();
  await expect.element(next).toBeDisabled();

  const scrollHost = panel.element().closest('.overflow-y-auto');
  if (!(scrollHost instanceof HTMLElement)) throw new Error('未找到正文滚动容器');
  expect(scrollHost.contains(composer.element())).toBe(false);
  const diagramPosition = diagram.element().getBoundingClientRect();
  const composerPosition = composer.element().getBoundingClientRect();
  scrollHost.scrollTop = scrollHost.scrollHeight;
  expect(scrollHost.scrollTop).toBeGreaterThan(0);
  expect(diagram.element().getBoundingClientRect().top).toBe(diagramPosition.top);
  expect(composer.element().getBoundingClientRect().top).toBe(composerPosition.top);
  expect(composerPosition.top).toBeGreaterThanOrEqual(diagramPosition.bottom);
  expect(composerPosition.bottom).toBeLessThanOrEqual(scrollHost.getBoundingClientRect().top);

  await appendToRequirementHeading(' 已更新');
  await vi.waitFor(() => expect(wire.act).toHaveBeenCalledOnce());
  await act(async () => startReview.click());
  expect(wire.act).toHaveBeenCalledOnce();
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  await act(async () => ack.resolve(detailFor(saved, 2)));
  await vi.waitFor(() =>
    expect(wire.act.mock.calls[1]?.[0].action).toMatchObject({
      kind: 'resume',
      requestId: 'quality-form-2',
      value: { kind: 'review-quality', markdown: edited },
    })
  );
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  await expect.element(composer).toHaveAttribute('readonly');
  await expect.element(sign).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '结束澄清' })).not.toBeInTheDocument();

  wire.get.mockResolvedValue(detailFor(failed, 4));
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  const reportHeading = panel.getByRole('heading', { name: '验收结果' });
  const overall = panel.getByRole('complementary', { name: '整体验收' });
  const rereview = page.getByRole('button', { name: '重新验收', exact: true });
  await expect.element(reportHeading).toBeVisible();
  await expect.element(panel.getByText(/说明重复取消的行为/)).toBeVisible();
  await expect.element(panel.getByText('45/100', { exact: true })).toBeVisible();
  const ruleResults = panel.getByRole('region', { name: '逐项验收结果' });
  const [firstRule, secondRule] = ruleResults.getByRole('listitem').elements();
  const firstBounds = firstRule.getBoundingClientRect();
  const secondBounds = secondRule.getBoundingClientRect();
  expect(firstBounds.left).toBe(secondBounds.left);
  expect(secondBounds.top).toBeGreaterThanOrEqual(firstBounds.bottom);
  expect(overall.element().getBoundingClientRect().left).toBeGreaterThan(firstBounds.right);
  expect(
    reportHeading.element().compareDocumentPosition(editor.element()) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).not.toBe(0);
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  await expect.element(sign).not.toBeInTheDocument();
  await expect.element(next).toBeDisabled();

  await act(async () => rereview.click());
  await expect.element(sign).toBeEnabled();
  await expect.element(composer).not.toHaveAttribute('readonly');
  await expect.element(next).toBeDisabled();
  await act(async () => composer.fill('补充重复提交时的行为'));
  const sendClarification = page.getByRole('button', { name: '发送', exact: true });
  expect(sendClarification.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    sign.element().getBoundingClientRect().left
  );
  await act(async () => sendClarification.click());
  expect(wire.act.mock.calls[3]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'quality-pass-1',
    value: { kind: 'revise', feedback: '补充重复提交时的行为' },
  });
  await expect.element(reportHeading).not.toBeInTheDocument();
  await expect.element(composer).toHaveValue('');
  await expect.element(sign).not.toBeInTheDocument();
  await expect.element(next).toBeDisabled();
  await act(async () => rereview.click());
  expect(wire.act.mock.calls[4]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'quality-form-4',
    value: { kind: 'review-quality', markdown: clarified },
  });
  await expect.element(sign).toBeEnabled();
  const captureDir = import.meta.env.VITE_PLY_REQUIREMENT_DETAIL_CAPTURE_DIR;
  if (captureDir) {
    container.style.height = '550px';
    scrollHost.scrollTop = 0;
    await Promise.all(
      sign
        .element()
        .getAnimations()
        .map((animation) => animation.finished)
    );
    await page.screenshot({
      element: container,
      path: `${captureDir}/requirement-quality-pass.png`,
    });
  }
  await act(async () => sign.click());
  expect(wire.act.mock.calls[5]?.[0].action).toMatchObject({
    kind: 'resume',
    requestId: 'quality-pass-2',
    value: { kind: 'sign-quality' },
  });
  await expect.element(next).toHaveAttribute('aria-selected', 'true');
  // The next stage starts in the fixed action bar, before any body is generated.
  await expect
    .element(
      page.getByRole('group', { name: '技术方案操作' }).getByRole('button', { name: '启动设计' })
    )
    .toBeVisible();
  await expect.element(sign).not.toBeInTheDocument();
});

const technicalNode: TemplateNode = {
  ...node,
  id: 'design-document',
  type: 'ply.technical-design',
  version: TECHNICAL_DESIGN_QUALITY_VERSION,
  deps: [{ nodeId: analysisNode.id, gate: 'accepted' }],
  inputs: { requirements: [{ kind: 'output', nodeId: analysisNode.id, port: 'document' }] },
};
const downstreamTest: TemplateNode = {
  ...node,
  id: 'test-document',
  type: 'ply.test-design',
  deps: [{ nodeId: technicalNode.id, gate: 'accepted' }],
  inputs: { technical: [{ kind: 'output', nodeId: technicalNode.id, port: 'document' }] },
};

function technicalWorkflow() {
  const technicalScope = { ...template, nodes: [analysisNode, technicalNode, downstreamTest] };
  return {
    ...analysisDelivered(analysisAttempt.id),
    template: technicalScope,
    baseTemplate: technicalScope,
    decisions: [
      {
        kind: 'accepted' as const,
        ownerId: 'owner',
        deliveryId: analysisDelivery.id,
        nodeId: analysisNode.id,
        note: '',
        createdAt: analysisDelivery.createdAt,
      },
    ],
  };
}

it('starts the technical authoring job only from its fixed action bar', async () => {
  const state = technicalWorkflow();
  const detail = makeDetail(state);
  wire.get.mockResolvedValue(detail);
  const pending = analysisWaiting({
    state,
    nodeId: technicalNode.id,
    attemptId: 'technical-attempt',
    requestId: 'technical-draft-job',
    checkpointValue: { documentInstructions: '', round: 0, canRevise: true },
    job: true,
  });
  wire.act.mockImplementation(async () => {
    const next = { ...makeDetail(pending), revision: 2 };
    wire.get.mockResolvedValue(next);
    return next;
  });
  await render();

  const technical = page.getByRole('tab', { name: '技术方案', exact: true });
  await expect.element(technical).toBeEnabled();
  await expect.element(page.getByRole('tab', { name: '测试方案' })).toBeDisabled();
  await act(async () => page.getByRole('tab', { name: '需求分析' }).click());
  await act(async () => technical.click());
  expect(wire.act).not.toHaveBeenCalled();

  const controls = page.getByRole('group', { name: '技术方案操作' });
  const start = controls.getByRole('button', { name: '启动设计' });
  await expect.element(start).toBeEnabled();
  await act(async () => start.click());
  expect(wire.act.mock.calls[0]?.[0].action).toEqual({ kind: 'start', nodeId: technicalNode.id });
  await expect.element(controls.getByText('正在生成技术文档…')).toBeVisible();
  await expect
    .element(page.getByRole('region', { name: '技术文档草稿' }).getByRole('textbox'))
    .toHaveAttribute('aria-readonly', 'true');
  await expect.element(controls.getByRole('button', { name: '停止' })).toBeVisible();
});

it('edits technical Markdown, requires review again, and signs off the technical delivery', async () => {
  const state = technicalWorkflow();
  const markdown = '# 取消订单技术方案\n\n取消操作使用相同幂等键。';
  const edited = '# 取消订单技术方案 已修订\n\n取消操作使用相同幂等键。';
  const rules = ['说明重复取消时的接口行为'];
  const technical = {
    summary: '取消操作使用相同幂等键。',
    modules: [{ repositoryId: 'api', path: '.', description: '取消操作使用相同幂等键。' }],
    interfaces: [{ id: 'cancel', title: '取消订单', contract: '取消操作使用相同幂等键。' }],
  };
  const qualityReview = {
    rules,
    result: {
      summary: '说明了如何保持接口幂等',
      checks: [{ ruleIndex: 0, score: 96, passed: true, evidence: '取消操作使用相同幂等键。' }],
      technical,
    },
  };
  function waiting(requestId: string, body: string, passed: boolean) {
    return analysisWaiting({
      state,
      nodeId: technicalNode.id,
      attemptId: 'technical-attempt',
      formKind: TECHNICAL_ANALYSIS_FORM_KIND,
      requestId,
      checkpointValue: {
        documentInstructions: '',
        canRevise: true,
        round: 0,
        suggestion: { kind: 'technical', markdown: body, questions: [] },
        qualityGate: rules,
        qualityReviewAttempted: true,
        ...(passed && { qualityReview }),
      },
    });
  }
  const initial = waiting('technical-passed-old', markdown, true);
  const saved = waiting('technical-saved', edited, false);
  const reviewed = waiting('technical-passed-current', edited, true);
  const doc: Ref = { kind: 'technical.doc', schemaVersion: 1, id: 'technical-doc', revision: '1' };
  const proof: Ref = { ...doc, kind: TECHNICAL_QUALITY_PROOF_KIND, id: 'technical-proof' };
  const delivery = {
    ...analysisDelivery,
    id: 'technical-delivery',
    attemptId: 'technical-attempt',
    nodeId: technicalNode.id,
    outputs: { document: [doc], quality: [proof] },
  };
  const signed: WorkflowState = {
    ...reviewed,
    attempts: reviewed.attempts.map((attempt) =>
      attempt.id === delivery.attemptId
        ? { ...attempt, status: 'delivered', waiting: undefined, deliveryId: delivery.id }
        : attempt
    ),
    selected: { ...state.selected, [technicalNode.id]: delivery.id },
    deliveries: [...state.deliveries, delivery],
    decisions: [
      ...state.decisions,
      { ...state.decisions[0], nodeId: technicalNode.id, deliveryId: delivery.id },
    ],
    artifacts: [
      ...state.artifacts,
      { ref: doc, value: { ...technical, markdown: edited, questions: [] } },
      { ref: proof, value: { ...qualityReview, document: doc } },
    ],
  };
  wire.get.mockResolvedValue(makeDetail(initial));
  const transition = (next: WorkflowState, revision: number) => async () => {
    const detail = { ...makeDetail(next), revision };
    wire.get.mockResolvedValue(detail);
    return detail;
  };
  wire.act
    .mockImplementationOnce(transition(saved, 2))
    .mockImplementationOnce(transition(reviewed, 3))
    .mockImplementationOnce(transition(signed, 4));
  await render();

  const controls = page.getByRole('group', { name: '技术方案操作' });
  const acceptance = page.getByRole('region', { name: '逐项验收结果' });
  const sign = controls.getByRole('button', { name: '签收', exact: true });
  const downstream = page.getByRole('tab', { name: '测试方案' });
  await expect.element(acceptance.getByText(rules[0])).toBeVisible();
  await expect.element(sign).toBeEnabled();
  await expect.element(downstream).toBeDisabled();
  await appendToRequirementHeading(' 已修订', '取消订单技术方案', '技术文档草稿');

  await vi.waitFor(() => expect(wire.act).toHaveBeenCalledOnce());
  await expect.element(sign).not.toBeInTheDocument();
  await expect.element(downstream).toBeDisabled();
  expect(wire.act.mock.calls[0]?.[0].action).toMatchObject({
    kind: 'resume',
    nodeId: technicalNode.id,
    requestId: 'technical-passed-old',
    value: { kind: 'save', markdown: edited },
  });

  const review = controls.getByRole('button', { name: '重新验收' });
  await expect.element(review).toBeEnabled();
  await act(async () => review.click());
  expect(wire.act.mock.calls[1]?.[0].action).toMatchObject({
    kind: 'resume',
    nodeId: technicalNode.id,
    requestId: 'technical-saved',
    value: { kind: 'review-quality', markdown: edited },
  });
  await expect.element(sign).toBeEnabled();
  await expect.element(downstream).toBeDisabled();
  await act(async () => sign.click());
  expect(wire.act.mock.calls[2]?.[0].action).toMatchObject({
    kind: 'resume',
    nodeId: technicalNode.id,
    requestId: 'technical-passed-current',
    value: { kind: 'sign-quality' },
  });
  await expect.element(downstream).toHaveAttribute('aria-selected', 'true');
  await act(async () => page.getByRole('tab', { name: '技术方案' }).click());
  const deliveryPanel = page.getByRole('article', { name: '当前交付' });
  await expect.element(deliveryPanel.getByText('负责人已签收')).toBeVisible();
  await expect.element(deliveryPanel.getByText('96/100')).toBeVisible();
  await expect.element(deliveryPanel.getByRole('button', { name: '下载 .md' })).toBeVisible();

  // An older signed delivery must not hide recovery for a paused revision.
  const pendingRevision = analysisWaiting({
    state: signed,
    nodeId: technicalNode.id,
    attemptId: 'paused-revision',
    requestId: 'revision-job',
    checkpointValue: { documentInstructions: '', canRevise: true, round: 0 },
    job: true,
  });
  const paused: WorkflowState = {
    ...pendingRevision,
    attempts: pendingRevision.attempts.map((attempt) =>
      attempt.id === 'paused-revision' ? { ...attempt, status: 'paused' } : attempt
    ),
  };
  wire.get.mockResolvedValue({ ...makeDetail(paused), revision: 5 });
  await act(async () => wire.subscribe.mock.calls[0]?.[1].onEvent());
  const recover = controls.getByRole('button', { name: '重试', exact: true });
  await expect.element(recover).toBeEnabled();
  wire.act.mockImplementationOnce(transition(pendingRevision, 6));
  await act(async () => recover.click());
  expect(wire.act.mock.calls[3]?.[0].action).toEqual({ kind: 'recover' });
});
