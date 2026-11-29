import { formatHostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { encodeResourceUri, hostFileRef, type HostFileRef } from '@ply/core/primitives/path/api';
import { toast } from '@ply/ui/react/primitives';
import { observable, runInAction } from 'mobx';
import type { ConversationManagerStore } from '@core/features/conversations/api/browser/conversation-manager';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { conversationTaskTabContributions } from '@core/features/conversations/contributions/tabs';
import type { FileTabContext } from '@core/features/editor/api/browser/task-editor/file-tab-context';
import { EditorViewStore } from '@core/features/editor/api/browser/task-editor/stores/editor-view-store';
import type { FileTabResource } from '@core/features/editor/api/browser/task-editor/stores/file-tab-resource';
import { editorTaskTabContributions } from '@core/features/editor/contributions/tabs';
import { getFilesClient } from '@core/features/files/api/browser/client';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import { deleteSplitPaneLayoutEntries } from '@core/features/workbench/api/browser/tabs/split-pane-layout-storage';
import { resolveWorkspacePath } from '@core/features/workspaces/api/browser/workspace-path';
import {
  hostFileRefFromNativePath,
  relativePathWithin,
} from '@core/primitives/desktop-runtime/api';
import type { MementoLayoutStorage } from '@core/primitives/mementos/browser';
import type { LocalProject } from '@core/primitives/projects/api';
import { createTabView } from '@core/primitives/workbench-shell/browser/tabs/tab-view-factory';

function createProjectPaneLayout(ctx: FileTabContext, onPaneDestroyed: (paneId: string) => void) {
  return createTabView([
    ...editorTaskTabContributions,
    ...conversationTaskTabContributions,
  ] as const).createPaneLayoutStore(ctx, { onPaneDestroyed });
}

/** Project-root scope for the same file and chat providers used by tasks. */
export class ProjectWorkbench {
  readonly paneLayout: ReturnType<typeof createProjectPaneLayout>;
  private readonly conversationManager = observable.box<ConversationManagerStore | undefined>(
    undefined,
    { deep: false }
  );
  private readonly editorView: EditorViewStore;
  private readonly verifiedRefs = new Map<string, HostFileRef>();
  private readonly panelSizes = new Map<string, string>();
  private openQueue = Promise.resolve();
  private disposed = false;

  readonly storage: MementoLayoutStorage = {
    getItem: (key) => this.panelSizes.get(key) ?? null,
    setItem: (key, value) => this.panelSizes.set(key, value),
    deleteEntry: (key) => this.panelSizes.delete(key),
  };

  constructor(
    private readonly project: LocalProject,
    private readonly host: ProjectHostAccess
  ) {
    const workspaceId = project.repositoryWorkspaceId ?? project.id;
    const workspacePath = project.path;
    const ctx: FileTabContext & {
      openConversationFile(path: string, options?: { line?: number }): void;
    } = {
      viewId: JSON.stringify(['project', project.id]),
      projectId: project.id,
      taskId: null,
      workspaceId,
      workspacePath,
      getEditorView: () => this.editorView,
      fileRefForPath: (path) => this.verifiedRefs.get(path),
      resolveFileRef: (path) => this.resolveFileRef(path),
      openWorkspaceFile: (path) => void this.openFile(path),
      activatePane: (paneId) => this.paneLayout.setActiveGroup(paneId),
      openConversationFile: (path, options) => void this.openFile(path, options?.line),
    };
    this.paneLayout = createProjectPaneLayout(ctx, (paneId) =>
      deleteSplitPaneLayoutEntries(this.storage, [...this.panelSizes.keys()], paneId)
    );
    this.editorView = new EditorViewStore(
      this.paneLayout,
      project.id,
      workspaceId,
      undefined,
      host
    );
  }

  get conversations(): ConversationManagerStore | undefined {
    return this.conversationManager.get();
  }

  setViewActive(active: boolean): void {
    if (this.disposed) return;
    if (active && !this.conversations) {
      const manager = conversationRegistry.acquireProject(
        this.project.id,
        () => formatHostRef(LOCAL_HOST_REF),
        this.host
      );
      runInAction(() => this.conversationManager.set(manager));
    }
    this.paneLayout.setViewActive(active);
  }

  get hasTabs(): boolean {
    return this.paneLayout.groups.some(({ pane }) => pane.tabOrder.length > 0);
  }

  get activeFilePath(): string | null {
    const active = this.paneLayout.focusedPane.resolvedTabs.find((tab) => tab.isActive);
    return active?.kind === 'file' ? (active.resource as FileTabResource).path : null;
  }

  openConversation(conversationId: string): void {
    if (this.disposed) return;
    this.paneLayout.open('acp-chat', { conversationId }, { preview: false });
  }

  openFile(path: string, line?: number): Promise<void> {
    // Keep the last click selected even if two path checks finish out of order.
    const opened = this.openQueue
      .then(async () => {
        if (!this.canOpenFile()) return;
        const absolutePath = resolveWorkspacePath(this.project.path, path);
        const ref = await this.resolveFileRef(absolutePath);
        if (!this.canOpenFile()) return;
        this.verifiedRefs.set(absolutePath, ref);
        this.paneLayout.open('file', { path: absolutePath }, { preview: false });
        if (line !== undefined) {
          const tab = this.paneLayout.focusedPane.resolvedTabs.find(
            (candidate) => candidate.isActive
          );
          if (tab?.kind === 'file') {
            const resource = tab.resource as FileTabResource;
            resource.setViewMode('source');
            resource.requestSelection({
              lineNumber: line,
              startColumn: 1,
              endColumn: 1,
            });
          }
        }
      })
      .catch((error: unknown) => {
        if (!this.disposed) {
          toast.error('无法打开文件', {
            description: error instanceof Error ? error.message : undefined,
          });
        }
      });
    this.openQueue = opened;
    return opened;
  }

  private canOpenFile(): boolean {
    return !this.disposed && this.host.liveAction.kind === 'enabled';
  }

  private async resolveFileRef(path: string): Promise<HostFileRef> {
    if (!this.canOpenFile()) throw new Error('项目文件暂不可用。');
    const root = hostFileRefFromNativePath(this.project.path);
    const file = hostFileRefFromNativePath(path);
    if (!relativePathWithin(root.path, file.path)) throw new Error('请选择项目中的文件。');

    // Allow an alias for the project root, but never follow a file symlink outside it.
    const { fs } = await getFilesClient();
    const [realRoot, realFile] = await Promise.all([
      fs.realPath({ uri: encodeResourceUri(root) }),
      fs.realPath({ uri: encodeResourceUri(file) }),
    ]);
    if (!realRoot.success || !realFile.success) throw new Error('无法读取文件路径。');
    if (!relativePathWithin(realRoot.data.path, realFile.data.path)) {
      throw new Error('请选择项目中的文件。');
    }
    return hostFileRef(file.host, realFile.data.path);
  }

  dispose(): void {
    this.disposed = true;
    this.paneLayout.dispose();
    this.editorView.dispose();
    conversationRegistry.releaseProject(this.project.id);
    this.verifiedRefs.clear();
    this.panelSizes.clear();
  }
}
