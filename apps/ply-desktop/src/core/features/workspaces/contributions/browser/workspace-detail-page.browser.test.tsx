import '@tooling/vitest/desktop-styles';
import type * as uiPrimitivesModule from '@ply/ui/react/primitives';
import type * as reactQueryModule from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import type * as modalApiModule from '@core/manifests/browser/modal-api';
import type { ProjectWorkspaceRow } from '@core/primitives/workspaces/api';
import type * as workspacesClientModule from '../../api/browser/client';
import type { JoinedWorkspaceRow } from '../../api/browser/workspace-rows';
import { WorkspaceDetailPage } from './workspace-detail-page';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  deleteWorkspaces: vi.fn(),
  cleanArtifacts: vi.fn(),
  invalidateQueries: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));

const state = vi.hoisted(() => ({ rows: [] as JoinedWorkspaceRow[] }));

vi.mock('@ply/ui/react/primitives', async (importOriginal) => ({
  ...(await importOriginal<typeof uiPrimitivesModule>()),
  toast: mocks.toast,
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof reactQueryModule>()),
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}));

vi.mock('@core/manifests/browser/modal-api', async (importOriginal) => ({
  ...(await importOriginal<typeof modalApiModule>()),
  useOpenModal: (name: string) => {
    if (name === 'confirmActionModal') return mocks.confirm;
    throw new Error(`Unexpected modal: ${name}`);
  },
}));

vi.mock('../../api/browser/client', async (importOriginal) => ({
  ...(await importOriginal<typeof workspacesClientModule>()),
  getProjectWorkspacesClient: async () => ({ deleteProjectWorkspaces: mocks.deleteWorkspaces }),
  getWorkspacesWireClient: async () => ({ cleanArtifacts: mocks.cleanArtifacts }),
}));

