import '@ply/ui/style.css';
import type { AgentProviderId } from '@ply/plugins/agents/types';
import { Dialog, Toaster } from '@ply/ui/react/primitives';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { CreateTaskModal } from './create-task-modal';

const mocks = vi.hoisted(() => ({
  missingBranch: false,
  live: true,
  workspaceTasks: new Map<string, { id: string; workspaceId: string; archivedAt: string | null }>(),
  projectType: 'local',
  hasRepository: true,
  isUnborn: false,
  selectedProviderId: undefined as AgentProviderId | null | undefined,
  recentProviderId: undefined as AgentProviderId | undefined,
  createTask: vi.fn(async (_params: { id: string }) => {}),
  complete: vi.fn(),
  navigate: vi.fn(),
  flushSettings: vi.fn(async () => {}),
  initialConversation: vi.fn(
    (
      _projectId,
      _initialProvider,
      { recentProviderId }: { recentProviderId?: AgentProviderId }
    ) => ({
      settingsReady: true,
      provider:
        mocks.selectedProviderId === undefined ? recentProviderId : mocks.selectedProviderId,
      initialPromptSupported: true,
      prompt: '',
      flushSettings: mocks.flushSettings,
    })
  ),
  saveTaskCreation: vi.fn((value: { recentProviderId?: AgentProviderId }) => {
    mocks.recentProviderId = value.recentProviderId;
  }),
}));

vi.mock('@core/primitives/modals/react/use-close-guard', () => ({ useCloseGuard: () => {} }));
vi.mock('../task-config/new-worktree-panel', () => ({ NewWorktreePanel: () => null }));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectStore: () => ({}),
  projectData: () => ({ path: '/repo', type: mocks.projectType }),
  getProjectViewStore: () => ({}),
  firstAvailableProjectId: () => 'project-1',
  getProjectSettingsStore: () => undefined,
}));
vi.mock('@core/features/source-control/api/browser/stores/source-control-selectors', () => ({
  getGitRepositoryStore: () => undefined,
}));
vi.mock('@core/features/tasks/api/browser/create-task-modal/use-project-git-context', () => ({
  useProjectGitContext: () => ({
    hasRepository: mocks.hasRepository,
    isUnborn: mocks.isUnborn,
    defaultBranch: mocks.missingBranch ? undefined : { type: 'local', branch: 'main' },
  }),
}));
vi.mock('@core/features/tasks/api/browser/hooks/useTaskSettings', () => ({
  useTaskSettings: () => ({}),
}));
vi.mock('./use-create-task-state', () => ({
  useCreateTaskState: () => ({
    isValid: !mocks.missingBranch,
    taskName: { effectiveTaskName: 'Example task' },
    workspaceConfig: { missingBranch: mocks.missingBranch, resolvedConfig: {} },
    linkedType: null,
  }),
}));
vi.mock('./task-name-field', () => ({ TaskNameField: () => null }));
vi.mock(
  '@core/features/tasks/contributions/browser/task-config/initial-conversation-section',
  () => ({ useInitialConversationState: mocks.initialConversation })
);
vi.mock('@core/features/tasks/contributions/browser/task-config/task-state-context', () => ({
  TaskStateProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@core/features/tasks/contributions/browser/task-config/task-config-panel', () => ({
  TaskConfigPanel: () => null,
}));
vi.mock('@core/features/tasks/contributions/browser/task-config/conversation-field', () => ({
  ConversationField: () => null,
}));
vi.mock(
  '@core/features/tasks/contributions/browser/task-config/workspace-settings-section',
  () => ({ WorkspaceSettingsSection: () => null })
);
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  getTaskManagerStore: () => ({ createTask: mocks.createTask, tasks: mocks.workspaceTasks }),
  getRegisteredTaskData: (_projectId: string, taskId: string) => mocks.workspaceTasks.get(taskId),
  taskHostActionAvailability: () => ({ kind: mocks.live ? 'enabled' : 'disabled' }),
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useModalController: () => ({ complete: mocks.complete }),
  useOpenModal: () => vi.fn(),
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useNavigate: () => ({ navigate: mocks.navigate }),
}));
vi.mock('@core/primitives/mementos/react', () => ({
  useMemento: () => [{ recentProviderId: mocks.recentProviderId }, mocks.saveTaskCreation],
}));
vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => ({}),
}));
vi.mock('@core/primitives/keybindings/browser/confirm-button', async () => ({
  ConfirmButton: (await import('@ply/ui/react/primitives')).Button,
}));
vi.mock('@core/manifests/browser/project-availability-ui', () => ({
  projectAvailabilityUi: { getLiveActionDisabledReason: () => '主机不可用' },
}));
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.missingBranch = false;
  mocks.live = true;
  mocks.workspaceTasks.clear();
  mocks.projectType = 'local';
  mocks.hasRepository = true;
  mocks.isUnborn = false;
  mocks.selectedProviderId = undefined;
  mocks.recentProviderId = undefined;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
});
async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Dialog.Root open>
          <Dialog.Content>
            <CreateTaskModal projectId="project-1" />
          </Dialog.Content>
        </Dialog.Root>
        <Toaster />
      </QueryClientProvider>
    )
  );
}
it('shows a Chinese local-task dialog without hosted issue or review actions', async () => {
  await render();
  await expect.element(page.getByRole('heading', { name: '创建任务' })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '创建', exact: true })).toBeEnabled();
  expect(document.body.textContent).not.toMatch(/Pull Request|Merge Request|工单|合并请求/);
});
it('explains a Create blocked on an unresolved base branch', async () => {
  mocks.missingBranch = true;
  await render();
  const create = page.getByRole('button', { name: /^创建/ });
  await expect.element(create).toBeDisabled();
  await expect.element(create).toHaveAttribute('title', '请在工作区设置中选择分支。');
  await expect.element(create).toHaveAccessibleName('创建。请在工作区设置中选择分支。');
});
it('leaves Create without a reason when a branch is selected', async () => {
  await render();
  const create = page.getByRole('button', { name: '创建', exact: true });
  await expect.element(create).not.toHaveAttribute('title');
});

