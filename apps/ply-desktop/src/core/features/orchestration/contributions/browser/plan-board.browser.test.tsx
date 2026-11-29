import '@tooling/vitest/desktop-styles';
import type { SessionSummary } from '@ply/core/runtimes/acp/api/client';
import type { LiveUpdate } from '@ply/wire/rpc';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import {
  createDefaultState,
  createProjectRequirement,
  defaultExecution,
  type ProjectRequirementsState,
  type RequirementIntakeJob,
} from '../../api/model';
import type { OrchestrationRunInput } from '../../browser/runtime';
import { PlanBoard } from './plan-board';
import { projectRequirementsKey } from './use-project-requirements';
import { workbenchRequirementsKey } from './use-workbench-requirements';

const mock = vi.hoisted(() => ({
  openConversation: vi.fn(),
  focus: vi.fn(),
  navigate: vi.fn(),
  events: vi.fn(),
  sessionList: vi.fn(),
  load: vi.fn(),
  start: vi.fn(),
  pause: vi.fn(),
  pauseRun: vi.fn(),
  finish: vi.fn(),
  retryIntake: vi.fn(),
  deleteRequirement: vi.fn(),
  requirementEvents: vi.fn(),
  bindConversation: vi.fn(),
  run: vi.fn<(input: OrchestrationRunInput) => Promise<void>>(),
  watch: vi.fn(),
  unavailable: false,
}));
vi.mock('../../api/client', () => ({
  getOrchestrationClient: async () => ({ ...mock, events: { subscribe: mock.requirementEvents } }),
}));
vi.mock('@core/features/conversations/api/browser/client', () => ({
  getConversationsClient: async () => ({
    events: { subscribe: mock.events },
    acp: { sessions: { state: mock.sessionList } },
    getConversationsForProject: async () => [],
  }),
}));
vi.mock('@core/features/workbench/contributions/browser/focus-task-conversation', () => ({
  focusTaskConversation: mock.focus,
}));
vi.mock('../../browser/runtime', () => ({
  startOrchestrationRun: mock.run,
  pauseOrchestrationRun: mock.pauseRun,
  OrchestrationDeliveryUnknownError: class extends Error {},
}));
vi.mock('../../browser/attempt-events', () => ({
  watchOrchestrationAttempt: mock.watch,
  pruneOrchestrationAttempts: vi.fn(),
}));
vi.mock('@core/features/orchestration/browser/use-installed-task-agents', () => ({
  useInstalledTaskAgents: () => new Set(['codex']),
}));
vi.mock('@core/manifests/browser/project-availability-ui', () => ({
  projectAvailabilityUi: {
    getLiveActionDisabledReason: () => (mock.unavailable ? '项目不在线。' : null),
  },
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useNavigate: () => ({ navigate: mock.navigate }),
}));
let host: HTMLDivElement, root: Root, client: QueryClient;
let sessionList: ReturnType<typeof createSessionList>;

function createSessionList() {
  let data: Record<string, SessionSummary> = {};
  let sequence = 0;
  let subscriber: ((update: LiveUpdate) => void) | undefined;
  return {
    handle: {
      topic: 'test-acp-sessions',
      snapshot: async () => ({ generation: 1, sequence, timestamp: 0, data }),
      async attach(onChange: (update: LiveUpdate) => void) {
        subscriber = onChange;
        return () => {
          subscriber = undefined;
        };
      },
    },
    publish(next: Record<string, SessionSummary>) {
      data = next;
      subscriber?.({
        generation: 1,
        sequence: ++sequence,
        baseSequence: sequence - 1,
        timestamp: 0,
        delta: [{ op: 'replace', path: [], value: data }],
      });
    },
  };
}

function summary(conversationId: string, input: Partial<SessionSummary>): SessionSummary {
  return {
    conversationId,
    providerId: 'codex',
    lifecycle: 'working',
    isGenerating: true,
    lastStopReason: null,
    lastTurnErrored: false,
    pendingPermissionCount: 0,
    backgroundAgentCount: 0,
    queuedPromptCount: 0,
    title: null,
    updatedAt: 0,
    ...input,
  };
}

function notify(status: string, seen = true) {
  const { onEvent } = mock.events.mock.calls.at(-1)![1];
  return act(async () =>
    onEvent({
      type: 'agent-status-changed',
      projectId: 'p',
      taskId: 'task-a',
      conversationId: 'chat-b',
      status,
      seen,
    })
  );
}