vi.mock('../../api/browser/use-workspace-rows', () => ({
  useWorkspaceRows: () => ({
    workspaceQuery: { isLoading: false, isError: false },
    usageQuery: { isLoading: false, isFetching: false },
    rows: state.rows,
    group: { project: { id: 'project-1', name: 'ply' }, warnings: [], workspaces: state.rows },
  }),
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

function workspaceRow(overrides: Partial<ProjectWorkspaceRow>): ProjectWorkspaceRow {
  return {
    kind: 'workspace',
    projectId: 'project-1',
    workspaceId: 'workspace-1',
    path: '/repos/emdash-feature',
    branch: 'feature',
    tasks: [],
    usage: null,
    gitStats: null,
    pathState: 'measured',
    canCleanArtifacts: true,
    canDelete: true,
    hasActiveSessions: false,
    lastObservedAt: '2026-10-26T00:00:00.000Z',
    pendingRemoval: false,
    errors: [],
    ...overrides,
  };
}

function joined(row: ProjectWorkspaceRow): JoinedWorkspaceRow {
  return {
    row,
    key: row.workspaceId ?? row.path,
    status: 'idle',
    pendingRemoval: false,
    removalNeedsAttention: false,
  };
}

const liveHost = {
  liveAction: { kind: 'enabled' },
  observe: <T,>(observation: { kind: string; value?: T; observedAt?: number }) =>
    observation.kind === 'observed'
      ? { kind: 'fresh', value: observation.value, observedAt: observation.observedAt }
      : { kind: 'unavailable' },
} as unknown as ProjectHostAccess;

describe('WorkspaceDetailPage actions', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.confirm.mockReset().mockResolvedValue({ success: true, data: undefined });
    mocks.deleteWorkspaces.mockReset().mockResolvedValue({ results: [] });
    mocks.cleanArtifacts.mockReset().mockResolvedValue({ success: true, data: {} });
    mocks.invalidateQueries.mockReset();
    mocks.toast.mockReset();
    mocks.toast.error.mockReset();
    state.rows = [
      joined(
        workspaceRow({
          kind: 'root',
          workspaceId: 'root-1',
          path: '/repos/emdash',
          canDelete: false,
        })
      ),
      joined(workspaceRow({})),
    ];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
    host.remove();
  });

  async function openMenu(actionHost = liveHost, label = 'Actions for feature') {
    await act(async () =>
      root.render(
        <WorkspaceDetailPage scope={{ kind: 'local' }} host={actionHost} projectId="project-1" />
      )
    );
    const actions = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    expect(actions).not.toBeNull();
    await act(async () => actions!.click());
  }

  function menuItem(label: string) {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === label
    );
    expect(item).toBeDefined();
    return item!;
  }

  async function cleanFromRowMenu() {
    await openMenu();
    await act(async () => menuItem('Clean Artifacts').click());
  }

  async function renderProjectSummary() {
    await act(async () =>
      root.render(
        <WorkspaceDetailPage projectId="project-1" host={liveHost} scope={{ kind: 'local' }}>
          {(repositorySummary) => (
            <>
              {repositorySummary}
              <article>任务内容</article>
            </>
          )}
        </WorkspaceDetailPage>
      )
    );
  }

  it('keeps the project repository summary in one row and reveals the path in Chinese', async () => {
    host.style.width = '360px';
    state.rows[0]!.gitStats = { added: 32, removed: 7, ahead: 2, behind: 1 };
    await renderProjectSummary();

    const bar = host.querySelector('[data-slot="repository-summary-bar"]');
    const path = bar?.querySelector<HTMLElement>('[aria-label="仓库路径"]');
    const actions = page.getByRole('button', { name: '工作区操作' });
    if (!bar || !path) throw new Error('Expected an inline repository summary with a path icon');
    expect(bar.textContent).not.toContain('/repos/emdash');
    expect(host.querySelector('article')?.textContent).toBe('任务内容');

    const barBounds = bar.getBoundingClientRect();
    const pathBounds = path.getBoundingClientRect();
    const actionBounds = actions.element().getBoundingClientRect();
    expect(barBounds.height).toBeLessThanOrEqual(48);
    expect(pathBounds.height).toBeGreaterThan(0);
    expect(pathBounds.right).toBeLessThanOrEqual(actionBounds.left);
    expect(pathBounds.top + pathBounds.height / 2).toBeCloseTo(
      actionBounds.top + actionBounds.height / 2,
      0
    );

    const gitTooltip = page.getByText('新增 32 行、删除 7 行');
    const pathTooltip = page.getByText('仓库路径：/repos/emdash', { exact: true });
    await expect.element(gitTooltip).not.toBeInTheDocument();
    await expect.element(pathTooltip).not.toBeInTheDocument();
    expect(path.tabIndex).toBe(0);
    await act(async () => path.focus());
    await expect.element(pathTooltip).toBeVisible();
    await act(async () => path.blur());
    await expect.element(pathTooltip).not.toBeInTheDocument();
    await act(async () => page.getByText('+32', { exact: true }).hover());
    await expect.element(gitTooltip).toBeVisible();
  });

  it('keeps project-wide worktree deletion on the existing menu and confirmation flow', async () => {
    await renderProjectSummary();
    await act(async () => page.getByRole('button', { name: '工作区操作' }).click());
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await act(async () => page.getByRole('menuitem', { name: '删除所有可移除的工作树' }).click());

    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.deleteWorkspaces).toHaveBeenCalledExactlyOnceWith({
      projectId: 'project-1',
      paths: ['/repos/emdash-feature'],
      expectedWorkspaces: [{ path: '/repos/emdash-feature', workspaceId: 'workspace-1' }],
      deleteConversations: false,
    });
  });

  it('keeps the stale workspace notice out of the project titlebar', async () => {
    const offline = { kind: 'degraded', situation: 'offline', recovery: 'automatic' } as const;
    const cachedHost: ProjectHostAccess = {
      ...liveHost,
      state: offline,
      liveAction: { kind: 'disabled', state: offline },
      observe: (observation) =>
        observation.kind === 'observed'
          ? { ...observation, kind: 'stale' }
          : { kind: 'unavailable' },
    };

    await act(async () =>
      root.render(
        <WorkspaceDetailPage projectId="project-1" host={cachedHost} scope={{ kind: 'local' }}>
          {(repositoryHeader, _details, notices) => (
            <>
              <header>{repositoryHeader}</header>
              <main>{notices}</main>
            </>
          )}
        </WorkspaceDetailPage>
      )
    );

    expect(host.querySelector('header [data-slot="repository-summary-bar"]')).not.toBeNull();
    expect(host.querySelector('header [role="status"]')).toBeNull();
    expect(host.querySelector('main [role="status"]')?.textContent).toContain('last observed');
  });

  it('renders worktree management only for the task that owns the selected worktree identity', async () => {
    state.rows[1]!.row.tasks = [
      {
        taskId: 'task-1',
        name: 'Task',
        status: 'in_progress',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    await act(async () =>
      root.render(
        <WorkspaceDetailPage projectId="project-1" host={liveHost} scope={{ kind: 'local' }}>
          {(_header, details) => {
            const selected = details('workspace-1', 'task-1');
            return (
              <>
                <article>
                  {selected?.status}
                  {selected?.actions}
                </article>
                <aside>{details('workspace-1', 'other-task')?.actions}</aside>
              </>
            );
          }}
        </WorkspaceDetailPage>
      )
    );
    expect(host.querySelector('input')).toBeNull();
    expect(host.querySelector('article')?.textContent).toContain('磁盘');
    expect(host.querySelector('aside')?.textContent).toBe('');
    await act(async () => page.getByRole('button', { name: '删除工作树' }).click());
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ description: '将删除此工作树和关联任务。' })
    );
    expect(mocks.deleteWorkspaces).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedWorkspaces: [{ path: '/repos/emdash-feature', workspaceId: 'workspace-1' }],
      })
    );
  });

  it('preserves the repository root and conversations on a confirmed project-wide deletion', async () => {
    mocks.deleteWorkspaces.mockResolvedValue({
      results: [{ success: true, path: '/repos/emdash-feature' }],
    });
    await openMenu(liveHost, 'Workspace actions');
    await act(async () => menuItem('Delete').click());
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        description: expect.stringContaining('1 个可移除的工作树'),
        checkbox: { label: 'Delete their conversations too' },
      })
    );
    expect(mocks.invalidateQueries).not.toHaveBeenCalledWith({
      queryKey: ['orchestration', 'project-1'],
    });
    expect(mocks.deleteWorkspaces).toHaveBeenCalledExactlyOnceWith({
      projectId: 'project-1',
      paths: ['/repos/emdash-feature'],
      expectedWorkspaces: [{ path: '/repos/emdash-feature', workspaceId: 'workspace-1' }],
      deleteConversations: false,
    });
  });

  it('sends the identity captured before the delete confirmation, not a replacement at that path', async () => {
    mocks.confirm.mockImplementationOnce(() => {
      state.rows[1]!.row.workspaceId = 'replacement';
      return Promise.resolve({ success: true });
    });
    await openMenu();
    await act(async () => menuItem('Delete').click());
    expect(mocks.deleteWorkspaces).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedWorkspaces: [{ path: '/repos/emdash-feature', workspaceId: 'workspace-1' }],
      })
    );
  });

  it('never deletes a worktree when its confirmation is dismissed', async () => {
    mocks.confirm.mockResolvedValue({ success: false });
    await openMenu();
    await act(async () => menuItem('Delete').click());
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.deleteWorkspaces).not.toHaveBeenCalled();
  });

  it('exposes cached rows without enabling host actions while offline', async () => {
    const offline = { kind: 'degraded', situation: 'offline', recovery: 'automatic' } as const;
    await openMenu({
      ...liveHost,
      state: offline,
      liveAction: { kind: 'disabled', state: offline },
      observe: (observation) =>
        observation.kind === 'observed'
          ? { ...observation, kind: 'stale' }
          : { kind: 'unavailable' },
    });
    for (const label of ['Clean Artifacts', 'Delete']) {
      expect(menuItem(label).getAttribute('aria-disabled')).toBe('true');
    }
    expect(host.querySelector('[role="status"]')?.textContent).toContain('last observed');
  });

  it('confirms what is removed and kept, then cleans in place by workspace id', async () => {
    await cleanFromRowMenu();

    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    const [dialog] = mocks.confirm.mock.calls[0]!;
    expect(dialog).toMatchObject({ confirmLabel: 'Clean Artifacts' });
    expect(dialog.description).toContain('gitignored files');
    expect(dialog.description).toContain('uncommitted changes');
    expect(dialog.description).toContain('local .env files, and');
    expect(dialog.description).toContain("project's preserve patterns");
    expect(dialog.description).toContain('the worktree and its tasks');
    expect(dialog.description).not.toMatch(/teardown|stops/i);
    expect(mocks.cleanArtifacts).toHaveBeenCalledWith({
      projectId: 'project-1',
      workspaceId: 'workspace-1',
    });
    expect(mocks.toast).toHaveBeenCalledWith('Cleaned artifacts for feature');
    expect(mocks.invalidateQueries).toHaveBeenCalled();
  });

  it('does nothing when the confirmation is dismissed', async () => {
    mocks.confirm.mockResolvedValue({ success: false });

    await cleanFromRowMenu();

    expect(mocks.cleanArtifacts).not.toHaveBeenCalled();
  });

  it('shows the host refusal when sessions are running', async () => {
    mocks.cleanArtifacts.mockResolvedValue({
      success: false,
      error: { type: 'workspace-active', message: 'Agents or terminals are running.' },
    });

    await cleanFromRowMenu();

    expect(mocks.toast.error).toHaveBeenCalledWith('Could not clean artifacts', {
      description: 'Agents or terminals are running.',
    });
  });
});
