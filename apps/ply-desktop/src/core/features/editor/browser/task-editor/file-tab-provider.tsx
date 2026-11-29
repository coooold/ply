import type { HostFileRef } from '@ply/core/primitives/path/api';
import { EmptyState } from '@ply/ui/react/components';
import { toast } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { openFileStore } from '@core/features/editor/api/browser/open-file-store/open-file-store';
import type { FileTabContext } from '@core/features/editor/api/browser/task-editor/file-tab-context';
import type { FilePayload } from '@core/features/editor/api/browser/task-editor/stores/file-tab-resource';
import { FileTabResource } from '@core/features/editor/api/browser/task-editor/stores/file-tab-resource';
import { getMachinesStore } from '@core/features/machines/contributions/app-stores';
import { resolveWorkspacePath } from '@core/features/workspaces/api/browser/workspace-path';
import { openModal } from '@core/manifests/browser/modal-api';
import { projectAvailabilityUi } from '@core/manifests/browser/project-availability-ui';
import {
  hostFileRefFromNativePath,
  hostPathFromNative,
  relativePathWithin,
} from '@core/primitives/desktop-runtime/api';
import type {
  TabEntry,
  TabHandle,
  TabProvider,
  TabViewContext,
  TabContentProps,
} from '@core/primitives/workbench-shell/browser/tabs/core/tab-provider';
import { createTabProvider } from '@core/primitives/workbench-shell/browser/tabs/core/tab-provider-registry';
import { usePaneContext } from '@core/primitives/workbench-shell/browser/tabs/pane-context';
import { registerLanguageContext } from '../lsp/language-services';
import { EditorProvider, TaskEditorProvider } from './editor-provider';
import { FileContentPreview } from './file-content-preview';
import { FileContentRenderer } from './file-content-renderer';
import { FileContentToolbar } from './file-content-toolbar';
import { FILE_CONTENT_TYPES } from './file-content-types';
import { FileStatusPlaceholder } from './file-status-placeholder';
import { FileTabBarItem, FileTabBarItemDragPreview } from './file-tab-item';

export interface FileOpenArgs {
  path: string;
}

/**
 * Mounts EditorProvider unconditionally so the Monaco instance persists across
 * tab switches. The Monaco host is overlaid and visibility-toggled rather than
 * unmounted, so cursor position and scroll survive kind transitions.
 */
const FileTabContent = observer(function FileTabContent({ host, ctx }: TabContentProps) {
  const fileContext = ctx as FileTabContext;
  const { paneId } = usePaneContext();
  const content = <FileContent host={host} ctx={ctx} />;
  if (fileContext.taskId !== null) return <TaskEditorProvider>{content}</TaskEditorProvider>;
  return (
    <EditorProvider
      projectId={fileContext.projectId}
      editorView={fileContext.getEditorView()}
      onFocus={() => fileContext.activatePane(paneId)}
    >
      {content}
    </EditorProvider>
  );
});

/** Renders the Monaco source and/or preview for the currently active file tab. */
const FileContent = observer(function FileContent({ host, ctx }: TabContentProps) {
  const taskCtx = ctx as FileTabContext;
  const liveActionDisabledReason = projectAvailabilityUi.getLiveActionDisabledReason(
    taskCtx.projectId
  );
  const activeTab = host.resolvedTabs.find((t) => t.isActive);
  const activeFile = activeTab?.kind === 'file' ? (activeTab.resource as FileTabResource) : null;

  // Content state comes from the tab's OpenFileStore entry: anything that is
  // not ready (bounded loading, seam errors, orphaned) renders a placeholder
  // instead of the source/preview surfaces.
  const status = activeFile?.contentStatus;
  const blocked = status !== undefined && status.kind !== 'ready';

  const def = activeFile ? FILE_CONTENT_TYPES[activeFile.fileKind] : null;
  const showSource =
    !blocked && def ? def.editable && (activeFile!.viewMode === 'source' || !def.Preview) : false;
  const showPreview =
    !blocked && def
      ? !!def.Preview && (activeFile!.viewMode === 'preview' || !def.editable)
      : false;
  const canToggle = def ? def.editable && !!def.Preview : false;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {activeFile && (
        <FileContentToolbar
          tab={activeFile}
          editable={def?.editable ?? false}
          canToggle={canToggle}
          workspacePath={taskCtx.workspacePath}
        />
      )}
      {activeFile && liveActionDisabledReason && !blocked && (
        <div
          className="border-b bg-background-secondary px-2 py-1 text-xs text-foreground-muted"
          tabIndex={0}
          role="note"
        >
          {liveActionDisabledReason}
        </div>
      )}
      <div className="relative flex-1 overflow-hidden">
        <div className="absolute inset-0" style={{ visibility: showSource ? 'visible' : 'hidden' }}>
          <FileContentRenderer />
        </div>
        {activeFile && blocked && liveActionDisabledReason ? (
          <div className="absolute inset-0">
            <EmptyState label="文件不可用" description={liveActionDisabledReason} />
          </div>
        ) : activeFile && blocked ? (
          <div className="absolute inset-0">
            <FileStatusPlaceholder resource={activeFile} />
          </div>
        ) : null}
        {activeFile && showPreview && (
          <div className="absolute inset-0">
            <FileContentPreview tab={activeFile} context={taskCtx} />
          </div>
        )}
      </div>
    </div>
  );
});

