import { observable, reaction, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { ProjectViewStore } from '@core/features/projects/browser/stores/project-view';
import type { ProjectViewState } from '@core/features/projects/contributions/mementos';
import '@tooling/vitest/desktop-styles';
import { TaskList } from './task-list';
import type { ReadyTask } from './task-list-model';

const state = vi.hoisted(() => ({
  projectView: undefined as ProjectViewStore | undefined,
  tasks: new Map<string, ReadyTask>(),
  openModal: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('@core/features/agents/contributions/browser/stacked-agent-logos', () => ({
  StackedAgentLogos: () => null,
}));
vi.mock('@core/features/conversations/api/browser/conversation-selectors', () => ({
  taskAgentStatus: () => null,
  taskConversationStats: () => ({}),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectViewStore: () => state.projectView,
}));
vi.mock('@core/features/projects/contributions/browser/project-availability-ui', () => ({
  projectAvailabilityUiContribution: {},
}));
vi.mock('@core/features/source-control/api/browser/stores/task-source-control-selectors', () => ({
  getTaskGitCheckoutStore: () => ({ branchName: 'feature/project-tasks' }),
  getTaskPrAssociationStore: () => ({ pullRequests: [] }),
}));
vi.mock('@core/features/tasks/api/browser/delete-selected-tasks', () => ({
  deleteSelectedTasks: vi.fn(),
}));
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  getTaskManagerStore: () => ({ tasks: state.tasks }),
  taskHostActionAvailability: () => ({ kind: 'enabled' }),
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ useOpenModal: () => state.openModal }));
vi.mock('@core/primitives/keybindings/browser/shortcut', () => ({ BoundShortcut: () => null }));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useCurrentViewParams: () => ({ params: { projectId: 'project-1' } }),
  useNavigate: () => ({ navigate: state.navigate }),
}));
vi.mock('@core/primitives/view-scopes/react', () => ({
  useViewScope: () => ({ attachRef: undefined, instance: {} }),
  ViewScopeInstanceProvider: ({ children }: React.PropsWithChildren) => children,
}));

const createdAt = '2026-01-01T00:00:00Z';

function task(
  id: string,
  name: string,
  dates: { archivedAt?: string; createdAt?: string; updatedAt?: string } = {}
): ReadyTask {
  return {
    state: 'provisioned',
    data: {
      id,
      name,
      createdAt,
      updatedAt: createdAt,
      projectId: 'project-1',
      workspaceId: 'worktree-1',
      type: 'task',
      ...dates,
    },
  } as ReadyTask;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.tasks = observable.map();
  const memento = observable.box<ProjectViewState>({
    version: '1',
    activeView: 'tasks',
    taskViewTab: 'active',
  });
  state.openModal.mockClear();
  state.projectView = new ProjectViewStore({
    get value() {
      return memento.get();
    },
    ready: Promise.resolve(),
    isPending: false,
    hasStoredValue: true,
    read: memento.get.bind(memento),
    update: (next) => memento.set(typeof next === 'function' ? next(memento.get()) : next),
    reset: async () => {},
    flush: async () => {},
    autoPersist: (read) => reaction(read, (next) => memento.set(next)),
    dispose: async () => {},
  });
  state.navigate.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'emlight';
  Object.assign(host.style, { width: '280px', height: '400px' });
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('shows different empty states and excludes search from the task list toolbar', async () => {
  await act(async () => root.render(<TaskList />));
  await expect.element(page.getByRole('heading', { name: '暂无未归档任务' })).toBeVisible();
  expect(host.querySelector('input[type="search"]')).toBeNull();

  await act(async () => page.getByRole('button', { name: '已归档 0' }).click());
  await expect.element(page.getByRole('heading', { name: '暂无已归档任务' })).toBeVisible();
  expect(state.projectView?.taskView.tab).toBe('archived');
});

it('opens ordinary task creation from the task list toolbar', async () => {
  await act(async () => root.render(<TaskList />));
  await act(async () => page.getByRole('button', { name: '创建任务', exact: true }).click());
  expect(state.openModal).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-1' });
});

it('updates the visible ordering and memento from the sort control without widening the list', async () => {
  runInAction(() => {
    state.tasks.set(
      'task-1',
      task('task-1', '重新设计项目任务列表与工作流', { updatedAt: '2026-03-01T00:00:00Z' })
    );
    state.tasks.set(
      'task-2',
      task('task-2', '补充深浅主题与窄窗口验证', {
        createdAt: '2026-02-01T00:00:00Z',
        updatedAt: '2026-02-01T00:00:00Z',
      })
    );
  });
  await act(async () => root.render(<TaskList />));
  const older = page.getByText('重新设计项目任务列表与工作流', { exact: true });
  const newer = page.getByText('补充深浅主题与窄窗口验证', { exact: true });
  await expect.element(older).toBeVisible();
  await expect.element(newer).toBeVisible();
  expect(older.element().getBoundingClientRect().top).toBeLessThan(
    newer.element().getBoundingClientRect().top
  );

  await act(async () => page.getByRole('combobox', { name: '任务排序' }).click());
  await act(async () => page.getByRole('option', { name: '创建时间' }).click());
  expect(state.projectView?.taskView.sortBy).toBe('created-at');
  expect(newer.element().getBoundingClientRect().top).toBeLessThan(
    older.element().getBoundingClientRect().top
  );
  expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);

  const captureDir = import.meta.env.VITE_PLY_TASK_AREA_CAPTURE_DIR;
  if (captureDir) {
    Object.assign(host.style, { width: 'min(840px, 100%)', height: '400px' });
    await page.screenshot({ element: host, path: `${captureDir}/task-list-light.png` });
  }
});

it('keeps archived tasks selectable without opening them', async () => {
  runInAction(() => state.tasks.set('task-2', task('task-2', '旧任务', { archivedAt: createdAt })));
  await act(async () => root.render(<TaskList />));
  await act(async () => page.getByRole('button', { name: '已归档 1' }).click());
  const title = page.getByText('旧任务', { exact: true });
  await act(async () => title.click());
  expect(state.navigate).not.toHaveBeenCalled();
  await act(async () => title.click({ modifiers: ['Meta'] }));
  await expect.element(page.getByText('已选择 1 项')).toBeVisible();
  expect(state.projectView?.taskView.isSelected('task-2')).toBe(true);
  expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
});