async function renderBoard(requirementId?: string, onDeleted?: () => void) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PlanBoard projectId="p" requirementId={requirementId} onDeleted={onDeleted} />
      </QueryClientProvider>
    )
  );
}
function createState(): ProjectRequirementsState {
  return { ...createDefaultState(), plans: [] };
}
const designTab = () => page.getByRole('tab', { name: /^设计技术方案/ });
const openDesignTab = () => act(async () => designTab().click());
const click = () =>
  act(async () => page.getByRole('button', { name: '执行', exact: true }).first().click());
beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mock.unavailable = false;
  sessionList = createSessionList();
  mock.sessionList.mockReturnValue(sessionList.handle);
  const state = createState(),
    plan = createProjectRequirement(state, {
      id: 'plan-a',
      projectId: 'p',
      sourceBranch: { type: 'local', branch: 'main' },
      title: '索引需求',
      requirement: '实现索引',
      templateId: state.templates[0].id,
    });
  plan.nodes[1].taskId = 'child-b';
  plan.nodes[1].conversationId = 'chat-b';
  state.plans.push(plan);
  mock.events.mockResolvedValue(() => {});
  mock.requirementEvents.mockResolvedValue(() => {});
  mock.openConversation.mockResolvedValue({ taskId: 'child-a', conversationId: 'chat-a' });
  mock.load.mockResolvedValue(state);
  const claimed = structuredClone(state);
  claimed.plans[0].nodes[0].attemptId = 'attempt-a';
  claimed.plans[0].nodes[0].taskId = 'child-a';
  claimed.plans[0].nodes[0].status = 'running';
  mock.start.mockResolvedValue(claimed);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient();
  await renderBoard();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
});
it('dispatches only on explicit execution, and binds the run before delivering the prompt', async () => {
  mock.run.mockImplementation(async (input) => {
    expect(input.prompt).toContain('实现索引');
    expect(input.taskId).toBe('child-a');
    await input.beforeSend?.();
    expect(mock.watch).toHaveBeenCalled();
  });
  expect(mock.start).not.toHaveBeenCalled();
  await click();
  expect(mock.run).toHaveBeenCalledTimes(1);
  expect(mock.bindConversation).toHaveBeenCalledWith(
    expect.objectContaining({ conversationId: 'attempt-a' })
  );
});
it('releases an unbound claim after a definite launch failure', async () => {
  mock.run.mockRejectedValue(new Error('provider unavailable'));
  await click();
  expect(mock.finish).toHaveBeenCalledWith(
    expect.objectContaining({ success: false, attemptId: 'attempt-a' })
  );
  expect(mock.finish.mock.calls[0][0]).not.toHaveProperty('conversationId');
  await expect.element(page.getByRole('alert')).toHaveTextContent('provider unavailable');
});

const intakeJob = {
  id: '824f024e-33e6-46db-b7de-0aec9a933834',
  title: '索引太慢',
  requirement: '让索引建立更快',
  templateId: 'idea',
  execution: defaultExecution(),
};

it('shows a submitted Agent task before any worktree exists and lets users retry failures', async () => {
  const state = {
    ...createDefaultState(),
    intakes: [{ ...intakeJob, status: 'running' as const }],
  };
  const failed = {
    ...state,
    intakes: [{ ...intakeJob, status: 'failed' as const, error: 'Agent 未返回有效结果' }],
  };
  const show = async (snapshot: typeof state | typeof failed) =>
    act(async () => {
      mock.load.mockResolvedValue(snapshot);
      client.setQueryData(['orchestration', 'p'], snapshot);
    });
  const job = page
    .getByRole('region', { name: '索引太慢' })
    .getByRole('group', { name: '需求分析 Agent 任务' });
  await show(state);
  await expect.element(job.getByText('分析中')).toBeVisible();
  await expect.element(page.getByText('暂无需求计划')).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '打开工作区' })).not.toBeInTheDocument();

  await show(failed);
  await expect.element(job.getByRole('alert')).toHaveTextContent('Agent 未返回有效结果');
  mock.retryIntake.mockImplementation(async () => {
    mock.load.mockResolvedValue(state);
  });
  await act(async () => job.getByRole('button', { name: '重试需求分析' }).click());
  expect(mock.retryIntake).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    intakeId: intakeJob.id,
  });
  await expect.element(job.getByText('分析中')).toBeVisible();
});