const languageContexts = new WeakMap<FileTabResource, () => void>();

export const fileTabProvider: TabProvider<'file', FilePayload, FileTabResource, FileOpenArgs> =
  createTabProvider({
    kind: 'file',
    mount: 'single',
    resourceKey: (s: FilePayload) => s.path,

    onBeforeOpen: (args: FileOpenArgs, ctx: TabViewContext): FilePayload | null => {
      const taskCtx = ctx as FileTabContext;
      const path = resolveWorkspacePath(taskCtx.workspacePath, args.path);
      if (taskCtx.taskId === null && !taskCtx.fileRefForPath(path)) return null;
      return { path };
    },

    initialize(
      entry: TabEntry<FilePayload>,
      handle: TabHandle,
      ctx: TabViewContext
    ): FileTabResource {
      const taskCtx = ctx as FileTabContext;
      // Identity resolution happens here at the edge (spec §10): the tab path
      // is absolute after onBeforeOpen (workspace-resolved when it was
      // relative), and the task's workspace binding carries the host (local
      // vs. ssh connection) — including for paths outside the workspace root.
      const path = entry.state.path;
      const connectionId = taskCtx.getRemoteConnectionId?.();
      let ref: HostFileRef | null = null;
      try {
        ref =
          taskCtx.taskId === null
            ? (taskCtx.fileRefForPath(path) ?? null)
            : hostFileRefFromNativePath(path, connectionId);
      } catch {
        ref = null;
      }
      const inWorkspace = isWithinWorkspace(taskCtx.workspacePath, path);
      const releaseLanguage =
        ref && taskCtx.workspacePath && taskCtx.taskId !== null
          ? registerLanguageContext(
              ref,
              hostFileRefFromNativePath(taskCtx.workspacePath, connectionId),
              { projectId: taskCtx.projectId, taskId: taskCtx.taskId }
            )
          : undefined;
      const resource = new FileTabResource(entry.state, {
        ref,
        handle,
        inWorkspace,
        displayPath: displayPathFor(path, inWorkspace, connectionId),
      });
      if (taskCtx.taskId === null && FILE_CONTENT_TYPES[resource.fileKind].editable) {
        resource.setViewMode('source');
      }
      if (releaseLanguage) languageContexts.set(resource, releaseLanguage);
      return resource;
    },

    dispose(_entry: TabEntry<FilePayload>, resource: FileTabResource): void {
      languageContexts.get(resource)?.();
      languageContexts.delete(resource);
      resource.dispose();
    },

    async onBeforeClose(
      entry: TabEntry<FilePayload>,
      resource: FileTabResource,
      ctx: TabViewContext
    ): Promise<boolean> {
      const fileEntry = resource.entry;
      if (!fileEntry?.dirty) return true;
      const fileName = entry.state.path.split('/').pop() ?? entry.state.path;
      const unsavedOutcome = await openModal('unsavedChangesModal', { fileName });
      if (!unsavedOutcome.success) return false;
      if (unsavedOutcome.data === 'discard') {
        openFileStore.reloadFromDisk(fileEntry);
        return !fileEntry.dirty;
      }

      const canWrite = () => {
        const reason = projectAvailabilityUi.getLiveActionDisabledReason(
          (ctx as FileTabContext).projectId
        );
        if (!reason && !fileEntry.readOnly && resource.contentStatus.kind === 'ready') return true;
        toast.error('文件尚未保存，已保持打开', { description: reason ?? undefined });
        return false;
      };
      try {
        if (!fileEntry.dirty) return true;
        if (!canWrite()) return false;
        const saved = await openFileStore.save(fileEntry);
        if (saved.success) return !fileEntry.dirty;
        if (saved.error.type !== 'conflict') {
          toast.error('无法保存文件', {
            description: saved.error.type === 'write-failed' ? saved.error.message : undefined,
          });
          return false;
        }

        const conflictOutcome = await openModal('conflictDialog', {
          filePath: entry.state.path,
        });
        if (!conflictOutcome.success) return false;
        if (conflictOutcome.data) {
          openFileStore.reloadFromDisk(fileEntry);
          return !fileEntry.dirty;
        }

        if (!canWrite()) return false;
        const overwritten = await openFileStore.save(fileEntry, { overwrite: true });
        if (!overwritten.success) toast.error('无法保存文件');
        return overwritten.success && !fileEntry.dirty;
      } catch (error) {
        toast.error('无法保存文件', {
          description: error instanceof Error ? error.message : undefined,
        });
        return false;
      }
    },

    TabBarItem: FileTabBarItem,
    TabBarItemDragPreview: FileTabBarItemDragPreview,
    TabContent: FileTabContent,
  });

function isWithinWorkspace(workspacePath: string | undefined, path: string): boolean {
  if (!workspacePath) return false;
  try {
    relativePathWithin(hostPathFromNative(workspacePath), hostPathFromNative(path));
    return true;
  } catch {
    return false;
  }
}

/**
 * Files with no containing workspace root display an absolute path,
 * host-prefixed when the task runs on a remote host (spec §5).
 */
function displayPathFor(
  path: string,
  inWorkspace: boolean,
  connectionId: string | undefined
): string {
  if (inWorkspace || !connectionId) return path;
  const machine = getMachinesStore().connections.find((config) => config.id === connectionId);
  return `${machine?.name ?? connectionId}:${path}`;
}
