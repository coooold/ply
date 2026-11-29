import { observable, runInAction } from 'mobx';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TaskScope } from './task-scope';

const mock = vi.hoisted(() => ({ getTaskComposition: vi.fn(), show: vi.fn() }));
vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskComposition: mock.getTaskComposition,
}));
vi.mock('@core/features/workbench/contributions/browser/layout-provider', () => ({
  useWorkspaceLayoutContext: () => ({ showLeftToolWindow: mock.show }),
}));
vi.mock('@core/primitives/view-scopes/react', () => ({
  useViewScope: () => ({ instance: {} }),
  ViewScopeInstanceProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@core/primitives/view-scopes/browser', () => ({ scopes: { activate: vi.fn() } }));

it('opens Files on task search or reveal, but not on mount or after leaving the task', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const editorView = observable({
    fileSearchFocusRequest: false,
    revealFileRequest: null as { id: number } | null,
  });
  mock.getTaskComposition.mockReturnValue({ editorView });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <TaskScope projectId="project" taskId="task">
          {null}
        </TaskScope>
      );
    });
    expect(mock.show).not.toHaveBeenCalled();
    runInAction(() => {
      editorView.fileSearchFocusRequest = true;
    });
    expect(mock.show).toHaveBeenCalledExactlyOnceWith('files');
    runInAction(() => {
      editorView.fileSearchFocusRequest = false;
    });
    runInAction(() => {
      editorView.revealFileRequest = { id: 1 };
    });
    expect(mock.show).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  runInAction(() => {
    editorView.revealFileRequest = null;
  });
  runInAction(() => {
    editorView.fileSearchFocusRequest = true;
  });
  expect(mock.show).toHaveBeenCalledTimes(2);
});