it('preserves the generated title and branch when saving the requirement fails', async () => {
  const result = { title: '加速索引构建', branch: '261127-feat-speed-up-index' };
  const state = {
    ...createDefaultState(),
    intakes: [
      {
        ...intakeJob,
        status: 'failed' as const,
        phase: 'provision' as const,
        result,
        error: '工作树创建失败',
      },
    ],
  };
  await act(async () => {
    client.setQueryData(['orchestration', 'p'], state);
  });
  const analysis = page.getByRole('group', { name: '需求分析 Agent 任务' });
  await expect.element(analysis.getByText('保存需求失败')).toBeVisible();
  await expect.element(analysis.getByText(result.branch)).toBeVisible();
  await expect.element(analysis.getByRole('button', { name: '重试保存需求' })).toBeEnabled();
  await expect
    .element(analysis.getByRole('button', { name: '重试需求分析' }))
    .not.toBeInTheDocument();
});

it('keeps completed analysis results on their requirement without a duplicate card', async () => {
  const state = createState();
  const result = { title: '加速索引构建', branch: '261127-feat-speed-up-index' };
  const job: RequirementIntakeJob = {
    ...intakeJob,
    status: 'completed',
    result,
    planId: 'plan-a',
  };
  state.plans.push({
    ...createProjectRequirement(state, {
      id: 'plan-a',
      projectId: 'p',
      sourceBranch: { type: 'local', branch: 'release/original' },
      title: result.title,
      templateId: job.templateId,
      requirement: job.requirement,
    }),
  });
  await act(async () => {
    client.setQueryData(['orchestration', 'p'], { ...state, intakes: [job] });
  });
  const card = page.getByRole('region', { name: result.title });
  const header = card.element().querySelector(':scope > header');
  expect(header && getComputedStyle(header).borderBottomWidth).toBe('0px');
  const analysis = card.getByRole('group', { name: '需求分析 Agent 任务' });
  await expect.element(analysis.getByText('已完成')).toBeVisible();
  await expect.element(analysis.getByText('任务标题：' + result.title)).toBeVisible();
  await expect.element(analysis.getByText(result.branch)).toBeVisible();
  await expect.element(card.getByText('原始分支：release/original')).toBeVisible();
  await expect.element(page.getByRole('region', { name: intakeJob.title })).not.toBeInTheDocument();
});

it('uses one accessible tab per legacy step in dependency order and shows its direct prerequisites', async () => {
  const state: ProjectRequirementsState = structuredClone(await mock.load());
  state.plans[0].nodes.reverse();
  mock.load.mockResolvedValue(state);
  await act(async () => client.setQueryData(projectRequirementsKey('p'), state));

  host.style.width = '540px';
  const list = page.getByRole('tablist', { name: '需求步骤' });
  const first = list.getByRole('tab', { name: '明确目标与验收条件' });
  const design = designTab();
  await expect.element(first).toHaveAttribute('aria-selected', 'true');
  expect(
    list
      .getByRole('tab')
      .elements()
      .map((tab) => tab.textContent)
  ).toEqual([
    '明确目标与验收条件',
    '设计技术方案',
    '实现需求',
    '验证验收用例',
    '审查改动',
    '准备发布清单',
  ]);
  expect(page.getByRole('tabpanel').elements()).toHaveLength(1);
  expect(host.scrollWidth).toBe(host.clientWidth);

  await act(async () => {
    first.element().focus();
    await userEvent.keyboard('{ArrowRight}');
  });
  await expect.element(design).toHaveAttribute('aria-selected', 'true');
  expect(document.activeElement).toBe(design.element());
  const panel = page.getByRole('tabpanel', { name: '设计技术方案' });
  await expect.element(panel.getByText('前置步骤')).toBeVisible();
  await expect.element(panel.getByText('明确目标与验收条件')).toBeVisible();
  await expect.element(panel.getByText('等待依赖')).toBeVisible();
  await expect
    .element(page.getByRole('tabpanel', { name: '明确目标与验收条件' }))
    .not.toBeInTheDocument();

  await act(async () => list.getByRole('tab', { name: '准备发布清单' }).click());
  await expect
    .element(
      page.getByRole('tabpanel', { name: '准备发布清单' }).getByText('审查改动、验证验收用例')
    )
    .toBeVisible();
  expect(mock.start).not.toHaveBeenCalled();
  expect(mock.openConversation).not.toHaveBeenCalled();
});

