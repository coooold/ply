import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hostFileRefFromNativePath } from '@core/primitives/desktop-runtime/api';
import { openFileInAdjacentPane, openFileInTaskEditor } from './open-file-in-file-editor';

const mocks = vi.hoisted(() => ({
  getTaskComposition: vi.fn(),
  getTaskStore: vi.fn(),
  getWorkspace: vi.fn(),
  openFile: vi.fn(),
  requestSelection: vi.fn(),
}));

vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  asProvisioned: (task: unknown) => task,
  getTaskStore: mocks.getTaskStore,
}));

vi.mock('@core/features/workbench/api/browser/open-file', () => ({
  openFile: mocks.openFile,
}));

vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskComposition: mocks.getTaskComposition,
}));

vi.mock('@core/features/workspaces/api/browser/stores/workspace-registry', () => ({
  workspaceRegistry: { get: mocks.getWorkspace },
}));

describe('task file opening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTaskStore.mockReturnValue({ workspaceId: 'workspace-1' });
    mocks.getWorkspace.mockReturnValue({
      workspaceId: 'workspace-1',
      path: '/repo',
    });
    mocks.getTaskComposition.mockReturnValue({
      paneLayout: {
        focusedPane: {
          activeResourceOfKind: () => ({ requestSelection: mocks.requestSelection }),
        },
      },
    });
    mocks.openFile.mockReturnValue(true);
  });

  it('resolves a task-relative path and opens it through the openFile seam with reveal', async () => {
    await openFileInTaskEditor('project-1', 'task-1', 'src/chat-link.ts');

    expect(mocks.openFile).toHaveBeenCalledWith(
      hostFileRefFromNativePath('/repo/src/chat-link.ts'),
      { context: { projectId: 'project-1', taskId: 'task-1' }, target: 'active', reveal: true }
    );
  });

  it('carries the workspace SSH connection into the file identity', async () => {
    mocks.getWorkspace.mockReturnValue({
      workspaceId: 'workspace-1',
      path: '/repo',
      sshConnectionId: 'ssh-1',
    });

    await openFileInTaskEditor('project-1', 'task-1', 'src/chat-link.ts');

    expect(mocks.openFile).toHaveBeenCalledWith(
      hostFileRefFromNativePath('/repo/src/chat-link.ts', 'ssh-1'),
      expect.anything()
    );
  });

  it('targets the adjacent pane for diff-header opens', async () => {
    await openFileInAdjacentPane('project-1', 'task-1', 'src/diff-link.ts');

    expect(mocks.openFile).toHaveBeenCalledWith(
      hostFileRefFromNativePath('/repo/src/diff-link.ts'),
      {
        context: { projectId: 'project-1', taskId: 'task-1' },
        target: 'right',
        reveal: true,
      }
    );
  });

  it('selects the structured tool location after opening the file', async () => {
    await openFileInAdjacentPane('project-1', 'task-1', 'src/location.ts', { line: 17 });

    expect(mocks.requestSelection).toHaveBeenCalledWith({
      lineNumber: 17,
      startColumn: 1,
      endColumn: 1,
    });
  });

  it('does not request a selection when opening fails', async () => {
    mocks.openFile.mockReturnValue(false);

    await openFileInAdjacentPane('project-1', 'task-1', 'src/location.ts', { line: 17 });

    expect(mocks.requestSelection).not.toHaveBeenCalled();
  });

  it('opens absolute paths outside the workspace through the same seam', async () => {
    await openFileInTaskEditor('project-1', 'task-1', '/outside/notes.txt');

    expect(mocks.openFile).toHaveBeenCalledWith(
      hostFileRefFromNativePath('/outside/notes.txt'),
      expect.anything()
    );
  });

  it('resolves parent-relative paths outside the workspace through the same seam', async () => {
    mocks.getWorkspace.mockReturnValue({
      workspaceId: 'workspace-1',
      path: '/repo/worktree',
    });

    await openFileInTaskEditor('project-1', 'task-1', '../shared/types.ts');

    expect(mocks.openFile).toHaveBeenCalledWith(
      hostFileRefFromNativePath('/repo/shared/types.ts'),
      expect.anything()
    );
  });

  it('resolves absolute paths outside a remote workspace onto the remote host', async () => {
    mocks.getWorkspace.mockReturnValue({
      workspaceId: 'workspace-1',
      path: '/home/dev/repo',
      sshConnectionId: 'ssh-1',
    });

    await openFileInTaskEditor('project-1', 'task-1', '/tmp/agent-notes.md');

    expect(mocks.openFile).toHaveBeenCalledWith(
      hostFileRefFromNativePath('/tmp/agent-notes.md', 'ssh-1'),
      expect.anything()
    );
  });

  it('does nothing for spellings that cannot form a path', async () => {
    await openFileInTaskEditor('project-1', 'task-1', 'src/\u0000bad.ts');

    expect(mocks.openFile).not.toHaveBeenCalled();
  });
});
