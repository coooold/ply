import { Button, Tooltip } from '@ply/ui/react/primitives';
import { Plus } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useTaskViewContext } from '@core/features/tasks/contributions/browser/task-view-context';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { BoundShortcut } from '@core/primitives/keybindings/browser/shortcut';
import { usePaneContext } from '@core/primitives/workbench-shell/browser/tabs/pane-context';

/**
 * The "+" rendered after the last tab in the tab strip (browser-tab idiom).
 * Opens the create-conversation modal into this pane, so in a split layout it
 * doubles as "create the conversation here".
 */
export const NewConversationTabButton = observer(function NewConversationTabButton() {
  const { projectId, taskId } = useTaskViewContext();
  const { pane } = usePaneContext();
  const openCreateConversationModal = useOpenModal('createConversationModal');

  const handleCreateConversation = () => {
    void (async () => {
      const outcome = await openCreateConversationModal({ projectId, taskId });
      if (!outcome.success) return;
      pane.open('acp-chat', { conversationId: outcome.data.conversationId, preview: false });
    })();
  };

  return (
    <Tooltip.Root>
      <Tooltip.Trigger>
        <Button
          size="sm"
          icon
          variant="ghost"
          onClick={handleCreateConversation}
          aria-label="新建对话"
        >
          <Plus className="size-3.5" />
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content>
        新建对话 <BoundShortcut command="task.newConversation" variant="keycaps" />
      </Tooltip.Content>
    </Tooltip.Root>
  );
});
