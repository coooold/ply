import { EmptyState } from '@ply/ui/react/components';
import { Button } from '@ply/ui/react/primitives';
import { Plus } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { projectAvailabilityUiContribution as projectAvailabilityUi } from '@core/features/projects/contributions/browser/project-availability-ui';
import { taskHostActionAvailability } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { useOpenModal } from '@core/manifests/browser/modal-api';

export const TaskListEmptyState = observer(function TaskListEmptyState({
  projectId,
}: {
  projectId: string;
}) {
  const openTaskModal = useOpenModal('taskModal');
  const disabled = taskHostActionAvailability(projectId).kind === 'disabled';
  const disabledReason = disabled
    ? (projectAvailabilityUi.getLiveActionDisabledReason(projectId) ??
      projectAvailabilityUi.defaultLiveActionDisabledReason)
    : undefined;

  return (
    <EmptyState
      bare
      label="暂无未归档任务"
      description={disabledReason ?? '从现有 Git 分支创建任务，开始跟踪工作进展。'}
      action={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label="从分支创建任务"
          disabled={disabled}
          onClick={() => void openTaskModal({ projectId, strategy: 'from-branch' })}
        >
          <Plus aria-hidden className="size-3.5" />
          从分支创建任务
        </Button>
      }
    />
  );
});
