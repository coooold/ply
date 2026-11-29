import { AgentStatus } from '@ply/ui/react/components';
import { Button, Checkbox, RelativeTime } from '@ply/ui/react/primitives';
import { FolderOpen, GitBranch, Pin } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { StackedAgentLogos } from '@core/features/agents/contributions/browser/stacked-agent-logos';
import {
  taskAgentStatus,
  taskConversationStats,
} from '@core/features/conversations/api/browser/conversation-selectors';
import {
  getTaskGitCheckoutStore,
  getTaskPrAssociationStore,
} from '@core/features/source-control/api/browser/stores/task-source-control-selectors';
import { getTaskManagerStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { TaskContextMenu } from '@core/features/tasks/contributions/browser/task-context-menu';
import { TaskGitDiffStats } from '@core/features/tasks/contributions/browser/task-git-diff-stats';
import type { WorktreeInlineDetails } from '@core/features/workspaces/contributions/browser/workspace-detail-page';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { cn } from '@core/primitives/styling/browser/cn';
import { selectCurrentPr } from '@root/src/core/services/pull-requests/api';
import { PrBadge } from '@root/src/core/services/pull-requests/browser/components/pr-badge';
import { type ReadyTask, type TaskListViewModel } from './task-list-model';

export type RenderTaskWorktreeDetails = (
  workspaceId: string,
  taskId: string
) => WorktreeInlineDetails | null;

/**
 * Row content for the project task list. The CollectionView shell owns row
 * click (navigation) and modifier-click selection; this component renders the
 * content, the hover-revealed checkbox, and the context menu.
 */
export const TaskRow = observer(function TaskRow({
  task,
  view,
  renderTaskWorktreeDetails,
  onOpenWorkspace,
}: {
  task: ReadyTask;
  view: TaskListViewModel;
  renderTaskWorktreeDetails?: RenderTaskWorktreeDetails;
  onOpenWorkspace?: () => void;
}) {
  const { id } = view.useItem();
  const selection = view.useSelection();
  const openRename = useOpenModal('renameTaskModal');
  const openDeleteTask = useOpenModal('deleteTaskModal');
  const taskManager = getTaskManagerStore(task.data.projectId);

  const handleArchive = () => void taskManager?.archiveTask(task.data.id);
  const handleRestore = () => void taskManager?.restoreTask(task.data.id);
  const handleDelete = () => {
    void openDeleteTask({
      projectId: task.data.projectId,
      tasks: [{ taskId: task.data.id, taskName: task.data.name }],
    }).then((outcome) => {
      if (!outcome.success) return;
      const { deleteWorktree, deleteBranch, deleteConversations } = outcome.data;
      void taskManager?.deleteTasks([task.data.id], {
        deleteWorktree,
        deleteBranch,
        deleteConversations,
      });
    });
  };
  const handleRename = () => {
    void openRename({
      projectId: task.data.projectId,
      taskId: task.data.id,
      currentName: task.data.name,
    });
  };
  const isArchived = Boolean(task.data.archivedAt);
  const isSelected = selection.isSelected(id);
  const canPin = task.state !== 'unregistered';
  const agentAttention = taskAgentStatus(task);
  const currentPr = selectCurrentPr(getTaskPrAssociationStore(task).pullRequests);
  const branchName =
    getTaskGitCheckoutStore(task.data.projectId, task.data.id)?.branchName ?? undefined;
  const worktreeDetails = task.data.workspaceId
    ? renderTaskWorktreeDetails?.(task.data.workspaceId, task.data.id)
    : null;

  return (
    <div className="w-full min-w-0">
      <TaskContextMenu
        isPinned={task.data.isPinned}
        canPin={canPin}
        isArchived={isArchived}
        branchName={branchName}
        onPin={() => void task.setPinned(true)}
        onUnpin={() => void task.setPinned(false)}
        onRename={handleRename}
        onArchive={handleArchive}
        onRestore={handleRestore}
        onConvertAutomation={undefined}
        onDelete={handleDelete}
      >
        <div className="group grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5">
          {/*
            Mouse clicks land on the wrapper (the checkbox is pointer-events-none)
            so the real event's modifier keys reach `toggle`; keyboard activation
            reaches the focusable checkbox itself and toggles via onCheckedChange.
            The target check keeps the keyboard path from double-toggling through
            the synthetic click that bubbles up.
          */}
          <span
            onClick={(event) => {
              event.stopPropagation();
              if (event.target === event.currentTarget) selection.toggle(id, event);
            }}
            className={cn(
              'col-start-1 row-start-1 inline-flex cursor-pointer transition-opacity focus-within:opacity-100',
              isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            )}
          >
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => selection.toggle(id)}
              className="pointer-events-none"
              aria-label="选择任务"
            />
          </span>
          <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium" title={task.data.name}>
              {task.data.name}
            </span>
            {task.data.isPinned && (
              <span title="已置顶" className="shrink-0 text-foreground-muted">
                <Pin aria-hidden className="size-3" />
                <span className="sr-only">已置顶</span>
              </span>
            )}
          </div>
          <div className="col-start-3 row-start-1 flex min-h-6 items-center justify-end gap-1">
            {agentAttention && <AgentStatus status={agentAttention} size={18} tooltip />}
          </div>
          <div className="col-start-2 row-start-2 flex min-w-0 items-center gap-x-2">
            {branchName && (
              <span
                className="flex min-w-0 items-center gap-1 text-xs text-foreground-muted"
                title={branchName}
              >
                <GitBranch aria-hidden className="size-3 shrink-0" />
                <span className="sr-only">分支：</span>
                <span className="truncate">{branchName}</span>
              </span>
            )}
            <TaskGitDiffStats task={task} className="shrink-0 text-xs" />
            {currentPr && (
              <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
                <PrBadge pr={currentPr} className="max-w-20 @md:max-w-44" />
              </div>
            )}
          </div>
          <div className="col-start-3 row-start-2 flex items-center justify-end gap-2">
            <div className="hidden max-w-24 overflow-hidden @lg:block">
              <StackedAgentLogos stats={taskConversationStats(task)} />
            </div>
            <span className="whitespace-nowrap">
              <span className="sr-only">创建时间：</span>
              <RelativeTime
                value={task.data.createdAt}
                className="text-xs text-foreground-passive tabular-nums"
                compact
              />
            </span>
          </div>
          {worktreeDetails && (
            <div className="col-start-2 col-end-4 mt-1 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
              {worktreeDetails.status}
              <div
                className="flex min-w-0 flex-wrap items-center gap-1.5"
                onClick={(event) => event.stopPropagation()}
              >
                {onOpenWorkspace && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={isArchived}
                    title={isArchived ? '请先恢复已归档的任务' : undefined}
                    onClick={onOpenWorkspace}
                  >
                    <FolderOpen aria-hidden />
                    打开工作区
                  </Button>
                )}
                {worktreeDetails.actions}
              </div>
            </div>
          )}
        </div>
      </TaskContextMenu>
    </div>
  );
});
