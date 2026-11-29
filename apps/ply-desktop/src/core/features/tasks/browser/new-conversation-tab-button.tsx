import { PaneNewConversationButton } from '@core/features/conversations/contributions/browser/create-conversation-button';
import { useTaskViewContext } from '@core/features/tasks/contributions/browser/task-view-context';

/** Opens a new conversation in the pane containing the task's tab strip. */
export function NewConversationTabButton() {
  const { projectId, taskId } = useTaskViewContext();
  return <PaneNewConversationButton projectId={projectId} taskId={taskId} />;
}
