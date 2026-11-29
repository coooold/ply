import { EmptyState, ListPopoverCard } from '@ply/ui/react/components';
import { CollectionToolbar, CollectionView, SortSelect } from '@ply/ui/react/patterns';
import { Button, ToggleGroup } from '@ply/ui/react/primitives';
import { Archive, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useLayoutEffect, useState } from 'react';
import { getProjectViewStore } from '@core/features/projects/api/browser/stores/project-selectors';
import type { TaskViewStore } from '@core/features/projects/browser/stores/project-view';
import { projectAvailabilityUiContribution as projectAvailabilityUi } from '@core/features/projects/contributions/browser/project-availability-ui';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { deleteSelectedTasks } from '@core/features/tasks/api/browser/delete-selected-tasks';
import type { TaskManagerStore } from '@core/features/tasks/api/browser/stores/task-manager';
import {
  getTaskManagerStore,
  taskHostActionAvailability,
} from '@core/features/tasks/api/browser/task-state/task-selectors';
import { taskListScope } from '@core/features/tasks/contributions/scopes';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { BoundShortcut } from '@core/primitives/keybindings/browser/shortcut';
import {
  useCurrentViewParams,
  useNavigate,
} from '@core/primitives/navigation/browser/navigation-hooks';
import { disabled, enabled, type ViewScopeImpl } from '@core/primitives/view-scopes/api';
import { useViewScope, ViewScopeInstanceProvider } from '@core/primitives/view-scopes/react';
import { TaskListEmptyState } from './task-list-empty-state';
import { createTaskListView, type ReadyTask, type TaskListViewModel } from './task-list-model';
import { TaskRow, type RenderTaskWorktreeDetails } from './task-row';

/** The tasks this surface lists: registered, and not automation runs. */
function listedTasks(taskManager: TaskManagerStore): ReadyTask[] {
  return Array.from(taskManager.tasks.values()).filter(
    (t): t is ReadyTask => t.state !== 'unregistered' && t.data.type !== 'automation-run'
  );
}

const TasksToolbar = observer(function TasksToolbar({
  view,
  taskView,
  activeCount,
  archivedCount,
  projectId,
}: {
  view: TaskListViewModel;
  taskView: TaskViewStore;
  activeCount: number;
  archivedCount: number;
  projectId: string;
}) {
  const sort = view.useSort();
  const filter = view.useFilter();
  const openTaskModal = useOpenModal('taskModal');
  const taskCreationDisabled = taskHostActionAvailability(projectId).kind === 'disabled';
  const taskCreationDisabledReason = taskCreationDisabled
    ? (projectAvailabilityUi.getLiveActionDisabledReason(projectId) ??
      projectAvailabilityUi.defaultLiveActionDisabledReason)
    : undefined;
  return (
    <CollectionToolbar.Root>
      <ToggleGroup.Root
        multiple={false}
        value={[taskView.tab]}
        aria-label="任务归档状态"
        onValueChange={([tab]) => {
          if (tab !== 'active' && tab !== 'archived') return;
          // The memento remembers the tab across sessions; the filter shows it now.
          taskView.setTab(tab);
          filter.set({ tab });
        }}
      >
        <ToggleGroup.Item value="active">
          未归档 <span className="text-xs text-foreground-muted tabular-nums">{activeCount}</span>
        </ToggleGroup.Item>
        <ToggleGroup.Item value="archived">
          已归档 <span className="text-xs text-foreground-muted tabular-nums">{archivedCount}</span>
        </ToggleGroup.Item>
      </ToggleGroup.Root>
      <CollectionToolbar.Spacer />
      <SortSelect
        label="任务排序"
        sort={{
          ...sort,
          // Persist the chosen sort in the project memento alongside the view.
          setKey: (key) => {
            sort.setKey(key);
            taskView.setSortBy(key);
          },
        }}
      />
      <Button
        type="button"
        variant="primary"
        size="sm"
        disabled={taskCreationDisabled}
        title={taskCreationDisabledReason}
        onClick={() => void openTaskModal({ projectId })}
      >
        <Plus aria-hidden />
        创建任务
        <span className="hidden @md:inline-flex">
          <BoundShortcut command="app.newTask" variant="keycaps" />
        </span>
      </Button>
    </CollectionToolbar.Root>
  );
});