it('remembers the submitted agent and supplies it when reopening the form', async () => {
  mocks.recentProviderId = 'claude';
  mocks.selectedProviderId = 'codex';
  await render();

  await act(async () => {
    await page.getByRole('button', { name: '创建', exact: true }).click();
  });
  expect(mocks.createTask).toHaveBeenCalledWith(
    expect.objectContaining({
      taskConfig: expect.objectContaining({
        initialConversation: expect.objectContaining({ provider: 'codex' }),
      }),
    })
  );
  expect(mocks.saveTaskCreation).toHaveBeenCalledWith({ version: '1', recentProviderId: 'codex' });
  expect(mocks.complete).toHaveBeenCalledOnce();

  await act(async () => root.render(null));
  mocks.selectedProviderId = undefined;
  await render();
  expect(mocks.initialConversation).toHaveBeenLastCalledWith(
    'project-1',
    undefined,
    expect.objectContaining({ recentProviderId: 'codex' })
  );
});

it('does not change the last used agent when closing without submitting', async () => {
  mocks.recentProviderId = 'claude';
  mocks.selectedProviderId = 'codex';
  await render();
  await act(async () => root.render(null));

  expect(mocks.saveTaskCreation).not.toHaveBeenCalled();
});

it('keeps the last used agent when submitting a task without an initial conversation', async () => {
  mocks.recentProviderId = 'claude';
  mocks.selectedProviderId = null;
  await render();
  await act(async () => {
    await page.getByRole('button', { name: '创建', exact: true }).click();
  });
  expect(mocks.complete).toHaveBeenCalledOnce();
  expect(mocks.saveTaskCreation).not.toHaveBeenCalled();
});
