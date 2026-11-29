import type { HostFileRef } from '@ply/core/primitives/path/api';
import type { TaskTabContext } from '@core/features/workbench/api/browser/tabs/task-tab-context';
import type { EditorViewStore } from './stores/editor-view-store';

export type FileTabContext =
  | TaskTabContext
  | (Omit<TaskTabContext, 'taskId'> & {
      taskId: null;
      getEditorView(): EditorViewStore;
      /** Only paths validated against the project root may produce a ref. */
      fileRefForPath(path: string): HostFileRef | undefined;
      activatePane(paneId: string): void;
      resolveFileRef(path: string): Promise<HostFileRef>;
      openWorkspaceFile(path: string): void;
    });
