import { ChevronDown, ChevronRight, FolderInput } from 'lucide-react';
import { Activity, type ReactNode } from 'react';
import {
  RequirementsToolWindow,
  RequirementsToolWindowActions,
} from '@core/features/orchestration/contributions/browser/requirements-tool-window';
import { useWorkspaceLayoutContext } from '@core/features/workbench/contributions/browser/layout-provider';
import { cn } from '@core/primitives/styling/browser/cn';
import { LEFT_TOOL_WINDOWS, leftToolWindowPanelId } from './left-tool-windows';
import { SidebarPinnedTaskList } from './pinned-task-list';
import { ProjectToolWindowActions } from './projects-group-label';
import { SidebarSpace } from './sidebar-space';
import { SidebarVirtualList } from './sidebar-virtual-list';
import { useSidebarDrop } from './use-sidebar-drop';

export function LeftSidebar({ files }: { files?: ReactNode }) {
  const { openLeftToolWindows, collapsedLeftToolWindows, toggleLeftToolWindowCollapsed } =
    useWorkspaceLayoutContext();

  return (
    <div className="surface-sunken flex h-full min-h-0 flex-col bg-(--em-surface) text-foreground">
      <SidebarSpace />
      <div
        data-left-tool-windows=""
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pt-1 pb-2"
      >
        {LEFT_TOOL_WINDOWS.map(({ id, label, Icon }) => {
          if (!openLeftToolWindows.has(id)) return null;
          const collapsed = collapsedLeftToolWindows.has(id);
          const panelId = leftToolWindowPanelId(id);
          const contentId = `${panelId}-content`;
          const Chevron = collapsed ? ChevronRight : ChevronDown;

          return (
            <section
              key={id}
              id={panelId}
              aria-label={label}
              className={cn(
                'surface-base flex min-w-0 flex-col overflow-hidden rounded-lg bg-(--em-surface)',
                collapsed ? 'shrink-0' : 'min-h-32 flex-1'
              )}
            >
              <header className="flex h-9 shrink-0 items-center justify-between gap-2 px-3">
                <h2 className="h-full min-w-0 flex-1 text-xs font-semibold">
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    aria-controls={contentId}
                    className="focus-visible:outline-ring flex h-full w-full cursor-pointer items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:-outline-offset-2"
                    onClick={() => toggleLeftToolWindowCollapsed(id)}
                  >
                    <Icon aria-hidden="true" className="size-3.5 shrink-0 text-foreground-muted" />
                    <span className="truncate">{label}</span>
                    <Chevron aria-hidden="true" className="size-3 shrink-0 text-foreground-muted" />
                  </button>
                </h2>
                {id === 'requirements' && <RequirementsToolWindowActions />}
                {id === 'projects' && <ProjectToolWindowActions />}
              </header>
              <div
                id={contentId}
                hidden={collapsed}
                className={collapsed ? 'hidden' : 'flex min-h-0 flex-1 flex-col overflow-y-auto'}
              >
                {id === 'requirements' && <RequirementsToolWindow />}
                {id === 'projects' && <ProjectToolWindow />}
                {id === 'files' && (
                  // Retain file tree state without consuming focus requests while it is hidden.
                  <Activity mode={collapsed ? 'hidden' : 'visible'}>
                    <FilesToolWindow>{files}</FilesToolWindow>
                  </Activity>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ProjectToolWindow() {
  const { isDragOver, onDragOver, onDragEnter, onDragLeave, onDrop } = useSidebarDrop();

  return (
    <div
      className={cn(
        'relative flex min-h-0 flex-1 flex-col overflow-hidden',
        isDragOver && 'bg-accent/10 ring-2 ring-accent/50 ring-inset'
      )}
      onDragOver={onDragOver}
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-background-tertiary/80 backdrop-blur-sm">
          <FolderInput className="size-8 text-foreground" />
          <span className="text-xs font-medium text-foreground">拖放目录以添加项目</span>
        </div>
      )}
      <SidebarPinnedTaskList />
      <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
        <SidebarVirtualList />
      </div>
    </div>
  );
}

function FilesToolWindow({ children }: { children: ReactNode }) {
  return (
    <>
      <div data-sidebar-files="" className="peer flex min-h-0 flex-1 flex-col empty:hidden">
        {children}
      </div>
      <p className="hidden px-3 py-2 text-xs text-foreground-muted peer-empty:block">
        选择项目或打开任务，即可浏览文件。
      </p>
    </>
  );
}
