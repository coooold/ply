import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectTaskArea } from './project-task-area';
import type { RenderTaskWorktreeDetails } from './task-row';

const state = vi.hoisted(() => ({
  projectType: 'local',
  worktreeDetails: vi.fn(),
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectStore: (projectId: string) => ({ id: projectId }),
  asAvailableProject: ({ id }: { id: string }) => ({
    project: { id, type: state.projectType },
    host: { liveAction: { kind: 'enabled' } },
  }),
}));
vi.mock('@core/features/workspaces/contributions/browser/workspace-detail-page', () => ({
  WorkspaceDetailPage: ({
    children,
  }: {
    children: (
      repositoryHeader: ReactNode,
      renderWorktreeDetails: RenderTaskWorktreeDetails,
      notices: ReactNode
    ) => ReactNode;
  }) => children(<button>仓库概览</button>, state.worktreeDetails, <p>工作区状态提示</p>),
}));
vi.mock('./task-list', () => ({
  TaskList: ({
    renderTaskWorktreeDetails,
  }: {
    renderTaskWorktreeDetails?: RenderTaskWorktreeDetails;
  }) => {
    renderTaskWorktreeDetails?.('ws', 'task');
    return <div>任务列表</div>;
  },
}));

describe('project task area', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    state.projectType = 'local';
    state.worktreeDetails.mockClear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('keeps requirement navigation out of the project task page', async () => {
    await act(async () => root.render(<ProjectTaskArea projectId="p" />));
    expect(host.querySelector('section[aria-label="项目任务"]')?.textContent).toBe('任务列表');
    expect(host.querySelector('[aria-label="项目需求"]')).toBeNull();
    expect(host.textContent).not.toContain('提交需求');
    expect(state.worktreeDetails).toHaveBeenCalledWith('ws', 'task');
  });

  it('keeps the repository header and worktree notices in separate page slots', async () => {
    await act(async () =>
      root.render(
        <ProjectTaskArea
          projectId="p"
          renderPage={(content, repositoryHeader) => (
            <>
              <header>{repositoryHeader}</header>
              <main>{content}</main>
            </>
          )}
        />
      )
    );
    expect(host.querySelector('header')?.textContent).toBe('仓库概览');
    expect(host.querySelector('main')?.textContent).toContain('工作区状态提示');
    expect(host.querySelector('main section[aria-label="项目任务"]')?.textContent).toBe('任务列表');
  });

  it('maps the legacy management destination to the inline repository overview', async () => {
    await act(async () =>
      root.render(<ProjectTaskArea projectId="p" initialWorkspaceManagementOpen />)
    );
    expect(host.querySelector('section[aria-label="仓库概览"] button')?.textContent).toBe(
      '仓库概览'
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it('does not mount local workspace management for remote projects', async () => {
    state.projectType = 'ssh';
    await act(async () => root.render(<ProjectTaskArea projectId="p" />));
    expect(host.textContent).toBe('任务列表');
    expect(state.worktreeDetails).not.toHaveBeenCalled();
  });
});