it('opens the matching chat without dispatching; live requests highlight only the requesting conversation', async () => {
  const button = page.getByRole('button', { name: '打开对话：明确目标与验收条件' });
  await act(async () => button.click());
  expect(mock.openConversation).toHaveBeenCalledWith({
    projectId: 'p',
    graphId: 'plan-a',
    nodeId: 'analysis',
  });
  expect(mock.focus).toHaveBeenCalledWith('p', 'child-a', 'chat-a', expect.any(Function));
  expect(mock.start).not.toHaveBeenCalled();
  await notify('awaiting-input');
  await expect.element(page.getByRole('tab', { name: '设计技术方案 待输入' })).toBeVisible();
  await expect
    .element(page.getByRole('tab', { name: '明确目标与验收条件' }))
    .toHaveAttribute('aria-selected', 'true');
  await openDesignTab();
  const permission = page.getByRole('button', { name: '打开对话：设计技术方案，需要你输入' });
  await expect.element(permission).toBeVisible();

  await act(async () =>
    sessionList.publish({ 'chat-b': summary('chat-b', { pendingPermissionCount: 1 }) })
  );
  await notify('working');
  await expect.element(permission).toBeVisible();
  expect(host.querySelectorAll('[aria-label*="需要你输入"]')).toHaveLength(1);
  await expect.element(page.getByRole('button', { name: /回答问询/ })).not.toBeInTheDocument();
  await act(async () => sessionList.publish({ 'chat-b': summary('chat-b', {}) }));
  await expect.element(permission).not.toBeInTheDocument();
});

it('pauses the running node from its own tab', async () => {
  const running: ProjectRequirementsState = structuredClone(await mock.load());
  Object.assign(running.plans[0].nodes[1], { status: 'running', attemptId: 'design-attempt' });
  mock.load.mockResolvedValue(running);
  await act(async () => client.setQueryData(projectRequirementsKey('p'), running));
  await openDesignTab();

  await act(async () => page.getByRole('button', { name: '暂停', exact: true }).click());
  expect(mock.pauseRun).toHaveBeenCalledExactlyOnceWith('design-attempt');
  expect(mock.pause).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    graphId: 'plan-a',
    nodeId: 'design',
    attemptId: 'design-attempt',
    conversationId: 'chat-b',
  });
  expect(mock.start).not.toHaveBeenCalled();
});

it('opens only the conversation asking a question and keeps it pending until resolved', async () => {
  const key = ['orchestration', 'p'];
  const running = structuredClone(client.getQueryData<ProjectRequirementsState>(key)!);
  running.plans[0].nodes[1].status = 'running';
  mock.load.mockResolvedValue(running);
  await act(async () => {
    client.setQueryData(key, running);
  });

  const other = summary('other-chat', { pendingInputRequestCount: 1 });
  const question = page.getByRole('button', { name: '回答问询：设计技术方案' });
  expect(mock.sessionList).toHaveBeenCalledExactlyOnceWith(
    { host: 'local:local', projectId: 'p' },
    'list'
  );
  await act(async () =>
    sessionList.publish({
      'chat-b': summary('chat-b', { pendingInputRequestCount: 1 }),
      'other-chat': other,
    })
  );
  await notify('awaiting-input', false);
  await expect.element(page.getByRole('tab', { name: '设计技术方案 问询' })).toBeVisible();
  await openDesignTab();
  await expect.element(question).toBeVisible();
  await expect.element(page.getByText('有问询待回答')).toBeVisible();
  expect(host.querySelectorAll('[aria-label^="回答问询："]')).toHaveLength(1);
  expect(host.querySelectorAll('[aria-label*="需要你输入"]')).toHaveLength(0);

  mock.openConversation.mockResolvedValueOnce({ taskId: 'child-b', conversationId: 'chat-b' });
  await act(async () => question.click());
  expect(mock.navigate).toHaveBeenCalledExactlyOnceWith(
    taskViewDef({ projectId: 'p', taskId: 'child-b' })
  );
  expect(mock.focus).toHaveBeenCalledExactlyOnceWith(
    'p',
    'child-b',
    'chat-b',
    expect.any(Function)
  );
  expect(mock.openConversation).toHaveBeenCalledTimes(1);
  expect(mock.start).not.toHaveBeenCalled();
  await notify('awaiting-input', true);
  await expect.element(question).toBeVisible();

  // Returning from the detail page must restore the pending card from the live snapshot.
  await act(async () => root.render(null));
  await renderBoard();
  await expect.element(page.getByRole('tab', { name: '设计技术方案 问询' })).toBeVisible();
  await openDesignTab();
  await expect.element(question).toBeVisible();

  // A delayed awaiting-input event from the status bridge must not reappear as permission.
  await notify('awaiting-input');
  await act(async () =>
    sessionList.publish({
      'chat-b': summary('chat-b', { pendingInputRequestCount: 0 }),
      'other-chat': other,
    })
  );
  await expect.element(question).not.toBeInTheDocument();
  await expect.element(page.getByText('有问询待回答')).not.toBeInTheDocument();
  expect(host.querySelectorAll('[aria-label*="需要你输入"]')).toHaveLength(0);
  await expect
    .element(page.getByRole('tabpanel', { name: '设计技术方案' }).getByText('执行中'))
    .toBeVisible();
});