const TasksSelectionBar = observer(function TasksSelectionBar({
  taskView,
  taskManager,
  projectId,
}: {
  taskView: TaskViewStore;
  taskManager: TaskManagerStore;
  projectId: string;
}) {
  if (taskView.count === 0) return null;

  const bulkApply = (apply: (id: string) => void) => {
    [...taskView.selectedIds].forEach(apply);
    taskView.clear();
  };

  return (
    <ListPopoverCard className="flex-wrap justify-between">
      <span className="whitespace-nowrap text-foreground-muted">已选择 {taskView.count} 项</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {taskView.tab === 'active' && (
          <Button
            variant="secondary"
            size="sm"
            aria-label="归档"
            onClick={() => bulkApply((id) => void taskManager.archiveTask(id))}
          >
            <Archive className="size-3.5" />
            归档
          </Button>
        )}
        {taskView.tab === 'archived' && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => bulkApply((id) => void taskManager.restoreTask(id))}
          >
            <RotateCcw className="size-3.5" />
            恢复
          </Button>
        )}
        <Button variant="destructive" size="sm" onClick={() => void deleteSelectedTasks(projectId)}>
          <Trash2 className="size-3.5" />
          删除
          <span className="hidden @md:inline-flex">
            <BoundShortcut command="task.deleteSelected" variant="keycaps" />
          </span>
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          onClick={() => taskView.clear()}
          aria-label="清除选择"
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </ListPopoverCard>
  );
});

type TaskListProps = {
  renderTaskWorktreeDetails?: RenderTaskWorktreeDetails;
};

const TaskListContent = observer(function TaskListContent({
  projectId,
  taskManager,
  taskView,
  renderTaskWorktreeDetails,
}: TaskListProps & {
  projectId: string;
  taskManager: TaskManagerStore;
  taskView: TaskViewStore;
}) {
  const { navigate } = useNavigate();
  const tasks = listedTasks(taskManager);
  const archivedCount = tasks.filter((task) => Boolean(task.data.archivedAt)).length;
  const activeCount = tasks.length - archivedCount;
  const [view] = useState(() =>
    createTaskListView({
      getTasks: () => listedTasks(taskManager),
      initialTab: taskView.tab,
      initialSortBy: taskView.sortBy,
      selection: taskView,
    })
  );

  // Shift-ranges follow the list's visible order; wire it in before any clicks.
  useLayoutEffect(() => {
    taskView.attachOrderedIds(() => view.store.orderedIds);
  }, [taskView, view]);

  function openTask(task: ReadyTask) {
    if (task.data.archivedAt) return;
    navigate(taskViewDef({ projectId, taskId: task.data.id }));
  }

  return (
    <view.Root>
      <CollectionView
        view={view}
        renderRow={(task) => (
          <TaskRow
            task={task}
            view={view}
            renderTaskWorktreeDetails={renderTaskWorktreeDetails}
            onOpenWorkspace={() => openTask(task)}
          />
        )}
        toolbar={
          <TasksToolbar
            view={view}
            taskView={taskView}
            activeCount={activeCount}
            archivedCount={archivedCount}
            projectId={projectId}
          />
        }
        footer={
          <TasksSelectionBar taskView={taskView} taskManager={taskManager} projectId={projectId} />
        }
        onItemClick={openTask}
        emptySlot={
          taskView.tab === 'archived' ? (
            <EmptyState
              bare
              label="暂无已归档任务"
              description="归档后的任务会保留在这里，可以随时恢复。"
            />
          ) : (
            <TaskListEmptyState projectId={projectId} />
          )
        }
      />
    </view.Root>
  );
});

export const TaskList = observer(function TaskList(props: TaskListProps) {
  const {
    params: { projectId },
  } = useCurrentViewParams(projectViewDef);
  const taskManager = getTaskManagerStore(projectId);
  const taskView = getProjectViewStore(projectId)?.taskView ?? null;

  const implementation = {
    'task.deleteSelected': () => ({
      availability: () =>
        taskView && taskView.count > 0 ? enabled : disabled('请至少选择一个任务'),
      execute: () => {
        void deleteSelectedTasks(projectId);
      },
    }),
  } satisfies ViewScopeImpl<typeof taskListScope>;
  const { attachRef, instance } = useViewScope(taskListScope({ projectId }), implementation);

  if (!taskManager || !taskView) return null;

  return (
    <ViewScopeInstanceProvider instance={instance}>
      <div
        ref={attachRef}
        tabIndex={-1}
        className="@container relative flex h-full min-h-0 w-full min-w-0 flex-col outline-none"
        onPointerDownCapture={(event) => event.currentTarget.focus({ preventScroll: true })}
      >
        <TaskListContent
          key={projectId}
          projectId={projectId}
          taskManager={taskManager}
          taskView={taskView}
          {...props}
        />
      </div>
    </ViewScopeInstanceProvider>
  );
});
