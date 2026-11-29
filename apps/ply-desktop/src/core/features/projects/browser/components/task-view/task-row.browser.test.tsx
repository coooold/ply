import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ReadyTask, TaskListViewModel } from './task-list-model';
import { TaskRow } from './task-row';

vi.mock('@core/features/agents/contributions/browser/stacked-agent-logos', () => ({
  StackedAgentLogos: () => null,
}));
vi.mock('@core/features/conversations/api/browser/conversation-selectors', () => ({
  taskAgentStatus: () => null,
  taskConversationStats: () => [],
}));
vi.mock('@core/features/source-control/api/browser/stores/task-source-control-selectors', () => ({
  getTaskGitCheckoutStore: () => ({ branchName: 'feature/rebuild-index' }),
  getTaskPrAssociationStore: () => ({ pullRequests: [] }),
}));
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  getTaskManagerStore: () => undefined,
}));
vi.mock('@core/features/tasks/contributions/browser/task-context-menu', () => ({
  TaskContextMenu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@core/features/tasks/contributions/browser/task-git-diff-stats', () => ({
  TaskGitDiffStats: () => null,
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ useOpenModal: () => vi.fn() }));

it('keeps task metadata and worktree actions without a requirement link', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div')),
    root = createRoot(host);
  const rowClick = vi.fn(),
    toggle = vi.fn(),
    open = vi.fn();
  const view = {
    useItem: () => ({ id: 't' }),
    useSelection: () => ({ isSelected: () => false, toggle }),
  } as unknown as TaskListViewModel;
  const task = {
    state: 'provisioned',
    data: {
      id: 't',
      projectId: 'p',
      name: '代码重构',
      workspaceId: 'w',
      createdAt: '2026-01-01T00:00:00Z',
    },
  } as unknown as ReadyTask;
  const details = vi.fn(() => ({ status: '工作树状态', actions: null }));
  try {
    await act(async () =>
      root.render(
        <div onClick={rowClick}>
          <TaskRow
            task={task}
            view={view}
            renderTaskWorktreeDetails={details}
            onOpenWorkspace={open}
          />
        </div>
      )
    );
    const button = [...host.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === '打开工作区'
    )!;
    expect(host.textContent).not.toContain('查看需求');
    expect(host.textContent).toContain('工作树状态');
    expect(details).toHaveBeenCalledWith('w', 't');
    expect(host.querySelector('[title="代码重构"]')?.textContent).toBe('代码重构');
    expect(host.querySelector('[title="feature/rebuild-index"]')?.textContent).toContain(
      'feature/rebuild-index'
    );
    expect(host.querySelector('time')?.dateTime).toBe('2026-01-01T00:00:00.000Z');
    await act(async () => {
      button.click();
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    });
    expect(open).toHaveBeenCalledTimes(2);
    expect(rowClick).not.toHaveBeenCalled();
    expect(toggle).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
