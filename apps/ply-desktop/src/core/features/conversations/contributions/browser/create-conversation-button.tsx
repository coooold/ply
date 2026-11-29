import { Button, Tooltip } from '@ply/ui/react/primitives';
import { Plus } from 'lucide-react';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { BoundShortcut } from '@core/primitives/keybindings/browser/shortcut';
import { usePaneContext } from '@core/primitives/workbench-shell/browser/tabs/pane-context';

export function PaneNewConversationButton({
  projectId,
  taskId,
}: {
  projectId: string;
  taskId: string | null;
}) {
  const { pane } = usePaneContext();
  return (
    <CreateConversationButton
      projectId={projectId}
      taskId={taskId}
      onCreated={(conversationId) => pane.open('acp-chat', { conversationId, preview: false })}
    />
  );
}

export function CreateConversationButton({
  projectId,
  taskId,
  onCreated,
}: {
  projectId: string;
  taskId: string | null;
  onCreated(conversationId: string): void;
}) {
  const openCreateConversationModal = useOpenModal('createConversationModal');

  const handleCreateConversation = () => {
    void (async () => {
      const outcome = await openCreateConversationModal({ projectId, taskId });
      if (!outcome.success) return;
      onCreated(outcome.data.conversationId);
    })();
  };

  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <Button
            size="sm"
            icon
            variant="ghost"
            onClick={handleCreateConversation}
            aria-label="新建对话"
          />
        }
      >
        <Plus className="size-3.5" />
      </Tooltip.Trigger>
      <Tooltip.Content>
        新建对话{' '}
        {taskId !== null && <BoundShortcut command="task.newConversation" variant="keycaps" />}
      </Tooltip.Content>
    </Tooltip.Root>
  );
}