it('leaves the board readable without allowing offline worktree creation', async () => {
  await act(async () => root.render(null));
  mock.unavailable = true;
  await renderBoard();
  await expect.element(page.getByText('原始分支：main')).toBeVisible();
  await expect.element(page.getByText(/项目不在线/)).toBeVisible();
  await expect
    .element(page.getByRole('button', { name: '执行', exact: true }).first())
    .toBeDisabled();
  await expect
    .element(page.getByRole('button', { name: '打开对话：明确目标与验收条件' }))
    .toBeDisabled();
  await expect.element(page.getByRole('button', { name: '删除需求', exact: true })).toBeEnabled();
});

it('deletes only the opened legacy requirement after confirmation and refreshes the dock', async () => {
  const onDeleted = vi.fn();
  await renderBoard('plan-a', onDeleted);
  client.setQueryData(workbenchRequirementsKey, ['previous']);
  mock.deleteRequirement.mockImplementation(async () => mock.load.mockResolvedValue(createState()));
  const button = page.getByRole('button', { name: '删除需求', exact: true });
  await act(async () => button.click());
  await expect
    .element(page.getByText('删除后，已创建的项目任务、工作树和分支都会保留。'))
    .toBeVisible();
  expect(mock.deleteRequirement).not.toHaveBeenCalled();
  expect(onDeleted).not.toHaveBeenCalled();
  await act(async () => page.getByRole('button', { name: '确认删除需求', exact: true }).click());
  expect(mock.deleteRequirement).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    graphId: 'plan-a',
  });
  await expect.element(page.getByText('暂无需求计划')).toBeVisible();
  expect(client.getQueryState(workbenchRequirementsKey)?.isInvalidated).toBe(true);
  expect(onDeleted).toHaveBeenCalledOnce();
  expect(mock.start).not.toHaveBeenCalled();
});

it('does not allow a running legacy requirement to be deleted from its detail', async () => {
  await renderBoard('plan-a');
  await expect.element(page.getByRole('button', { name: '删除需求', exact: true })).toBeEnabled();
  await act(async () => {
    const state: ProjectRequirementsState = await mock.load();
    const running = structuredClone(state);
    running.plans[0].nodes[0].status = 'running';
    mock.load.mockResolvedValue(running);
    client.setQueryData(projectRequirementsKey('p'), running);
  });
  const button = page.getByRole('button', { name: '删除需求', exact: true });
  await expect.element(button).toBeDisabled();
  expect(mock.deleteRequirement).not.toHaveBeenCalled();
});

it('shows each workflow in source order without search or collapse controls', async () => {
  const state = createState();
  state.plans.push(
    createProjectRequirement(state, {
      id: 'first',
      projectId: 'p',
      sourceBranch: { type: 'local', branch: 'main' },
      title: '索引需求',
      requirement: '实现索引',
      templateId: 'bug',
    }),
    createProjectRequirement(state, {
      id: 'second',
      projectId: 'p',
      sourceBranch: { type: 'local', branch: 'release' },
      title: '排序需求',
      requirement: '修复排序',
      templateId: 'bug',
    })
  );
  await act(async () => {
    client.setQueryData(['orchestration', 'p'], state);
  });
  const first = page.getByRole('region', { name: '索引需求' });
  const second = page.getByRole('region', { name: '排序需求' });
  await expect.element(first.getByRole('tablist', { name: '需求步骤' })).toBeVisible();
  await expect.element(second.getByRole('tablist', { name: '需求步骤' })).toBeVisible();
  expect(
    [...host.querySelectorAll('section')].map((section) => section.getAttribute('aria-label'))
  ).toEqual(['索引需求', '排序需求']);
  expect(host.querySelector('button[aria-expanded]:not([aria-haspopup=dialog])')).toBeNull();
  await expect.element(page.getByRole('searchbox')).not.toBeInTheDocument();
});
