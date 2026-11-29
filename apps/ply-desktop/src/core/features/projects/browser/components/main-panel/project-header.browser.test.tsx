import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectHeader } from './project-header';

const mocks = vi.hoisted(() => ({
  confirmDeleteProject: vi.fn(),
  openExternal: vi.fn(),
  openRenameProject: vi.fn(),
  openProjectSettings: vi.fn(),
}));

const state = vi.hoisted(() => ({
  kind: 'ready',
  project: {
    type: 'local' as 'local' | 'ssh',
    id: 'project-1',
    name: 'ply',
    path: '/repos/emdash',
    baseRef: 'main',
    repositoryWorkspaceId: null,
    createdAt: '2026-08-14T00:00:00.000Z',
    updatedAt: '2026-08-14T00:00:00.000Z',
    connectionId: undefined as string | undefined,
  },
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectStore: () => ({ data: state.project, name: state.project.name }),
  projectDisplayName: () => state.project.name,
  projectViewKind: () => state.kind,
}));

vi.mock('@core/features/projects/contributions/browser/use-confirm-delete-project', () => ({
  useConfirmDeleteProject: () => mocks.confirmDeleteProject,
}));

vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: (id: string) => {
    switch (id) {
      case 'renameProjectModal':
        return mocks.openRenameProject;
      case 'projectSettingsModal':
        return mocks.openProjectSettings;
      default:
        throw new Error(`Unexpected modal: ${id}`);
    }
  },
}));

vi.mock('@core/features/source-control/api/browser/stores/source-control-selectors', () => ({
  getGitRepositoryStore: () => ({
    baseRemote: { url: 'https://github.com/emdash-ai/emdash.git' },
    canonicalRepositoryUrl: 'https://github.com/emdash-ai/emdash',
  }),
}));

vi.mock('@core/primitives/desktop-host/browser/host-client', () => ({
  openExternal: mocks.openExternal,
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('ProjectHeader', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.confirmDeleteProject.mockReset();
    mocks.openExternal.mockReset();
    mocks.openRenameProject.mockReset();
    mocks.openProjectSettings.mockReset();
    state.kind = 'ready';
    state.project.type = 'local';
    state.project.connectionId = undefined;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
    host.remove();
  });

  it('shows local Project identity and preserves repository and remove actions', async () => {
    await act(async () => root.render(<ProjectHeader projectId="project-1" />));

    expect(host.querySelector('h1')?.textContent).toBe('ply');
    const identityIcon = host.querySelector('[data-severity="neutral"]');
    expect(identityIcon?.querySelector('.lucide-folder-open')).not.toBeNull();
    expect(host.querySelector('.lucide-folder-input')).toBeNull();

    const repository = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('emdash-ai/emdash')
    );
    await act(async () => repository?.click());
    expect(mocks.openExternal).toHaveBeenCalledWith('https://github.com/emdash-ai/emdash');

    const actions = host.querySelector<HTMLButtonElement>('[aria-label="项目操作"]');
    await act(async () => actions?.click());
    const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === '移除项目'
    );
    await act(async () => remove?.click());
    expect(mocks.confirmDeleteProject).toHaveBeenCalledWith({
      projectId: 'project-1',
      projectLabel: 'ply',
    });
  });

  it('opens the rename modal with the current name from the actions menu', async () => {
    await act(async () => root.render(<ProjectHeader projectId="project-1" />));

    const actions = host.querySelector<HTMLButtonElement>('[aria-label="项目操作"]');
    await act(async () => actions?.click());
    const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === '重命名项目'
    );
    expect(rename).not.toBeUndefined();
    await act(async () => rename?.click());
    expect(mocks.openRenameProject).toHaveBeenCalledWith({
      projectId: 'project-1',
      currentName: 'ply',
    });
    expect(mocks.confirmDeleteProject).not.toHaveBeenCalled();
  });

  it('opens settings for the ready project from an icon-only button', async () => {
    await act(async () => root.render(<ProjectHeader projectId="project-1" />));

    const settings = host.querySelector<HTMLButtonElement>('button[aria-label="项目设置"]');
    expect(settings?.title).toBe('项目设置');
    expect(settings?.textContent?.trim()).toBe('');
    expect(settings?.querySelector('svg')).toBeTruthy();

    await act(async () => settings?.click());
    expect(mocks.openProjectSettings).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-1' });
    expect(mocks.openRenameProject).not.toHaveBeenCalled();
  });

  it.each(['hydrating', 'context_error'])('hides settings when the project is %s', async (kind) => {
    state.kind = kind;
    await act(async () => root.render(<ProjectHeader projectId="project-1" />));

    expect(host.querySelector('h1')?.textContent).toBe('ply');
    expect(host.querySelector('[aria-label="项目设置"]')).toBeNull();
  });

  it('shows the legacy SSH project name without host actions', async () => {
    state.kind = 'legacy-ssh';
    state.project.type = 'ssh';
    state.project.connectionId = 'machine-1';

    await act(async () => root.render(<ProjectHeader projectId="project-1" />));

    const identityIcon = host.querySelector('[data-severity="neutral"]');
    expect(identityIcon?.querySelector('.lucide-folder-input')).not.toBeNull();
    expect(host.querySelector('.lucide-folder-open')).toBeNull();
    expect(host.querySelector('h1')?.textContent).toBe('ply');
    expect(host.querySelector('[aria-label="项目操作"]')).toBeNull();
    expect(host.querySelector('[aria-label="项目设置"]')).toBeNull();
  });
});
